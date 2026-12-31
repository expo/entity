import nullthrows from '@expo/nullthrows';

import type { EntityCacheAdapterFillResult, IEntityCacheAdapter } from './IEntityCacheAdapter.ts';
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
    const missResultsByCacheIndex: ReadonlyMap<TLoadValue, CacheLoadResult<TFields>>[] = [];

    let unfulfilledValues = values;
    for (let i = 0; i < this.cacheAdapters.length; i++) {
      const cacheAdapter = nullthrows(this.cacheAdapters[i]);
      const cacheResultsFromAdapter = await cacheAdapter.loadManyAsync(key, unfulfilledValues);

      const fulfilledValues: TLoadValue[] = [];
      const newUnfulfilledValues: TLoadValue[] = [];
      const missResults = key.vendNewLoadValueMap<CacheLoadResult<TFields>>();
      for (const [value, cacheResult] of cacheResultsFromAdapter) {
        if (cacheResult.status === CacheStatus.MISS) {
          newUnfulfilledValues.push(value);
          missResults.set(value, cacheResult);
        } else {
          retMap.set(value, cacheResult);
          fulfilledValues.push(value);
        }
      }
      fulfilledValuesByCacheIndex.push(fulfilledValues);
      missResultsByCacheIndex.push(missResults);
      unfulfilledValues = newUnfulfilledValues;
      if (unfulfilledValues.length === 0) {
        break;
      }
    }

    // Backfill higher layers from lower layers, writing lower layers first. Skip the lowest read
    // layer (length - 1) and any unread layers below it because no lower layer was read for them.
    // Values that a layer skips stay out of the layers above it
    const skippedInBackfill = key.vendNewLoadValueMap<true>();
    for (let i = fulfilledValuesByCacheIndex.length - 2; i >= 0; i--) {
      const cacheAdapter = nullthrows(this.cacheAdapters[i]);
      const hitsToCache = key.vendNewLoadValueMap<Readonly<TFields>>();
      const negativesToCache: TLoadValue[] = [];

      // Loop over all lower layer caches to collect hits and misses
      for (let j = i + 1; j < fulfilledValuesByCacheIndex.length; j++) {
        const fulfilledValues = nullthrows(fulfilledValuesByCacheIndex[j]);
        fulfilledValues.forEach((value) => {
          if (skippedInBackfill.size > 0 && skippedInBackfill.has(value)) {
            return;
          }
          const cacheResult = nullthrows(retMap.get(value));
          if (cacheResult.status === CacheStatus.HIT) {
            hitsToCache.set(value, cacheResult.item);
          } else if (cacheResult.status === CacheStatus.NEGATIVE) {
            negativesToCache.push(value);
          }
        });
      }

      if (hitsToCache.size > 0 || negativesToCache.length > 0) {
        const fillResult = await cacheAdapter.cacheHitsAndMissesAsync(
          key,
          hitsToCache,
          negativesToCache,
          missResultsByCacheIndex[i],
        );
        for (const value of getSkippedValues<TLoadValue>(fillResult)) {
          skippedInBackfill.set(value, true);
        }
      }
    }

    // A miss carries the miss result of every layer, so that each layer's fill gets its own back
    for (const value of unfulfilledValues) {
      const layerMissResults = missResultsByCacheIndex.map((missResults) => missResults.get(value));
      retMap.set(
        value,
        layerMissResults.some(
          (missResult) =>
            missResult?.status === CacheStatus.MISS && missResult.fillToken !== undefined,
        )
          ? { status: CacheStatus.MISS, fillToken: layerMissResults }
          : { status: CacheStatus.MISS, fillToken: undefined },
      );
    }

    return retMap;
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
    // Write lower layers first so a rejected lower-layer write does not populate higher layers,
    // and a concurrent invalidation after a lower layer is written leaves already-written lower
    // layers clean rather than letting them refill higher layers later
    const skipped = key.vendNewLoadValueMap<true>();
    for (let i = this.cacheAdapters.length - 1; i >= 0; i--) {
      const cacheAdapter = nullthrows(this.cacheAdapters[i]);
      const adapterLoadResults = loadResults
        ? key.vendNewLoadValueMap<CacheLoadResult<TFields>>()
        : undefined;
      for (const [value, loadResult] of loadResults ?? []) {
        const adapterLoadResult =
          loadResult.status === CacheStatus.MISS && Array.isArray(loadResult.fillToken)
            ? loadResult.fillToken[i]
            : undefined;
        if (adapterLoadResult) {
          adapterLoadResults!.set(value, adapterLoadResult);
        }
      }
      // Values that a lower layer skipped, such as a fill after an invalidation, stay out of this one
      let objectsToCache = objectMap;
      let missValuesToCache = missValues;
      if (skipped.size > 0) {
        const unskippedObjects = key.vendNewLoadValueMap<Readonly<TFields>>();
        for (const [value, object] of objectMap) {
          if (!skipped.has(value)) {
            unskippedObjects.set(value, object);
          }
        }
        objectsToCache = unskippedObjects;
        missValuesToCache = missValues.filter((value) => !skipped.has(value));
      }
      const skippedValues = await cacheAdapter.cacheHitsAndMissesAsync(
        key,
        objectsToCache,
        missValuesToCache,
        adapterLoadResults,
      );
      for (const value of getSkippedValues<TLoadValue>(skippedValues)) {
        skipped.set(value, true);
      }
    }
    return { skippedValues: [...skipped.keys()] };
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

// A reply without skippedValues, such as a Redis reply from an adapter typed as any, skipped nothing
function getSkippedValues<TLoadValue>(
  fillResult: EntityCacheAdapterFillResult<TLoadValue>,
): readonly TLoadValue[] {
  return (
    (fillResult as Partial<EntityCacheAdapterFillResult<TLoadValue>> | undefined)?.skippedValues ??
    []
  );
}
