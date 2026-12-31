import {
  BufferField,
  CacheStatus,
  EntityCacheAdapterTransientError,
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

import type { IRedis } from '../GenericRedisCacher.ts';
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

      await genericCacher.cacheHitsAndMissesAsync(new Map(), [], undefined);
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

      await genericCacher.cacheHitsAndMissesAsync(new Map([[hitKey, value]]), [missKey], undefined);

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

  describe('invalidation markers', () => {
    const makeRedisClient = (
      redisValues: ReadonlyMap<string, string> = new Map(),
    ): {
      redisClient: IRedis;
      calls: string[];
      mgetCalls: string[][];
      evalCalls: (string | number)[][];
      delCalls: string[][];
      writeKeys: (keys: readonly string[]) => void;
      failNextEval: (error: Error) => void;
    } => {
      const calls: string[] = [];
      const mgetCalls: string[][] = [];
      const evalCalls: (string | number)[][] = [];
      const delCalls: string[][] = [];
      let keysToReportWritten: readonly string[] | undefined;
      let evalError: Error | undefined;
      const redisClient: IRedis = {
        mget: async (...keys) => {
          calls.push('mget');
          mgetCalls.push(keys);
          return keys.map((key) => redisValues.get(key) ?? null);
        },
        multi: () => {
          throw new Error('unexpected multi');
        },
        del: async (...keys) => {
          calls.push('del');
          delCalls.push(keys);
        },
        eval: async (_script, numberOfKeys, ...args) => {
          calls.push('eval');
          evalCalls.push([numberOfKeys, ...args]);
          if (evalError) {
            const error = evalError;
            evalError = undefined;
            throw error;
          }
          // reports the position of every pair of a fill as written unless writeKeys says otherwise
          const keys = args.slice(0, numberOfKeys).filter((_key, i) => i % 2 === 0) as string[];
          return keys.flatMap((key, i) =>
            !keysToReportWritten || keysToReportWritten.includes(key) ? [i + 1] : [],
          );
        },
        time: async () => {
          calls.push('time');
          return ['1700000000', '123456'];
        },
      };
      return {
        redisClient,
        calls,
        mgetCalls,
        evalCalls,
        delCalls,
        writeKeys: (keys) => {
          keysToReportWritten = keys;
        },
        failNextEval: (error) => {
          evalError = error;
        },
      };
    };
    const makeCacher = (
      redisClient: IRedis,
      contextOptions: { ttlSecondsInvalidationMarker?: number; cacheKeyDelimiter?: string } = {
        ttlSecondsInvalidationMarker: 10,
      },
    ): GenericRedisCacher<BlahFields, 'id'> =>
      new GenericRedisCacher(
        {
          redisClient,
          cacheKeyDelimiter: ':',
          cacheKeyPrefix: 'hello-',
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 2,
          ...contextOptions,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
          },
        },
        entityConfiguration,
      );
    const loadedAtMilliseconds = 1_700_000_000_123;

    it('reads the time, then keys with their marker keys, and returns with each miss what it found', async () => {
      const { redisClient, calls, mgetCalls } = makeRedisClient(
        new Map([
          ['k2:\\!', 'marker'],
          ['k3', JSON.stringify({ id: 'a' })],
          ['k4', ''],
        ]),
      );

      const results = await makeCacher(redisClient).loadManyAsync(['k1', 'k2', 'k3', 'k4']);

      expect(calls).toEqual(['time', 'mget']);
      expect(mgetCalls).toEqual([['k1', 'k2', 'k3', 'k4', 'k1:\\!', 'k2:\\!', 'k3:\\!', 'k4:\\!']]);
      expect(results).toEqual(
        new Map([
          ['k1', { status: CacheStatus.MISS, fillToken: { found: '', loadedAtMilliseconds } }],
          [
            'k2',
            { status: CacheStatus.MISS, fillToken: { found: 'marker', loadedAtMilliseconds } },
          ],
          ['k3', { status: CacheStatus.HIT, item: { id: 'a' } }],
          ['k4', { status: CacheStatus.NEGATIVE }],
        ]),
      );
    });

    it('reads keys in calls of 1,000 keys and their marker keys', async () => {
      const { redisClient, calls, mgetCalls } = makeRedisClient(new Map([['k2400:\\!', 'marker']]));
      const keys = Array.from({ length: 2500 }, (_, i) => `k${i}`);

      const results = await makeCacher(redisClient).loadManyAsync(keys);

      expect(calls).toEqual(['time', 'mget', 'mget', 'mget']);
      expect(mgetCalls.map((mgetKeys) => mgetKeys.length)).toEqual([2000, 2000, 1000]);
      expect(mgetCalls[2]!.slice(499, 501)).toEqual(['k2499', 'k2000:\\!']);
      expect(results.get('k2400')).toEqual({
        status: CacheStatus.MISS,
        fillToken: { found: 'marker', loadedAtMilliseconds },
      });
      expect(results.size).toBe(2500);
    });

    it('loads only the keys when markers are off', async () => {
      const { redisClient, calls, mgetCalls } = makeRedisClient();

      const results = await makeCacher(redisClient, {}).loadManyAsync(['k1']);

      expect(calls).toEqual(['mget']);
      expect(mgetCalls).toEqual([['k1']]);
      expect(results).toEqual(new Map([['k1', { status: CacheStatus.MISS }]]));
    });

    it('fills with one EVAL per 1,000 keys and passes what each load found', async () => {
      const { redisClient, evalCalls } = makeRedisClient();
      const keys = Array.from({ length: 2500 }, (_, i) => `k${i}`);
      const fillTokens = new Map(
        keys.map((key, i) => [key, { found: `m${key}`, loadedAtMilliseconds: i }]),
      );

      const skipped = await makeCacher(redisClient).cacheHitsAndMissesAsync(
        new Map([['k0', { id: 'a', fieldA: 'b', fieldB: 'c' }]]),
        keys.slice(1),
        fillTokens,
      );

      expect(skipped).toEqual({ skippedCacheKeys: [] });
      expect(evalCalls.map(([numberOfKeys]) => numberOfKeys)).toEqual([2000, 2000, 1000]);
      expect(evalCalls[0]!.slice(1, 5)).toEqual(['k0', 'k0:\\!', 'k1', 'k1:\\!']);
      expect(evalCalls[0]!.slice(2001, 2010)).toEqual([
        9000,
        'mk0',
        0,
        JSON.stringify({ id: 'a', fieldA: 'b', fieldB: 'c' }),
        1,
        'mk1',
        1,
        '',
        2,
      ]);
      expect(evalCalls[2]!.slice(-4)).toEqual(['mk2499', 2499, '', 2]);
    });

    it('gives a load half the marker TTL when the TTL is one second', async () => {
      const { redisClient, evalCalls } = makeRedisClient();

      await makeCacher(redisClient, { ttlSecondsInvalidationMarker: 1 }).cacheHitsAndMissesAsync(
        new Map(),
        ['k1'],
        undefined,
      );

      expect(evalCalls[0]![3]).toBe(500);
    });

    it('returns the keys that the script did not write', async () => {
      const { redisClient, writeKeys } = makeRedisClient();
      writeKeys(['k2']);

      const skipped = await makeCacher(redisClient).cacheHitsAndMissesAsync(
        new Map(),
        ['k1', 'k2'],
        undefined,
      );

      expect(skipped).toEqual({ skippedCacheKeys: ['k1'] });
    });

    it('passes no marker and no load time for a fill without a fill token', async () => {
      const { redisClient, evalCalls } = makeRedisClient();

      await makeCacher(redisClient).cacheHitsAndMissesAsync(new Map(), ['k1'], undefined);

      expect(evalCalls).toEqual([[2, 'k1', 'k1:\\!', 9000, '', '', '', 2]]);
    });

    it('throws when the client returns something other than the time', async () => {
      for (const reply of [[], '1700000000', ['', ''], ['1700000000', '1000000'], new Date(0)]) {
        const { redisClient } = makeRedisClient();
        redisClient.time = async () => reply as any;

        await expect(makeCacher(redisClient).loadManyAsync(['k1'])).rejects.toThrow(
          `redisClient.time returned ${JSON.stringify(reply)}`,
        );
      }
    });

    it('reads the time from numbers too', async () => {
      const { redisClient } = makeRedisClient();
      redisClient.time = async () => [1_700_000_000, 123_456];

      const results = await makeCacher(redisClient).loadManyAsync(['k1']);

      expect(results.get('k1')).toEqual({
        status: CacheStatus.MISS,
        fillToken: { found: '', loadedAtMilliseconds },
      });
    });

    it('throws when the client returns something other than positions from the fill script', async () => {
      for (const reply of [undefined, [0], [2]]) {
        const { redisClient } = makeRedisClient();
        redisClient.eval = async () => reply;

        await expect(
          makeCacher(redisClient).cacheHitsAndMissesAsync(new Map(), ['k1'], undefined),
        ).rejects.toThrow(`redisClient.eval returned ${JSON.stringify(reply)}`);
      }
    });

    it('invalidates with a new marker for each call', async () => {
      const { redisClient, evalCalls, delCalls } = makeRedisClient();
      const cacher = makeCacher(redisClient);

      await cacher.invalidateManyAsync(['k1', 'k2']);
      await cacher.invalidateManyAsync(['k1']);

      expect(evalCalls.map((args) => [...args.slice(0, -2), args.at(-1)])).toEqual([
        [4, 'k1', 'k1:\\!', 'k2', 'k2:\\!', 10],
        [2, 'k1', 'k1:\\!', 10],
      ]);
      expect(evalCalls[0]!.at(-2)).not.toBe(evalCalls[1]!.at(-2));
      expect(delCalls).toEqual([]);
    });

    it('uses another marker key part when the delimiter is the one in the usual part', async () => {
      const { redisClient, evalCalls } = makeRedisClient();

      await makeCacher(redisClient, {
        ttlSecondsInvalidationMarker: 10,
        cacheKeyDelimiter: '!',
      }).invalidateManyAsync(['k1']);

      expect(evalCalls[0]!.slice(1, 3)).toEqual(['k1', 'k1!\\?']);
    });

    it('deletes the keys when Redis is out of memory, as Redis 7 and later and Redis 6 report it', async () => {
      for (const message of [
        "OOM command not allowed when used memory > 'maxmemory'. script: c7650fb52d0502a19a14a53dee740262704bebee, on @user_script:1.",
        "ERR Error running script (call to f_c7650fb52d0502a19a14a53dee740262704bebee): @user_script:1: @user_script: 1: -OOM command not allowed when used memory > 'maxmemory'.",
      ]) {
        const { redisClient, delCalls, failNextEval } = makeRedisClient();
        failNextEval(new Error(message));

        await makeCacher(redisClient).invalidateManyAsync(['k1', 'k2']);

        expect(delCalls).toEqual([['k1', 'k2']]);
      }
    });

    it('deletes the keys and rethrows other errors from writing markers', async () => {
      const { redisClient, delCalls, failNextEval } = makeRedisClient();
      failNextEval(new Error('NOPERM this user has no permissions to run the eval command'));

      await expect(makeCacher(redisClient).invalidateManyAsync(['k1'])).rejects.toThrow(
        EntityCacheAdapterTransientError,
      );
      expect(delCalls).toEqual([['k1']]);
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

    it('throws when ttlSecondsInvalidationMarker is not a positive integer', () => {
      for (const ttlSecondsInvalidationMarker of [0, -1, 1.5]) {
        expect(
          () =>
            new GenericRedisCacher(
              { ...validContext, ttlSecondsInvalidationMarker },
              entityConfiguration,
            ),
        ).toThrow(/ttlSecondsInvalidationMarker must be a positive integer/);
      }
    });

    it('throws when ttlSecondsInvalidationMarker is set for a Redis Cluster client', () => {
      const redisClient = Object.assign(instance(mock<Redis>()), { isCluster: true });
      expect(
        () =>
          new GenericRedisCacher(
            { ...validContext, redisClient, ttlSecondsInvalidationMarker: 10 },
            entityConfiguration,
          ),
      ).toThrow(/does not support Redis Cluster/);
    });

    it('throws when ttlSecondsInvalidationMarker is set and the client has no eval or no time', () => {
      const redisClient: IRedis = {
        mget: async () => [],
        multi: () => {
          throw new Error('unused');
        },
        del: async () => {},
      };
      for (const client of [
        redisClient,
        { ...redisClient, eval: async () => [] },
        { ...redisClient, time: async () => [] },
      ]) {
        expect(
          () =>
            new GenericRedisCacher(
              { ...validContext, redisClient: client, ttlSecondsInvalidationMarker: 10 },
              entityConfiguration,
            ),
        ).toThrow(/requires a redisClient that implements eval and time/);
      }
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
          data: new BufferField({ columnName: 'data', cache: true }),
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
