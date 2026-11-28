type CacheEntry<T> = {
  expiresAt: number;
  promise: Promise<T>;
};

export const createQueryCache = (maxEntries = 250) => {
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

    const now = Date.now();
    const existing = cache.get(key) as CacheEntry<T> | undefined;
    if (existing && existing.expiresAt > now) {
      cache.delete(key);
      cache.set(key, existing);
      return existing.promise;
    }
    if (existing) cache.delete(key);

    prune(now);
    const promise = loader().catch((error) => {
      if (cache.get(key)?.promise === promise) cache.delete(key);
      throw error;
    });
    cache.set(key, { expiresAt: now + ttlMs, promise });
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
