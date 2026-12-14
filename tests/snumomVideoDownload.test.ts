import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { getChannelRawMock } = vi.hoisted(() => ({
  getChannelRawMock: vi.fn(),
}));

vi.mock('../server/services/channelService.js', () => ({
  ChannelService: {
    getChannelRaw: getChannelRawMock,
    findChannelForModel: getChannelRawMock,
  },
}));

vi.mock('../server/services/videoCompatibilityService.js', () => ({
  prepareVideoForDelivery: vi.fn(async (p: string) => p),
}));

vi.mock('../server/services/mediaPreviewService.js', () => ({
  createMediaPreview: vi.fn(async () => undefined),
}));

import { downloadAndLocalizeVideo } from '../server/services/videoLocalizationService.js';

// Minimal valid MP4 header (ftyp box)
const FAKE_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18,
  0x66, 0x74, 0x79, 0x70, // 'ftyp'
  0x69, 0x73, 0x6f, 0x6d, // 'isom'
  0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d,
  0x6d, 0x70, 0x34, 0x31,
]);

describe('snumom video download localization', () => {
  const originalFetch = globalThis.fetch;
  const createdFiles: string[] = [];

  beforeEach(() => {
    getChannelRawMock.mockReset();
    getChannelRawMock.mockReturnValue({
      id: 14,
      name: 'snumom WAN3.0 渠道',
      type: 'snumom',
      baseUrl: 'https://snumom.example.com/v1',
      apiKey: 'sk-snumom-secret',
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const f of createdFiles.splice(0)) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  });

  it('sends a key only to the original content endpoint, even with a same-origin redirect', async()=>{
    const taskId='task_redirect_'+Date.now();
    const base='https://snumom.example.com';
    const calls=vi.fn().mockResolvedValueOnce(new Response(null,{status:410}))
      .mockResolvedValueOnce(new Response(null,{status:302,headers:{location:base+'/signed.mp4'}}))
      .mockResolvedValueOnce(new Response(FAKE_MP4,{headers:{'content-type':'video/mp4'}}));
    globalThis.fetch=calls;
    const local=await downloadAndLocalizeVideo(base+'/expired.mp4',taskId,'happywan-1',14);
    createdFiles.push(path.resolve('data',local.replace(/^\/+/,'')));
    expect(calls.mock.calls.map(([url,opts])=>[url,new Headers(opts.headers).has('Authorization')])).toEqual([
      [base+'/expired.mp4',false],[base+'/v1/videos/'+taskId+'/content',true],[base+'/signed.mp4',false],
    ]);
    expect(calls.mock.calls[1][1].redirect).toBe('manual');
  });

  it('does NOT send Authorization header when downloading external signed OSS/CDN URL for snumom', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    globalThis.fetch = vi.fn(async (_url: any, init?: any) => {
      seenHeaders.push((init?.headers || {}) as Record<string, string>);
      if ((init?.headers as any)?.Authorization) {
        return new Response('InvalidArgument: Only one auth mechanism allowed', { status: 400, statusText: 'Bad Request' });
      }
      return new Response(FAKE_MP4, { status: 200, headers: { 'content-type': 'video/mp4' } });
    }) as any;

    const taskId = `task_oss_clean_${Date.now()}`;
    const localUrl = await downloadAndLocalizeVideo(
      'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/out.mp4?Expires=9999&Signature=abc',
      taskId,
      'happywan-1',
      14,
    );

    expect(localUrl).toContain(taskId);
    expect(seenHeaders).toHaveLength(1);
    expect(seenHeaders[0].Authorization).toBeUndefined();
    createdFiles.push(path.resolve('data', localUrl.replace(/^\/+/, '')));
  });

  it('falls back to authenticated snumom /v1/videos/:id/content when external signed URL returns 400/403', async () => {
    const calls: Array<{ url: string; auth?: string }> = [];
    globalThis.fetch = vi.fn(async (url: any, init?: any) => {
      const auth = (init?.headers as any)?.Authorization;
      calls.push({ url: String(url), auth });
      if (calls.length === 1) {
        return new Response('SignatureExpired', { status: 403, statusText: 'Forbidden' });
      }
      return new Response(FAKE_MP4, { status: 200, headers: { 'content-type': 'video/mp4' } });
    }) as any;

    const taskId = `task_oss_fallback_${Date.now()}`;
    const localUrl = await downloadAndLocalizeVideo(
      'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/expired.mp4?Expires=1&Signature=old',
      taskId,
      'happywan-1',
      14,
    );

    expect(localUrl).toContain(taskId);
    expect(calls).toHaveLength(2);
    expect(calls[0].auth).toBeUndefined();
    expect(calls[1].url).toBe(`https://snumom.example.com/v1/videos/${taskId}/content`);
    expect(calls[1].auth).toBe('Bearer sk-snumom-secret');
    createdFiles.push(path.resolve('data', localUrl.replace(/^\/+/, '')));
  });
});
