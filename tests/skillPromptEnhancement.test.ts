import express from 'express';
import type { Server } from 'node:http';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { sqlite } from '../server/db/index.js';
import { ensureUserModelTables } from '../server/db/userModelMigration.js';
import { env } from '../server/config/env.js';
import skills from '../server/routes/skills.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());

let server: Server, url: string;
const request = fetch;
const upstream = vi.fn<typeof fetch>();
const idea = '小船穿过海湾';
const prompt = '镜头缓慢推进，一艘小船迎着清晨的阳光穿过海湾。';
let userId = 0;

beforeAll(async () => {
  ensureUserModelTables(sqlite);
  const app = express().use(express.json()).use('/skills', skills);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>(ok => server.once('listening', ok));
  url = 'http://127.0.0.1:' + (server.address() as {port:number}).port + '/skills/enhance-prompt';
});
afterAll(() => { server.closeAllConnections(); server.close(); sqlite.close(); });

beforeEach(() => {
  userId++;
  vi.stubGlobal('fetch', upstream);
  sqlite.exec(`DELETE FROM user_model_access; DELETE FROM tier_model_access; DELETE FROM channels;
    DELETE FROM models; DELETE FROM users; DELETE FROM tiers;
    INSERT INTO users(id,username,tier_id,balance) VALUES(${userId},'tester',2,18);
    INSERT INTO tiers(id,name) VALUES(1,'free'),(2,'paid');
    INSERT INTO models(id,model_id,capabilities) VALUES(1,'editor','["text"]'),(2,'unrelated','["image"]');
    INSERT INTO tier_model_access(tier_id,model_id) VALUES(2,1),(2,2);
    INSERT INTO channels(id,name,type,base_url,api_key,supported_models,model_mapping) VALUES
      (1,'other','gemini','https://other.test','do-not-use','["unrelated"]','{}'),
      (2,'writer','openai','https://writer.test/v1','test-key','["editor"]','{"editor":"real-editor"}');`);
  upstream.mockResolvedValue(new Response(JSON.stringify({ choices:[{message:{content:prompt}}] })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  upstream.mockReset();
  expect(sqlite.prepare('SELECT balance FROM users').get()).toEqual({balance:18});
  expect(sqlite.prepare('SELECT COUNT(*) n FROM contents').get()).toEqual({n:0});
});

const post = async (extra = {}, auth = true) => {
  const headers = new Headers({'Content-Type':'application/json'});
  if (auth) headers.set('Authorization', 'Bearer ' + jwt.sign({userId,role:'user'},env.JWT_SECRET));
  const response = await request(url,{method:'POST',headers,body:JSON.stringify({idea,...extra})});
  return {status:response.status,...await response.json()};
};

it('uses an allowed text model and its real OpenAI mapping with a bounded prompt', async () => {
  expect(await post({mode:'image',modelId:'unrelated',style:'手绘'})).toEqual({status:200,prompt,source:'ai'});
  expect(upstream).toHaveBeenCalledTimes(1);
  const [address, init] = upstream.mock.calls[0];
  expect(address).toBe('https://writer.test/v1/chat/completions');
  expect(JSON.parse(String(init?.body))).toMatchObject({
    model:'real-editor',max_tokens:512,
    messages:[{role:'system',content:expect.stringContaining('平面视觉')},{role:'user',content:expect.stringContaining('手绘')}],
  });
});

it('pairs the Gemini model with its own URL and key instead of another active Gemini channel', async () => {
  sqlite.exec("UPDATE channels SET type='gemini',base_url='https://writer.test/v1beta' WHERE id=2");
  upstream.mockResolvedValueOnce(new Response(JSON.stringify({candidates:[{content:{parts:[{text:prompt}]}}]})));
  expect(await post()).toEqual({status:200,prompt,source:'ai'});
  const [address, init] = upstream.mock.calls[0];
  expect(address).toBe('https://writer.test/v1beta/models/real-editor:generateContent');
  expect(init?.headers).toMatchObject({'x-goog-api-key':'test-key'});
  expect(JSON.parse(String(init?.body)).systemInstruction.parts[0].text).toContain('短视频');
});

it.each([
  'UPDATE users SET is_active=0',
  "UPDATE users SET tier_expires_at='2022-01-01'",
  'DELETE FROM tier_model_access',
  "INSERT INTO user_model_access(user_id,model_id,access_mode) SELECT id,1,'deny' FROM users",
  'UPDATE models SET is_active=0',
  'UPDATE channels SET status=0',
])('uses only the local template with no accessible channel: %s', async statement => {
  sqlite.exec(statement);
  expect(await post()).toMatchObject({status:200,source:'template',prompt:expect.stringContaining(idea)});
  expect(upstream).not.toHaveBeenCalled();
});

it('keeps the guest template and prevents empty or oversized requests from reaching an upstream', async () => {
  expect(await post({}, false)).toMatchObject({source:'template'});
  expect(await post({idea:''})).toMatchObject({status:400});
  expect(await post({idea:'字'.repeat(6001)})).toMatchObject({status:400});
  expect(upstream).not.toHaveBeenCalled();
});

it('returns the template on provider failures without exposing details or retrying', async () => {
  upstream.mockResolvedValueOnce(new Response('private-provider-detail',{status:500}));
  const result = await post();
  expect(result).toMatchObject({source:'template',prompt:expect.stringContaining(idea)});
  expect(JSON.stringify(result)).not.toContain('private-provider-detail');
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('limits AI requests per authenticated account', async () => {
  upstream.mockImplementation(async () => Response.json({choices:[{message:{content:prompt}}]}));
  for (let n = 0; n < 10; n++) expect(await post()).toMatchObject({source:'ai'});
  expect(await post()).toMatchObject({status:429});
  expect(upstream).toHaveBeenCalledTimes(10);
});
