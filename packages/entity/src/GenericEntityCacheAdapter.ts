import invariant from 'invariant';

import type { IEntityCacheAdapter } from './IEntityCacheAdapter.ts';
import type { IEntityGenericCacher } from './IEntityGenericCacher.ts';
import type { IEntityLoadKey, IEntityLoadValue } from './internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from './internal/ReadThroughEntityCache.ts';
import { mapKeys } from './utils/collections/maps.ts';

/**
 * A standard IEntityCacheAdapter that coordinates caching through an IEntityGenericCacher.
 */
export class GenericEntityCacheAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> implements IEntityCacheAdapter<TFields, TIDField> {
  constructor(private readonly genericCacher: IEntityGenericCacher<TFields, TIDField>) {}

  public async loadManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<ReadonlyMap<TLoadValue, CacheLoadResult<TFields>>> {
    const cacheKeyToFieldValueMapping = new Map<string, TLoadValue>();
    for (const value of values) {
      const cacheKey = this.genericCacher.makeCacheKeyForStorage(key, value);
      const existingValue = cacheKeyToFieldValueMapping.get(cacheKey);
      if (existingValue !== undefined) {
        invariant(
          existingValue.serialize() === value.serialize(),
          'Cache key collision: %s and %s both map to cache key %s',
          existingValue,
          value,
          cacheKey,
        );
      } else {
        cacheKeyToFieldValueMapping.set(cacheKey, value);
      }
    }
    const cacheResults = await this.genericCacher.loadManyAsync(
      Array.from(cacheKeyToFieldValueMapping.keys()),
    );

    const result = key.vendNewLoadValueMap<CacheLoadResult<TFields>>();
    for (const [cacheKey, cacheResult] of cacheResults) {
      const fieldValue = cacheKeyToFieldValueMapping.get(cacheKey);
      invariant(
        fieldValue !== undefined,
        'Unspecified cache key %s returned from generic cacher',
        cacheKey,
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

  public async invalidateManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, values: readonly TLoadValue[]): Promise<void> {
    await this.genericCacher.invalidateManyAsync(
      values.flatMap((value) => this.genericCacher.makeCacheKeysForInvalidation(key, value)),
    );
  }
}
