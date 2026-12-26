import type { IEntityCacheAdapter } from '../IEntityCacheAdapter.ts';
import type { IEntityGenericCacher } from '../IEntityGenericCacher.ts';
import type { IEntityLoadKey, IEntityLoadValue, LoadPair } from './EntityLoadInterfaces.ts';

/**
 * Cache database hits and misses in a cache adapter, in one write when the adapter supports it.
 *
 * @internal
 */
export async function cacheManyAndDBMissesInAdapterAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
  TSerializedLoadValue,
  TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
>(
  cacheAdapter: IEntityCacheAdapter<TFields, TIDField>,
  key: TLoadKey,
  objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>,
  missValues: readonly TLoadValue[],
): Promise<void> {
  if (cacheAdapter.supportsCombinedCacheWrites === true && cacheAdapter.cacheManyAndDBMissesAsync) {
    await cacheAdapter.cacheManyAndDBMissesAsync(key, objectMap, missValues);
    return;
  }
  await Promise.all([
    cacheAdapter.cacheManyAsync(key, objectMap),
    cacheAdapter.cacheDBMissesAsync(key, missValues),
  ]);
}

/**
 * Cache database hits and misses in a generic cacher, in one write when the cacher supports it.
 *
 * @internal
 */
export async function cacheManyAndDBMissesInCacherAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  genericCacher: IEntityGenericCacher<TFields, TIDField>,
  objectMap: ReadonlyMap<string, Readonly<TFields>>,
  missKeys: readonly string[],
): Promise<void> {
  if (
    genericCacher.supportsCombinedCacheWrites === true &&
    genericCacher.cacheManyAndDBMissesAsync
  ) {
    await genericCacher.cacheManyAndDBMissesAsync(objectMap, missKeys);
    return;
  }
  await Promise.all([
    genericCacher.cacheManyAsync(objectMap),
    genericCacher.cacheDBMissesAsync(missKeys),
  ]);
}

/**
 * Invalidate key-value pairs in a cache adapter, in one batched call when the adapter supports it.
 * Otherwise, invalidate each pair separately and wait for every pair to settle before rethrowing
 * the first error.
 *
 * @internal
 */
export async function invalidateKeyValuePairsInAdapterAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  cacheAdapter: IEntityCacheAdapter<TFields, TIDField>,
  pairs: readonly LoadPair<TFields, TIDField, any, any, any>[],
): Promise<void> {
  if (pairs.length === 0) {
    return;
  }
  if (
    cacheAdapter.supportsBatchedInvalidation === true &&
    cacheAdapter.invalidateKeyValuePairsAsync
  ) {
    await cacheAdapter.invalidateKeyValuePairsAsync(pairs);
    return;
  }
  // Wait for every pair even when one fails, since a caller may repopulate its own caches from
  // this one as soon as this method returns or throws. Wrap in async to convert sync throws.
  const invalidationResults = await Promise.allSettled(
    pairs.map(async ([key, value]) => {
      await cacheAdapter.invalidateManyAsync(key, [value]);
    }),
  );
  const failure = invalidationResults.find((result) => result.status === 'rejected');
  if (failure) {
    throw failure.reason;
  }
}
