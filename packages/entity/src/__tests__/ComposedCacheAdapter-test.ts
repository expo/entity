import { describe, expect, it } from '@jest/globals';

import { ComposedEntityCacheAdapter } from '../ComposedEntityCacheAdapter.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { UUIDField } from '../EntityFields.ts';
import type { IEntityCacheAdapter } from '../IEntityCacheAdapter.ts';
import type { IEntityLoadKey, IEntityLoadValue } from '../internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from '../internal/ReadThroughEntityCache.ts';
import { CacheStatus, ReadThroughEntityCache } from '../internal/ReadThroughEntityCache.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from '../internal/SingleFieldHolder.ts';

type BlahFields = {
  id: string;
};

const entityConfiguration = new EntityConfiguration<BlahFields, 'id'>({
  idField: 'id',
  tableName: 'blah',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'local-memory-and-redis',
});

export const DOES_NOT_EXIST_LOCAL_MEMORY_CACHE = Symbol('doesNotExist');
type LocalMemoryCacheValue<TFields extends Record<string, any>> =
  | Readonly<TFields>
  | typeof DOES_NOT_EXIST_LOCAL_MEMORY_CACHE;

class TestLocalCacheAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> implements IEntityCacheAdapter<TFields, TIDField> {
  constructor(
    private readonly entityConfiguration: EntityConfiguration<TFields, TIDField>,
    private readonly cache: Map<string, LocalMemoryCacheValue<TFields>>,
  ) {}

  public async loadManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<ReadonlyMap<TLoadValue, CacheLoadResult<TFields>>> {
    const localMemoryCacheKeyToFieldValueMapping = new Map(
      values.map((value) => [this.makeCacheKey(key, value), value]),
    );
    const cacheResults = key.vendNewLoadValueMap<CacheLoadResult<TFields>>();
    for (const [cacheKey, value] of localMemoryCacheKeyToFieldValueMapping) {
      const cacheResult = this.cache.get(cacheKey);
      if (cacheResult === DOES_NOT_EXIST_LOCAL_MEMORY_CACHE) {
        cacheResults.set(value, {
          status: CacheStatus.NEGATIVE,
        });
      } else if (cacheResult) {
        cacheResults.set(value, {
          status: CacheStatus.HIT,
          item: cacheResult,
        });
      } else {
        cacheResults.set(value, {
          status: CacheStatus.MISS,
        });
      }
    }

    return cacheResults;
  }

  public async cacheManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>): Promise<void> {
    for (const [value, item] of objectMap) {
      const cacheKey = this.makeCacheKey(key, value);
      this.cache.set(cacheKey, item);
    }
  }

  public async cacheDBMissesAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, values: readonly TLoadValue[]): Promise<void> {
    for (const value of values) {
      const cacheKey = this.makeCacheKey(key, value);
      this.cache.set(cacheKey, DOES_NOT_EXIST_LOCAL_MEMORY_CACHE);
    }
  }

  public async invalidateManyAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, values: readonly TLoadValue[]): Promise<void> {
    for (const value of values) {
      const cacheKey = this.makeCacheKey(key, value);
      this.cache.delete(cacheKey);
    }
  }

  private makeCacheKey<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, value: TLoadValue): string {
    const cacheKeyType = key.getLoadMethodType();
    const parts = key.createCacheKeyPartsForLoadValue(this.entityConfiguration, value);
    const delimiter = ':';
    const escapedParts = [
      this.entityConfiguration.tableName,
      cacheKeyType,
      `${this.entityConfiguration.cacheKeyVersion}`,
      ...parts,
    ].map((part) => part.replaceAll('\\', '\\\\').replaceAll(delimiter, `\\${delimiter}`));
    return escapedParts.join(delimiter);
  }
}

function makeTestCacheAdapters(): {
  primaryCache: Map<string, LocalMemoryCacheValue<BlahFields>>;
  primaryCacheAdapter: TestLocalCacheAdapter<BlahFields, 'id'>;
  fallbackCache: Map<string, LocalMemoryCacheValue<BlahFields>>;
  fallbackCacheAdapter: TestLocalCacheAdapter<BlahFields, 'id'>;
  cacheAdapter: ComposedEntityCacheAdapter<BlahFields, 'id'>;
} {
  const primaryCache = new Map();
  const primaryCacheAdapter = new TestLocalCacheAdapter(entityConfiguration, primaryCache);

  const fallbackCache = new Map();
  const fallbackCacheAdapter = new TestLocalCacheAdapter(entityConfiguration, fallbackCache);

  const cacheAdapter = new ComposedEntityCacheAdapter([primaryCacheAdapter, fallbackCacheAdapter]);

  return {
    primaryCache,
    primaryCacheAdapter,
    fallbackCache,
    fallbackCacheAdapter,
    cacheAdapter,
  };
}

/**
 * Makes an adapter that has every method, whichever ones it opts in to, and records the calls that it receives.
 */
function makeRecordingCacheAdapter(
  name: string,
  calls: string[],
  overrides: Partial<IEntityCacheAdapter<BlahFields, 'id'>> = {},
): IEntityCacheAdapter<BlahFields, 'id'> {
  const record = (method: string) => async (): Promise<void> => {
    calls.push(`${name} ${method}`);
  };
  return {
    loadManyAsync: async (key, values) => {
      const results = key.vendNewLoadValueMap<CacheLoadResult<BlahFields>>();
      values.forEach((value) => results.set(value, { status: CacheStatus.MISS }));
      return results;
    },
    cacheManyAsync: record('cacheMany'),
    cacheDBMissesAsync: record('cacheDBMisses'),
    cacheManyAndDBMissesAsync: record('cacheManyAndDBMisses'),
    invalidateManyAsync: record('invalidateMany'),
    invalidateKeyValuePairsAsync: record('invalidateKeyValuePairs'),
    ...overrides,
  };
}

describe(ComposedEntityCacheAdapter, () => {
  describe('loadManyAsync', () => {
    it('returns primary results when populated', async () => {
      const { primaryCacheAdapter, cacheAdapter } = makeTestCacheAdapters();

      const cacheHits = new Map<SingleFieldValueHolder<BlahFields, 'id'>, Readonly<BlahFields>>([
        [new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }],
      ]);
      await primaryCacheAdapter.cacheManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
      );
      await primaryCacheAdapter.cacheDBMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [new SingleFieldValueHolder('test-id-2')],
      );

      const results = await cacheAdapter.loadManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [
          new SingleFieldValueHolder('test-id-1'),
          new SingleFieldValueHolder('test-id-2'),
          new SingleFieldValueHolder('test-id-3'),
        ],
      );

      expect(results.get(new SingleFieldValueHolder('test-id-1'))).toMatchObject({
        status: CacheStatus.HIT,
        item: { id: 'test-id-1' },
      });
      expect(results.get(new SingleFieldValueHolder('test-id-2'))).toMatchObject({
        status: CacheStatus.NEGATIVE,
      });
      expect(results.get(new SingleFieldValueHolder('test-id-3'))).toMatchObject({
        status: CacheStatus.MISS,
      });
      expect(results.size).toBe(3);
    });

    it('returns fallback adapter results primary is empty', async () => {
      const { fallbackCacheAdapter, cacheAdapter } = makeTestCacheAdapters();

      const cacheHits = new Map<SingleFieldValueHolder<BlahFields, 'id'>, Readonly<BlahFields>>([
        [new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }],
      ]);
      await fallbackCacheAdapter.cacheManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
      );
      await fallbackCacheAdapter.cacheDBMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [new SingleFieldValueHolder('test-id-2')],
      );

      const results = await cacheAdapter.loadManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [
          new SingleFieldValueHolder('test-id-1'),
          new SingleFieldValueHolder('test-id-2'),
          new SingleFieldValueHolder('test-id-3'),
        ],
      );

      expect(results.get(new SingleFieldValueHolder('test-id-1'))).toMatchObject({
        status: CacheStatus.HIT,
        item: { id: 'test-id-1' },
      });
      expect(results.get(new SingleFieldValueHolder('test-id-2'))).toMatchObject({
        status: CacheStatus.NEGATIVE,
      });
      expect(results.get(new SingleFieldValueHolder('test-id-3'))).toMatchObject({
        status: CacheStatus.MISS,
      });
      expect(results.size).toBe(3);
    });

    it('populates primary adapter with fallback adapter results', async () => {
      const { primaryCacheAdapter, fallbackCacheAdapter, cacheAdapter } = makeTestCacheAdapters();

      const cacheHits = new Map<SingleFieldValueHolder<BlahFields, 'id'>, Readonly<BlahFields>>([
        [new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }],
      ]);
      await fallbackCacheAdapter.cacheManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
      );
      await fallbackCacheAdapter.cacheDBMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [new SingleFieldValueHolder('test-id-2')],
      );

      // should populate primary cache with fallback cache results
      await cacheAdapter.loadManyAsync(new SingleFieldHolder<BlahFields, 'id', 'id'>('id'), [
        new SingleFieldValueHolder('test-id-1'),
        new SingleFieldValueHolder('test-id-2'),
        new SingleFieldValueHolder('test-id-3'),
      ]);

      const primaryResults = await primaryCacheAdapter.loadManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [
          new SingleFieldValueHolder('test-id-1'),
          new SingleFieldValueHolder('test-id-2'),
          new SingleFieldValueHolder('test-id-3'),
        ],
      );

      expect(primaryResults.get(new SingleFieldValueHolder('test-id-1'))).toMatchObject({
        status: CacheStatus.HIT,
        item: { id: 'test-id-1' },
      });
      expect(primaryResults.get(new SingleFieldValueHolder('test-id-2'))).toMatchObject({
        status: CacheStatus.NEGATIVE,
      });
      expect(primaryResults.get(new SingleFieldValueHolder('test-id-3'))).toMatchObject({
        status: CacheStatus.MISS,
      });
      expect(primaryResults.size).toBe(3);

      // ensure that populating the primary cache doesn't change the output
      const composedResults = await cacheAdapter.loadManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [
          new SingleFieldValueHolder('test-id-1'),
          new SingleFieldValueHolder('test-id-2'),
          new SingleFieldValueHolder('test-id-3'),
        ],
      );
      expect(composedResults.get(new SingleFieldValueHolder('test-id-1'))).toMatchObject({
        status: CacheStatus.HIT,
        item: { id: 'test-id-1' },
      });
      expect(composedResults.get(new SingleFieldValueHolder('test-id-2'))).toMatchObject({
        status: CacheStatus.NEGATIVE,
      });
      expect(composedResults.get(new SingleFieldValueHolder('test-id-3'))).toMatchObject({
        status: CacheStatus.MISS,
      });
      expect(composedResults.size).toBe(3);
    });

    it('returns empty map when passed empty array of values', async () => {
      const { cacheAdapter } = makeTestCacheAdapters();
      const results = await cacheAdapter.loadManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [] as readonly SingleFieldValueHolder<BlahFields, 'id'>[],
      );
      expect(results.size).toBe(0);
    });

    it('handles 0 cache adapter compose case', async () => {
      const cacheAdapter = new ComposedEntityCacheAdapter<BlahFields, 'id'>([]);
      const results = await cacheAdapter.loadManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [] as readonly SingleFieldValueHolder<BlahFields, 'id'>[],
      );
      expect(results.size).toBe(0);
    });
  });

  describe('cacheManyAsync', () => {
    it('correctly caches all objects', async () => {
      const {
        primaryCache,
        primaryCacheAdapter,
        fallbackCache,
        fallbackCacheAdapter,
        cacheAdapter,
      } = makeTestCacheAdapters();

      await cacheAdapter.cacheManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new Map([[new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }]]),
      );

      const primaryLocalMemoryCacheKey = primaryCacheAdapter['makeCacheKey'](
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(primaryCache.get(primaryLocalMemoryCacheKey)).toMatchObject({
        id: 'test-id-1',
      });

      const fallbackLocalMemoryCacheKey = fallbackCacheAdapter['makeCacheKey'](
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(fallbackCache.get(fallbackLocalMemoryCacheKey)).toMatchObject({
        id: 'test-id-1',
      });
    });
  });

  describe('cacheDBMissesAsync', () => {
    it('correctly caches misses', async () => {
      const {
        primaryCache,
        primaryCacheAdapter,
        fallbackCache,
        fallbackCacheAdapter,
        cacheAdapter,
      } = makeTestCacheAdapters();

      await cacheAdapter.cacheDBMissesAsync(new SingleFieldHolder<BlahFields, 'id', 'id'>('id'), [
        new SingleFieldValueHolder('test-id-1'),
      ]);

      const primaryLocalMemoryCacheKey = primaryCacheAdapter['makeCacheKey'](
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(primaryCache.get(primaryLocalMemoryCacheKey)).toBe(DOES_NOT_EXIST_LOCAL_MEMORY_CACHE);

      const fallbackLocalMemoryCacheKey = fallbackCacheAdapter['makeCacheKey'](
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(fallbackCache.get(fallbackLocalMemoryCacheKey)).toBe(
        DOES_NOT_EXIST_LOCAL_MEMORY_CACHE,
      );
    });
  });

  describe('invalidateManyAsync', () => {
    it('invalidates correctly', async () => {
      const {
        primaryCache,
        primaryCacheAdapter,
        fallbackCache,
        fallbackCacheAdapter,
        cacheAdapter,
      } = makeTestCacheAdapters();

      const cacheHits = new Map<SingleFieldValueHolder<BlahFields, 'id'>, Readonly<BlahFields>>([
        [new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }],
      ]);
      await primaryCacheAdapter.cacheManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
      );
      await primaryCacheAdapter.cacheDBMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [new SingleFieldValueHolder('test-id-2')],
      );
      await fallbackCacheAdapter.cacheManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
      );
      await fallbackCacheAdapter.cacheDBMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [new SingleFieldValueHolder('test-id-2')],
      );

      await cacheAdapter.invalidateManyAsync(new SingleFieldHolder<BlahFields, 'id', 'id'>('id'), [
        new SingleFieldValueHolder('test-id-1'),
        new SingleFieldValueHolder('test-id-2'),
      ]);

      const primaryLocalMemoryCacheKey1 = primaryCacheAdapter['makeCacheKey'](
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(primaryCache.get(primaryLocalMemoryCacheKey1)).toBe(undefined);
      const primaryLocalMemoryCacheKey2 = primaryCacheAdapter['makeCacheKey'](
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(primaryCache.get(primaryLocalMemoryCacheKey2)).toBe(undefined);

      const fallbackLocalMemoryCacheKey1 = fallbackCacheAdapter['makeCacheKey'](
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(fallbackCache.get(fallbackLocalMemoryCacheKey1)).toBe(undefined);
      const fallbackLocalMemoryCacheKey2 = fallbackCacheAdapter['makeCacheKey'](
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(fallbackCache.get(fallbackLocalMemoryCacheKey2)).toBe(undefined);
    });

    it('returns when passed empty array of fieldValues', async () => {
      const { cacheAdapter } = makeTestCacheAdapters();

      await cacheAdapter.invalidateManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [] as readonly SingleFieldValueHolder<BlahFields, 'id'>[],
      );
    });
  });

  describe('batching', () => {
    const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
    const valueA = new SingleFieldValueHolder<BlahFields, 'id'>('a');
    const valueB = new SingleFieldValueHolder<BlahFields, 'id'>('b');

    it('combines writes in each layer that supports it, writing to lower layers first', async () => {
      const calls: string[] = [];
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls, { supportsCombinedCacheWrites: true }),
        makeRecordingCacheAdapter('fallback', calls),
      ]);

      await cacheAdapter.cacheManyAndDBMissesAsync(idKey, new Map([[valueA, { id: 'a' }]]), [
        valueB,
      ]);

      expect(calls).toEqual([
        'fallback cacheMany',
        'fallback cacheDBMisses',
        'primary cacheManyAndDBMisses',
      ]);
    });

    it('combines writes when it populates a layer with both hits and misses, and skips empty writes otherwise', async () => {
      const calls: string[] = [];
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls, { supportsCombinedCacheWrites: true }),
        makeRecordingCacheAdapter('fallback', calls, {
          loadManyAsync: async (key, [hit, negative]) => {
            const results = key.vendNewLoadValueMap<CacheLoadResult<BlahFields>>();
            results.set(hit!, { status: CacheStatus.HIT, item: { id: 'a' } });
            results.set(negative!, { status: CacheStatus.NEGATIVE });
            return results;
          },
        }),
      ]);

      await cacheAdapter.loadManyAsync(idKey, [valueA, valueB]);
      expect(calls).toEqual(['primary cacheManyAndDBMisses']);

      // Unbatched layers receive only the non-empty write when populating hits or misses alone
      calls.length = 0;
      const hitsOnlyAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls),
        makeRecordingCacheAdapter('fallback', calls, {
          loadManyAsync: async (key, [hit]) => {
            const results = key.vendNewLoadValueMap<CacheLoadResult<BlahFields>>();
            results.set(hit!, { status: CacheStatus.HIT, item: { id: 'a' } });
            return results;
          },
        }),
      ]);
      await hitsOnlyAdapter.loadManyAsync(idKey, [valueA]);
      expect(calls).toEqual(['primary cacheMany']);

      calls.length = 0;
      const negativesOnlyAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls),
        makeRecordingCacheAdapter('fallback', calls, {
          loadManyAsync: async (key, [negative]) => {
            const results = key.vendNewLoadValueMap<CacheLoadResult<BlahFields>>();
            results.set(negative!, { status: CacheStatus.NEGATIVE });
            return results;
          },
        }),
      ]);
      await negativesOnlyAdapter.loadManyAsync(idKey, [valueB]);
      expect(calls).toEqual(['primary cacheDBMisses']);
    });

    it('batches invalidations when every layer supports it, deleting from lower layers first and continuing past failures', async () => {
      const calls: string[] = [];
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls, { supportsBatchedInvalidation: true }),
        makeRecordingCacheAdapter('fallback', calls, { supportsBatchedInvalidation: true }),
      ]);
      const entityCache = new ReadThroughEntityCache(entityConfiguration, cacheAdapter);

      await entityCache.invalidateKeyValuePairsAsync([
        [idKey, valueA],
        [idKey, valueB],
      ]);

      expect(calls).toEqual([
        'fallback invalidateKeyValuePairs',
        'primary invalidateKeyValuePairs',
      ]);

      calls.length = 0;
      const lowestLayerError = new Error('lowest layer failed');
      const failingCacheAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls, { supportsBatchedInvalidation: true }),
        makeRecordingCacheAdapter('middle', calls, {
          supportsBatchedInvalidation: true,
          invalidateKeyValuePairsAsync: async () => {
            calls.push('middle invalidateKeyValuePairs');
            throw new Error('middle layer failed');
          },
        }),
        makeRecordingCacheAdapter('lowest', calls, {
          supportsBatchedInvalidation: true,
          invalidateKeyValuePairsAsync: async () => {
            calls.push('lowest invalidateKeyValuePairs');
            throw lowestLayerError;
          },
        }),
      ]);
      const failingEntityCache = new ReadThroughEntityCache(
        entityConfiguration,
        failingCacheAdapter,
      );

      await expect(failingEntityCache.invalidateKeyValuePairsAsync([[idKey, valueA]])).rejects.toBe(
        lowestLayerError,
      );
      expect(calls).toEqual([
        'lowest invalidateKeyValuePairs',
        'middle invalidateKeyValuePairs',
        'primary invalidateKeyValuePairs',
      ]);
    });

    it('invalidates higher layers even when a lower unbatched layer fails, and batches the layers that support it', async () => {
      const calls: string[] = [];
      const fallbackError = new Error('fallback failed');
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls, {
          supportsBatchedInvalidation: true,
          invalidateKeyValuePairsAsync: async (pairs) => {
            calls.push(
              `primary invalidateKeyValuePairs ${pairs.map(([, v]) => v.serialize()).join(',')}`,
            );
          },
        }),
        makeRecordingCacheAdapter('fallback', calls, {
          invalidateManyAsync: async (_key, [value]) => {
            calls.push(`fallback invalidateMany ${String(value!.serialize())}`);
            if (value!.serialize() === 'b') {
              throw fallbackError;
            }
          },
        }),
      ]);
      const entityCache = new ReadThroughEntityCache(entityConfiguration, cacheAdapter);

      await expect(
        entityCache.invalidateKeyValuePairsAsync([
          [idKey, valueA],
          [idKey, valueB],
        ]),
      ).rejects.toBe(fallbackError);

      expect(calls).toEqual([
        'fallback invalidateMany a',
        'fallback invalidateMany b',
        'primary invalidateKeyValuePairs a,b',
      ]);

      // Direct invalidateManyAsync calls also continue past lower-layer failures
      calls.length = 0;
      await expect(cacheAdapter.invalidateManyAsync(idKey, [valueB])).rejects.toBe(fallbackError);
      expect(calls).toEqual(['fallback invalidateMany b', 'primary invalidateMany']);
    });

    it('is off for subclasses, whose overrides it would bypass', () => {
      class SubclassedCacheAdapter extends ComposedEntityCacheAdapter<BlahFields, 'id'> {}
      const cacheAdapter = new SubclassedCacheAdapter([]);

      expect(cacheAdapter.supportsCombinedCacheWrites).toBeUndefined();
      expect(cacheAdapter.supportsBatchedInvalidation).toBeUndefined();
    });
  });
});
