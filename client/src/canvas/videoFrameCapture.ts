import { canvasVideoSource, type CanvasNode } from './model';

export type FramePosition = 'first' | 'last' | 'current';
type CaptureOptions = { video?: HTMLVideoElement; time?: number; signal: AbortSignal };
export type CapturedFrame = { src: string; width: number; height: number; time: number };

function snapshot(player: HTMLVideoElement): CapturedFrame {
  const {videoWidth:width, videoHeight:height, currentTime:time} = player;
  if (!width || !height) throw new Error('视频没有可截取的画面。');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器无法创建截帧画布。');
    ctx.drawImage(player, 0, 0, width, height);
    // Keep native pixel dimensions. Very large PNGs can exceed the project's
    // 20 MiB per-image storage limit, so use high-quality JPEG for these.
    const limit = 20 * 1024 * 1024;
    let src = width * height * 4 <= limit ? canvas.toDataURL('image/png') : '';
    if (!src || src.length > limit * 4 / 3) src = canvas.toDataURL('image/jpeg', 0.95);
    if (!src.startsWith('data:image/')) throw new Error('浏览器无法导出此分辨率的画面。');
    if (src.length > limit * 4 / 3) throw new Error('截图超过画布单张图片 20 MB 的上限。');
    return {src, width, height, time};
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function mediaError(error: MediaError | null) {
  switch (error?.code) {
    case 1: return new Error('视频读取已中断。');
    case 2: return new Error('视频读取时网络中断，请检查连接。');
    case 3: return new Error('浏览器无法解码此视频，请使用可正常播放的视频。');
    default: return new Error('无法加载视频，请检查播放权限、视频地址和浏览器格式支持。');
  }
}

/** Draw the displayed frame immediately when possible. All seeking happens on
 * a detached video so capturing either end never moves the user's playhead. */
export async function captureVideoFrame(source: CanvasNode, position: FramePosition,
  {video, time, signal}: CaptureOptions): Promise<CapturedFrame> {
  signal.throwIfAborted();
  if (source.kind !== 'video' || !source.src) throw new Error('请先选择已有视频内容的节点。');
  const at = time ?? (video?.readyState ? video.currentTime : undefined);
  if (position === 'current') {
    if (at == null || !Number.isFinite(at) || at < 0) throw new Error('请先播放或定位到要截取的画面。');
    if (video && video.readyState >= 2 && !video.seeking && video.currentTime === at) {
      try { return snapshot(video); }
      catch (error) {
        // Normal playback may redirect to a CDN without CORS. Decode the same
        // timestamp with the authenticated playback endpoint in CORS mode.
        if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
      }
    }
  }

  // CachedVideo can already have a complete local copy of a remote result.
  // Reuse its URL without revoking it or seeking the visible player.
  const url = video?.currentSrc?.startsWith('blob:') ? video.currentSrc : canvasVideoSource(source.src);
  const src = url.startsWith('/api/video/play?') ? url + '&proxy=1' : url;
  const player = document.createElement('video');
  player.muted = true;
  player.playsInline = true;
  player.preload = 'auto';
  player.crossOrigin = 'anonymous';
  let timeout: ReturnType<typeof setTimeout>;
  let abort: () => void;
  try {
    return await new Promise<CapturedFrame>((resolve, reject) => {
      let target: number | undefined;
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, {once:true});
      timeout = setTimeout(() => reject(new Error('截帧超时，请确认视频能正常播放并定位到目标画面。')), 30000);
      const ready = () => {
        if (target === undefined || player.seeking || player.readyState < 2) return;
        if (Math.abs(player.currentTime - target) > 0.01) return;
        target = undefined;
        try { resolve(snapshot(player)); }
        catch (error) {
          reject(error instanceof DOMException && error.name === 'SecurityError'
            ? new Error('视频来源未允许读取画面，请将视频上传到当前画布后再截帧。') : error);
        }
      };
      player.onerror = () => reject(mediaError(player.error));
      player.onloadedmetadata = () => {
        const duration = player.duration;
        if (position !== 'first' && (!Number.isFinite(duration) || duration <= 0)) {
          reject(new Error('无法确认视频时长，请检查视频文件是否完整。'));
          return;
        }
        // Stay within the final frame's presentation interval, including for
        // high-frame-rate footage and clips much shorter than 100 ms.
        const last = Math.max(0, duration - 0.001);
        target = position === 'first' ? 0 : position === 'last' ? last : Math.min(at!, last);
        if (position === 'current' && at! > duration + 0.01) {
          reject(new Error('所选画面超出当前视频时长，请重新定位。'));
          return;
        }
        try {
          if (player.currentTime !== target) player.currentTime = target;
          else ready();
        } catch { reject(new Error('无法定位到指定的视频画面。')); }
      };
      player.onseeked = player.onloadeddata = player.oncanplay = ready;
      player.src = src;
      player.load();
    });
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    player.onloadedmetadata = player.onloadeddata = player.onseeked = player.oncanplay = player.onerror = null;
    player.removeAttribute('src');
    player.load();
  }
}
