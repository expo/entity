import invariant from 'invariant';

import type { ISecondaryEntityCache } from './EntitySecondaryCacheLoader.ts';
import type { IEntityGenericCacher } from './IEntityGenericCacher.ts';
import { CacheStatus } from './internal/ReadThroughEntityCache.ts';
import { filterMap } from './utils/collections/maps.ts';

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
    const cacheKeyToLoadParamsMap = new Map<string, Readonly<TLoadParams>[]>();
    for (const loadParams of loadParamsArray) {
      const cacheKey = this.constructCacheKey(loadParams);
      const existing = cacheKeyToLoadParamsMap.get(cacheKey);
      if (existing) {
        existing.push(loadParams);
      } else {
        cacheKeyToLoadParamsMap.set(cacheKey, [loadParams]);
      }
    }
    const uniqueCacheKeys = Array.from(cacheKeyToLoadParamsMap.keys());

    const cacheLoadResults = await this.cacher.loadManyAsync(uniqueCacheKeys);

    invariant(
      cacheLoadResults.size === uniqueCacheKeys.length,
      `${this.constructor.name} loadMany should return a result for each key`,
    );

    const cacheKeysToFetch = Array.from(
      filterMap(
        cacheLoadResults,
        (cacheLoadResult) => cacheLoadResult.status === CacheStatus.MISS,
      ).keys(),
    );

    // put cache hits and negative cache hits in result map
    const results: Map<Readonly<TLoadParams>, Readonly<TFields> | null> = new Map();
    cacheLoadResults.forEach((cacheLoadResult, cacheKey) => {
      const matchingLoadParams = cacheKeyToLoadParamsMap.get(cacheKey);
      invariant(matchingLoadParams !== undefined, 'load params should be in cache key map');
      if (cacheLoadResult.status === CacheStatus.HIT) {
        for (const loadParams of matchingLoadParams) {
          results.set(loadParams, cacheLoadResult.item);
        }
      } else if (cacheLoadResult.status === CacheStatus.NEGATIVE) {
        for (const loadParams of matchingLoadParams) {
          results.set(loadParams, null);
        }
      }
    });

    // fetch any misses from DB, add DB objects to results, cache DB results, inform cache of any missing DB results
    if (cacheKeysToFetch.length > 0) {
      const representativeLoadParamsToFetch = cacheKeysToFetch.map((cacheKey) => {
        const matchingLoadParams = cacheKeyToLoadParamsMap.get(cacheKey);
        invariant(
          matchingLoadParams !== undefined && matchingLoadParams.length > 0,
          'load params should be in cache key map',
        );
        return matchingLoadParams[0]!;
      });
      const fetchResults = await fetcher(representativeLoadParamsToFetch);

      const fetchMissKeys: string[] = [];
      const objectsToCache: Map<string, Readonly<TFields>> = new Map();
      for (let i = 0; i < cacheKeysToFetch.length; i++) {
        const cacheKey = cacheKeysToFetch[i]!;
        const representativeLoadParams = representativeLoadParamsToFetch[i]!;
        const matchingLoadParams = cacheKeyToLoadParamsMap.get(cacheKey)!;
        const object = fetchResults.get(representativeLoadParams);
        if (object) {
          objectsToCache.set(cacheKey, object);
          for (const loadParams of matchingLoadParams) {
            results.set(loadParams, object);
          }
        } else {
          fetchMissKeys.push(cacheKey);
          for (const loadParams of matchingLoadParams) {
            results.set(loadParams, null);
          }
        }
      }

      await Promise.all([
        this.cacher.cacheManyAsync(objectsToCache),
        this.cacher.cacheDBMissesAsync(fetchMissKeys),
      ]);
    }

    return results;
  }

  /**
   * Invalidate the cache for objects cached by constructCacheKey(loadParams).
   *
   * @param loadParamsArray - load params to invalidate
   */
  public invalidateManyAsync(loadParamsArray: readonly Readonly<TLoadParams>[]): Promise<void> {
    const uniqueCacheKeys = Array.from(new Set(loadParamsArray.map(this.constructCacheKey)));
    return this.cacher.invalidateManyAsync(uniqueCacheKeys);
  }
}
