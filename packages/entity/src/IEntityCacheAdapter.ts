/* c8 ignore start - interface only */

import type {
  EntityLoadKeyValuePair,
  IEntityLoadKey,
  IEntityLoadValue,
} from './internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from './internal/ReadThroughEntityCache.ts';

/**
 * What a cache adapter returns from cacheHitsAndMissesAsync.
 */
export interface EntityCacheAdapterFillResult<TLoadValue> {
  /**
   * Load values that the cache adapter did not cache.
   */
  readonly skippedValues: readonly TLoadValue[];
}

/**
 * A cache adapter is an interface by which objects can be
 * cached, fetched from cache, and removed from cache (invalidated).
 */
export interface IEntityCacheAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> {
  /**
   * Load many objects from cache.
   * @param key - load key to load
   * @param values - load values to load for the key
   * @returns map from all load values to a CacheLoadResult for that value
   */
  loadManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<ReadonlyMap<TLoadValue, CacheLoadResult<TFields>>>;

  /**
   * Cache objects fetched from the database and negatively cache load values not found in the database.
   * @param key - load key to cache
   * @param objectMap - map from load value to object to cache for the key
   * @param missValues - load values not found in the database to negatively cache
   * @param loadResults - results of the loadManyAsync call whose misses these are, or undefined when
   * no miss had a fillToken. A cache adapter that wraps another must pass this through.
   * @returns the load values that it did not cache. A cache adapter that wraps another must pass them
   * through.
   */
  cacheHitsAndMissesAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>,
    missValues: readonly TLoadValue[],
    loadResults: ReadonlyMap<TLoadValue, CacheLoadResult<TFields>> | undefined,
  ): Promise<EntityCacheAdapterFillResult<TLoadValue>>;

  /**
   * Invalidate the cache for objects cached by each `(key, value)` pair.
   * Pairs may repeat and may span different load keys.
   * @param pairs - key-value pairs to invalidate
   */
  invalidateKeyValuePairsAsync(
    pairs: readonly EntityLoadKeyValuePair<TFields, TIDField>[],
  ): Promise<void>;
}

/* c8 ignore stop - interface only */
