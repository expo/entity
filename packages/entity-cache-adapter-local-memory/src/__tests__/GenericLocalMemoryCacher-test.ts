import {
  CacheStatus,
  CompositeFieldHolder,
  CompositeFieldValueHolder,
  EntityConfiguration,
  GenericEntityCacheAdapter,
  SingleFieldHolder,
  SingleFieldValueHolder,
  SingleFieldValueHolderMap,
  StringField,
  UUIDField,
} from '@expo/entity';
import { TTLCache } from '@isaacs/ttlcache';
import { describe, expect, it } from '@jest/globals';

import type { ILocalMemoryCache, LocalMemoryCacheValue } from '../GenericLocalMemoryCacher.ts';
import {
  DOES_NOT_EXIST_LOCAL_MEMORY_CACHE,
  GenericLocalMemoryCacher,
} from '../GenericLocalMemoryCacher.ts';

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
  cacheAdapterFlavor: 'local-memory',
});

function createTTLCache<TFields extends Record<string, any>>(): ILocalMemoryCache<TFields> {
  return new TTLCache<string, LocalMemoryCacheValue<TFields>>({
    max: 10000,
    ttl: 10 * 1000, // convert to ms
    updateAgeOnGet: true,
  });
}

describe('Use within GenericEntityCacheAdapter', () => {
  describe('loadManyAsync', () => {
    it('returns appropriate cache results', async () => {
      const cacheAdapter = new GenericEntityCacheAdapter(
        new GenericLocalMemoryCacher(entityConfiguration, createTTLCache()),
      );

      const cacheHits = new Map<SingleFieldValueHolder<BlahFields, 'id'>, Readonly<BlahFields>>([
        [new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }],
      ]);
      await cacheAdapter.cacheHitsAndMissesAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        cacheHits,
        [new SingleFieldValueHolder('test-id-2')],
        undefined,
      );

      const results = await cacheAdapter.loadManyAsync(new SingleFieldHolder('id'), [
        new SingleFieldValueHolder('test-id-1'),
        new SingleFieldValueHolder('test-id-2'),
        new SingleFieldValueHolder('test-id-3'),
      ]);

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

    it('returns empty map when passed empty array of values', async () => {
      const cacheAdapter = new GenericEntityCacheAdapter(
        new GenericLocalMemoryCacher(entityConfiguration, createTTLCache()),
      );
      const results = await cacheAdapter.loadManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [] as SingleFieldValueHolder<BlahFields, 'id'>[],
      );
      expect(results).toEqual(new SingleFieldValueHolderMap(new Map()));
    });
  });

  describe('cacheHitsAndMissesAsync', () => {
    it('correctly caches hits and misses', async () => {
      const localMemoryCache = createTTLCache<BlahFields>();

      const localMemoryCacher = new GenericLocalMemoryCacher(entityConfiguration, localMemoryCache);
      const cacheAdapter = new GenericEntityCacheAdapter(localMemoryCacher);
      const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
      await cacheAdapter.cacheHitsAndMissesAsync(
        idKey,
        new Map([[new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }]]),
        [new SingleFieldValueHolder('test-id-2')],
        undefined,
      );

      const hitCacheKey = localMemoryCacher['makeCacheKeyForStorage'](
        idKey,
        new SingleFieldValueHolder('test-id-1'),
      );
      expect(localMemoryCache.get(hitCacheKey)).toMatchObject({
        id: 'test-id-1',
      });
      const missCacheKey = localMemoryCacher['makeCacheKeyForStorage'](
        idKey,
        new SingleFieldValueHolder('test-id-2'),
      );
      expect(localMemoryCache.get(missCacheKey)).toEqual(DOES_NOT_EXIST_LOCAL_MEMORY_CACHE);
    });
  });

  describe('invalidateKeyValuePairsAsync', () => {
    it('invalidates correctly', async () => {
      const localMemoryCache = createTTLCache<BlahFields>();

      const cacheAdapter = new GenericEntityCacheAdapter(
        new GenericLocalMemoryCacher(entityConfiguration, localMemoryCache),
      );
      const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
      await cacheAdapter.cacheHitsAndMissesAsync(
        idKey,
        new Map([[new SingleFieldValueHolder('test-id-1'), { id: 'test-id-1' }]]),
        [new SingleFieldValueHolder('test-id-2')],
        undefined,
      );
      await cacheAdapter.invalidateKeyValuePairsAsync([
        [idKey, new SingleFieldValueHolder('test-id-1')],
        [idKey, new SingleFieldValueHolder('test-id-2')],
      ]);

      const results = await cacheAdapter.loadManyAsync(idKey, [
        new SingleFieldValueHolder('test-id-1'),
        new SingleFieldValueHolder('test-id-2'),
      ]);
      expect(results.get(new SingleFieldValueHolder('test-id-1'))).toMatchObject({
        status: CacheStatus.MISS,
      });
      expect(results.get(new SingleFieldValueHolder('test-id-2'))).toMatchObject({
        status: CacheStatus.MISS,
      });
    });

    it('returns when passed empty array of pairs', async () => {
      const cacheAdapter = new GenericEntityCacheAdapter(
        new GenericLocalMemoryCacher(entityConfiguration, createTTLCache<BlahFields>()),
      );
      await cacheAdapter.invalidateKeyValuePairsAsync([]);
    });
  });
});

describe(GenericLocalMemoryCacher, () => {
  it('makes distinct cache keys for database adapter flavors, tables and values that contain delimiters or escape characters', () => {
    type PairFields = { id: string; first: string; second: string };
    const makeCacheKey = (
      databaseAdapterFlavor: string,
      tableName: string,
      first: string,
      second: string,
    ): string =>
      new GenericLocalMemoryCacher<PairFields, 'id'>(
        new EntityConfiguration<PairFields, 'id'>({
          idField: 'id',
          tableName,
          schema: {
            id: new UUIDField({ columnName: 'id', cache: true }),
            first: new StringField({ columnName: 'first' }),
            second: new StringField({ columnName: 'second' }),
          },
          databaseAdapterFlavor,
          cacheAdapterFlavor: 'local-memory',
        }),
        GenericLocalMemoryCacher.createNoOpCache(),
      ).makeCacheKeyForStorage(
        new CompositeFieldHolder<PairFields, 'id'>(['first', 'second']),
        new CompositeFieldValueHolder({ first, second }),
      );

    const cacheKeys = [
      makeCacheKey('a', 'b', 'c', 'd'),
      makeCacheKey('z', 'b', 'c', 'd'),
      // These collide unless delimiters are escaped
      makeCacheKey('a:b', 'c', 'd', 'e'),
      makeCacheKey('a', 'b:c', 'd', 'e'),
      makeCacheKey('a', 'b', 'c:d', 'e'),
      makeCacheKey('a', 'b', 'c', 'd:e'),
      // These collide unless escape characters are escaped
      makeCacheKey('a\\', 'b:c', 'd', 'e'),
      makeCacheKey('a:b\\', 'c', 'd', 'e'),
      makeCacheKey('a', 'b', 'c\\', 'd:e'),
      makeCacheKey('a', 'b', 'c:d\\', 'e'),
    ];
    expect(new Set(cacheKeys).size).toBe(cacheKeys.length);
  });

  it('namespaces secondary cache keys by flavor, table, and version separately from primary keys', () => {
    const primaryCacher = new GenericLocalMemoryCacher(
      entityConfiguration,
      GenericLocalMemoryCacher.createNoOpCache(),
    );
    const analyticsCacher = new GenericLocalMemoryCacher(
      new EntityConfiguration<BlahFields, 'id'>({
        idField: 'id',
        tableName: 'blah',
        schema: { id: new UUIDField({ columnName: 'id', cache: true }) },
        databaseAdapterFlavor: 'analytics',
        cacheAdapterFlavor: 'local-memory',
      }),
      GenericLocalMemoryCacher.createNoOpCache(),
    );

    const primaryStorageKey = primaryCacher.makeCacheKeyForStorage(
      new SingleFieldHolder('id'),
      new SingleFieldValueHolder('1'),
    );
    const primarySecondaryKey = primaryCacher.makeCacheKeyForSecondary('{"id":"1"}');
    const analyticsSecondaryKey = analyticsCacher.makeCacheKeyForSecondary('{"id":"1"}');

    expect(primarySecondaryKey).toBe('postgres:blah:0:secondary:{"id":"1"}');
    expect(analyticsSecondaryKey).toBe('analytics:blah:0:secondary:{"id":"1"}');
    expect(primarySecondaryKey).not.toBe(primaryStorageKey);
  });
});
