type CacheEntry<T> = {
  expiresAt: number;
  promise: Promise<T>;
};

const MIN_IN_FLIGHT_GRACE_MS = 30_000;

export const createQueryCache = (maxEntries = 250, now: () => number = Date.now) => {
  const cache = new Map<string, CacheEntry<unknown>>();

  const prune = (now: number) => {
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(key);
    }
    while (cache.size >= maxEntries) {
      const oldest = cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  const get = <T>(key: string, loader: () => Promise<T>, ttlMs = 15000): Promise<T> => {
    if (ttlMs <= 0 || maxEntries <= 0) return loader();

    const timestamp = now();
    const existing = cache.get(key) as CacheEntry<T> | undefined;
    if (existing && existing.expiresAt > timestamp) {
      cache.delete(key);
      cache.set(key, existing);
      return existing.promise;
    }
    if (existing) cache.delete(key);

    prune(timestamp);
    const promise = loader()
      .then((value) => {
        const entry = cache.get(key);
        if (entry?.promise === promise) entry.expiresAt = now() + ttlMs;
        return value;
      })
      .catch((error) => {
        if (cache.get(key)?.promise === promise) cache.delete(key);
        throw error;
      });
    // Keep slow requests deduplicated for a finite grace period; a hung loader can still be retried.
    cache.set(key, { expiresAt: timestamp + Math.max(ttlMs, MIN_IN_FLIGHT_GRACE_MS), promise });
    return promise;
  };

  return {
    get,
    invalidate: (...keys: string[]) => keys.forEach((key) => cache.delete(key)),
    clear: () => cache.clear(),
    size: () => cache.size,
  };
};

const queryCache = createQueryCache();

export const getCachedQuery = queryCache.get;

export const invalidateCachedQueries = queryCache.invalidate;
