// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { useVideoQuote } from '../client/src/hooks/useVideoQuote';
import { api } from '../client/src/api/client';

const original = 'data:video/mp4;base64,AAAAGGZ0eXA=';
const path = '/api/media/10000000-0000-4000-a000-000000000001';
const refs = [original,path];
const nativeFetch = globalThis.fetch;
const sent: any[] = [];
let measured = false;
beforeEach(() => {
  localStorage.setItem('token','test');
  vi.stubGlobal('crypto',webcrypto);
  measured = false;
  sent.length = 0;
  vi.stubGlobal('fetch',vi.fn(async (url:string, init:any) => {
    if (url.startsWith('data:')) return nativeFetch(url);
    if (url !== '/api/video/quote') throw Error('Unexpected request');
    const body = JSON.parse(init.body);
    sent.push(body);
    return Response.json({ cost: body.reference_videos ? 15 : 10, referenceVideoBilling: measured });
  }));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('quotes output-only models without posting a draft, an R2 path or any bytes to the VPS', async () => {
  const post = vi.spyOn(api,'post');
  const { result } = renderHook(() => useVideoQuote('video','720p',10,true,refs));
  await waitFor(() => expect(result.current.quote?.cost).toBe(10));
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toHaveProperty('reference_videos');
  expect(post).not.toHaveBeenCalled();
});

it('resolves inline video through the direct grant before a required duration quote', async () => {
  measured = true;
  const post = vi.spyOn(api,'post').mockResolvedValue({ enabled:true, media:{ url:path, bytes:8 } });
  const { result } = renderHook(() => useVideoQuote('configured','720p',10,true,refs));
  await waitFor(() => expect(result.current.quote?.cost).toBe(15));
  expect(sent).toHaveLength(2);
  expect(sent[0]).not.toHaveProperty('reference_videos');
  expect(sent[1].reference_videos).toEqual([path,path]);
  expect(post.mock.calls[0][0]).toBe('/media/direct');
  expect(JSON.stringify([post.mock.calls,sent])).not.toContain('base64');
});

it('does not expose a partial quote or fall back to sending an inline file after a grant error', async () => {
  measured = true;
  vi.spyOn(api,'post').mockRejectedValue(new Error('直传授权失败'));
  const { result } = renderHook(() => useVideoQuote('configured','720p',10,true,refs));
  await waitFor(() => expect(result.current.error).toBe('直传授权失败'));
  expect(result.current.quote).toBeUndefined();
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toHaveProperty('reference_videos');
});
