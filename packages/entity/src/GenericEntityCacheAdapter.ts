import nullthrows from '@expo/nullthrows';
import invariant from 'invariant';

import type { EntityCacheAdapterFillResult, IEntityCacheAdapter } from './IEntityCacheAdapter.ts';
import type {
  EntityGenericCacherFillResult,
  IEntityGenericCacher,
} from './IEntityGenericCacher.ts';
import type {
  EntityLoadKeyValuePair,
  IEntityLoadKey,
  IEntityLoadValue,
} from './internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from './internal/ReadThroughEntityCache.ts';
import { CacheStatus } from './internal/ReadThroughEntityCache.ts';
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

  public async cacheHitsAndMissesAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>,
    missValues: readonly TLoadValue[],
    loadResults: ReadonlyMap<TLoadValue, CacheLoadResult<TFields>> | undefined,
  ): Promise<EntityCacheAdapterFillResult<TLoadValue>> {
    const fillTokens = loadResults ? new Map<string, unknown>() : undefined;
    const makeCacheKey = (value: TLoadValue): string => {
      const cacheKey = this.genericCacher.makeCacheKeyForStorage(key, value);
      const loadResult = loadResults?.get(value);
      if (loadResult?.status === CacheStatus.MISS && loadResult.fillToken !== undefined) {
        fillTokens!.set(cacheKey, loadResult.fillToken);
      }
      return cacheKey;
    };
    const fillResult = await this.genericCacher.cacheHitsAndMissesAsync(
      mapKeys(objectMap, makeCacheKey),
      missValues.map(makeCacheKey),
      fillTokens,
    );
    // A reply without skippedCacheKeys, such as a Redis reply from a cacher typed as any, skipped
    // nothing
    const skippedCacheKeys =
      (fillResult as Partial<EntityGenericCacherFillResult> | undefined)?.skippedCacheKeys ?? [];
    if (skippedCacheKeys.length === 0) {
      return { skippedValues: [] };
    }
    const valuesByCacheKey = new Map(
      [...objectMap.keys(), ...missValues].map((value) => [
        this.genericCacher.makeCacheKeyForStorage(key, value),
        value,
      ]),
    );
    return {
      skippedValues: skippedCacheKeys.map((cacheKey) => nullthrows(valuesByCacheKey.get(cacheKey))),
    };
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
