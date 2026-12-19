export const DEFAULT_CACHE_TTL_MS = 60_000;
export const SHORT_CACHE_TTL_MS = 30_000;

let owner: string | null = null;
let generation = 0;
const values = new Map<string, { data: unknown; expires: number; version: number }>();
const requests = new Map<string, Promise<unknown>>();

function readToken(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null;
  } catch {
    return null;
  }
}

function syncOwner() {
  const token = readToken();
  if (owner !== token) {
    owner = token;
    invalidateAdminCache();
  }
}

/**
 * Invalidate all admin cache entries, or only entries matching any given URL prefix.
 * Bumps `generation` so in-flight pre-mutation requests never overwrite fresh state.
 */
export function invalidateAdminCache(prefixes?: string[]) {
  generation++;
  if (!prefixes || prefixes.length === 0) {
    values.clear();
    requests.clear();
    return;
  }
  for (const key of Array.from(values.keys())) {
    if (prefixes.some(prefix => key.startsWith(prefix))) {
      values.delete(key);
    }
  }
  for (const key of Array.from(requests.keys())) {
    if (prefixes.some(prefix => key.startsWith(prefix))) {
      requests.delete(key);
    }
  }
}

/** Returns cached data only if still within TTL. */
export function getAdminCached<T>(key: string): T | undefined {
  syncOwner();
  const entry = values.get(key);
  return entry && entry.expires > Date.now() ? (entry.data as T) : undefined;
}

/** Returns last known cached data even if past TTL (for 0ms SWR hydration). Cleared on mutation or account switch. */
export function getAdminStale<T>(key: string): T | undefined {
  syncOwner();
  const entry = values.get(key);
  return entry ? (entry.data as T) : undefined;
}

export function cachedAdminGet<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: { ttlMs?: number; force?: boolean } = {},
): Promise<T> {
  syncOwner();
  const { ttlMs = DEFAULT_CACHE_TTL_MS, force = false } = options;

  if (!force) {
    const cached = getAdminCached<T>(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = requests.get(key);
    if (pending) return pending as Promise<T>;
  }

  const version = generation;
  const token = owner;
  const request = fetcher()
    .then(data => {
      // A pre-mutation or previous-account response must never refill the cache.
      if (version === generation && token === readToken()) {
        values.set(key, { data, expires: Date.now() + ttlMs, version });
      }
      return data;
    })
    .finally(() => {
      if (requests.get(key) === request) requests.delete(key);
    });

  requests.set(key, request);
  return request;
}
