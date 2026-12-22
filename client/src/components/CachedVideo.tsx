import React, { useEffect, useState } from 'react';
import { useAuthStore } from '../stores/authStore';
import { getCachedVideoBlob, prefetchVideoToCache } from '../utils/localVideoCache';

export interface CachedVideoProps extends React.VideoHTMLAttributes<HTMLVideoElement> {
  /** Raw video URL used as the stable local cache key */
  cacheUrl: string;
  /** Playable URL (e.g. getVideoPlayUrl(cacheUrl)) used on cache miss */
  src: string;
  /** Show a subtle indicator when playing from local browser cache */
  showCacheBadge?: boolean;
}

/**
 * Local-cache-first <video> player.
 * - On cache hit: plays instantly from an IndexedDB Blob Object URL (0ms start, smooth seeking).
 * - On cache miss: plays immediately from the remote src while silently caching the Blob in the background.
 */
export default function CachedVideo({
  cacheUrl,
  src,
  showCacheBadge = false,
  className,
  ...videoProps
}: CachedVideoProps) {
  const ownerId = useAuthStore((s) => s.user?.id);
  const [resolvedSrc, setResolvedSrc] = useState<string>(src);
  const [fromLocalCache, setFromLocalCache] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    setResolvedSrc(src);
    setFromLocalCache(false);

    if (!cacheUrl || !src) return;

    void getCachedVideoBlob(cacheUrl, ownerId).then((blob) => {
      if (!active) return;
      if (blob) {
        objectUrl = URL.createObjectURL(blob);
        setResolvedSrc(objectUrl);
        setFromLocalCache(true);
      } else {
        // Play remote immediately without blocking, and warm local cache in background
        void prefetchVideoToCache(cacheUrl, src, ownerId);
      }
    });

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [cacheUrl, src, ownerId]);

  if (!showCacheBadge) {
    return <video {...videoProps} src={resolvedSrc} className={className} />;
  }

  return (
    <div className="relative w-full">
      <video {...videoProps} src={resolvedSrc} className={className} />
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
