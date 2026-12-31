import {
  BufferField,
  CacheStatus,
  CompositeFieldHolder,
  CompositeFieldValueHolder,
  EntityConfiguration,
  GenericEntityCacheAdapter,
  SingleFieldHolder,
  SingleFieldValueHolder,
  StringField,
  transformCacheObjectToFields,
  transformFieldsToCacheObject,
  UUIDField,
} from '@expo/entity';
import { describe, expect, it } from '@jest/globals';
import type { Pipeline, Redis } from 'ioredis';
import { anything, instance, mock, verify, when } from 'ts-mockito';

import { GenericRedisCacher, RedisCacheInvalidationStrategy } from '../GenericRedisCacher.ts';
import { DOES_NOT_EXIST_REDIS } from '../index.ts';

type BlahFields = {
  id: string;
  fieldA: string;
  fieldB: string;
};

const entityConfiguration = new EntityConfiguration<BlahFields, 'id'>({
  idField: 'id',
  tableName: 'blah',
  cacheKeyVersion: 2,
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    fieldA: new StringField({ columnName: 'field_a', cache: true }),
    fieldB: new StringField({ columnName: 'field_b', cache: true }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

describe(GenericRedisCacher, () => {
  describe('loadManyAsync', () => {
    it('returns appropriate cache results', async () => {
      const redisResults = new Map();

      const mockRedisClient = mock<Redis>();

      // need to have one anything() for each element of spread, in this case 3
      when(mockRedisClient.mget(anything(), anything(), anything())).thenCall(async (...keys) =>
        keys.map((k) => redisResults.get(k) ?? null),
      );

      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mockRedisClient),
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
          },
        },
        entityConfiguration,
      );

      const cacheKeyWat = genericCacher['makeCacheKeyForStorage'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('wat'),
      );
      const cacheKeyWho = genericCacher['makeCacheKeyForStorage'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('who'),
      );
      const cacheKeyWhy = genericCacher['makeCacheKeyForStorage'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('why'),
      );

      redisResults.set(cacheKeyWat, JSON.stringify({ id: 'wat' }));
      redisResults.set(cacheKeyWho, DOES_NOT_EXIST_REDIS);

      const results = await genericCacher.loadManyAsync([cacheKeyWat, cacheKeyWho, cacheKeyWhy]);

      expect(results.get(cacheKeyWat)).toMatchObject({
        status: CacheStatus.HIT,
        item: { id: 'wat' },
      });
      expect(results.get(cacheKeyWho)).toMatchObject({ status: CacheStatus.NEGATIVE });
      expect(results.get(cacheKeyWhy)).toMatchObject({ status: CacheStatus.MISS });
      expect(results.size).toBe(3);
    });

    it('returns empty map when passed empty array of fieldValues', async () => {
      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mock<Redis>()),
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
          },
        },
        entityConfiguration,
      );
      const results = await genericCacher.loadManyAsync([]);
      expect(results).toEqual(new Map());
    });
  });

  describe('cacheHitsAndMissesAsync', () => {
    it('caches hits and misses in one Redis transaction and skips empty writes', async () => {
      const redisResults = new Map();

      const mockPipeline = mock<Pipeline>();
      when(mockPipeline.set(anything(), anything(), anything(), anything())).thenCall(
        (key, value, code, ttl) => {
          redisResults.set(key, { value, code, ttl });
          return pipeline;
        },
      );
      when(mockPipeline.exec()).thenResolve([]);
      const pipeline = instance(mockPipeline);

      const mockRedisClient = mock<Redis>();
      when(mockRedisClient.multi()).thenReturn(pipeline);

      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mockRedisClient),
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
          },
        },
        entityConfiguration,
      );

      await genericCacher.cacheHitsAndMissesAsync(new Map(), []);
      verify(mockRedisClient.multi()).never();

      const hitKey = genericCacher['makeCacheKeyForStorage'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('wat'),
      );
      const missKey = genericCacher['makeCacheKeyForStorage'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('who'),
      );
      const value = { id: 'wat', fieldA: 'a', fieldB: 'b' };

      await genericCacher.cacheHitsAndMissesAsync(new Map([[hitKey, value]]), [missKey]);

      verify(mockRedisClient.multi()).once();
      verify(mockPipeline.exec()).once();
      expect(redisResults.get(hitKey)).toMatchObject({
        value: JSON.stringify(value),
        code: 'EX',
        ttl: 1,
      });
      expect(DOES_NOT_EXIST_REDIS).toBe('');
      expect(redisResults.get(missKey)).toMatchObject({
        value: DOES_NOT_EXIST_REDIS,
        code: 'EX',
        ttl: 2,
      });
    });
  });

  describe('invalidateManyAsync', () => {
    it('invalidates correctly with RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION', async () => {
      const mockRedisClient = mock<Redis>();
      when(mockRedisClient.del()).thenResolve(1);

      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mockRedisClient),
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
          },
        },
        entityConfiguration,
      );
      const cacheKeys = genericCacher['makeCacheKeysForInvalidation'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('wat'),
      );
      expect(cacheKeys).toHaveLength(1);
      expect(cacheKeys[0]).toBe('hello-:single:blah:v4.2:id:wat');

      await genericCacher.invalidateManyAsync(cacheKeys);
      verify(mockRedisClient.del(...cacheKeys)).once();
    });

    it('escapes delimiters and backslashes in cache key parts', () => {
      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mock<Redis>()),
          cacheKeyPrefix: 'hello-',
          cacheKeyDelimiter: ':',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
          },
        },
        entityConfiguration,
      );

      // Entries that are already cached can be read only under exactly these keys
      const cacheKeys = ['plain', 'a:b', 'a\\b', 'a\\:b'].map((value) =>
        genericCacher['makeCacheKeyForStorage'](
          new SingleFieldHolder<BlahFields, 'id', 'fieldA'>('fieldA'),
          new SingleFieldValueHolder(value),
        ),
      );
      expect(cacheKeys).toEqual([
        'hello-:single:blah:v4.2:field_a:plain',
        'hello-:single:blah:v4.2:field_a:a\\:b',
        'hello-:single:blah:v4.2:field_a:a\\\\b',
        'hello-:single:blah:v4.2:field_a:a\\\\\\:b',
      ]);

      const compositeFieldHolder = new CompositeFieldHolder<BlahFields, 'id'>(['fieldA', 'fieldB']);
      const cacheKey1 = genericCacher['makeCacheKeyForStorage'](
        compositeFieldHolder,
        new CompositeFieldValueHolder({ fieldA: 'a:b', fieldB: 'c' }),
      );
      const cacheKey2 = genericCacher['makeCacheKeyForStorage'](
        compositeFieldHolder,
        new CompositeFieldValueHolder({ fieldA: 'a', fieldB: 'b:c' }),
      );

      expect(cacheKey1).not.toEqual(cacheKey2);
    });

    it('invalidates correctly with RedisCacheInvalidationStrategy.SURROUNDING_CACHE_KEY_VERSIONS', async () => {
      const mockRedisClient = mock<Redis>();
      when(mockRedisClient.del()).thenResolve(1);

      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mockRedisClient),
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.SURROUNDING_CACHE_KEY_VERSIONS,
          },
        },
        entityConfiguration,
      );
      const cacheKeys = genericCacher['makeCacheKeysForInvalidation'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('wat'),
      );
      expect(cacheKeys).toHaveLength(3);
      expect(cacheKeys[0]).toBe('hello-:single:blah:v4.1:id:wat');
      expect(cacheKeys[1]).toBe('hello-:single:blah:v4.2:id:wat');
      expect(cacheKeys[2]).toBe('hello-:single:blah:v4.3:id:wat');

      await genericCacher.invalidateManyAsync(cacheKeys);
      verify(mockRedisClient.del(...cacheKeys)).once();
    });

    it('invalidates correctly with RedisCacheInvalidationStrategy.CUSTOM', async () => {
      const mockRedisClient = mock<Redis>();
      when(mockRedisClient.del()).thenResolve(1);

      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mockRedisClient),
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CUSTOM,
            cacheKeyVersionsToInvalidateFn(cacheKeyVersion) {
              return [
                cacheKeyVersion - 1,
                cacheKeyVersion,
                cacheKeyVersion + 1,
                cacheKeyVersion + 2,
              ];
            },
          },
        },
        entityConfiguration,
      );
      const cacheKeys = genericCacher['makeCacheKeysForInvalidation'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('wat'),
      );
      expect(cacheKeys).toHaveLength(4);
      expect(cacheKeys[0]).toBe('hello-:single:blah:v4.1:id:wat');
      expect(cacheKeys[1]).toBe('hello-:single:blah:v4.2:id:wat');
      expect(cacheKeys[2]).toBe('hello-:single:blah:v4.3:id:wat');
      expect(cacheKeys[3]).toBe('hello-:single:blah:v4.4:id:wat');

      await genericCacher.invalidateManyAsync(cacheKeys);
      verify(mockRedisClient.del(...cacheKeys)).once();
    });

    it('returns when passed empty array of fieldValues', async () => {
      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mock<Redis>()),
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
          },
        },
        entityConfiguration,
      );
      await genericCacher.invalidateManyAsync([]);
    });

    it('throws when CUSTOM strategy returns an empty cacheKeyVersions list', () => {
      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mock<Redis>()),
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CUSTOM,
            cacheKeyVersionsToInvalidateFn: () => [],
          },
        },
        entityConfiguration,
      );
      expect(() =>
        genericCacher['makeCacheKeysForInvalidation'](
          new SingleFieldHolder('id'),
          new SingleFieldValueHolder('wat'),
        ),
      ).toThrow(/empty list/);
    });

    it('appends the current version when CUSTOM strategy omits it', async () => {
      const mockRedisClient = mock<Redis>();
      when(
        mockRedisClient.del(
          'hello-:single:blah:v4.0:id:wat',
          'hello-:single:blah:v4.1:id:wat',
          'hello-:single:blah:v4.2:id:wat',
        ),
      ).thenResolve(3);

      const genericCacher = new GenericRedisCacher(
        {
          redisClient: instance(mockRedisClient),
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CUSTOM,
            cacheKeyVersionsToInvalidateFn: () => [0, 1],
          },
        },
        entityConfiguration, // cacheKeyVersion = 2
      );
      const cacheAdapter = new GenericEntityCacheAdapter(genericCacher);
      await cacheAdapter.invalidateKeyValuePairsAsync([
        [new SingleFieldHolder('id'), new SingleFieldValueHolder('wat')],
      ]);
      verify(
        mockRedisClient.del(
          'hello-:single:blah:v4.0:id:wat',
          'hello-:single:blah:v4.1:id:wat',
          'hello-:single:blah:v4.2:id:wat',
        ),
      ).once();
    });
  });

  describe('GenericRedisCacheContext validation', () => {
    const validContext = {
      redisClient: instance(mock<Redis>()),
      cacheKeyDelimiter: ':',
      cacheKeyPrefix: 'hello-',
      ttlSecondsPositive: 1,
      ttlSecondsNegative: 2,
      invalidationConfig: {
        invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION as const,
      },
    };

    it('throws when cacheKeyDelimiter is not a single non-surrogate UTF-16 code unit', () => {
      for (const delimiter of ['', '::', '🔹', '\uD800', '\uDFFF']) {
        expect(
          () =>
            new GenericRedisCacher(
              { ...validContext, cacheKeyDelimiter: delimiter },
              entityConfiguration,
            ),
        ).toThrow(/cacheKeyDelimiter must be a single non-surrogate UTF-16 code unit/);
      }
      for (const delimiter of ['\uD7FF', '\uE000']) {
        expect(
          () =>
            new GenericRedisCacher(
              { ...validContext, cacheKeyDelimiter: delimiter },
              entityConfiguration,
            ),
        ).not.toThrow();
      }
    });

    it('throws when cacheKeyDelimiter is the escape character', () => {
      expect(
        () =>
          new GenericRedisCacher({ ...validContext, cacheKeyDelimiter: '\\' }, entityConfiguration),
      ).toThrow(/must not be the escape character/);
    });

    it('throws when ttlSecondsPositive is not a positive integer', () => {
      expect(
        () =>
          new GenericRedisCacher({ ...validContext, ttlSecondsPositive: 0 }, entityConfiguration),
      ).toThrow(/ttlSecondsPositive must be a positive integer/);
      expect(
        () =>
          new GenericRedisCacher({ ...validContext, ttlSecondsPositive: -1 }, entityConfiguration),
      ).toThrow(/ttlSecondsPositive must be a positive integer/);
      expect(
        () =>
          new GenericRedisCacher({ ...validContext, ttlSecondsPositive: 1.5 }, entityConfiguration),
      ).toThrow(/ttlSecondsPositive must be a positive integer/);
    });

    it('throws when ttlSecondsNegative is not a positive integer', () => {
      expect(
        () =>
          new GenericRedisCacher({ ...validContext, ttlSecondsNegative: 0 }, entityConfiguration),
      ).toThrow(/ttlSecondsNegative must be a positive integer/);
      expect(
        () =>
          new GenericRedisCacher({ ...validContext, ttlSecondsNegative: -1 }, entityConfiguration),
      ).toThrow(/ttlSecondsNegative must be a positive integer/);
      expect(
        () =>
          new GenericRedisCacher({ ...validContext, ttlSecondsNegative: 1.5 }, entityConfiguration),
      ).toThrow(/ttlSecondsNegative must be a positive integer/);
    });

    it('accepts a valid context', () => {
      expect(() => new GenericRedisCacher(validContext, entityConfiguration)).not.toThrow();
    });
  });

  describe('redisTransformerMap', () => {
    it('round-trips empty Buffer.alloc(0) as a Buffer instead of an empty string', async () => {
      const { redisTransformerMap } = await import('../RedisCommon.ts');
      type BufferEntityFields = { id: string; data: Buffer | null };
      const bufferEntityConfig = new EntityConfiguration<BufferEntityFields, 'id'>({
        idField: 'id',
        tableName: 'buf_test',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          data: new BufferField({ columnName: 'data', cache: false }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const cachedEmpty = transformFieldsToCacheObject(bufferEntityConfig, redisTransformerMap, {
        id: '1',
        data: Buffer.alloc(0),
      });
      expect(cachedEmpty).toEqual({ id: '1', data: '' });

      const restoredEmpty = transformCacheObjectToFields(
        bufferEntityConfig,
        redisTransformerMap,
        cachedEmpty,
      );
      expect(Buffer.isBuffer(restoredEmpty.data)).toBe(true);
      expect(restoredEmpty.data).toEqual(Buffer.alloc(0));

      const cachedNull = transformFieldsToCacheObject(bufferEntityConfig, redisTransformerMap, {
        id: '2',
        data: null,
      });
      expect(cachedNull).toEqual({ id: '2', data: null });
      const restoredNull = transformCacheObjectToFields(
        bufferEntityConfig,
        redisTransformerMap,
        cachedNull,
      );
      expect(restoredNull.data).toBeNull();
    });
  });
});
