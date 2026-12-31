/* c8 ignore start - interface only */

import type { IEntityLoadKey, IEntityLoadValue } from './internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from './internal/ReadThroughEntityCache.ts';

/**
 * What a cacher returns from cacheHitsAndMissesAsync.
 */
export interface EntityGenericCacherFillResult {
  /**
   * Cache keys that the cacher did not cache.
   */
  readonly skippedCacheKeys: readonly string[];
}

/**
 * A generic cacher stores and loads key-value pairs. It also supports negative caching - it stores the absence
 * of keys that don't exist in the backing datastore. It is also responsible for cache key creation.
 */
export interface IEntityGenericCacher<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> {
  /**
   * Load many keys from the cache. Return info in a format that is useful for read-through caching and
   * negative caching.
   *
   * @param keys - cache keys to load
   */
  loadManyAsync(keys: readonly string[]): Promise<ReadonlyMap<string, CacheLoadResult<TFields>>>;

  /**
   * Cache objects for specified keys and negatively cache keys not found in the backing datastore.
   * Subsequent loads for negatively cached keys (without calling invalidate) may return a negative
   * CacheLoadResult.
   *
   * @param objectMap - map from cache key to object to cache for key
   * @param missKeys - cache keys to cache negatively
   * @param fillTokens - map from cache key to the fillToken that its load returned with a miss, or
   * undefined when no miss had one. A cacher that wraps another must pass this through.
   * @returns the cache keys that it did not cache. A cacher that wraps another must pass them through.
   */
  cacheHitsAndMissesAsync(
    objectMap: ReadonlyMap<string, Readonly<TFields>>,
    missKeys: readonly string[],
    fillTokens: ReadonlyMap<string, unknown> | undefined,
  ): Promise<EntityGenericCacherFillResult>;

  /**
   * Invalidate specified keys in cache. Subsequent loads for these keys may return a cache miss.
   *
   * @param keys - keys to invalidate
   */
  invalidateManyAsync(keys: readonly string[]): Promise<void>;

  /**
   * Create a cache key for a load key and load value of an object being cached (or negatively cached).
   *
   * @param key - load key of the cache key
   * @param value - load value of the cache key
   */
  makeCacheKeyForStorage<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    value: TLoadValue,
  ): string;

  /**
   * Create a cache key for a load key and load values of an object being invalidated. This is separate
   * from makeCacheKeyForStorage because invalidation can optionally be configured to invalidate a larger set of keys than
   * the one for just the current cache version, which can be useful for things like push safety.
   *
   * @param key - load key for the cache keys
   * @param value - load value for the cache keys
   */
  makeCacheKeysForInvalidation<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    value: TLoadValue,
  ): readonly string[];
}

/* c8 ignore stop - interface only */
