import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import worker from '../cloudflare/r2-media/worker.mjs';
import { env } from '../server/config/env.js';
import { sqlite } from '../server/db/index.js';
import router, { privateMediaStore } from '../server/routes/media.js';
import * as compatibility from '../server/services/videoCompatibilityService.js';
import { saveR2Config } from '../server/services/r2StorageService.js';
import { edgeRecord, existingDirectInput, upstreamMediaReadUrl, verifiedDirectMedia } from '../server/services/r2Edge.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());

const host = 'https://edge.example.org';
const secret = 'test-private-media-signing-key-for-r2';
const bytes = Buffer.from('ffd8ff0012345678', 'hex');
const digest = createHash('sha256').update(bytes).digest('hex');
const input = { size: bytes.length, mime: 'image/jpeg', digest, filename: 'image.jpg' };
const objects = new Map<string, Buffer>();
const edge = {
  SIGNING_SECRET: secret,
  PRIVATE: {
    async head(key: string) { return { size: objects.get(key)?.length }; },
    async get(key: string) {
      const data = objects.get(key);
      return data && { size: data.length, body: new Response(data).body };
    },
    async put(key: string, body: ReadableStream) {
      if (objects.has(key)) return null;
      objects.set(key, Buffer.from(await new Response(body).arrayBuffer()));
      return { key };
    },
    async delete(key: string) { objects.delete(key); },
  },
};
let server: Server, base: string, root: string;
const call = (route: string, owner = 7, body?: unknown) => fetch(base + '/api/media' + route, {
  method: body ? 'POST' : 'GET', redirect: 'manual',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + jwt.sign({ userId: owner }, env.JWT_SECRET) },
  body: JSON.stringify(body),
});
const status = async (ids: string[], owner = 7) => (await call('/direct/status?ids=' + ids.join(','), owner)).json();
async function upload() {
  const grant = await (await call('/direct', 7, input)).json();
  expect(grant).toEqual({ enabled: true, endpoint: host + '/upload', grant: expect.any(String) });
  const result = await worker.fetch(new Request(grant.endpoint, {
    method: 'PUT', headers: { 'X-Upload-Ticket': grant.grant, 'Content-Length': String(input.size) }, body: bytes,
  }), edge);
  expect(result.status).toBe(200);
  return (await result.json()).receipt;
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.resolve('test-r2-direct-'));
  vi.stubEnv('MEDIA_STORAGE_DIR', root);
  vi.stubEnv('R2_WORKER_URL', host);
  vi.stubEnv('R2_WORKER_SECRET', secret);
  vi.stubEnv('MEDIA_USER_QUOTA_MB', String(bytes.length / 1024 ** 2));
  sqlite.exec("INSERT INTO users(id,role,is_active) VALUES(7,'user',1),(8,'user',1)");
  privateMediaStore();
  saveR2Config({ enabled: true, bucket: 'testbucket', accountId: 'account12345678', accessKeyId: 'access12345',
    secretAccessKey: 'secret-testing-12345', publicBaseUrl: 'https://cdn.example.org' });
  const app = express();
  app.use('/api/media', express.json(), router);
  server = await new Promise<Server>(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});
beforeEach(() => {
  objects.clear();
  sqlite.exec('DELETE FROM private_media; DELETE FROM r2_edge_objects; DELETE FROM r2_private_files;');
  saveR2Config({ enabled: true });
});
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

it('authenticates the uncached status endpoint and bounds the optional ID list', async () => {
  expect((await fetch(base + '/api/media/direct/status')).status).toBe(401);
  const res = await call('/direct/status');
  expect(res.headers.get('cache-control')).toContain('no-store');
  expect(await res.json()).toEqual({ enabled: true, directIds: [], ownedIds: [] });
  expect((await call('/direct/status?ids=broken')).status).toBe(400);
  expect((await call('/direct/status?ids=' + Array(101).fill(randomUUID()).join(','))).status).toBe(400);
});

it('allows only the owner to read the unchanged original video, without preparing a playback copy', async () => {
  const original = Buffer.from('0000002066747970', 'hex');
  const media = privateMediaStore().put(7, original, 'video/mp4', 'old.mp4');
  const source = privateMediaStore().filePath(media);
  const route = '/' + media.id + '/original';
  const playback = path.join(root, 'playback.mp4');
  const converted = Buffer.from('converted-video');
  fs.writeFileSync(playback, converted);
  const before = fs.readdirSync(root);
  const prepare = vi.spyOn(compatibility, 'prepareVideoForDelivery').mockResolvedValue(playback);
  try {
    expect((await fetch(base + '/api/media' + route)).status).toBe(401);
    expect((await call(route, 8)).status).toBe(404);
    const raw = await call(route);
    expect(raw.status).toBe(200);
    expect(raw.headers.get('cache-control')).toContain('no-store');
    expect(raw.headers.get('content-type')).toBe(media.mime);
    expect(Buffer.from(await raw.arrayBuffer())).toEqual(original);
    expect(prepare).not.toHaveBeenCalled();
    expect(Buffer.from(await (await call('/' + media.id)).arrayBuffer())).toEqual(converted);
    expect(prepare).toHaveBeenCalledWith(source);
    expect(fs.readFileSync(source)).toEqual(original);
    expect(fs.readdirSync(root)).toEqual(before);
    expect(objects.size).toBe(0);
    expect(edgeRecord('media/' + media.id + '.bin')).toBeUndefined();
  } finally { prepare.mockRestore(); }
});

it('uses only the verified R2 original on the authenticated video endpoint', async () => {
  const id = randomUUID(), key = 'media/' + id + '.bin', original = 'private/media/' + id + '.webm';
  sqlite.prepare("INSERT INTO private_media(id,user_id,mime,bytes,filename,digest) VALUES(?,7,'video/webm',8,'old.webm',?)")
    .run(id, digest);
  const insert = sqlite.prepare("INSERT INTO r2_edge_objects(path,object_key,bucket,prefix,mime,private,size,digest) VALUES(?,?,'','',?,1,8,?)");
  insert.run(key, original, 'video/webm', digest);
  insert.run(key + '.play.mp4', 'playback.mp4', 'video/mp4', digest);
  const target = async (route: string) => {
    const res = await call(route);
    expect(res.status).toBe(302);
    const ticket = new URL(res.headers.get('location')!).searchParams.get('ticket')!;
    return JSON.parse(Buffer.from(ticket.split('.')[0], 'base64url').toString()).key;
  };
  expect((await call('/' + id + '/original', 8)).status).toBe(404);
  expect(await target('/' + id + '/original')).toBe(original);
  expect(await target('/' + id)).toBe('playback.mp4');
  sqlite.prepare("UPDATE r2_edge_objects SET digest='mismatch' WHERE path=?").run(key);
  expect((await call('/' + id + '/original')).status).toBe(502);
});

it('gives an explicit reupload a verified Worker URL while retaining the historical local URL and one quota entry', async () => {
  saveR2Config({ enabled: false });
  expect(await (await call('/direct', 7, input)).json()).toEqual({ enabled: false });
  const original = await (await call('/', 7, { dataUrl: 'data:image/jpeg;base64,' + bytes.toString('base64') })).json();
  const before = sqlite.prepare('SELECT * FROM private_media').all();
  const files = fs.readdirSync(root);
  saveR2Config({ enabled: true });
  expect(await status([original.id])).toEqual({ enabled: true, directIds: [], ownedIds: [original.id] });
  expect(objects.size).toBe(0);
  const receipt = await upload();
  expect((await call('/direct/complete', 8, { receipt })).status).toBe(400);
  expect((await call('/direct/complete', 7, { receipt: receipt + 'x' })).status).toBe(400);
  const media = await (await call('/direct/complete', 7, { receipt })).json();
  expect(media.id).not.toBe(original.id);
  expect(media.url).toBe('/api/media/' + media.id);
  expect(await (await call('/direct/complete', 7, { receipt })).json()).toEqual(media);
  expect(await (await call('/direct', 7, input)).json()).toEqual({ enabled: true, media });
  expect(await status([original.id, media.id, randomUUID(), media.id])).toEqual({
    enabled: true, directIds: [media.id], ownedIds: [original.id, media.id],
  });
  expect(await status([original.id, media.id], 8)).toEqual({ enabled: true, directIds: [], ownedIds: [] });
  expect(existingDirectInput(7, digest)).toBe(media.url);
  expect(existingDirectInput(8, digest)).toBeUndefined();
  expect(upstreamMediaReadUrl(original.id, 7)).toBeUndefined();
  expect(() => upstreamMediaReadUrl(media.id, 8)).toThrow(/无权/);
  expect(edgeRecord('media/' + original.id + '.bin')).toBeUndefined();
  expect(await (await call('/' + media.id + '/link', 7, {})).json()).toMatchObject({ url: expect.stringContaining(media.url) });
  expect((await call('/' + media.id + '/link', 8, {})).status).toBe(404);
  for (const enabled of [true, false]) {
    saveR2Config({ enabled });
    expect(await status([original.id, media.id])).toEqual({
      enabled, directIds: enabled ? [media.id] : [], ownedIds: enabled ? [original.id, media.id] : [],
    });
    expect(Buffer.from(await (await call('/' + original.id)).arrayBuffer())).toEqual(bytes);
    const redirected = await call('/' + media.id);
    expect(redirected.status).toBe(302);
    for (const url of [redirected.headers.get('location')!, upstreamMediaReadUrl(media.id, 7, 'image')!]) {
      expect(url.startsWith(host + '/read?ticket=')).toBe(true);
      const read = await worker.fetch(new Request(url), edge);
      expect(Buffer.from(await read.arrayBuffer())).toEqual(bytes);
    }
  }
  expect(sqlite.prepare('SELECT * FROM private_media').all()).toEqual(before);
  expect(objects.size).toBe(1);
  expect(fs.readdirSync(root)).toEqual(files);
});

it('does not reuse or migrate a legacy encrypted backup', async () => {
  const id = randomUUID(), key = 'media/' + id + '.bin';
  sqlite.prepare("INSERT INTO private_media(id,user_id,mime,bytes,filename,digest) VALUES(?,7,?,?,'old.jpg',?)")
    .run(id, input.mime, input.size, digest);
  sqlite.prepare("INSERT INTO r2_private_files(local_key,object_key,secret,digest,verified) VALUES(?,'legacy',?,?,1)")
    .run(key, Buffer.alloc(32), digest);
  const before = sqlite.prepare('SELECT * FROM r2_private_files').all();
  expect(await status([id])).toEqual({ enabled: true, directIds: [], ownedIds: [id] });
  expect(await status([id], 8)).toEqual({ enabled: true, directIds: [], ownedIds: [] });
  const receipt = await upload();
  const media = await (await call('/direct/complete', 7, { receipt })).json();
  expect(verifiedDirectMedia(media.id, 7)).toEqual({ id: media.id, mime: input.mime, bytes: bytes.length, digest });
  expect(edgeRecord(key)).toBeUndefined();
  expect(sqlite.prepare('SELECT * FROM r2_private_files').all()).toEqual(before);
});

it('refuses to index a receipt against a historical ID even if the owner and digest match', async () => {
  const receipt = await upload();
  const { id } = JSON.parse(Buffer.from(receipt.split('.')[0], 'base64url').toString());
  sqlite.prepare("INSERT INTO private_media(id,user_id,mime,bytes,filename,digest) VALUES(?,7,?,?,'old.jpg',?)")
    .run(id, input.mime, input.size, digest);
  expect((await call('/direct/complete', 7, { receipt })).status).toBe(400);
  expect(edgeRecord('media/' + id + '.bin')).toBeUndefined();
  expect(privateMediaStore().get(id)?.filename).toBe('old.jpg');
});

it.each(['private=0', 'size=size+1', "mime='video/mp4'", "digest='mismatch'"])(
  'rejects reuse of an inconsistent edge record (%s)', async update => {
    const receipt = await upload();
    const media = await (await call('/direct/complete', 7, { receipt })).json();
    expect(await status([media.id])).toEqual({ enabled: true, directIds: [media.id], ownedIds: [media.id] });
    sqlite.exec('UPDATE r2_edge_objects SET ' + update);
    expect(await status([media.id])).toEqual({ enabled: true, directIds: [], ownedIds: [] });
    expect(existingDirectInput(7, digest)).toBeUndefined();
    expect(await (await call('/direct', 7, input)).json()).toHaveProperty('grant');
    expect(() => upstreamMediaReadUrl(media.id, 7)).toThrow(/不匹配/);
  },
);
