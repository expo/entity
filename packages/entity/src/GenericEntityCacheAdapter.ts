import invariant from 'invariant';

import type { IEntityCacheAdapter } from './IEntityCacheAdapter.ts';
import type { IEntityGenericCacher } from './IEntityGenericCacher.ts';
import type {
  EntityLoadKeyValuePair,
  IEntityLoadKey,
  IEntityLoadValue,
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
  constructor(private readonly genericCacher: IEntityGenericCacher<TFields, TIDField>) {}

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

  public async invalidateKeyValuePairsAsync(
    pairs: readonly EntityLoadKeyValuePair<TFields, TIDField>[],
  ): Promise<void> {
    const keys = new Set<string>();
    let firstFailure: { error: unknown } | undefined;
    for (const [key, value] of pairs) {
      try {
        for (const cacheKey of this.genericCacher.makeCacheKeysForInvalidation(key, value)) {
          keys.add(cacheKey);
        }
      } catch (e) {
        firstFailure ??= { error: e };
      }
    }
    if (keys.size > 0) {
      try {
        await this.genericCacher.invalidateManyAsync([...keys]);
      } catch (e) {
        firstFailure ??= { error: e };
      }
    }
    if (firstFailure) {
      throw firstFailure.error;
    }
  }
}
