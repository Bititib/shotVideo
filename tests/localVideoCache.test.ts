import { describe, expect, it } from 'vitest';
import {
  buildVideoCacheKey,
  formatCacheBytes,
  isVideoCacheExpired,
  MAX_SINGLE_VIDEO_BYTES,
  MAX_VIDEO_CACHE_AGE_MS,
  selectEvictionKeys,
  selectExpiredKeys,
} from '../client/src/utils/localVideoCache';

describe('localVideoCache', () => {
  it('builds isolated cache keys per user and normalizes URLs', () => {
    expect(buildVideoCacheKey('/uploads/v1.mp4', 42)).toBe('u:42::/uploads/v1.mp4');
    expect(buildVideoCacheKey('/uploads/v1.mp4', null)).toBe('guest::/uploads/v1.mp4');
    expect(buildVideoCacheKey('  /uploads/v1.mp4  ', 7)).toBe('u:7::/uploads/v1.mp4');
  });

  it('evicts least-recently-accessed entries when byte budget is exceeded', () => {
    const entries = [
      { cacheKey: 'a', size: 200, lastAccessedAt: 100 },
      { cacheKey: 'b', size: 200, lastAccessedAt: 300 },
      { cacheKey: 'c', size: 200, lastAccessedAt: 200 },
    ];
    const plan = selectEvictionKeys(entries, 'd', 250, 500, 10);
    expect(plan.allowInsert).toBe(true);
    // Oldest (a=100, then c=200) must be evicted so b(200) + d(250) <= 500
    expect(plan.evictKeys).toEqual(['a', 'c']);
  });

  it('evicts oldest entry when item count limit is reached', () => {
    const entries = [
      { cacheKey: 'a', size: 10, lastAccessedAt: 50 },
      { cacheKey: 'b', size: 10, lastAccessedAt: 100 },
    ];
    const plan = selectEvictionKeys(entries, 'c', 10, 1000, 2);
    expect(plan.allowInsert).toBe(true);
    expect(plan.evictKeys).toEqual(['a']);
  });

  it('rejects oversized single videos without evicting existing entries', () => {
    const entries = [{ cacheKey: 'a', size: 100, lastAccessedAt: 10 }];
    const plan = selectEvictionKeys(entries, 'huge', MAX_SINGLE_VIDEO_BYTES + 1);
    expect(plan.allowInsert).toBe(false);
    expect(plan.evictKeys).toEqual([]);
  });

  it('formats byte sizes cleanly', () => {
    expect(formatCacheBytes(0)).toBe('0 MB');
    expect(formatCacheBytes(512 * 1024)).toBe('512 KB');
    expect(formatCacheBytes(12.5 * 1024 * 1024)).toBe('12.5 MB');
  });

  it('expires cached videos older than 3 days', () => {
    const now = 1_700_000_000_000;
    expect(isVideoCacheExpired(now - MAX_VIDEO_CACHE_AGE_MS + 1000, now)).toBe(false);
    expect(isVideoCacheExpired(now - MAX_VIDEO_CACHE_AGE_MS, now)).toBe(true);
    expect(isVideoCacheExpired(0, now)).toBe(true);

    const expired = selectExpiredKeys(
      [
        { cacheKey: 'fresh', createdAt: now - 60_000 },
        { cacheKey: 'old', createdAt: now - MAX_VIDEO_CACHE_AGE_MS - 1 },
      ],
      now,
    );
    expect(expired).toEqual(['old']);
  });
});
