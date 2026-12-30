// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { newNode } from '../client/src/canvas/model';
import { captureVideoFrame } from '../client/src/canvas/videoFrameCapture';
import { downloadGeneratedImage } from '../client/src/api/imageGen';

const source = { ...newNode('video', {x:0,y:0}), src:'/uploads/movie.mp4' };
const draw = vi.fn();
const png = 'data:image/png;base64,YQ==';
let players: HTMLVideoElement[];
let controller: AbortController;

function metadata(video: HTMLVideoElement, duration = 3, width = 1080, height = 1920) {
  Object.defineProperties(video, {
    duration:{value:duration}, videoWidth:{value:width}, videoHeight:{value:height},
    readyState:{value:1, configurable:true},
  });
  video.dispatchEvent(new Event('loadedmetadata'));
}
function present(video: HTMLVideoElement, event = 'seeked') {
  Object.defineProperty(video, 'readyState', {value:2, configurable:true});
  video.dispatchEvent(new Event(event));
}
beforeEach(() => {
  vi.useFakeTimers();
  players = [];
  controller = new AbortController();
  vi.spyOn(HTMLMediaElement.prototype,'load').mockImplementation(function (this: HTMLVideoElement) {
    if (this.hasAttribute('src')) players.push(this);
  });
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:draw} as any);
  vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue(png);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  draw.mockClear();
});

it.each(['data:video/mp4;base64,YQ==','blob:https://local.test/abc','/api/media/040b86fe-2794-4fd5-962e-7195e15d48dc'])(
  'captures the first decoded frame at native dimensions from %s without waiting for a zero-time seek', async src => {
    const pending = captureVideoFrame({...source,src},'first',{signal:controller.signal});
    const [player] = players;
    expect(player.getAttribute('src')).toBe(src);
    expect(player.crossOrigin).toBe('anonymous');
    metadata(player);
    expect(draw).not.toHaveBeenCalled();
    present(player,'loadeddata');
    await expect(pending).resolves.toEqual({src:png,width:1080,height:1920,time:0});
    expect(draw).toHaveBeenCalledExactlyOnceWith(player,0,0,1080,1920);
    expect(player.hasAttribute('src')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

it.each([12,0.05])('seeks inside the last frame of a %ss clip using authenticated playback, without touching the live player', async duration => {
  const video = document.createElement('video');
  video.currentTime = 0.02;
  const pending = captureVideoFrame(source,'last',{signal:controller.signal,video});
  const [player] = players;
  expect(player.getAttribute('src')).toBe('/api/video/play?url=%2Fuploads%2Fmovie.mp4&proxy=1');
  metadata(player,duration);
  expect(player.currentTime).toBeLessThan(duration);
  expect(player.currentTime).toBeGreaterThan(duration-1/120);
  Object.defineProperty(player,'seeking',{value:true,configurable:true});
  present(player,'loadeddata');
  expect(draw).not.toHaveBeenCalled();
  Object.defineProperty(player,'seeking',{value:false});
  present(player);
  await expect(pending).resolves.toMatchObject({time:player.currentTime});
  expect(video.currentTime).toBe(0.02);
  expect(draw).toHaveBeenCalledExactlyOnceWith(player,0,0,1080,1920);
});

it('uses an existing cached preview blob for the tail without moving the live playhead', async () => {
  const video = document.createElement('video');
  Object.defineProperty(video,'currentSrc',{value:'blob:https://local.test/cache'});
  video.currentTime = 1;
  const pending = captureVideoFrame(source,'last',{video,signal:controller.signal});
  const [player] = players;
  expect(player.getAttribute('src')).toBe(video.currentSrc);
  metadata(player,3);
  present(player);
  await expect(pending).resolves.toMatchObject({src:png});
  expect(video.currentTime).toBe(1);
});

it('samples the visible frame immediately, without another network read',async () => {
  const video = document.createElement('video');
  metadata(video);
  present(video);
  video.currentTime = 1.25;
  const result = await captureVideoFrame(source,'current',{video,signal:controller.signal});
  expect(result.time).toBe(1.25);
  expect(draw).toHaveBeenCalledExactlyOnceWith(video,0,0,1080,1920);
  expect(players).toHaveLength(0);
});

it('re-decodes a tainted CDN frame at the saved playhead through the site, without reusing the tainted canvas', async () => {
  const video = document.createElement('video');
  metadata(video);
  present(video);
  video.currentTime = 1.75;
  vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementationOnce(()=>{throw new DOMException('blocked','SecurityError');});
  const pending = captureVideoFrame(source,'current',{signal:controller.signal,video});
  video.currentTime = 2;
  const [player] = players;
  metadata(player);
  expect(player.currentTime).toBe(1.75);
  present(player);
  await expect(pending).resolves.toEqual({src:png,width:1080,height:1920,time:1.75});
  expect(draw).toHaveBeenLastCalledWith(player,0,0,1080,1920);
});

it('can use the saved timestamp when the original card is unloaded, keeping 4K resolution',async () => {
  const jpg = 'data:image/jpeg;base64,YQ==';
  vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValue(jpg);
  const pending = captureVideoFrame(source,'current',{signal:controller.signal,time:1.25});
  const [player] = players;
  metadata(player,5,3840,2160);
  present(player);
  await expect(pending).resolves.toEqual({src:jpg,width:3840,height:2160,time:1.25});
  expect(HTMLCanvasElement.prototype.toDataURL).toHaveBeenCalledWith('image/jpeg',0.95);
});

it('saves a large JPEG frame with the correct extension after it is synced to a private URL', async () => {
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('image',{headers:{'Content-Type':'image/jpeg'}})));
  vi.stubGlobal('URL',class extends URL { static createObjectURL(){return 'blob:frame';} static revokeObjectURL(){} });
  let saved = '';
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){ saved=this.download; });
  await downloadGeneratedImage('/api/media/040b86fe-2794-4fd5-962e-7195e15d48dc','海岸 · 尾帧.png');
  expect(saved).toBe('海岸 · 尾帧.jpg');
  vi.advanceTimersByTime(1000);
});

it('does not substitute a first frame for an unknown playhead or an invalid duration',async () => {
  await expect(captureVideoFrame(source,'current',{signal:controller.signal})).rejects.toThrow('定位');
  expect(players).toHaveLength(0);
  const pending = captureVideoFrame(source,'last',{signal:controller.signal});
  metadata(players[0],NaN);
  await expect(pending).rejects.toThrow('时长');
  expect(draw).not.toHaveBeenCalled();
});

it.each(['timeout','abort','decode'])('releases listeners, timers and detached media on %s', async failure => {
  const pending = captureVideoFrame(source,'last',{signal:controller.signal});
  const [player] = players;
  metadata(player);
  if (failure==='timeout') vi.advanceTimersByTime(30000);
  else if (failure==='abort') controller.abort();
  else {
    Object.defineProperty(player,'error',{value:{code:3}});
    player.dispatchEvent(new Event('error'));
  }
  if (failure==='abort') await expect(pending).rejects.toMatchObject({name:'AbortError'});
  else await expect(pending).rejects.toThrow(failure==='timeout'?'超时':'解码');
  expect(player.hasAttribute('src')).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  present(player);
  expect(draw).not.toHaveBeenCalled();
});
