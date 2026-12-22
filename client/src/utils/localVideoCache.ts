import { getAuthSession } from '../api/authSession';

export const VIDEO_CACHE_DB_NAME = 'lx_video_cache_v1';
export const VIDEO_CACHE_STORE = 'videos';
export const MAX_VIDEO_CACHE_BYTES = 500 * 1024 * 1024; // 500 MB
export const MAX_VIDEO_CACHE_ITEMS = 30;
export const MAX_SINGLE_VIDEO_BYTES = 180 * 1024 * 1024; // 180 MB
export const MAX_VIDEO_CACHE_AGE_DAYS = 3;
export const MAX_VIDEO_CACHE_AGE_MS = MAX_VIDEO_CACHE_AGE_DAYS * 24 * 60 * 60 * 1000;

export function isVideoCacheExpired(
  createdAt: number,
  now = Date.now(),
  maxAgeMs = MAX_VIDEO_CACHE_AGE_MS,
): boolean {
  if (!Number.isFinite(createdAt) || createdAt <= 0) return true;
  return now - createdAt >= maxAgeMs;
}

export function selectExpiredKeys(
  entries: Array<Pick<CachedVideoEntryMeta, 'cacheKey' | 'createdAt'>>,
  now = Date.now(),
  maxAgeMs = MAX_VIDEO_CACHE_AGE_MS,
): string[] {
  return entries
    .filter((entry) => isVideoCacheExpired(entry.createdAt, now, maxAgeMs))
    .map((entry) => entry.cacheKey);
}

export interface CachedVideoEntryMeta {
  cacheKey: string;
  ownerKey: string;
  url: string;
  size: number;
  mimeType: string;
  createdAt: number;
  lastAccessedAt: number;
}

interface CachedVideoRecord extends CachedVideoEntryMeta {
  blob: Blob;
}

export interface LocalVideoCacheStats {
  count: number;
  totalBytes: number;
  maxBytes: number;
  maxItems: number;
}

const inflightPrefetches = new Map<string, Promise<Blob | null>>();

export function buildVideoOwnerKey(ownerId?: number | null): string {
  return typeof ownerId === 'number' && Number.isFinite(ownerId) ? `u:${ownerId}` : 'guest';
}

export function normalizeVideoCacheUrl(url: string): string {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const parsed = new URL(trimmed);
      if (typeof window !== 'undefined' && parsed.origin === window.location.origin) {
        return parsed.pathname + parsed.search;
      }
      return parsed.href;
    }
  } catch {
    // Keep original trimmed string for relative URLs
  }
  return trimmed;
}

export function buildVideoCacheKey(url: string, ownerId?: number | null): string {
  return `${buildVideoOwnerKey(ownerId)}::${normalizeVideoCacheUrl(url)}`;
}

/**
 * Pure LRU eviction planner: given existing cache metadata entries and an incoming
 * video size, returns the cacheKeys that must be evicted before inserting so the
 * cache stays within maxBytes and maxItems.
 */
export function selectEvictionKeys(
  entries: Array<Pick<CachedVideoEntryMeta, 'cacheKey' | 'size' | 'lastAccessedAt'>>,
  incomingKey: string,
  incomingSize: number,
  maxBytes = MAX_VIDEO_CACHE_BYTES,
  maxItems = MAX_VIDEO_CACHE_ITEMS,
): { allowInsert: boolean; evictKeys: string[] } {
  if (incomingSize <= 0 || incomingSize > Math.min(maxBytes, MAX_SINGLE_VIDEO_BYTES)) {
    return { allowInsert: false, evictKeys: [] };
  }

  const others = entries
    .filter((entry) => entry.cacheKey !== incomingKey)
    .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

  let totalBytes = others.reduce((sum, entry) => sum + Math.max(0, entry.size || 0), 0);
  let totalCount = others.length;
  const evictKeys: string[] = [];

  for (const entry of others) {
    if (totalBytes + incomingSize <= maxBytes && totalCount + 1 <= maxItems) {
      break;
    }
    evictKeys.push(entry.cacheKey);
    totalBytes -= Math.max(0, entry.size || 0);
    totalCount -= 1;
  }

  const allowInsert = totalBytes + incomingSize <= maxBytes && totalCount + 1 <= maxItems;
  return { allowInsert, evictKeys };
}

export function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(0.1, bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openVideoCacheDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(VIDEO_CACHE_DB_NAME, 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(VIDEO_CACHE_STORE)) {
        const store = db.createObjectStore(VIDEO_CACHE_STORE, { keyPath: 'cacheKey' });
        store.createIndex('by_last_accessed', 'lastAccessedAt', { unique: false });
        store.createIndex('by_owner', 'ownerKey', { unique: false });
      }
    };
  });
}

async function listAllMeta(db: IDBDatabase): Promise<CachedVideoEntryMeta[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VIDEO_CACHE_STORE, 'readonly');
    const store = tx.objectStore(VIDEO_CACHE_STORE);
    const items: CachedVideoEntryMeta[] = [];
    const req = store.openCursor();
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(items);
        return;
      }
      const val = cursor.value as CachedVideoRecord;
      items.push({
        cacheKey: val.cacheKey,
        ownerKey: val.ownerKey,
        url: val.url,
        size: val.size || val.blob?.size || 0,
        mimeType: val.mimeType || 'video/mp4',
        createdAt: val.createdAt || 0,
        lastAccessedAt: val.lastAccessedAt || val.createdAt || 0,
      });
      cursor.continue();
    };
  });
}

export async function getCachedVideoBlob(url: string, ownerId?: number | null): Promise<Blob | null> {
  if (!isIndexedDbAvailable() || !url) return null;
  const cacheKey = buildVideoCacheKey(url, ownerId);
  try {
    const db = await openVideoCacheDB();
    const record = await new Promise<CachedVideoRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(VIDEO_CACHE_STORE, 'readonly');
      const req = tx.objectStore(VIDEO_CACHE_STORE).get(cacheKey);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result as CachedVideoRecord | undefined);
    });
    if (!record?.blob || record.blob.size === 0) return null;

    const now = Date.now();
    if (isVideoCacheExpired(record.createdAt, now)) {
      try {
        const deleteTx = db.transaction(VIDEO_CACHE_STORE, 'readwrite');
        deleteTx.objectStore(VIDEO_CACHE_STORE).delete(cacheKey);
      } catch {
        // Non-critical cleanup failure
      }
      return null;
    }

    // Touch lastAccessedAt in background for accurate LRU ordering
    if (now - (record.lastAccessedAt || 0) > 30_000) {
      try {
        const writeTx = db.transaction(VIDEO_CACHE_STORE, 'readwrite');
        writeTx.objectStore(VIDEO_CACHE_STORE).put({ ...record, lastAccessedAt: now });
      } catch {
        // Non-critical touch failure
      }
    }
    return record.blob;
  } catch {
    return null;
  }
}

export async function putCachedVideoBlob(url: string, blob: Blob, ownerId?: number | null): Promise<boolean> {
  if (!isIndexedDbAvailable() || !url || !blob || blob.size === 0) return false;
  if (blob.size > MAX_SINGLE_VIDEO_BYTES) return false;

  const cacheKey = buildVideoCacheKey(url, ownerId);
  const ownerKey = buildVideoOwnerKey(ownerId);
  const now = Date.now();

  try {
    const db = await openVideoCacheDB();
    const metas = await listAllMeta(db);
    const expiredKeys = selectExpiredKeys(metas, now);
    const expiredSet = new Set(expiredKeys);
    const activeMetas = metas.filter((m) => !expiredSet.has(m.cacheKey));
    const { allowInsert, evictKeys } = selectEvictionKeys(activeMetas, cacheKey, blob.size);
    if (!allowInsert) return false;
    const keysToRemove = Array.from(new Set([...expiredKeys, ...evictKeys]));

    const record: CachedVideoRecord = {
      cacheKey,
      ownerKey,
      url: normalizeVideoCacheUrl(url),
      size: blob.size,
      mimeType: blob.type || 'video/mp4',
      createdAt: now,
      lastAccessedAt: now,
      blob,
    };

    const writeOnce = (keysToDelete: string[]) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(VIDEO_CACHE_STORE, 'readwrite');
        const store = tx.objectStore(VIDEO_CACHE_STORE);
        for (const key of keysToDelete) store.delete(key);
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });

    try {
      await writeOnce(keysToRemove);
      return true;
    } catch (err: any) {
      // If browser storage quota is tight, evict the oldest half and retry once
      if (err?.name === 'QuotaExceededError') {
        const oldest = activeMetas
          .filter((m) => m.cacheKey !== cacheKey)
          .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
        const half = Array.from(
          new Set([...expiredKeys, ...oldest.slice(0, Math.max(1, Math.ceil(oldest.length / 2))).map((m) => m.cacheKey)]),
        );
        try {
          await writeOnce(half);
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
  } catch {
    return false;
  }
}

function isPlayableVideoBlob(blob: Blob, contentTypeHeader: string | null): boolean {
  if (!blob || blob.size < 1024) return false;
  const ct = (contentTypeHeader || blob.type || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
    return false;
  }
  return ct === '' || ct.startsWith('video/') || ct.includes('octet-stream');
}

function buildFetchHeaders(targetUrl: string): HeadersInit {
  const headers: Record<string, string> = {};
  if (typeof window !== 'undefined') {
    const isSameOrigin = targetUrl.startsWith('/') || targetUrl.startsWith(window.location.origin);
    if (isSameOrigin) {
      const token = getAuthSession().token;
      if (token) headers.Authorization = `Bearer ${token}`;
    }
  }
  return headers;
}

/**
 * Fetches a video in the background (deduplicated per cacheKey) and stores its
 * binary Blob in IndexedDB so subsequent playback and downloads are instant.
 */
export function prefetchVideoToCache(
  rawUrl: string,
  playUrl: string,
  ownerId?: number | null,
): Promise<Blob | null> {
  if (!isIndexedDbAvailable() || !rawUrl || !playUrl) return Promise.resolve(null);
  if (rawUrl.startsWith('blob:') || rawUrl.startsWith('data:')) return Promise.resolve(null);

  const cacheKey = buildVideoCacheKey(rawUrl, ownerId);
  const existing = inflightPrefetches.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
    try {
      const cached = await getCachedVideoBlob(rawUrl, ownerId);
      if (cached) return cached;

      const res = await fetch(playUrl, {
        signal: AbortSignal.timeout(90000),
        headers: buildFetchHeaders(playUrl),
        credentials: 'same-origin',
      });
      if (!res.ok) return null;

      const contentLength = Number(res.headers.get('content-length') || '0');
      if (!contentLength || contentLength > MAX_SINGLE_VIDEO_BYTES) {
        await res.body?.cancel();
        return null;
      }

      const blob = await res.blob();
      if (!isPlayableVideoBlob(blob, res.headers.get('content-type'))) return null;

      await putCachedVideoBlob(rawUrl, blob, ownerId);
      return blob;
    } catch {
      return null;
    } finally {
      inflightPrefetches.delete(cacheKey);
    }
  })();

  inflightPrefetches.set(cacheKey, task);
  return task;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename || 'video.mp4';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15_000);
}

function triggerServerDownload(rawUrl: string, filename: string) {
  const anchor = document.createElement('a');
  anchor.href = `/api/video/download?url=${encodeURIComponent(rawUrl)}&filename=${encodeURIComponent(filename || 'video.mp4')}`;
  anchor.download = filename || 'video.mp4';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/**
 * Downloads a video using local IndexedDB Blob cache first (0ms instant download).
 * On a miss or slow cache, hand streaming directly to the native download manager.
 */
export async function downloadVideoWithCache(
  rawUrl: string,
  playUrl: string,
  filename: string,
  ownerId?: number | null,
): Promise<'cache' | 'fetched' | 'fallback'> {
  if (!rawUrl) return 'fallback';

  // Never wait for an in-flight preview or fetch a full video into RAM on click.
  const cached = await Promise.race([
    getCachedVideoBlob(rawUrl, ownerId).catch(() => null),
    new Promise<null>(resolve => setTimeout(() => resolve(null), 250)),
  ]);
  if (cached) triggerBlobDownload(cached, filename);
  else triggerServerDownload(rawUrl, filename);
  window.dispatchEvent(new Event('video-download-requested'));
  return cached ? 'cache' : 'fallback';
}

export async function getLocalVideoCacheStats(ownerId?: number | null): Promise<LocalVideoCacheStats> {
  const empty: LocalVideoCacheStats = {
    count: 0,
    totalBytes: 0,
    maxBytes: MAX_VIDEO_CACHE_BYTES,
    maxItems: MAX_VIDEO_CACHE_ITEMS,
  };
  if (!isIndexedDbAvailable()) return empty;

  try {
    const db = await openVideoCacheDB();
    const metas = await listAllMeta(db);
    const now = Date.now();
    const expiredKeys = selectExpiredKeys(metas, now);
    if (expiredKeys.length > 0) {
      try {
        const tx = db.transaction(VIDEO_CACHE_STORE, 'readwrite');
        const store = tx.objectStore(VIDEO_CACHE_STORE);
        for (const key of expiredKeys) store.delete(key);
      } catch {
        // Non-critical background purge
      }
    }
    const expiredSet = new Set(expiredKeys);
    const ownerKey = ownerId !== undefined ? buildVideoOwnerKey(ownerId) : null;
    const filtered = metas.filter(
      (m) => !expiredSet.has(m.cacheKey) && (!ownerKey || m.ownerKey === ownerKey),
    );
    return {
      count: filtered.length,
      totalBytes: filtered.reduce((sum, m) => sum + Math.max(0, m.size || 0), 0),
      maxBytes: MAX_VIDEO_CACHE_BYTES,
      maxItems: MAX_VIDEO_CACHE_ITEMS,
    };
  } catch {
    return empty;
  }
}

export async function clearLocalVideoCache(ownerId?: number | null): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openVideoCacheDB();
    if (ownerId === undefined) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(VIDEO_CACHE_STORE, 'readwrite');
        tx.objectStore(VIDEO_CACHE_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return;
    }

    const ownerKey = buildVideoOwnerKey(ownerId);
    const metas = await listAllMeta(db);
    const keys = metas.filter((m) => m.ownerKey === ownerKey).map((m) => m.cacheKey);
    if (keys.length === 0) return;

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(VIDEO_CACHE_STORE, 'readwrite');
      const store = tx.objectStore(VIDEO_CACHE_STORE);
      for (const key of keys) store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage errors on clear
  }
}
