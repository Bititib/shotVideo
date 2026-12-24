import React, { useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../stores/authStore';
import { getCachedVideoBlob } from '../utils/localVideoCache';

export type CachedVideoProps = React.VideoHTMLAttributes<HTMLVideoElement> & {
  /** Raw video URL used as the stable local cache key */
  cacheUrl: string;
  /** Playable URL (e.g. getVideoPlayUrl(cacheUrl)) used on cache miss */
  src: string;
  /** Show a subtle indicator when playing from local browser cache */
  showCacheBadge?: boolean;
};

/**
 * Local-cache-first <video> player.
 * - On cache hit: plays instantly from an IndexedDB Blob Object URL (0ms start, smooth seeking).
 * - On miss: keep the native video stream, without a competing full-file request.
 */
export default function CachedVideo({
  cacheUrl,
  src,
  showCacheBadge = false,
  className,
  ...videoProps
}: CachedVideoProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [stalled, setStalled] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ownerId = useAuthStore((s) => s.user?.id);
  const [resolvedSrc, setResolvedSrc] = useState<string>(src);
  const [fromLocalCache, setFromLocalCache] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    setStalled(false);
    setResolvedSrc(src);
    setFromLocalCache(false);

    if (!cacheUrl || !src) return;

    void getCachedVideoBlob(cacheUrl, ownerId).then((blob) => {
      if (!active) return;
      if (blob && !video.current?.currentTime) {
        objectUrl = URL.createObjectURL(blob);
        setResolvedSrc(objectUrl);
        setFromLocalCache(true);
      }
    }).catch(() => {});

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [cacheUrl, src, ownerId]);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout>;
    const ready = () => { clearTimeout(timer); setStalled(false); };
    const fail = () => { clearTimeout(timer); setStalled(true); };
    const wait = () => { clearTimeout(timer); timer = setTimeout(fail, 15000); };
    if (attempt > 0) void el.play().catch(() => { if (el.error) fail(); });
    if (el.error) fail();
    else if (el.autoplay && el.readyState < 2) wait();
    el.addEventListener('error', fail);
    el.addEventListener('waiting', wait);
    el.addEventListener('playing', ready);
    el.addEventListener('canplay', ready);
    el.addEventListener('pause', ready);
    return () => {
      clearTimeout(timer);
      el.removeEventListener('error', fail);
      el.removeEventListener('waiting', wait);
      el.removeEventListener('playing', ready);
      el.removeEventListener('canplay', ready);
      el.removeEventListener('pause', ready);
    };
  }, [resolvedSrc, attempt]);

  const player = <video key={attempt} ref={video} {...videoProps} src={resolvedSrc} className={className} />;
  if (!showCacheBadge) return player;

  return (
    <div className="relative w-full">
      {player}
      {stalled && <button type="button" className="absolute inset-x-3 top-1/3 mx-auto w-fit rounded-xl bg-black/80 text-white px-4 py-3 text-sm"
        onClick={e => {
          e.stopPropagation();
          setStalled(false);
          setFromLocalCache(false);
          // Retry through the authenticated same-origin stream if a CDN edge is unreachable.
          if (/^\/(?:api\/video\/play\?|(?:api\/)?uploads\/)/.test(src)) {
            const retry=new URL(src,window.location.origin);
            retry.searchParams.set('proxy','1');
            setResolvedSrc(retry.pathname+retry.search+retry.hash);
          } else setResolvedSrc(src);
          setAttempt(n => n + 1);
        }}>视频加载异常，点击重试</button>}
      {fromLocalCache && (
        <span
          className="pointer-events-none absolute top-3 left-3 z-10 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-1 text-[11px] font-medium text-emerald-300 backdrop-blur-sm border border-emerald-400/25"
          title="已从本地浏览器缓存秒播，下载无需重复消耗流量"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
          本地缓存秒播
        </span>
      )}
    </div>
  );
}
