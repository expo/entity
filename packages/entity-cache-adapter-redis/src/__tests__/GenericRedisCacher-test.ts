import {
  CacheStatus,
  CompositeFieldHolder,
  CompositeFieldValueHolder,
  EntityConfiguration,
  SingleFieldHolder,
  SingleFieldValueHolder,
  StringField,
  UUIDField,
} from '@expo/entity';
import { describe, expect, it } from '@jest/globals';
import type { Pipeline, Redis } from 'ioredis';
import { anything, instance, mock, verify, when } from 'ts-mockito';

import type { GenericRedisCacheContext, IRedis } from '../GenericRedisCacher.ts';
import { GenericRedisCacher, RedisCacheInvalidationStrategy } from '../GenericRedisCacher.ts';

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
      redisResults.set(cacheKeyWho, '');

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

  describe('cacheManyAsync', () => {
    it('correctly caches all objects', async () => {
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

      const cacheKey = genericCacher['makeCacheKeyForStorage'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('wat'),
      );

      const value = { id: 'wat', fieldA: 'a', fieldB: 'b' };

      await genericCacher.cacheManyAsync(new Map([[cacheKey, value]]));

      expect(redisResults.get(cacheKey)).toMatchObject({
        value: JSON.stringify(value),
        code: 'EX',
        ttl: 1,
      });
    });
  });

  describe('cacheDBMissesAsync', () => {
    it('correctly caches misses', async () => {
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

      const cacheKey = genericCacher['makeCacheKeyForStorage'](
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder('wat'),
      );

      await genericCacher.cacheDBMissesAsync([cacheKey]);

      expect(redisResults.get(cacheKey)).toMatchObject({
        value: '',
        code: 'EX',
        ttl: 2,
      });
    });
  });

  describe('cacheManyAndDBMissesAsync', () => {
    const makeContext = (redisClient: IRedis): GenericRedisCacheContext => ({
      redisClient,
      cacheKeyDelimiter: ':',
      cacheKeyPrefix: 'hello-',
      ttlSecondsPositive: 60,
      ttlSecondsNegative: 10,
      invalidationConfig: {
        invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
      },
    });

    it('sends objects and misses in one transaction, and nothing when there are neither', async () => {
      const mockPipeline = mock<Pipeline>();
      const pipeline = instance(mockPipeline);
      when(mockPipeline.set(anything(), anything(), anything(), anything())).thenReturn(pipeline);
      when(mockPipeline.exec()).thenResolve([]);
      const mockRedisClient = mock<Redis>();
      when(mockRedisClient.multi()).thenReturn(pipeline);
      const genericCacher = new GenericRedisCacher(
        makeContext(instance(mockRedisClient)),
        entityConfiguration,
      );

      await genericCacher.cacheManyAndDBMissesAsync(new Map(), []);
      verify(mockRedisClient.multi()).never();

      const object = { id: '1', fieldA: 'a', fieldB: 'b' };
      await genericCacher.cacheManyAndDBMissesAsync(new Map([['found', object]]), ['missing']);
      verify(mockRedisClient.multi()).once();
      verify(mockPipeline.set(anything(), anything(), anything(), anything())).twice();
      verify(mockPipeline.set('found', JSON.stringify(object), 'EX', 60)).once();
      verify(mockPipeline.set('missing', '', 'EX', 10)).once();
      verify(mockPipeline.exec()).once();
    });

    it('is off for subclasses, whose overrides it would bypass, without recursing on delegation', async () => {
      const mockPipeline = mock<Pipeline>();
      const pipeline = instance(mockPipeline);
      when(mockPipeline.set(anything(), anything(), anything(), anything())).thenReturn(pipeline);
      when(mockPipeline.exec()).thenResolve([]);
      const mockRedisClient = mock<Redis>();
      when(mockRedisClient.multi()).thenReturn(pipeline);

      class SubclassedCacher extends GenericRedisCacher<BlahFields, 'id'> {
        public override async cacheManyAndDBMissesAsync(
          objectMap: ReadonlyMap<string, Readonly<BlahFields>>,
          missKeys: readonly string[],
        ): Promise<void> {
          await this.cacheManyAsync(objectMap);
          await this.cacheDBMissesAsync(missKeys);
        }
      }
      const genericCacher = new SubclassedCacher(
        makeContext(instance(mockRedisClient)),
        entityConfiguration,
      );

      expect(genericCacher.supportsCombinedCacheWrites).toBeUndefined();
      await genericCacher.cacheManyAndDBMissesAsync(
        new Map([['found', { id: '1', fieldA: 'a', fieldB: 'b' }]]),
        ['missing'],
      );
      verify(mockPipeline.exec()).twice();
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

    it('does not collapse composite cache keys with delimiter-bearing parts', () => {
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
                cacheKeyVersion,
                cacheKeyVersion + 1,
                cacheKeyVersion + 2,
                cacheKeyVersion + 3,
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
      expect(cacheKeys[0]).toBe('hello-:single:blah:v4.2:id:wat');
      expect(cacheKeys[1]).toBe('hello-:single:blah:v4.3:id:wat');
      expect(cacheKeys[2]).toBe('hello-:single:blah:v4.4:id:wat');
      expect(cacheKeys[3]).toBe('hello-:single:blah:v4.5:id:wat');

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

    it('throws when cacheKeyDelimiter is empty', () => {
      expect(
        () =>
          new GenericRedisCacher({ ...validContext, cacheKeyDelimiter: '' }, entityConfiguration),
      ).toThrow(/cacheKeyDelimiter must be a non-empty string/);
    });

    it('throws when cacheKeyDelimiter contains the escape character', () => {
      expect(
        () =>
          new GenericRedisCacher({ ...validContext, cacheKeyDelimiter: '\\' }, entityConfiguration),
      ).toThrow(/must not contain the escape character/);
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
});
