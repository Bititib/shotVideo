// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import AssetPicker from '../client/src/canvas/AssetPicker';
import CanvasNodeCard, { type CanvasNodeActions } from '../client/src/canvas/CanvasNodeCard';
import { canvasVideoSource, newDocument, newNode } from '../client/src/canvas/model';
import { readVideoDuration } from '../client/src/canvas/videoInputs';

const src = '/api/media/a1bc35fe-00be-4784-a3ed-6739b0679872';
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('plays imported originals in both the node and picker, keeping posters out of video src', () => {
  const node = {...newNode('video',{x:0,y:0}),src};
  const board = {...newDocument(),nodes:[node]};
  const card = render(<>
    <CanvasNodeCard node={node} isSelected={false} incomingReady outgoingReady linkState="valid"
      actions={{current:{} as CanvasNodeActions}} />
    <AssetPicker mode="reference" document={board} projects={[board]} onClose={vi.fn()} onChoose={vi.fn()} onFiles={vi.fn()} />
  </>);
  const videos = [...card.container.querySelectorAll('video')];
  expect(videos.map(video => video.getAttribute('src'))).toEqual([src,src]);
  expect(videos[0].getAttribute('poster')).toBe(src+'?preview=poster');
});

it('checks duration against the original path and retains the 15 second edit limit', async () => {
  const video = document.createElement('video');
  vi.spyOn(document,'createElement').mockReturnValue(video);
  vi.spyOn(video,'load').mockImplementation(()=>{});
  Object.defineProperty(video,'duration',{value:16});
  const pending = readVideoDuration(src, new AbortController().signal);
  expect(video.getAttribute('src')).toBe(src);
  video.dispatchEvent(new Event('loadedmetadata'));
  await expect(pending).rejects.toThrow('超过 15 秒');
  expect(video.getAttribute('src')).toBeNull();
});

it('keeps remote, malformed and generated URLs behind the playback endpoint', () => {
  for (const input of ['https://other.example'+src, '//other.example'+src, src+'?preview=poster',
    '/api/media/direct/status', '/uploads/videos/1.mp4', src+'/../other']) {
    expect(canvasVideoSource(input)).toBe('/api/video/play?url='+encodeURIComponent(input));
  }
  for (const input of [src, 'blob:abc', 'data:video/mp4;base64,AAAA']) expect(canvasVideoSource(input)).toBe(input);
});
