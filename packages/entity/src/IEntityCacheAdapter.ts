/* c8 ignore start - interface only */

import type {
  IEntityLoadKey,
  IEntityLoadValue,
  LoadPair,
} from './internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from './internal/ReadThroughEntityCache.ts';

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
   * Cache many objects fetched from the DB.
   * @param key - load key to cache
   * @param objectMap - map from load value to object to cache for the key
   */
  cacheManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>,
  ): Promise<void>;

  /**
   * Negatively cache objects that could not be found in the cache or DB.
   * @param key - load key to cache misses for
   * @param values - load values for objects reported as CacheStatus.NEGATIVE
   *                 in the cache and not found in the DB.
   */
  cacheDBMissesAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<void>;

  /**
   * Set to `true` to receive {@link cacheManyAndDBMissesAsync} calls in place of paired {@link cacheManyAsync} and
   * {@link cacheDBMissesAsync} calls. The method's presence alone does not opt in, since a proxy-based mock appears to
   * have every method.
   */
  readonly supportsCombinedCacheWrites?: true;

  /**
   * Cache objects and negatively cache database misses in one operation. Either collection may be empty.
   * @param key - load key to cache
   * @param objectMap - map from load value to object to cache for the key
   * @param missValues - load values to negatively cache for the key
   */
  cacheManyAndDBMissesAsync?<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>,
    missValues: readonly TLoadValue[],
  ): Promise<void>;

  /**
   * Invalidate the cache for objects cached by (key, value).
   * @param key - load key to invalidate
   * @param values - load values to be invalidated for the key
   */
  invalidateManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<void>;

  /**
   * Set to `true` to receive one {@link invalidateKeyValuePairsAsync} call in place of an {@link invalidateManyAsync}
   * call for each pair. The method's presence alone does not opt in, since a proxy-based mock appears to have every
   * method.
   */
  readonly supportsBatchedInvalidation?: true;

  /**
   * Invalidate the cache for objects cached by each (key, value) pair in one operation.
   * @param pairs - key-value pairs to invalidate
   */
  invalidateKeyValuePairsAsync?(
    pairs: readonly LoadPair<TFields, TIDField, any, any, any>[],
  ): Promise<void>;
}

/* c8 ignore stop - interface only */
