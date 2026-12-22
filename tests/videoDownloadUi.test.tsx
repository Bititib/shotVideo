// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { downloadVideoWithCache } from '../client/src/utils/localVideoCache';
import CachedVideo from '../client/src/components/CachedVideo';
vi.mock('../client/src/stores/authStore',()=>({useAuthStore: (fn:any)=>fn({user:{id:1}})}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});

it('does not wait for a stalled preview or an unresponsive browser cache',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('indexedDB',{open:()=>({})});
  const network=vi.fn();
  vi.stubGlobal('fetch',network);
  const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){
    expect(this.href).toContain('/api/video/download?url=%2Fuploads%2Fsample.mp4');
  });
  const pending=downloadVideoWithCache('/uploads/sample.mp4','/api/video/play','clip.mp4',1);
  await vi.advanceTimersByTimeAsync(251);
  expect(await pending).toBe('fallback');
  expect(click).toHaveBeenCalledOnce();
  expect(network).not.toHaveBeenCalled();
});
it('offers a retry for stalled mobile or desktop previews',async()=>{
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
  const {container}=render(<CachedVideo cacheUrl="/uploads/v.mp4" src="/api/video/play" autoPlay controls showCacheBadge/>);
  const first=container.querySelector('video');
  act(()=>vi.advanceTimersByTime(15001));
  fireEvent.click(screen.getByRole('button',{name:/重试/}));
  expect(container.querySelector('video')).not.toBe(first);
  expect(screen.queryByRole('button',{name:/重试/})).toBeNull();
});
