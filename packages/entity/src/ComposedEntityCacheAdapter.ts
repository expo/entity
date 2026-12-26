import nullthrows from '@expo/nullthrows';

import type { IEntityCacheAdapter } from './IEntityCacheAdapter.ts';
import {
  cacheManyAndDBMissesInAdapterAsync,
  invalidateKeyValuePairsInAdapterAsync,
} from './internal/EntityCacheWriteUtils.ts';
import type {
  IEntityLoadKey,
  IEntityLoadValue,
  LoadPair,
} from './internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from './internal/ReadThroughEntityCache.ts';
import { CacheStatus } from './internal/ReadThroughEntityCache.ts';

/**
 * A IEntityCacheAdapter that composes other IEntityCacheAdapter instances.
 */
export class ComposedEntityCacheAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> implements IEntityCacheAdapter<TFields, TIDField> {
  public readonly supportsCombinedCacheWrites?: true;
  public readonly supportsBatchedInvalidation?: true;

  /**
   * @param cacheAdapters - list of cache adapters to compose in order of precedence.
   *                        Earlier cache adapters are read from first and written to (including invalidations) last.
   *                        Typically, caches closer to the application should be ordered before caches closer to the database.
   *                        A lower layer cache is closer to the database, while a higher layer cache is closer to the application.
   */
  constructor(private readonly cacheAdapters: IEntityCacheAdapter<TFields, TIDField>[]) {
    // Enable batching only for this exact class, since batched calls would bypass the unbatched
    // methods that a subclass overrides
    if (new.target === ComposedEntityCacheAdapter) {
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
    const retMap = key.vendNewLoadValueMap<CacheLoadResult<TFields>>();
    // Has an entry for each cache adapter that was read
    const fulfilledValuesByCacheIndex: TLoadValue[][] = [];

    let unfulfilledValues = values;
    for (let i = 0; i < this.cacheAdapters.length; i++) {
      const cacheAdapter = nullthrows(this.cacheAdapters[i]);
      const cacheResultsFromAdapter = await cacheAdapter.loadManyAsync(key, unfulfilledValues);

      const fulfilledValues: TLoadValue[] = [];
      const newUnfulfilledValues: TLoadValue[] = [];
      for (const [value, cacheResult] of cacheResultsFromAdapter) {
        if (cacheResult.status === CacheStatus.MISS) {
          newUnfulfilledValues.push(value);
        } else {
          retMap.set(value, cacheResult);
          fulfilledValues.push(value);
        }
      }
      fulfilledValuesByCacheIndex.push(fulfilledValues);
      unfulfilledValues = newUnfulfilledValues;
      if (unfulfilledValues.length === 0) {
        break;
      }
    }

    // Recache values from lower layers that were not found in higher layers
    // Write to lower layers first, starting above the lowest layer that was read
    for (let i = fulfilledValuesByCacheIndex.length - 2; i >= 0; i--) {
      const cacheAdapter = nullthrows(this.cacheAdapters[i]);
      const hitsToCache = key.vendNewLoadValueMap<Readonly<TFields>>();
      const negativesToCache: TLoadValue[] = [];

      // Loop over all lower layer caches to collect hits and misses
      for (let j = i + 1; j < fulfilledValuesByCacheIndex.length; j++) {
        const fulfilledValues = nullthrows(fulfilledValuesByCacheIndex[j]);
        fulfilledValues.forEach((value) => {
          const cacheResult = nullthrows(retMap.get(value));
          if (cacheResult.status === CacheStatus.HIT) {
            hitsToCache.set(value, cacheResult.item);
          } else if (cacheResult.status === CacheStatus.NEGATIVE) {
            negativesToCache.push(value);
          }
        });
      }

      if (hitsToCache.size > 0 && negativesToCache.length > 0) {
        await cacheManyAndDBMissesInAdapterAsync(cacheAdapter, key, hitsToCache, negativesToCache);
      } else if (hitsToCache.size > 0) {
        await cacheAdapter.cacheManyAsync(key, hitsToCache);
      } else if (negativesToCache.length > 0) {
        await cacheAdapter.cacheDBMissesAsync(key, negativesToCache);
      }
    }

    for (const value of unfulfilledValues) {
      retMap.set(value, { status: CacheStatus.MISS });
    }

    return retMap;
  }

  public async cacheManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>): Promise<void> {
    // write to lower layers first
    for (let i = this.cacheAdapters.length - 1; i >= 0; i--) {
      const cacheAdapter = nullthrows(this.cacheAdapters[i]);
      await cacheAdapter.cacheManyAsync(key, objectMap);
    }
  }

  public async cacheDBMissesAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, values: readonly TLoadValue[]): Promise<void> {
    // write to lower layers first
    for (let i = this.cacheAdapters.length - 1; i >= 0; i--) {
      const cacheAdapter = nullthrows(this.cacheAdapters[i]);
      await cacheAdapter.cacheDBMissesAsync(key, values);
    }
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
    // write to lower layers first
    for (let i = this.cacheAdapters.length - 1; i >= 0; i--) {
      const cacheAdapter = nullthrows(this.cacheAdapters[i]);
      await cacheManyAndDBMissesInAdapterAsync(cacheAdapter, key, objectMap, missValues);
    }
  }

  public async invalidateManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, values: readonly TLoadValue[]): Promise<void> {
    // Invalidate lower layers first, continuing to higher layers when one fails
    const errors: unknown[] = [];
    for (let i = this.cacheAdapters.length - 1; i >= 0; i--) {
      try {
        await nullthrows(this.cacheAdapters[i]).invalidateManyAsync(key, values);
      } catch (e) {
        errors.push(e);
      }
    }
    if (errors.length > 0) {
      throw errors[0];
    }
  }

  public async invalidateKeyValuePairsAsync(
    pairs: readonly LoadPair<TFields, TIDField, any, any, any>[],
  ): Promise<void> {
    // Invalidate lower layers first, continuing to higher layers when one fails
    const errors: unknown[] = [];
    for (let i = this.cacheAdapters.length - 1; i >= 0; i--) {
      try {
        await invalidateKeyValuePairsInAdapterAsync(nullthrows(this.cacheAdapters[i]), pairs);
      } catch (e) {
        errors.push(e);
      }
    }
    if (errors.length > 0) {
      throw errors[0];
    }
  }
}
