import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { REFERENCE_IMAGE_CHUNK_BYTES as block, REFERENCE_IMAGE_INPUT_BYTES as limit } from '../shared/referenceImage';
import { db, sqlite } from '../server/db/index.js';
import { users } from '../server/db/schema.js';
import { cleanupReferenceImageUploads, referenceImageRoutes } from '../server/routes/referenceImages';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/config/env.js', () => ({ env: { JWT_SECRET: 'mock-reference-upload-key', NODE_ENV: 'test' } }));

const root = await fs.mkdtemp(path.resolve('reference-upload-'));
const app = express().use('/api/reference-images', referenceImageRoutes(root));
const server = createServer(app);
beforeAll(async () => {
  for (const id of [1, 2]) db.insert(users).values({ id, username: 'u' + id, email: id + '@example.invalid', passwordHash: 'test', balance: 10 }).run();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
});
afterEach(async () => {
  await cleanupReferenceImageUploads(Date.now() + 21 * 60_000, root);
});
afterAll(async () => {
  server.close();
  sqlite.close();
  await fs.rmdir(root);
});

function post(data: Buffer, options: Partial<{
  fast: number; resume: number; uploadId: string; total: number; offset: number; maxDimension: number; maxBytes: number;
}> = {}, userId = 1, method = 'POST') {
  const params = new URLSearchParams();
  const settings = { uploadId: randomUUID(), offset: 0, total: data.length, maxDimension: 4096, maxBytes: block, ...options };
  for (const [key, value] of Object.entries(settings)) params.set(key, String(value));
  const headers = new Headers({ 'Content-Type': 'application/octet-stream' });
  if (userId) headers.set('Authorization', 'Bearer ' + jwt.sign({ userId }, 'mock-reference-upload-key'));
  return fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/reference-images/chunk?' + params,
    { method, headers, body: method === 'POST' ? new Uint8Array(data) : undefined });
}

const photo = await sharp({ create: { width: 160, height: 100, channels: 3, background: '#987654' } })
  .withMetadata({ orientation: 6 }).jpeg().toBuffer();
const first = Buffer.alloc(block);
photo.copy(first);

describe('authenticated website reference picture normalization', () => {
  it('enforces the original size before staging bytes and expires abandoned 500 MiB uploads', async () => {
    expect(limit).toBe(500 * 1024 ** 2);
    expect((await post(photo, {}, 0)).status).toBe(401);
    expect((await post(photo, { uploadId: '../outside' })).status).toBe(400);
    expect((await post(photo, { maxDimension: 100000 })).status).toBe(400);
    expect((await post(first, { total: limit + 1 })).status).toBe(413);
    expect((await post(photo, { total: limit })).status).toBe(400);
    expect(await fs.readdir(root)).toEqual([]);
    expect(await (await post(first, { total: limit })).json()).toEqual({ offset: block });
    await cleanupReferenceImageUploads(Date.now(), root);
    expect(await fs.readdir(root)).toHaveLength(1);
    await cleanupReferenceImageUploads(Date.now() + 21 * 60_000, root);
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('binds contiguous chunks to their owner and limits abandoned files', async () => {
    const params = { uploadId: randomUUID(), total: block + 1 };
    const tail = Buffer.from([0]);
    expect((await post(first, params)).status).toBe(200);
    expect((await post(first, params)).status).toBe(409);
    expect((await post(tail, { ...params, offset: block }, 2)).status).toBe(409);
    expect((await post(tail, { ...params, offset: block, maxDimension: 128 })).status).toBe(409);
    expect((await post(tail, { ...params, offset: block })).status).toBe(200);
    expect((await post(tail, { ...params, offset: block })).status).toBe(409);
    for (let i = 0; i < 3; i++) expect((await post(first, { total: block + 1 })).status).toBe(200);
    expect((await post(first, { total: block + 1 })).status).toBe(429);
    expect((await post(first, { total: block + 1 }, 2)).status).toBe(200);
  });

  it('rejects fake pictures, then decodes concurrent users independently without enlarging or leaking metadata', async () => {
    expect((await post(Buffer.from('<svg/>'))).status).toBe(415);
    expect((await post(photo.subarray(0, 24))).status).toBe(422);
    const tooManyPixels = Buffer.from(photo);
    const frame = tooManyPixels.indexOf(Buffer.from([0xff, 0xc0]));
    expect(frame).toBeGreaterThan(0);
    tooManyPixels.writeUInt16BE(17000, frame + 5);
    tooManyPixels.writeUInt16BE(17000, frame + 7);
    const rejected = await post(tooManyPixels);
    expect(rejected.status).toBe(422);
    expect((await rejected.json()).error).toContain('像素总数');
    const [original, resized] = await Promise.all([post(photo), post(photo, { maxDimension: 80 }, 2)]);
    for (const [res, width, height] of [[original, 100, 160], [resized, 50, 80]] as const) {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/jpeg');
      expect(res.headers.get('x-image-width')).toBe(String(width));
      expect(res.headers.get('x-image-height')).toBe(String(height));
      const info = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
      expect(info).toMatchObject({ format: 'jpeg', width, height });
      expect(info.exif).toBeUndefined();
    }
    await vi.waitFor(async () => expect(await fs.readdir(root)).toEqual([]));
  });

  it('reduces noise-heavy pictures only as needed to respect both output budgets', async () => {
    const png = await sharp(randomBytes(480 * 320 * 3), { raw: { width: 480, height: 320, channels: 3 } }).png().toBuffer();
    const res = await post(png, { maxBytes: 8192, maxDimension: 400 });
    expect(res.status).toBe(200);
    const data = Buffer.from(await res.arrayBuffer());
    expect(data.length).toBeLessThanOrEqual(8192);
    const info = await sharp(data).metadata();
    expect(info.width).toBeLessThanOrEqual(400);
    expect(Math.abs(info.width! - 1.5 * info.height!)).toBeLessThanOrEqual(1);
  });

  it('accepts a padded photo across chunk boundaries and removes the source without billing', async () => {
    // Set REFERENCE_IMAGE_FULL_UPLOAD=1 to exercise all 500 MiB on disk and over HTTP.
    const total = process.env.REFERENCE_IMAGE_FULL_UPLOAD ? limit : 2 * block + 17;
    const uploadId = randomUUID();
    const zeros = Buffer.alloc(block);
    for (let offset = 0; offset < total; offset += block) {
      const data = offset === 0 ? first : zeros.subarray(0, total - offset);
      const res = await post(data, { uploadId, total, offset });
      expect(res.status).toBe(200);
      if (offset + data.length < total) expect(await res.json()).toEqual({ offset: offset + block });
      else expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width).toBe(100);
    }
    await vi.waitFor(async () => expect(await fs.readdir(root)).toEqual([]));
    expect(sqlite.prepare('SELECT balance FROM users WHERE id = 1').get()).toEqual({ balance: 10 });
    expect(sqlite.prepare('SELECT count(*) AS count FROM contents').get()).toEqual({ count: 0 });
  }, 120_000);
});

it('replays the compressed final response only to its owner and releases it on DELETE', async () => {
  const payload = Buffer.alloc(4 * block);
  photo.copy(payload);
  const settings = { uploadId: randomUUID(), fast:1, resume:1, total:payload.length + 1 };
  expect(await (await post(payload, settings)).json()).toEqual({offset:payload.length});
  const end = { ...settings, offset:payload.length };
  const tail = Buffer.alloc(1);
  const original = await post(tail, end);
  expect(original.status).toBe(200);
  expect((await post(tail, end, 2)).status).toBe(409);
  const retry = await post(tail, end);
  expect(retry.status).toBe(200);
  expect(Buffer.from(await retry.arrayBuffer())).toEqual(Buffer.from(await original.arrayBuffer()));
  expect((await post(tail, end, 1, 'DELETE')).status).toBe(204);
  expect((await post(tail, end)).status).toBe(409);
  expect(await fs.readdir(root)).toEqual([]);
});

describe('local disk guard before R2 publication', () => {
  const space = (mib: number) => ({ bavail: mib * 256, bsize: 4096, ffree: 500 }) as any;
  afterEach(() => vi.restoreAllMocks());
  it('accepts a 500 MiB upload with 2478 MiB available and recovers a transient dip mid-upload', async () => {
    const disk = vi.spyOn(fs,'statfs').mockResolvedValueOnce(space(2478))
      .mockResolvedValueOnce(space(0)).mockResolvedValue(space(2478));
    const settings = {uploadId:randomUUID(),total:limit};
    expect((await post(first,settings)).status).toBe(200);
    expect(await (await post(first,{...settings,offset:block})).json()).toEqual({offset:2*block});
    expect(disk).toHaveBeenCalledTimes(3);
  });
  it('rejects persistent low space with a redacted diagnostic, and allows a fresh upload', async () => {
    const disk = vi.spyOn(fs,'statfs').mockResolvedValue(space(755));
    const warn = vi.spyOn(console,'warn').mockImplementation(() => {});
    const uploadId = randomUUID();
    const result = await post(first,{total:limit,uploadId});
    expect(result.status).toBe(507);
    expect(await result.json()).toMatchObject({code:'LOW_LOCAL_SPACE',trace:uploadId.slice(0,8)});
    const line = warn.mock.calls.at(-1)?.[1] as string;
    expect(JSON.parse(line)).toMatchObject({stage:'space',requiredBytes:756*block,availableBytes:755*block,offset:0});
    expect(line).not.toContain(uploadId);
    disk.mockResolvedValue(space(756));
    expect((await post(first,{total:limit,uploadId})).status).toBe(200);
  });
  it('reports actual write failures separately from the reserve check', async () => {
    vi.spyOn(fs,'statfs').mockResolvedValue(space(2478));
    vi.spyOn(fs,'appendFile').mockRejectedValueOnce(Object.assign(new Error('private path'),{code:'ENOSPC'}));
    const response = await post(photo);
    expect(response.status).toBe(507);
    expect(await response.json()).toMatchObject({code:'ENOSPC'});
  });
});
