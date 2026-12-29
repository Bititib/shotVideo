import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
import { db, sqlite } from '../server/db/index.js';
import { contents, models, modelPricing, tiers, users } from '../server/db/schema.js';
import { env } from '../server/config/env.js';
import { ChannelService } from '../server/services/channelService.js';
import { validateXdealWebReferences } from '../server/services/xdealAdapter.js';
import { XDEAL_BASE_URL, XDEAL_GOOGLE_VIDEO_MODELS } from '../shared/xdeal.js';
import videoRouter from '../server/routes/video.js';

const originalFetch = globalThis.fetch;
const token = jwt.sign({ userId: 1, role: 'user' }, env.JWT_SECRET);
const payloads: Record<string, any>[] = [];
const images = ['https://assets.example/b.png', 'https://assets.example/a.png'];
const videos = ['https://assets.example/a.mp4', 'https://assets.example/b.mp4'];
const audios = ['https://assets.example/b.wav', 'https://assets.example/a.wav'];
let server: Server, origin: string;

async function post(endpoint: string, model: string, body: object) {
  return originalFetch(origin + '/api/video/' + endpoint, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, prompt: '@Image1', resolution: '720p', aspect_ratio: '16:9', video_length: 6, ...body }),
  });
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/video', videoRouter);
  server = await new Promise<Server>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});
beforeEach(async () => {
  for (const { name } of sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) {
    sqlite.exec('DELETE FROM "' + name + '"');
  }
  db.insert(tiers).values({ id: 1, name: 'test', displayName: 'test', dailyQuota: -1, allowedFeatures: '["video"]' }).run();
  db.insert(users).values({ id: 1, username: 'test', email: 'xdeal@example.test', passwordHash: 'unused', balance: 100 }).run();
  const catalog = [...XDEAL_GOOGLE_VIDEO_MODELS, 'seedance2.5', 'doubao-seedance-2-0'];
  payloads.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === XDEAL_BASE_URL + '/v1/models') return Response.json({ data: catalog });
    if (url === XDEAL_BASE_URL + '/v1/videos' && init?.method === 'POST') {
      payloads.push(JSON.parse(String(init.body)));
      // Capture the exact generated payload and exercise explicit refusal settlement.
      return Response.json({ error: { code: 'invalid_file', message: '模拟拒绝' } }, { status: 400 });
    }
    throw new Error('Unexpected test request');
  }));
  const id = ChannelService.createChannel({ name: 'test', type: 'xdeal', baseUrl: XDEAL_BASE_URL, apiKey: 'test-key' });
  await ChannelService.syncModels(id);
  db.update(models).set({ isActive: 1 }).run();
  for (const modelPattern of catalog) db.insert(modelPricing).values({ modelPattern, billingType: 'per_call', inputPrice: 2 }).run();
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  sqlite.close();
});

it.each([
  ['seedance2.5', { last_frame: images[0] }, '必须同时提供首帧'],
  ['doubao-seedance-2-0', { last_frame: images[0] }, '必须同时提供首帧'],
  ['veo3.1', { first_frame: images[0], reference_images: [images[1]] }, '不能与普通参考图'],
  ['omni-flash', { first_frame: images[0], reference_images: [images[1]] }, '不能与普通参考图'],
  ['veo3.1-fast', { last_frame: images[1] }, '必须同时提供首帧'],
  ['veo3.1-lite', { first_frame: images[0], last_frame: images[1] }, '仅支持首帧'],
] as const)('rejects incompatible web frames on %s before reservation or upstream submission', async (model, fields, reason) => {
  for (const endpoint of ['validate', 'generate']) {
    const response = await post(endpoint, model, fields);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(reason);
  }
  expect(payloads).toHaveLength(0);
  expect(db.select().from(contents).all()).toHaveLength(0);
  expect(db.select().from(users).get()?.balance).toBe(100);
});

it.each([...XDEAL_GOOGLE_VIDEO_MODELS])('checks the actual wire limits even for an overbroad saved route on %s', model => {
  expect(() => validateXdealWebReferences({ model, videos })).toThrow('不支持参考视频');
  expect(() => validateXdealWebReferences({ model, audios })).toThrow('不支持参考视频');
  const max = model === 'veo3.1' ? 2 : 3;
  expect(() => validateXdealWebReferences({ model, images: Array(max).fill(images[0]) })).not.toThrow();
  expect(() => validateXdealWebReferences({ model, images: Array(max + 1).fill(images[0]) })).toThrow('最多支持');
});

it.each([
  ['veo3.1', 'frame', { first_frame: images[0], last_frame: images[1] }, images],
  ['omni-flash', 'first_last', { first_frame: images[0], last_frame: images[1] }, images],
  ['veo3.1-fast', 'ref', { reference_images: images }, images],
  ['veo3.1-lite', 'frame', { first_frame: images[0] }, [images[0]]],
] as const)('keeps valid Google video mode and image order on %s', async (model, mode, fields, expected) => {
  const response = await post('generate', model, fields);
  await response.text();
  await vi.waitFor(() => expect(payloads).toHaveLength(1));
  expect(payloads[0]).toMatchObject({ model, mode, images_url: expected });
  await vi.waitFor(() => expect(db.select().from(users).get()?.balance).toBe(100));
});

it.each(['seedance2.5', 'doubao-seedance-2-0'])('keeps independent image, video and audio bindings in the submitted %s JSON', async model => {
  const editorPrompt = {prompt:'  ＠图片2 @视频2 @音频2；@图1 @Video1 @音频1  '};
  const response = await post('generate', model, {
    prompt: '@Image2 @Video2 @Audio2；@Image1 @Video1 @Audio1', editorPrompt,
    reference_images: images, reference_videos: videos, audio_urls: audios,
  });
  await response.text();
  await vi.waitFor(() => expect(payloads).toHaveLength(1));
  const text = '@图片2 @视频2 @音频2；@图片1 @视频1 @音频1';
  expect(payloads[0]).not.toHaveProperty('editorPrompt');
  expect(JSON.parse(db.select().from(contents).get()!.metadata!).editorPrompt).toEqual(editorPrompt);
  if (model === 'seedance2.5') {
    expect(payloads[0]).toMatchObject({ prompt: text, referenceImages: images, referenceVideos: videos, referenceAudios: audios });
  } else {
    expect(payloads[0].content).toEqual([
      { type: 'text', text },
      ...images.map(url => ({ type: 'image_url', image_url: { url }, role: 'reference_image' })),
      ...videos.map(url => ({ type: 'video_url', video_url: { url }, role: 'reference_video' })),
      ...audios.map(url => ({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' })),
    ]);
  }
  await vi.waitFor(() => expect(db.select().from(users).get()?.balance).toBe(100));
});
