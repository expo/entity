import type { CacheLoadResult } from '@expo/entity';
import { CacheStatus, ViewerContext } from '@expo/entity';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { Redis } from 'ioredis';
import { URL } from 'url';

import type { GenericRedisCacheContext, IRedis } from '../GenericRedisCacher.ts';
import type { RedisTestEntityFields } from '../__testfixtures__/RedisTestEntity.ts';
import {
  RedisTestEntity,
  redisTestEntityConfiguration,
} from '../__testfixtures__/RedisTestEntity.ts';
import { createRedisIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createRedisIntegrationTestEntityCompanionProvider.ts';
import {
  DOES_NOT_EXIST_REDIS,
  GenericRedisCacher,
  RedisCacheInvalidationStrategy,
} from '../index.ts';

class TestViewerContext extends ViewerContext {}

describe(GenericRedisCacher, () => {
  let genericRedisCacheContext: GenericRedisCacheContext;

  beforeAll(() => {
    genericRedisCacheContext = {
      redisClient: new Redis(new URL(process.env['REDIS_URL']!).toString()),
      cacheKeyDelimiter: ':',
      cacheKeyPrefix: 'test-',
      ttlSecondsPositive: 86400, // 1 day
      ttlSecondsNegative: 600, // 10 minutes
      invalidationConfig: {
        invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
      },
    };
  });

  beforeEach(async () => {
    await (genericRedisCacheContext.redisClient as Redis).flushdb();
  });
  afterAll(async () => {
    (genericRedisCacheContext.redisClient as Redis).disconnect();
  });

  it('has correct caching and loading behavior', async () => {
    const viewerContext = new TestViewerContext(
      createRedisIntegrationTestEntityCompanionProvider(genericRedisCacheContext),
    );
    const genericRedisCacher = new GenericRedisCacher(
      genericRedisCacheContext,
      redisTestEntityConfiguration,
    );
    const date = new Date();
    const buffer = Buffer.from('hello world');
    const entity1Created = await RedisTestEntity.creator(viewerContext)
      .setField('name', 'blah')
      .setField('dateField', date)
      .setField('bufferField', buffer)
      .createAsync();
    const testKey = `test-id-key-${entity1Created.getID()}`;
    const objectMap = new Map<string, Readonly<RedisTestEntityFields>>([
      [testKey, entity1Created.getAllFields()],
    ]);
    await genericRedisCacher.cacheHitsAndMissesAsync(objectMap, [], undefined);

    const cachedJSON = await (genericRedisCacheContext.redisClient as Redis).get(testKey);
    const cachedValue = JSON.parse(cachedJSON!);
    expect(cachedValue).toMatchObject({
      id: entity1Created.getID(),
      dateField: date.toISOString(),
    });

    const loadedObjectMap = await genericRedisCacher.loadManyAsync([testKey]);
    const cacheLoadResult = loadedObjectMap.get(testKey)!;
    expect(cacheLoadResult).toMatchObject({
      status: CacheStatus.HIT,
      item: entity1Created.getAllFields(),
    });
    expect(loadedObjectMap.size).toBe(1);
  });

  it('has correct negative caching behaviour', async () => {
    const genericRedisCacher = new GenericRedisCacher(
      genericRedisCacheContext,
      redisTestEntityConfiguration,
    );

    const testKey = `test-id-key-non-existent-id`;
    await genericRedisCacher.cacheHitsAndMissesAsync(new Map(), [testKey], undefined);
    expect(await (genericRedisCacheContext.redisClient as Redis).get(testKey)).toBe(
      DOES_NOT_EXIST_REDIS,
    );
    const loadedObjectMap = await genericRedisCacher.loadManyAsync([testKey]);
    const cacheLoadResult = loadedObjectMap.get(testKey)!;
    expect(cacheLoadResult.status).toBe(CacheStatus.NEGATIVE);
  });

  it('has correct invalidation behaviour', async () => {
    const viewerContext = new TestViewerContext(
      createRedisIntegrationTestEntityCompanionProvider(genericRedisCacheContext),
    );
    const genericRedisCacher = new GenericRedisCacher(
      genericRedisCacheContext,
      redisTestEntityConfiguration,
    );
    const date = new Date();
    const buffer = Buffer.from('hello world');
    const entity1Created = await RedisTestEntity.creator(viewerContext)
      .setField('name', 'blah')
      .setField('dateField', date)
      .setField('bufferField', buffer)
      .createAsync();
    const testKey = `test-id-key-${entity1Created.getID()}`;
    const objectMap = new Map<string, Readonly<RedisTestEntityFields>>([
      [testKey, entity1Created.getAllFields()],
    ]);
    await genericRedisCacher.cacheHitsAndMissesAsync(objectMap, [], undefined);

    await genericRedisCacher.invalidateManyAsync([testKey]);

    const loadedObjectMap = await genericRedisCacher.loadManyAsync([testKey]);
    const cacheLoadResult = loadedObjectMap.get(testKey)!;
    expect(cacheLoadResult.status).toBe(CacheStatus.MISS);
  });

  describe('invalidation markers', () => {
    const fillTokensOf = (
      loadResults: ReadonlyMap<string, CacheLoadResult<RedisTestEntityFields>>,
    ): ReadonlyMap<string, unknown> =>
      new Map(
        [...loadResults].flatMap(([key, loadResult]) =>
          loadResult.status === CacheStatus.MISS ? [[key, loadResult.fillToken]] : [],
        ),
      );

    const setUpAsync = async (): Promise<{
      cacher: GenericRedisCacher<RedisTestEntityFields, 'id'>;
      hitKey: string;
      missKey: string;
      objectMap: Map<string, Readonly<RedisTestEntityFields>>;
    }> => {
      const viewerContext = new TestViewerContext(
        createRedisIntegrationTestEntityCompanionProvider(genericRedisCacheContext),
      );
      const entity = await RedisTestEntity.creator(viewerContext)
        .setField('name', 'blah')
        .setField('dateField', new Date())
        .createAsync();
      const hitKey = `test-id-key-${entity.getID()}`;
      return {
        cacher: new GenericRedisCacher(
          { ...genericRedisCacheContext, ttlSecondsInvalidationMarker: 10 },
          redisTestEntityConfiguration,
        ),
        hitKey,
        missKey: 'test-id-key-marker-non-existent-id',
        objectMap: new Map([[hitKey, entity.getAllFields()]]),
      };
    };

    it('does not cache results of a load that started before an invalidation', async () => {
      const { cacher, hitKey, missKey, objectMap } = await setUpAsync();

      const loadResults = await cacher.loadManyAsync([hitKey, missKey]);
      await cacher.invalidateManyAsync([hitKey, missKey]);
      await cacher.cacheHitsAndMissesAsync(objectMap, [missKey], fillTokensOf(loadResults));

      const results = await cacher.loadManyAsync([hitKey, missKey]);
      expect(results.get(hitKey)).toMatchObject({ status: CacheStatus.MISS });
      expect(results.get(missKey)).toMatchObject({ status: CacheStatus.MISS });
    });

    it('caches results of a load that started after an invalidation', async () => {
      const { cacher, hitKey, missKey, objectMap } = await setUpAsync();

      await cacher.invalidateManyAsync([hitKey, missKey]);
      const loadResults = await cacher.loadManyAsync([hitKey, missKey]);
      await cacher.cacheHitsAndMissesAsync(objectMap, [missKey], fillTokensOf(loadResults));

      const results = await cacher.loadManyAsync([hitKey, missKey]);
      expect(results.get(hitKey)).toMatchObject({
        status: CacheStatus.HIT,
        item: objectMap.get(hitKey),
      });
      expect(results.get(missKey)).toMatchObject({ status: CacheStatus.NEGATIVE });
    });

    it('does not cache results of a load that started between two invalidations', async () => {
      const { cacher, hitKey, missKey, objectMap } = await setUpAsync();

      await cacher.invalidateManyAsync([hitKey, missKey]);
      const loadResults = await cacher.loadManyAsync([hitKey, missKey]);
      await cacher.invalidateManyAsync([hitKey, missKey]);
      await cacher.cacheHitsAndMissesAsync(objectMap, [missKey], fillTokensOf(loadResults));

      const results = await cacher.loadManyAsync([hitKey, missKey]);
      expect(results.get(hitKey)).toMatchObject({ status: CacheStatus.MISS });
      expect(results.get(missKey)).toMatchObject({ status: CacheStatus.MISS });
    });

    it('fills each load with what that load found when loads share a cacher', async () => {
      const { cacher, hitKey, objectMap } = await setUpAsync();

      const firstLoadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.invalidateManyAsync([hitKey]);
      const secondLoadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.cacheHitsAndMissesAsync(objectMap, [], fillTokensOf(firstLoadResults));
      expect((await cacher.loadManyAsync([hitKey])).get(hitKey)).toMatchObject({
        status: CacheStatus.MISS,
      });

      await cacher.cacheHitsAndMissesAsync(objectMap, [], fillTokensOf(secondLoadResults));
      expect((await cacher.loadManyAsync([hitKey])).get(hitKey)).toMatchObject({
        status: CacheStatus.HIT,
      });
    });

    it('does not replace a miss cached after an invalidation with the result of an earlier load', async () => {
      const { cacher, hitKey, objectMap } = await setUpAsync();

      const earlierLoadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.invalidateManyAsync([hitKey]);
      const laterLoadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.cacheHitsAndMissesAsync(new Map(), [hitKey], fillTokensOf(laterLoadResults));
      await cacher.cacheHitsAndMissesAsync(objectMap, [], fillTokensOf(earlierLoadResults));

      expect((await cacher.loadManyAsync([hitKey])).get(hitKey)).toMatchObject({
        status: CacheStatus.NEGATIVE,
      });
    });

    it('does not replace a newer value with the result of an earlier load once a marker is gone', async () => {
      const { cacher, hitKey, objectMap } = await setUpAsync();
      const newerObjectMap = new Map([[hitKey, { ...objectMap.get(hitKey)!, name: 'newer' }]]);

      const earlierLoadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.invalidateManyAsync([hitKey]);
      const laterLoadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.cacheHitsAndMissesAsync(newerObjectMap, [], fillTokensOf(laterLoadResults));
      // the marker is evicted
      await (genericRedisCacheContext.redisClient as Redis).del(`${hitKey}:\\!`);
      await cacher.cacheHitsAndMissesAsync(objectMap, [], fillTokensOf(earlierLoadResults));

      expect((await cacher.loadManyAsync([hitKey])).get(hitKey)).toMatchObject({
        status: CacheStatus.HIT,
        item: { name: 'newer' },
      });
    });

    it('does not cache results of a load that started before an invalidation once its marker has expired', async () => {
      const { hitKey, objectMap } = await setUpAsync();
      const cacher = new GenericRedisCacher(
        { ...genericRedisCacheContext, ttlSecondsInvalidationMarker: 1 },
        redisTestEntityConfiguration,
      );

      const loadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.invalidateManyAsync([hitKey]);
      // a fill that reaches Redis late, for example after a reconnect
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const skipped = await cacher.cacheHitsAndMissesAsync(
        objectMap,
        [],
        fillTokensOf(loadResults),
      );

      expect(await (genericRedisCacheContext.redisClient as Redis).exists(`${hitKey}:\\!`)).toBe(0);
      expect(skipped).toEqual({ skippedCacheKeys: [hitKey] });
    });

    it('does not cache results of a load whose marker comes back when an invalidation is sent again', async () => {
      const { cacher, hitKey, objectMap } = await setUpAsync();
      const redisClient = genericRedisCacheContext.redisClient as Redis;
      const sentScripts: [string, number, ...(string | number)[]][] = [];
      const recordingRedisClient: IRedis = {
        mget: async (...keys) => await redisClient.mget(...keys),
        multi: () => redisClient.multi(),
        del: async (...keys) => await redisClient.del(...keys),
        eval: async (script, numberOfKeys, ...args) => {
          sentScripts.push([script, numberOfKeys, ...args]);
          return await redisClient.eval(script, numberOfKeys, ...args);
        },
        time: async () => await redisClient.time(),
      };
      const recordingCacher = new GenericRedisCacher(
        {
          ...genericRedisCacheContext,
          redisClient: recordingRedisClient,
          ttlSecondsInvalidationMarker: 10,
        },
        redisTestEntityConfiguration,
      );

      await recordingCacher.invalidateManyAsync([hitKey]);
      const loadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.invalidateManyAsync([hitKey]);
      // the client sends the first invalidation again after a reconnect
      const [script, numberOfKeys, ...args] = sentScripts[0]!;
      await redisClient.eval(script, numberOfKeys, ...args);
      const skipped = await cacher.cacheHitsAndMissesAsync(
        objectMap,
        [],
        fillTokensOf(loadResults),
      );

      expect(skipped).toEqual({ skippedCacheKeys: [hitKey] });
    });

    it('fills a key without a fill token only if no marker is set for it', async () => {
      const { cacher, hitKey, objectMap } = await setUpAsync();

      await cacher.invalidateManyAsync([hitKey]);
      const skippedWithMarker = await cacher.cacheHitsAndMissesAsync(objectMap, [], undefined);
      // the marker expires
      await (genericRedisCacheContext.redisClient as Redis).del(`${hitKey}:\\!`);
      const skippedWithoutMarker = await cacher.cacheHitsAndMissesAsync(objectMap, [], undefined);

      expect(skippedWithMarker).toEqual({ skippedCacheKeys: [hitKey] });
      expect(skippedWithoutMarker).toEqual({ skippedCacheKeys: [] });
    });

    it('fills keys through a client with a key prefix', async () => {
      const { hitKey, objectMap } = await setUpAsync();
      const prefixedRedisClient = new Redis(new URL(process.env['REDIS_URL']!).toString(), {
        keyPrefix: 'prefixed-',
      });
      const cacher = new GenericRedisCacher(
        {
          ...genericRedisCacheContext,
          redisClient: prefixedRedisClient,
          ttlSecondsInvalidationMarker: 10,
        },
        redisTestEntityConfiguration,
      );

      try {
        const loadResults = await cacher.loadManyAsync([hitKey]);
        const skipped = await cacher.cacheHitsAndMissesAsync(
          objectMap,
          [],
          fillTokensOf(loadResults),
        );

        expect(skipped).toEqual({ skippedCacheKeys: [] });
        expect((await cacher.loadManyAsync([hitKey])).get(hitKey)).toMatchObject({
          status: CacheStatus.HIT,
        });
      } finally {
        prefixedRedisClient.disconnect();
      }
    });

    it('fills 30,000 keys in one call', async () => {
      const { cacher } = await setUpAsync();
      const keys = Array.from({ length: 30_000 }, (_, i) => `test-id-key-many-${i}`);

      const loadResults = await cacher.loadManyAsync(keys);
      await cacher.cacheHitsAndMissesAsync(new Map(), keys, fillTokensOf(loadResults));

      const results = await cacher.loadManyAsync(keys);
      expect([...results.values()].every((r) => r.status === CacheStatus.NEGATIVE)).toBe(true);
    });

    it('invalidates keys for a cacher with markers off', async () => {
      const { cacher, hitKey, objectMap } = await setUpAsync();
      const cacherWithMarkersOff = new GenericRedisCacher(
        genericRedisCacheContext,
        redisTestEntityConfiguration,
      );
      await cacherWithMarkersOff.cacheHitsAndMissesAsync(objectMap, [], undefined);

      await cacher.invalidateManyAsync([hitKey]);

      expect((await cacherWithMarkersOff.loadManyAsync([hitKey])).get(hitKey)).toEqual({
        status: CacheStatus.MISS,
      });
    });

    it('does not cache results of a load that started before an invalidation once a newer value is gone', async () => {
      const { cacher, hitKey, objectMap } = await setUpAsync();

      const earlierLoadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.invalidateManyAsync([hitKey]);
      const laterLoadResults = await cacher.loadManyAsync([hitKey]);
      await cacher.cacheHitsAndMissesAsync(objectMap, [], fillTokensOf(laterLoadResults));
      // the newer value expires or is evicted
      await (genericRedisCacheContext.redisClient as Redis).del(hitKey);
      const skipped = await cacher.cacheHitsAndMissesAsync(
        objectMap,
        [],
        fillTokensOf(earlierLoadResults),
      );

      expect(skipped).toEqual({ skippedCacheKeys: [hitKey] });
      expect((await cacher.loadManyAsync([hitKey])).get(hitKey)).toMatchObject({
        status: CacheStatus.MISS,
      });
    });
  });

  it('caches hits and misses together in one call', async () => {
    const viewerContext = new TestViewerContext(
      createRedisIntegrationTestEntityCompanionProvider(genericRedisCacheContext),
    );
    const genericRedisCacher = new GenericRedisCacher(
      genericRedisCacheContext,
      redisTestEntityConfiguration,
    );
    const date = new Date();
    const buffer = Buffer.from('hello world');
    const entity1Created = await RedisTestEntity.creator(viewerContext)
      .setField('name', 'blah')
      .setField('dateField', date)
      .setField('bufferField', buffer)
      .createAsync();
    const hitKey = `test-id-key-${entity1Created.getID()}`;
    const missKey = 'test-id-key-mixed-non-existent-id';
    await genericRedisCacher.cacheHitsAndMissesAsync(
      new Map<string, Readonly<RedisTestEntityFields>>([[hitKey, entity1Created.getAllFields()]]),
      [missKey],
      undefined,
    );

    const loadedObjectMap = await genericRedisCacher.loadManyAsync([hitKey, missKey]);
    expect(loadedObjectMap.get(hitKey)).toMatchObject({
      status: CacheStatus.HIT,
      item: entity1Created.getAllFields(),
    });
    expect(loadedObjectMap.get(missKey)).toMatchObject({
      status: CacheStatus.NEGATIVE,
    });
    expect(loadedObjectMap.size).toBe(2);
  });
});
