import invariant from 'invariant';

import type { ISecondaryEntityCache } from './EntitySecondaryCacheLoader.ts';
import type { IEntityGenericCacher } from './IEntityGenericCacher.ts';
import { CacheStatus } from './internal/ReadThroughEntityCache.ts';
import { zipToMap } from './utils/collections/maps.ts';

/**
 * A custom secondary read-through entity cache is a way to add a custom second layer of caching for a particular
 * single entity load. One common way this may be used is to add a second layer of caching in a hot path that makes
 * a call to EntityLoader.loadManyByFieldEqualityConjunctionAsync is guaranteed to return at most one entity.
 */
export abstract class GenericSecondaryEntityCache<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TLoadParams,
> implements ISecondaryEntityCache<TFields, TLoadParams> {
  constructor(
    private readonly cacher: IEntityGenericCacher<TFields, TIDField>,
    private readonly constructCacheKey: (params: Readonly<TLoadParams>) => string,
  ) {}

  public async loadManyThroughAsync(
    loadParamsArray: readonly Readonly<TLoadParams>[],
    fetcher: (
      fetcherLoadParamsArray: readonly Readonly<TLoadParams>[],
    ) => Promise<ReadonlyMap<Readonly<TLoadParams>, Readonly<TFields> | null>>,
  ): Promise<ReadonlyMap<Readonly<TLoadParams>, Readonly<TFields> | null>> {
    const cacheKeys = loadParamsArray.map(this.constructCacheKey);
    const cacheKeyToLoadParamsMap = zipToMap(cacheKeys, loadParamsArray);
    invariant(
      cacheKeyToLoadParamsMap.size === cacheKeys.length,
      '%s loadManyThroughAsync received load params that map to duplicate cache keys. Deduplicate loadParamsArray before calling, or ensure constructCacheKey produces unique keys for distinct load params.',
      this.constructor.name,
    );
    const cacheLoadResults = await this.cacher.loadManyAsync(cacheKeys);

    invariant(
      cacheLoadResults.size === cacheKeys.length,
      '%s loadMany should return a result for each key',
      this.constructor.name,
    );

    // put cache hits and negative cache hits in result map
    const results: Map<Readonly<TLoadParams>, Readonly<TFields> | null> = new Map();
    const loadParamsToFetch: Readonly<TLoadParams>[] = [];
    cacheLoadResults.forEach((cacheLoadResult, cacheKey) => {
      const loadParams = cacheKeyToLoadParamsMap.get(cacheKey);
      invariant(loadParams !== undefined, 'load params should be in cache key map');
      if (cacheLoadResult.status === CacheStatus.HIT) {
        results.set(loadParams, cacheLoadResult.item);
      } else if (cacheLoadResult.status === CacheStatus.NEGATIVE) {
        results.set(loadParams, null);
      } else {
        loadParamsToFetch.push(loadParams);
      }
    });

    // fetch any misses from DB, add DB objects to results, cache DB results, inform cache of any missing DB results
    if (loadParamsToFetch.length > 0) {
      const fetchResults = await fetcher(loadParamsToFetch);

      const fetchMisses = loadParamsToFetch.filter((loadParams) => {
        // all values of fetchResults should be field objects or undefined
        return !fetchResults.get(loadParams);
      });

      for (const fetchMiss of fetchMisses) {
        results.set(fetchMiss, null);
      }

      const objectsToCache: Map<string, Readonly<TFields>> = new Map();
      for (const [loadParams, object] of fetchResults.entries()) {
        if (object) {
          objectsToCache.set(this.constructCacheKey(loadParams), object);
          results.set(loadParams, object);
        }
      }

      const fillTokens = new Map<string, unknown>();
      for (const [cacheKey, cacheLoadResult] of cacheLoadResults) {
        if (
          cacheLoadResult.status === CacheStatus.MISS &&
          cacheLoadResult.fillToken !== undefined
        ) {
          fillTokens.set(cacheKey, cacheLoadResult.fillToken);
        }
      }
      await this.cacher.cacheHitsAndMissesAsync(
        objectsToCache,
        fetchMisses.map(this.constructCacheKey),
        fillTokens,
      );
    }

    return results;
  }

  /**
   * Invalidate the cache for objects cached by constructCacheKey(loadParams).
   *
   * @param loadParamsArray - load params to invalidate
   */
  public invalidateManyAsync(loadParamsArray: readonly Readonly<TLoadParams>[]): Promise<void> {
    const cacheKeys = loadParamsArray.map(this.constructCacheKey);
    return this.cacher.invalidateManyAsync(cacheKeys);
  }
}
