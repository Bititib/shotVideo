import { it, expect, vi } from 'vitest';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import skills from '../server/routes/skills.js';

it('validates public studio ideas and returns a mode-specific template without a paid model request', async () => {
  const app = express().use(express.json()).use('/api/skills', skills);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/skills/enhance-prompt';
  const local = globalThis.fetch;
  const upstream = vi.fn().mockRejectedValue(new Error('Unexpected external request'));
  vi.stubGlobal('fetch', upstream);
  try {
    const send = (mode: string, idea = '海浪') => local(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, idea, camera: '拉远', style: '复古' }),
    });
    expect((await send('video', ' ')).status).toBe(400);
    expect(await (await send('video')).json()).toMatchObject({ source: 'template', prompt: expect.stringContaining('海浪，拉远，复古') });
    const image = await (await send('image')).json();
    expect(image.source).toBe('template');
    expect(image.prompt).toContain('复古');
    expect(image.prompt).not.toContain('拉远');
    expect(upstream).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});
