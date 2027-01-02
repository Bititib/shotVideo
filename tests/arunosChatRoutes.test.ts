import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

vi.mock('../server/db/index.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  const { drizzle } = await import('drizzle-orm/better-sqlite3');
  const { getTableConfig } = await import('drizzle-orm/sqlite-core');
  const schema = await import('../server/db/schema.js');
  const sqlite = new Database(':memory:');
  for (const table of Object.values(schema)) {
    try {
      const config = getTableConfig(table as any);
      sqlite.exec(`CREATE TABLE IF NOT EXISTS "${config.name}" (${config.columns.map(c => `"${c.name}" ${c.getSQLType()}${c.primary ? ' PRIMARY KEY' : ''}`).join(',')})`);
    } catch { /* relation exports are not tables */ }
  }
  return { sqlite, db: drizzle(sqlite, { schema }) };
});

vi.mock('../server/routes/video.js', () => ({
  enqueueHmStudioVideoContent: vi.fn(),
  resumePollForTask: vi.fn(),
  holdHayaSubmission: vi.fn(),
  releaseHayaSubmission: vi.fn(),
}));
vi.mock('../server/services/aiService.js', () => ({
  AIService: { generateTts: vi.fn(), generateImage: vi.fn(), getTtsVoiceCatalog: vi.fn(), clonedVoices: vi.fn() },
}));
vi.mock('../server/middleware/quota.js', () => ({ quotaMiddleware: vi.fn(), logUsage: vi.fn() }));
vi.mock('../server/services/comicDramaQueueService.js', () => ({ ComicDramaQueueService: {} }));
vi.mock('../server/services/comicDramaAnalysisQueueService.js', () => ({ ComicDramaAnalysisQueueService: {} }));

import { sqlite } from '../server/db/index.js';
import apiRouter from '../server/routes/v1.js';
import websiteChatRouter from '../server/routes/websiteChat.js';
import { saveArunosModelConfig } from '../server/services/arunosModelConfigService.js';
import { ARUNOS_GPT63_ASTRA_MODEL_ID } from '../shared/arunos.js';

function createMockResponse() {
  const res: any = { code: 200, headers: {}, chunks: [], headersSent: false, destroyed: false, writableEnded: false };
  res.status = (code: number) => { res.code = code; return res; };
  res.json = (body: any) => { res.body = body; res.writableEnded = true; return res; };
  res.setHeader = (name: string, value: any) => { res.headers[name] = value; };
  res.write = (chunk: string) => { res.headersSent = true; res.chunks.push(chunk); };
  res.flushHeaders = () => { res.headersSent = true; };
  res.end = () => { res.ended = true; res.writableEnded = true; };
  return res;
}

async function invokeApiChat(body: any) {
  const layer = apiRouter.stack.find((item: any) => item.route?.path === '/chat/completions' && item.route.methods.post);
  const req: any = {
    body,
    protocol: 'http',
    get: () => 'localhost',
    headers: { authorization: 'Bearer test-token-key' },
    socket: { remoteAddress: '127.0.0.1' },
  };
  const res = createMockResponse();
  await layer.route.stack.at(-1).handle(req, res, (err: any) => { if (err) throw err; });
  return res;
}

async function invokeApiResponses(body: any) {
  const layer = apiRouter.stack.find((item: any) => item.route?.path === '/responses' && item.route.methods.post);
  const req: any = {
    body,
    protocol: 'http',
    get: () => 'localhost',
    headers: { authorization: 'Bearer test-token-key' },
    socket: { remoteAddress: '127.0.0.1' },
  };
  const res = createMockResponse();
  await layer.route.stack.at(-1).handle(req, res, (err: any) => { if (err) throw err; });
  return res;
}

async function invokeWebsiteModels() {
  const layer = websiteChatRouter.stack.find((item: any) => item.route?.path === '/models' && item.route.methods.get);
  const req: any = { userId: 1, headers: {}, socket: {} };
  const res = createMockResponse();
  await layer.route.stack.at(-1).handle(req, res, (err: any) => { if (err) throw err; });
  return res;
}

async function invokeWebsiteTurn(conversationId: string, body: any, files: Express.Multer.File[] = []) {
  const layer = websiteChatRouter.stack.find((item: any) => item.route?.path === '/conversations/:id/turns' && item.route.methods.post);
  const req: any = {
    userId: 1,
    params: { id: conversationId },
    body,
    files,
    is: () => (files.length ? 'multipart/form-data' : false),
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  };
  const res = createMockResponse();
  await layer.route.stack.at(-1).handle(req, res, (err: any) => { if (err) throw err; });
  return res;
}

const tokenBalance = () => (sqlite.prepare('SELECT balance FROM api_tokens WHERE id=1').get() as any).balance;
const userBalance = () => (sqlite.prepare('SELECT balance FROM users WHERE id=1').get() as any).balance;
const reservations = () => {
  const exists = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='billing_reservations'").get();
  return exists ? sqlite.prepare('SELECT * FROM billing_reservations').all() as any[] : [];
};
const logs = () => sqlite.prepare('SELECT * FROM api_logs').all() as any[];

beforeEach(() => {
  sqlite.exec(`
    DELETE FROM api_tokens;
    DELETE FROM users;
    DELETE FROM models;
    DELETE FROM channels;
    DELETE FROM model_pricing;
    DELETE FROM api_logs;
    DELETE FROM settings;
    DROP TABLE IF EXISTS billing_reservations;
    DELETE FROM website_chat_turns;
    DELETE FROM website_chat_conversations;

    INSERT INTO users(id, email, password_hash, role, balance)
      VALUES(1, 'u@test.local', 'hash', 'user', 100);
    INSERT INTO api_tokens(id, user_id, name, token_key, allowed_models, balance, used_amount, status)
      VALUES(1, 1, 'test', 'test-token-key', '[]', 100, 0, 1);
    INSERT INTO models(id, provider, model_id, display_name, capabilities, is_active)
      VALUES
        (1, 'arunos', 'gpt-6.3-astra', 'GPT-6.3 Astra', '["text"]', 1),
        (2, 'openai', 'legacy-openai-chat', 'Legacy OpenAI', '["text"]', 1);
    INSERT INTO channels(id, name, type, base_url, api_key, model_mapping, supported_models, priority, weight, concurrency_limit, max_retries, timeout, face_split_enabled, status)
      VALUES
        (1, 'Arunos 官方', 'arunos', 'https://a.arunos.com/v1', 'Bearer sk-cb-secret-key', '{"gpt-6.3-astra":"gpt-6.3-astra"}', '["gpt-6.3-astra"]', 0, 1, 10, 0, 30000, 0, 1),
        (2, 'Generic OpenAI', 'openai', 'https://generic.example.test', 'sk-generic-key', '{"legacy-openai-chat":"legacy-openai-chat"}', '["legacy-openai-chat"]', 0, 1, 10, 0, 30000, 0, 1);
    INSERT INTO model_pricing(id, model_pattern, billing_type, input_price, output_price, extra_params)
      VALUES
        (1, 'gpt-6.3-astra', 'per_token', 2.0, 10.0, '{"category":"text"}'),
        (2, 'legacy-openai-chat', 'per_token', 2.0, 10.0, '{"category":"text"}');
  `);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Arunos gpt-6.3-astra real /v1/chat/completions and website chat routes', () => {
  it('routes non-streaming gpt-6.3-astra with single /v1, reasoning_effort, 128000 output limit, tools, image_url, and settles exact token cost once', async () => {
    const messages = [
      { role: 'system', content: 'Be concise' },
      { role: 'user', content: [{ type: 'text', text: 'Describe' }, { type: 'image_url', image_url: { url: 'https://assets.test/pic.png' } }] },
    ];
    const tools = [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }];
    const fetchMock = vi.fn(async (url: any, init?: any) => {
      expect(url).toBe('https://a.arunos.com/v1/chat/completions');
      expect(init?.redirect).toBe('error');
      expect(init?.headers?.Authorization).toBe('Bearer sk-cb-secret-key');
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: ARUNOS_GPT63_ASTRA_MODEL_ID,
        messages,
        reasoning_effort: 'xhigh',
        max_completion_tokens: 128000,
        tools,
        tool_choice: 'auto',
      });
      return Response.json({
        id: 'chatcmpl_arunos_1',
        choices: [{ message: { role: 'assistant', content: '你好' }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 10_000,
          completion_tokens: 50_000,
          total_tokens: 60_000,
          prompt_tokens_details: { cached_tokens: 2_000 },
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await invokeApiChat({
      model: ARUNOS_GPT63_ASTRA_MODEL_ID,
      messages,
      reasoning_effort: 'xhigh',
      max_completion_tokens: 128000,
      tools,
      tool_choice: 'auto',
    });

    expect(res.code).toBe(200);
    expect(res.body.choices[0].message.content).toBe('你好');
    expect(fetchMock).toHaveBeenCalledOnce();
    // Cost = 10,000 / 1e6 * 2.0 + 50,000 / 1e6 * 10.0 = 0.02 + 0.5 = 0.52
    expect(reservations()).toHaveLength(1);
    expect(reservations()[0]).toMatchObject({ state: 'settled', actual: 0.52 });
    expect(tokenBalance()).toBeCloseTo(99.48, 6);
  });

  it('rejects invalid gpt-6.3-astra parameters locally before deduction or upstream fetch, without altering other channels', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    for (const badBody of [
      { model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'none' },
      { model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], max_tokens: 128001 },
      { model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], max_tokens: 100, max_completion_tokens: 100 },
      { model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], temperature: 3 },
      { model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], response_format: { type: 'invalid' } },
      // Other channel retains original 65536 cap
      { model: 'legacy-openai-chat', messages: [{ role: 'user', content: 'hi' }], max_tokens: 100000 },
    ]) {
      const res = await invokeApiChat(badBody);
      expect(res.code).toBe(400);
    }

    expect(fetchMock).not.toHaveBeenCalled();
    expect(tokenBalance()).toBe(100);
    expect(reservations()).toHaveLength(0);
  });

  it.each([400, 401, 402, 403, 404, 429])('refunds explicit Arunos HTTP %s rejection once with sanitized diagnostic', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(
      { error: { message: `拒绝原因 sk-cb-secret-key (${status})`, type: 'invalid_request_error', code: null } },
      { status, headers: { 'x-request-id': `req_${status}` } },
    )));

    const res = await invokeApiChat({
      model: ARUNOS_GPT63_ASTRA_MODEL_ID,
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(res.code).toBe(status);
    expect(res.body.error.message).toContain(`拒绝原因`);
    expect(res.body.error.message).not.toContain('sk-cb-secret-key');
    expect(tokenBalance()).toBe(100);
    expect(reservations()).toHaveLength(1);
    expect(reservations()[0].state).toBe('refunded');
    expect(logs()[0].error_message).toContain(`HTTP ${status}`);
    expect(logs()[0].error_message).not.toContain('sk-cb-secret-key');
  });

  it('refunds documented structured Arunos 502 error but holds HTML gateway 502, unlisted 500, and transport disconnects in review without retry', async () => {
    // Documented Arunos JSON 502 -> refunded once
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(
      { error: { message: '上游连接中断', type: 'upstream_error', code: null } },
      { status: 502 },
    )));
    const structured502 = await invokeApiChat({
      model: ARUNOS_GPT63_ASTRA_MODEL_ID,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(structured502.code).toBe(502);
    expect(reservations()[0].state).toBe('refunded');
    expect(tokenBalance()).toBe(100);

    // HTML gateway 502 -> review, no refund
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } })));
    await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }] });
    expect(reservations().at(-1).state).toBe('review');

    // Unlisted 500 -> review, no refund
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { message: 'internal', type: 'server_error' } }, { status: 500 })));
    await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }] });
    expect(reservations().at(-1).state).toBe('review');

    // Network disconnect -> review, never retried, no secret leak
    const disconnectFetch = vi.fn(async () => { throw new Error('socket hang up sk-cb-secret-key'); });
    vi.stubGlobal('fetch', disconnectFetch);
    const disconnected = await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }] });
    expect(disconnected.code).toBe(502);
    expect(disconnected.body.error.message).not.toContain('sk-cb-secret-key');
    expect(disconnectFetch).toHaveBeenCalledOnce();
    expect(reservations().at(-1).state).toBe('review');
  });

  it('settles complete SSE stream with usage + [DONE] and holds incomplete/error/200-JSON streams in review', async () => {
    const completeSse = [
      'data: ' + JSON.stringify({ choices: [{ delta: { content: '你好世界' } }] }),
      'data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 500, completion_tokens: 2_000 } }),
      'data: [DONE]',
      '',
    ].join('\n\n');
    const streamFetch = vi.fn(async (_url: any, init?: any) => {
      expect(JSON.parse(String(init?.body)).stream_options).toEqual({ include_usage: true });
      return new Response(completeSse, { headers: { 'content-type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', streamFetch);
    const ok = await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], stream: true });
    expect(ok.chunks.join('')).toContain('你好世界');
    // Cost = 500/1e6 * 2.0 + 2,000/1e6 * 10.0 = 0.001 + 0.02 = 0.021
    expect(reservations().at(-1)).toMatchObject({ state: 'settled', actual: 0.021 });

    // Missing [DONE] -> review
    const incompleteSse = [
      'data: ' + JSON.stringify({ choices: [{ delta: { content: '截断' } }] }),
      'data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 10 } }),
      '',
    ].join('\n\n');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(incompleteSse, { headers: { 'content-type': 'text/event-stream' } })));
    const truncated = await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], stream: true });
    expect(truncated.chunks.join('')).toContain('原请求待核对');
    expect(truncated.chunks.join('')).not.toContain('Arunos');
    expect(reservations().at(-1).state).toBe('review');

    // SSE error event carrying usage + [DONE] -> review and secret redacted
    const errorSse = 'data: ' + JSON.stringify({ error: { message: 'quota sk-cb-secret-key' }, usage: { prompt_tokens: 1, completion_tokens: 1 } }) + '\n\ndata: [DONE]\n\n';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(errorSse, { headers: { 'content-type': 'text/event-stream' } })));
    const sseErr = await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], stream: true });
    expect(sseErr.chunks.join('')).not.toContain('sk-cb-secret-key');
    expect(sseErr.chunks.join('')).not.toContain('Arunos');
    expect(reservations().at(-1).state).toBe('review');

    // HTTP 200 JSON error returned to a streaming request -> review
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { message: 'upstream json error' } }, { status: 200 })));
    const jsonOnStream = await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], stream: true });
    expect(jsonOnStream.code).toBe(502);
    expect(reservations().at(-1).state).toBe('review');

    // HTTP 200 non-streaming missing choices / missing usage -> review
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ choices: [{ message: { content: 'no usage' } }] }, { status: 200 })));
    await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }] });
    expect(reservations().at(-1).state).toBe('review');

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { message: '200 business error' } }, { status: 200 })));
    const businessErr200 = await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }] });
    expect(businessErr200.code).toBe(502);
    expect(reservations().at(-1).state).toBe('review');
  });

  it('exposes gpt-6.3-astra with imageInput and reasoningEfforts in website chat, forwards reasoningEffort, and validates invalid values before charging', async () => {
    saveArunosModelConfig(1, ARUNOS_GPT63_ASTRA_MODEL_ID, {
      maxOutputTokens: 128000,
      imageInput: true,
      reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultReasoningEffort: 'low',
    });
    const modelsRes = await invokeWebsiteModels();
    expect(modelsRes.code).toBe(200);
    expect(modelsRes.body).toEqual(expect.arrayContaining([
      {
        id: ARUNOS_GPT63_ASTRA_MODEL_ID,
        name: ARUNOS_GPT63_ASTRA_MODEL_ID,
        imageInput: true,
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultReasoningEffort: 'low',
      },
    ]));

    // Rejects unsupported reasoningEffort on Arunos and on non-Arunos before charging
    const rejectedFetch = vi.fn();
    vi.stubGlobal('fetch', rejectedFetch);
    const badAstra = await invokeWebsiteTurn(randomUUID(), {
      requestId: randomUUID(), model: ARUNOS_GPT63_ASTRA_MODEL_ID, question: 'hi', create: true, reasoningEffort: 'none',
    });
    expect(badAstra.code).toBe(400);
    const badLegacy = await invokeWebsiteTurn(randomUUID(), {
      requestId: randomUUID(), model: 'legacy-openai-chat', question: 'hi', create: true, reasoningEffort: 'low',
    });
    expect(badLegacy.code).toBe(400);
    expect(rejectedFetch).not.toHaveBeenCalled();
    expect(reservations()).toHaveLength(0);

    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#336699' } }).png().toBuffer();
    const fetchMock = vi.fn(async (url: any, init?: any) => {
      expect(url).toBe('https://a.arunos.com/v1/chat/completions');
      const payload = JSON.parse(String(init?.body));
      expect(payload.model).toBe(ARUNOS_GPT63_ASTRA_MODEL_ID);
      expect(payload.reasoning_effort).toBe('xhigh');
      expect(payload.messages[0].content[1]).toEqual({
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,' + png.toString('base64') },
      });
      const sse = [
        'data: ' + JSON.stringify({ choices: [{ delta: { content: '这是一张蓝色纯色图。' } }] }),
        'data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 10_000, completion_tokens: 1_000 } }),
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const convId = randomUUID();
    const reqId = randomUUID();
    const turnRes = await invokeWebsiteTurn(
      convId,
      { requestId: reqId, model: ARUNOS_GPT63_ASTRA_MODEL_ID, question: '图里是什么？', create: 'true', reasoningEffort: 'xhigh' },
      [{ originalname: 'blue.png', buffer: png, mimetype: 'image/png', size: png.length } as Express.Multer.File],
    );
    const joined = turnRes.chunks.join('');
    expect(joined).toContain('这是一张蓝色纯色图');
    expect(joined).toContain('"status":"complete"');
    // Cost = 10,000/1e6 * 2.0 + 1,000/1e6 * 10.0 = 0.02 + 0.01 = 0.03
    expect(reservations()).toHaveLength(1);
    expect(reservations()[0]).toMatchObject({ state: 'settled', actual: 0.03 });
    expect(userBalance()).toBeCloseTo(99.97, 6);
  });

  it('handles POST /v1/responses non-streaming and SSE streaming with usage settlement, explicit rejection refund, and review on uncertain outcomes', async () => {
    // 1. Non-streaming /v1/responses settles input_tokens + output_tokens once
    const nonStreamFetch = vi.fn(async (url: any, init?: any) => {
      expect(url).toBe('https://a.arunos.com/v1/responses');
      expect(init?.redirect).toBe('error');
      expect(init?.headers?.Authorization).toBe('Bearer sk-cb-secret-key');
      const sent = JSON.parse(String(init?.body));
      expect(sent).toEqual({
        model: ARUNOS_GPT63_ASTRA_MODEL_ID,
        input: '你好',
        reasoning: { effort: 'low' },
        max_output_tokens: 128000,
        store: false,
      });
      return Response.json({
        id: 'resp_arunos_1',
        object: 'response',
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '你好！' }] }],
        usage: { input_tokens: 10_000, output_tokens: 20_000, total_tokens: 30_000 },
      });
    });
    vi.stubGlobal('fetch', nonStreamFetch);
    const okNonStream = await invokeApiResponses({
      model: ARUNOS_GPT63_ASTRA_MODEL_ID,
      input: '你好',
      reasoning: { effort: 'low' },
      max_output_tokens: 128000,
      store: false,
    });
    expect(okNonStream.code).toBe(200);
    expect(okNonStream.body.id).toBe('resp_arunos_1');
    // Cost = 10,000/1e6 * 2.0 + 20,000/1e6 * 10.0 = 0.02 + 0.2 = 0.22
    expect(reservations().at(-1)).toMatchObject({ state: 'settled', actual: 0.22 });
    expect(tokenBalance()).toBeCloseTo(99.78, 6);

    // 2. Streaming /v1/responses settles on response.completed usage
    const respSse = [
      'event: response.output_text.delta\ndata: ' + JSON.stringify({ type: 'response.output_text.delta', delta: '流式回答' }),
      'event: response.completed\ndata: ' + JSON.stringify({
        type: 'response.completed',
        response: { id: 'resp_2', status: 'completed', usage: { input_tokens: 500, output_tokens: 1_000, total_tokens: 1_500 } },
      }),
      '',
    ].join('\n\n');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(respSse, { headers: { 'content-type': 'text/event-stream' } })));
    const okStream = await invokeApiResponses({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, input: 'hi', stream: true });
    expect(okStream.chunks.join('')).toContain('流式回答');
    expect(reservations().at(-1)).toMatchObject({ state: 'settled', actual: 0.011 });

    // 3. Incomplete Responses stream (no response.completed) -> review
    const cutSse = 'event: response.output_text.delta\ndata: ' + JSON.stringify({ type: 'response.output_text.delta', delta: '断了' }) + '\n\n';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(cutSse, { headers: { 'content-type': 'text/event-stream' } })));
    const cutRes = await invokeApiResponses({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, input: 'hi', stream: true });
    expect(cutRes.chunks.join('')).toContain('原请求待核对');
    expect(reservations().at(-1).state).toBe('review');

    // 4. Local validation before charging (invalid reasoning.effort, non-Arunos channel)
    const beforeCount = reservations().length;
    const beforeBal = tokenBalance();
    const zeroFetch = vi.fn();
    vi.stubGlobal('fetch', zeroFetch);
    expect((await invokeApiResponses({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, input: 'hi', reasoning: { effort: 'none' } })).code).toBe(400);
    expect((await invokeApiResponses({ model: 'legacy-openai-chat', input: 'hi' })).code).toBe(400);
    expect(zeroFetch).not.toHaveBeenCalled();
    expect(reservations()).toHaveLength(beforeCount);
    expect(tokenBalance()).toBeCloseTo(beforeBal, 6);

    // 5. Explicit Arunos 402 & structured 502 -> refunded once; HTML 502 & disconnect -> review without retry
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(
      { error: { message: '余额不足 sk-cb-secret-key', type: 'insufficient_balance', code: null } },
      { status: 402 },
    )));
    const rej402 = await invokeApiResponses({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, input: 'hi' });
    expect(rej402.code).toBe(402);
    expect(rej402.body.error.message).not.toContain('sk-cb-secret-key');
    expect(reservations().at(-1).state).toBe('refunded');
    expect(tokenBalance()).toBeCloseTo(beforeBal, 6);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>502</html>', { status: 502, headers: { 'content-type': 'text/html' } })));
    await invokeApiResponses({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, input: 'hi' });
    expect(reservations().at(-1).state).toBe('review');

    const failFetch = vi.fn(async () => { throw new Error('ECONNRESET sk-cb-secret-key'); });
    vi.stubGlobal('fetch', failFetch);
    const errRes = await invokeApiResponses({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, input: 'hi' });
    expect(errRes.code).toBe(502);
    expect(errRes.body.error.message).not.toContain('sk-cb-secret-key');
    expect(failFetch).toHaveBeenCalledOnce();
    expect(reservations().at(-1).state).toBe('review');

    // 6. Honors custom admin-configured maxOutputTokens & reasoningEfforts on both /v1/responses and /v1/chat/completions
    saveArunosModelConfig(1, ARUNOS_GPT63_ASTRA_MODEL_ID, {
      maxOutputTokens: 2048,
      imageInput: false,
      reasoningEfforts: ['low', 'medium'],
      defaultReasoningEffort: 'low',
    });
    const noFetch = vi.fn();
    vi.stubGlobal('fetch', noFetch);
    expect((await invokeApiResponses({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, input: 'hi', max_output_tokens: 4096 })).code).toBe(400);
    expect((await invokeApiResponses({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, input: 'hi', reasoning: { effort: 'max' } })).code).toBe(400);
    expect((await invokeApiChat({ model: ARUNOS_GPT63_ASTRA_MODEL_ID, messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'max' })).code).toBe(400);
    expect(noFetch).not.toHaveBeenCalled();
  });

  it('bills different per-token rates by reasoning_effort across /v1/chat/completions, /v1/responses, and website chat', async () => {
    sqlite.prepare(`UPDATE model_pricing SET input_price = 2.4, output_price = 12.0, extra_params = ? WHERE model_pattern = ?`).run(
      JSON.stringify({
        category: 'text',
        reasoningPrices: {
          low: { inputPrice: 1.8, outputPrice: 9.0 },
          max: { inputPrice: 3.6, outputPrice: 18.0 },
        },
      }),
      ARUNOS_GPT63_ASTRA_MODEL_ID,
    );

    // 1. /v1/chat/completions with reasoning_effort = low -> 10k * 1.8/1e6 + 1k * 9.0/1e6 = 0.018 + 0.009 = 0.027
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      choices: [{ message: { role: 'assistant', content: 'low reply' } }],
      usage: { prompt_tokens: 10_000, completion_tokens: 1_000 },
    })));
    await invokeApiChat({
      model: ARUNOS_GPT63_ASTRA_MODEL_ID,
      messages: [{ role: 'user', content: 'hi' }],
      reasoning_effort: 'low',
    });
    expect(reservations().at(-1)).toMatchObject({ state: 'settled', actual: 0.027 });

    // 2. /v1/responses with reasoning.effort = max -> 10k * 3.6/1e6 + 1k * 18.0/1e6 = 0.036 + 0.018 = 0.054
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      id: 'resp_max',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'max reply' }] }],
      usage: { input_tokens: 10_000, output_tokens: 1_000 },
    })));
    await invokeApiResponses({
      model: ARUNOS_GPT63_ASTRA_MODEL_ID,
      input: 'deep think',
      reasoning: { effort: 'max' },
    });
    expect(reservations().at(-1)).toMatchObject({ state: 'settled', actual: 0.054 });

    // 3. Website chat with reasoningEffort = max -> 10k * 3.6/1e6 + 1k * 18.0/1e6 = 0.054
    const sse = [
      'data: ' + JSON.stringify({ choices: [{ delta: { content: '深度回答' } }] }),
      'data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 10_000, completion_tokens: 1_000 } }),
      'data: [DONE]',
      '',
    ].join('\n\n');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(sse, { headers: { 'content-type': 'text/event-stream' } })));
    await invokeWebsiteTurn(randomUUID(), {
      requestId: randomUUID(),
      model: ARUNOS_GPT63_ASTRA_MODEL_ID,
      question: '深度分析',
      create: true,
      reasoningEffort: 'max',
    });
    expect(reservations().at(-1)).toMatchObject({ state: 'settled', actual: 0.054 });
  });
});
