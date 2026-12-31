import { describe, expect, it } from '@jest/globals';

import { ComposedEntityCacheAdapter } from '../ComposedEntityCacheAdapter.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { UUIDField } from '../EntityFields.ts';
import type { EntityCacheAdapterFillResult, IEntityCacheAdapter } from '../IEntityCacheAdapter.ts';
import type {
  EntityLoadKeyValuePair,
  IEntityLoadKey,
  IEntityLoadValue,
} from '../internal/EntityLoadInterfaces.ts';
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
          fillToken: undefined,
        });
      }
    }

    return cacheResults;
  }

  public async cacheHitsAndMissesAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    objectMap: ReadonlyMap<TLoadValue, Readonly<TFields>>,
    missValues: readonly TLoadValue[],
  ): Promise<EntityCacheAdapterFillResult<TLoadValue>> {
    for (const [value, item] of objectMap) {
      const cacheKey = this.makeCacheKey(key, value);
      this.cache.set(cacheKey, item);
    }
    for (const value of missValues) {
      const cacheKey = this.makeCacheKey(key, value);
      this.cache.set(cacheKey, DOES_NOT_EXIST_LOCAL_MEMORY_CACHE);
    }
    return { skippedValues: [] };
  }

  public async invalidateKeyValuePairsAsync(
    pairs: readonly EntityLoadKeyValuePair<TFields, TIDField>[],
  ): Promise<void> {
    for (const [key, value] of pairs) {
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
      values.forEach((value) =>
        results.set(value, { status: CacheStatus.MISS, fillToken: undefined }),
      );
      return results;
    },
    cacheHitsAndMissesAsync: async () => {
      await record('cacheHitsAndMisses')();
      return { skippedValues: [] };
    },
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
      await primaryCacheAdapter.cacheHitsAndMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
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
        fillToken: undefined,
      });
      expect(results.size).toBe(3);
    });

    it('returns fallback adapter results primary is empty', async () => {
      const { fallbackCacheAdapter, cacheAdapter } = makeTestCacheAdapters();

      const cacheHits = new Map<SingleFieldValueHolder<BlahFields, 'id'>, Readonly<BlahFields>>([
        [new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }],
      ]);
      await fallbackCacheAdapter.cacheHitsAndMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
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
        fillToken: undefined,
      });
      expect(results.size).toBe(3);
    });

    it('populates primary adapter with fallback adapter results', async () => {
      const { primaryCacheAdapter, fallbackCacheAdapter, cacheAdapter } = makeTestCacheAdapters();

      const cacheHits = new Map<SingleFieldValueHolder<BlahFields, 'id'>, Readonly<BlahFields>>([
        [new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }],
      ]);
      await fallbackCacheAdapter.cacheHitsAndMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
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
        fillToken: undefined,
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
        fillToken: undefined,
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

  describe('cacheHitsAndMissesAsync', () => {
    it('correctly caches hits and misses in lower layers first', async () => {
      const {
        primaryCache,
        primaryCacheAdapter,
        fallbackCache,
        fallbackCacheAdapter,
        cacheAdapter,
      } = makeTestCacheAdapters();
      const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');

      await cacheAdapter.cacheHitsAndMissesAsync(
        idKey,
        new Map([[new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }]]),
        [new SingleFieldValueHolder('test-id-2')],
        undefined,
      );

      expect(
        primaryCache.get(
          primaryCacheAdapter['makeCacheKey'](idKey, new SingleFieldValueHolder('test-id-1')),
        ),
      ).toMatchObject({ id: 'test-id-1' });
      expect(
        primaryCache.get(
          primaryCacheAdapter['makeCacheKey'](idKey, new SingleFieldValueHolder('test-id-2')),
        ),
      ).toBe(DOES_NOT_EXIST_LOCAL_MEMORY_CACHE);
      expect(
        fallbackCache.get(
          fallbackCacheAdapter['makeCacheKey'](idKey, new SingleFieldValueHolder('test-id-1')),
        ),
      ).toMatchObject({ id: 'test-id-1' });
      expect(
        fallbackCache.get(
          fallbackCacheAdapter['makeCacheKey'](idKey, new SingleFieldValueHolder('test-id-2')),
        ),
      ).toBe(DOES_NOT_EXIST_LOCAL_MEMORY_CACHE);

      const calls: string[] = [];
      let resolveFallback!: () => void;
      const recordingComposed = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls),
        makeRecordingCacheAdapter('fallback', calls, {
          cacheHitsAndMissesAsync: async () => {
            calls.push('fallback start');
            await new Promise<void>((resolve) => {
              resolveFallback = resolve;
            });
            calls.push('fallback end');
            return { skippedValues: [] };
          },
        }),
      ]);
      const writePromise = recordingComposed.cacheHitsAndMissesAsync(
        idKey,
        new Map([[new SingleFieldValueHolder('a'), { id: 'a' }]]),
        [new SingleFieldValueHolder('b')],
        undefined,
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(calls).toEqual(['fallback start']);

      resolveFallback();
      await writePromise;
      expect(calls).toEqual(['fallback start', 'fallback end', 'primary cacheHitsAndMisses']);

      calls.length = 0;
      const fallbackError = new Error('fallback write failed');
      const failingComposed = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls),
        makeRecordingCacheAdapter('fallback', calls, {
          cacheHitsAndMissesAsync: async () => {
            calls.push('fallback cacheHitsAndMisses');
            throw fallbackError;
          },
        }),
      ]);
      await expect(
        failingComposed.cacheHitsAndMissesAsync(
          idKey,
          new Map([[new SingleFieldValueHolder('a'), { id: 'a' }]]),
          [],
          undefined,
        ),
      ).rejects.toBe(fallbackError);
      expect(calls).toEqual(['fallback cacheHitsAndMisses']);
    });
  });

  describe('fill tokens', () => {
    const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
    const value = new SingleFieldValueHolder<BlahFields, 'id'>('wat');
    const upperMiss: CacheLoadResult<BlahFields> = { status: CacheStatus.MISS, fillToken: 'upper' };
    const lowerMiss: CacheLoadResult<BlahFields> = { status: CacheStatus.MISS, fillToken: 'lower' };
    const lowerHit: CacheLoadResult<BlahFields> = { status: CacheStatus.HIT, item: { id: 'wat' } };

    // records, for each fill, the adapter and the load results that it got back
    const makeAdapter = (
      name: string,
      loadResult: CacheLoadResult<BlahFields>,
      fills: [string, readonly CacheLoadResult<BlahFields>[]][],
    ): IEntityCacheAdapter<BlahFields, 'id'> =>
      makeRecordingCacheAdapter(name, [], {
        loadManyAsync: async (key, values) => {
          const results = key.vendNewLoadValueMap<CacheLoadResult<BlahFields>>();
          values.forEach((loadValue) => results.set(loadValue, loadResult));
          return results;
        },
        cacheHitsAndMissesAsync: async (_key, _objectMap, _missValues, loadResults) => {
          fills.push([name, [...(loadResults?.values() ?? [])]]);
          return { skippedValues: [] };
        },
      });

    it('gives each layer its own miss result back with the fill', async () => {
      const fills: [string, readonly CacheLoadResult<BlahFields>[]][] = [];
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeAdapter('upper', upperMiss, fills),
        makeAdapter('lower', lowerMiss, fills),
      ]);

      const loadResults = await cacheAdapter.loadManyAsync(idKey, [value]);
      await cacheAdapter.cacheHitsAndMissesAsync(
        idKey,
        new Map([[value, { id: 'wat' }]]),
        [],
        loadResults,
      );

      expect(fills).toEqual([
        ['lower', [lowerMiss]],
        ['upper', [upperMiss]],
      ]);
    });

    it('gives a layer its own miss result back when filling it from a lower layer', async () => {
      const fills: [string, readonly CacheLoadResult<BlahFields>[]][] = [];
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeAdapter('upper', upperMiss, fills),
        makeAdapter('lower', lowerHit, fills),
      ]);

      await cacheAdapter.loadManyAsync(idKey, [value]);

      expect(fills).toEqual([['upper', [upperMiss]]]);
    });

    it('does not fill higher layers with values that a lower layer skipped', async () => {
      const fills: [string, number][] = [];
      const other = new SingleFieldValueHolder<BlahFields, 'id'>('other');
      const kept = new SingleFieldValueHolder<BlahFields, 'id'>('kept');
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('upper', [], {
          cacheHitsAndMissesAsync: async (_key, objectMap, missValues) => {
            fills.push(['upper', objectMap.size + missValues.length]);
            return { skippedValues: [] };
          },
        }),
        makeRecordingCacheAdapter('lower', [], {
          cacheHitsAndMissesAsync: async (_key, objectMap, missValues) => {
            fills.push(['lower', objectMap.size + missValues.length]);
            return {
              skippedValues: [...objectMap.keys()].filter(
                (loadValue) => loadValue.serialize() === 'wat',
              ),
            };
          },
        }),
      ]);

      const skipped = await cacheAdapter.cacheHitsAndMissesAsync(
        idKey,
        new Map([
          [value, { id: 'wat' }],
          [kept, { id: 'kept' }],
        ]),
        [other],
        undefined,
      );

      expect(fills).toEqual([
        ['lower', 3],
        ['upper', 2],
      ]);
      expect(skipped).toEqual({ skippedValues: [value] });
    });

    it('does not back-fill higher layers with values that a lower layer skipped', async () => {
      const fills: [string, number][] = [];
      const loadingAs =
        (
          loadResult: CacheLoadResult<BlahFields>,
        ): IEntityCacheAdapter<BlahFields, 'id'>['loadManyAsync'] =>
        async (key, values) => {
          const results = key.vendNewLoadValueMap<CacheLoadResult<BlahFields>>();
          values.forEach((loadValue) => results.set(loadValue, loadResult));
          return results;
        };
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('top', [], {
          loadManyAsync: loadingAs(upperMiss),
          cacheHitsAndMissesAsync: async (_key, objectMap) => {
            fills.push(['top', objectMap.size]);
            return { skippedValues: [] };
          },
        }),
        makeRecordingCacheAdapter('middle', [], {
          loadManyAsync: loadingAs(lowerMiss),
          cacheHitsAndMissesAsync: async (_key, objectMap) => {
            fills.push(['middle', objectMap.size]);
            return { skippedValues: [...objectMap.keys()] };
          },
        }),
        makeRecordingCacheAdapter('bottom', [], { loadManyAsync: loadingAs(lowerHit) }),
      ]);

      await cacheAdapter.loadManyAsync(idKey, [value]);

      expect(fills).toEqual([['middle', 1]]);
    });

    it('reads nothing as skipped from a layer that returns something else', async () => {
      const fills: [string, number][] = [];
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('upper', [], {
          cacheHitsAndMissesAsync: async (_key, objectMap) => {
            fills.push(['upper', objectMap.size]);
            return { skippedValues: [] };
          },
        }),
        makeRecordingCacheAdapter('lower', [], {
          cacheHitsAndMissesAsync: (async () => [[null, 'OK']]) as any,
        }),
      ]);

      await expect(
        cacheAdapter.cacheHitsAndMissesAsync(
          idKey,
          new Map([[value, { id: 'wat' }]]),
          [],
          undefined,
        ),
      ).resolves.toEqual({ skippedValues: [] });
      expect(fills).toEqual([['upper', 1]]);
    });

    it('gives layers no load results when the fill has none', async () => {
      const fills: [string, readonly CacheLoadResult<BlahFields>[]][] = [];
      const cacheAdapter = new ComposedEntityCacheAdapter([
        makeAdapter('upper', upperMiss, fills),
        makeAdapter('lower', lowerMiss, fills),
      ]);

      await cacheAdapter.cacheHitsAndMissesAsync(
        idKey,
        new Map([[value, { id: 'wat' }]]),
        [],
        undefined,
      );
      await cacheAdapter.cacheHitsAndMissesAsync(
        idKey,
        new Map([[value, { id: 'wat' }]]),
        [],
        new Map([[value, { status: CacheStatus.MISS, fillToken: undefined }]]),
      );

      expect(fills).toEqual([
        ['lower', []],
        ['upper', []],
        ['lower', []],
        ['upper', []],
      ]);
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
      await primaryCacheAdapter.cacheHitsAndMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
        [new SingleFieldValueHolder('test-id-2')],
      );
      await fallbackCacheAdapter.cacheHitsAndMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
        [new SingleFieldValueHolder('test-id-2')],
      );

      const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
      await cacheAdapter.invalidateKeyValuePairsAsync([
        [idKey, new SingleFieldValueHolder('test-id-1')],
        [idKey, new SingleFieldValueHolder('test-id-2')],
      ]);

      const primaryLocalMemoryCacheKey1 = primaryCacheAdapter['makeCacheKey'](
        idKey,
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(primaryCache.get(primaryLocalMemoryCacheKey1)).toBe(undefined);
      const primaryLocalMemoryCacheKey2 = primaryCacheAdapter['makeCacheKey'](
        idKey,
        new SingleFieldValueHolder('test-id-2'),
      );
      expect(primaryCache.get(primaryLocalMemoryCacheKey2)).toBe(undefined);

      const fallbackLocalMemoryCacheKey1 = fallbackCacheAdapter['makeCacheKey'](
        idKey,
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(fallbackCache.get(fallbackLocalMemoryCacheKey1)).toBe(undefined);
      const fallbackLocalMemoryCacheKey2 = fallbackCacheAdapter['makeCacheKey'](
        idKey,
        new SingleFieldValueHolder('test-id-2'),
      );
      expect(fallbackCache.get(fallbackLocalMemoryCacheKey2)).toBe(undefined);
    });

    it('returns when passed an empty pair list', async () => {
      const { cacheAdapter } = makeTestCacheAdapters();

      await cacheAdapter.invalidateKeyValuePairsAsync([]);
    });

    it('invalidates lower layers first, continues past failures, and works for subclasses', async () => {
      const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
      const valueA = new SingleFieldValueHolder<BlahFields, 'id'>('a');
      const valueB = new SingleFieldValueHolder<BlahFields, 'id'>('b');

      class SubclassedCacheAdapter extends ComposedEntityCacheAdapter<BlahFields, 'id'> {}

      const calls: string[] = [];
      let resolveFallback!: () => void;
      const cacheAdapter = new SubclassedCacheAdapter([
        makeRecordingCacheAdapter('primary', calls),
        makeRecordingCacheAdapter('fallback', calls, {
          invalidateKeyValuePairsAsync: async () => {
            calls.push('fallback start');
            await new Promise<void>((resolve) => {
              resolveFallback = resolve;
            });
            calls.push('fallback end');
          },
        }),
      ]);
      const entityCache = new ReadThroughEntityCache(entityConfiguration, cacheAdapter);

      const invalidationPromise = entityCache.invalidateKeyValuePairsAsync([
        [idKey, valueA],
        [idKey, valueB],
      ]);
      await new Promise((resolve) => setImmediate(resolve));
      expect(calls).toEqual(['fallback start']);

      resolveFallback();
      await invalidationPromise;

      expect(calls).toEqual(['fallback start', 'fallback end', 'primary invalidateKeyValuePairs']);

      calls.length = 0;
      const lowestLayerError = new Error('lowest layer failed');
      const failingCacheAdapter = new ComposedEntityCacheAdapter([
        makeRecordingCacheAdapter('primary', calls),
        makeRecordingCacheAdapter('middle', calls, {
          invalidateKeyValuePairsAsync: async () => {
            calls.push('middle invalidateKeyValuePairs');
            throw new Error('middle layer failed');
          },
        }),
        makeRecordingCacheAdapter('lowest', calls, {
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
  });
});
