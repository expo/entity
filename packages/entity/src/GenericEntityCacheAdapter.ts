import invariant from 'invariant';

import type { IEntityCacheAdapter } from './IEntityCacheAdapter.ts';
import type { IEntityGenericCacher } from './IEntityGenericCacher.ts';
import { cacheManyAndDBMissesInCacherAsync } from './internal/EntityCacheWriteUtils.ts';
import type {
  IEntityLoadKey,
  IEntityLoadValue,
  LoadPair,
} from './internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from './internal/ReadThroughEntityCache.ts';
import { mapKeys } from './utils/collections/maps.ts';

/**
 * A standard IEntityCacheAdapter that coordinates caching through an IEntityGenericCacher.
 */
export class GenericEntityCacheAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> implements IEntityCacheAdapter<TFields, TIDField> {
  public readonly supportsCombinedCacheWrites?: true;
  public readonly supportsBatchedInvalidation?: true;

  constructor(private readonly genericCacher: IEntityGenericCacher<TFields, TIDField>) {
    // Enable batching only for this exact class, since batched calls would bypass the unbatched
    // methods that a subclass overrides
    if (new.target === GenericEntityCacheAdapter) {
      this.supportsCombinedCacheWrites = true;
      this.supportsBatchedInvalidation = true;
    }
  }

  public async loadManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<ReadonlyMap<TLoadValue, CacheLoadResult<TFields>>> {
    const redisCacheKeyToFieldValueMapping = new Map(
      values.map((value) => [this.genericCacher.makeCacheKeyForStorage(key, value), value]),
    );
    const cacheResults = await this.genericCacher.loadManyAsync(
      Array.from(redisCacheKeyToFieldValueMapping.keys()),
    );

    const result = key.vendNewLoadValueMap<CacheLoadResult<TFields>>();
    for (const [redisCacheKey, cacheResult] of cacheResults) {
      const fieldValue = redisCacheKeyToFieldValueMapping.get(redisCacheKey);
      invariant(
        fieldValue !== undefined,
        'Unspecified cache key %s returned from generic cacher',
        redisCacheKey,
      );
      result.set(fieldValue, cacheResult);
    }
    return result;
  }

  public async cacheManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>): Promise<void> {
    await this.genericCacher.cacheManyAsync(
      mapKeys(objectMap, (value) => this.genericCacher.makeCacheKeyForStorage(key, value)),
    );
  }

  public async cacheDBMissesAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, values: readonly TLoadValue[]): Promise<void> {
    await this.genericCacher.cacheDBMissesAsync(
      values.map((value) => this.genericCacher.makeCacheKeyForStorage(key, value)),
    );
  }

  public async cacheManyAndDBMissesAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>,
    missValues: readonly TLoadValue[],
  ): Promise<void> {
    await cacheManyAndDBMissesInCacherAsync(
      this.genericCacher,
      mapKeys(objectMap, (value) => this.genericCacher.makeCacheKeyForStorage(key, value)),
      missValues.map((value) => this.genericCacher.makeCacheKeyForStorage(key, value)),
    );
  }

  public async invalidateManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, values: readonly TLoadValue[]): Promise<void> {
    await this.genericCacher.invalidateManyAsync(
      values.flatMap((value) => this.genericCacher.makeCacheKeysForInvalidation(key, value)),
    );
  }

  public async invalidateKeyValuePairsAsync(
    pairs: readonly LoadPair<TFields, TIDField, any, any, any>[],
  ): Promise<void> {
    await this.genericCacher.invalidateManyAsync(
      pairs.flatMap(([key, value]) => this.genericCacher.makeCacheKeysForInvalidation(key, value)),
    );
  }
}
