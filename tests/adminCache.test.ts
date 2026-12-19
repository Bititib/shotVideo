import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cachedAdminGet,
  getAdminCached,
  getAdminStale,
  invalidateAdminCache,
} from '../client/src/api/adminCache.js';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
    clear: () => { storage.clear(); },
  },
  configurable: true,
});

beforeEach(() => {
  storage.clear();
  storage.set('token', 'admin-token-1');
  invalidateAdminCache();
  vi.useRealTimers();
});

describe('adminCache SWR & targeted invalidation', () => {
  it('reuses fresh cache within TTL and deduplicates concurrent in-flight requests', async () => {
    const fetcher = vi.fn(async () => ({ items: [1, 2, 3] }));

    const [a, b] = await Promise.all([
      cachedAdminGet('/admin/models', fetcher, { ttlMs: 60_000 }),
      cachedAdminGet('/admin/models', fetcher, { ttlMs: 60_000 }),
    ]);
    expect(a).toEqual({ items: [1, 2, 3] });
    expect(b).toEqual({ items: [1, 2, 3] });
    expect(fetcher).toHaveBeenCalledTimes(1);

    const c = await cachedAdminGet('/admin/models', fetcher, { ttlMs: 60_000 });
    expect(c).toEqual({ items: [1, 2, 3] });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps stale data readable for 0ms SWR hydration after TTL expires and bypasses cache on force=true', async () => {
    vi.useFakeTimers();
    let seq = 0;
    const fetcher = vi.fn(async () => ({ rev: ++seq }));

    await cachedAdminGet('/admin/dashboard?days=14', fetcher, { ttlMs: 30_000 });
    expect(getAdminCached('/admin/dashboard?days=14')).toEqual({ rev: 1 });

    // Force refresh bypasses fresh TTL
    const forced = await cachedAdminGet('/admin/dashboard?days=14', fetcher, { ttlMs: 30_000, force: true });
    expect(forced).toEqual({ rev: 2 });
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Advance past TTL: fresh cache expires, stale data remains available for instant SWR paint
    vi.advanceTimersByTime(31_000);
    expect(getAdminCached('/admin/dashboard?days=14')).toBeUndefined();
    expect(getAdminStale('/admin/dashboard?days=14')).toEqual({ rev: 2 });

    const revalidated = await cachedAdminGet('/admin/dashboard?days=14', fetcher, { ttlMs: 30_000 });
    expect(revalidated).toEqual({ rev: 3 });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('invalidates only targeted prefixes without wiping unrelated caches', async () => {
    await cachedAdminGet('/admin/gemini-keys', async () => ({ keys: ['k1'] }));
    await cachedAdminGet('/admin/models', async () => ({ models: ['m1'] }));

    invalidateAdminCache(['/admin/gemini-keys']);

    expect(getAdminStale('/admin/gemini-keys')).toBeUndefined();
    expect(getAdminCached('/admin/models')).toEqual({ models: ['m1'] });
  });

  it('wipes all caches immediately when the logged-in account token changes', async () => {
    await cachedAdminGet('/admin/models', async () => ({ models: ['m1'] }));
    expect(getAdminCached('/admin/models')).toEqual({ models: ['m1'] });

    storage.set('token', 'admin-token-2');
    expect(getAdminCached('/admin/models')).toBeUndefined();
    expect(getAdminStale('/admin/models')).toBeUndefined();
  });
});
