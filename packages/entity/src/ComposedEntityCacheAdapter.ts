import nullthrows from '@expo/nullthrows';

import type { IEntityCacheAdapter } from './IEntityCacheAdapter.ts';
import type {
  EntityLoadKeyValuePair,
  IEntityLoadKey,
  IEntityLoadValue,
} from './internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from './internal/ReadThroughEntityCache.ts';
import { CacheStatus } from './internal/ReadThroughEntityCache.ts';
import { runEachThenRethrowFirstAsync } from './internal/promiseUtils.ts';

/**
 * A IEntityCacheAdapter that composes other IEntityCacheAdapter instances.
 */
export class ComposedEntityCacheAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> implements IEntityCacheAdapter<TFields, TIDField> {
  /**
   * @param cacheAdapters - list of cache adapters to compose in order of precedence.
   *                        Earlier cache adapters are read from first and written to (including invalidations) last.
   *                        Typically, caches closer to the application should be ordered before caches closer to the database.
   *                        A lower layer cache is closer to the database, while a higher layer cache is closer to the application.
   */
  constructor(private readonly cacheAdapters: IEntityCacheAdapter<TFields, TIDField>[]) {}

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

    // Backfill higher layers from lower layers, writing lower layers first. Skip the lowest read
    // layer (length - 1) and any unread layers below it because no lower layer was read for them.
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

      const promises = [];
      if (hitsToCache.size > 0) {
        promises.push(cacheAdapter.cacheManyAsync(key, hitsToCache));
      }
      if (negativesToCache.length > 0) {
        promises.push(cacheAdapter.cacheDBMissesAsync(key, negativesToCache));
      }
      await Promise.all(promises);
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

  public async invalidateKeyValuePairsAsync(
    pairs: readonly EntityLoadKeyValuePair<TFields, TIDField>[],
  ): Promise<void> {
    // Invalidate lower layers first so a concurrent read cannot refill a higher layer from a stale
    // lower one, and continue through higher layers even if a lower layer fails
    await runEachThenRethrowFirstAsync(
      [...this.cacheAdapters]
        .reverse()
        .map((cacheAdapter) => () => cacheAdapter.invalidateKeyValuePairsAsync(pairs)),
    );
  }
}
