import { CacheStatus, ViewerContext } from '@expo/entity';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { Redis } from 'ioredis';
import { URL } from 'url';

import type { GenericRedisCacheContext } from '../GenericRedisCacher.ts';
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
    await genericRedisCacher.cacheHitsAndMissesAsync(objectMap, []);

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
    await genericRedisCacher.cacheHitsAndMissesAsync(new Map(), [testKey]);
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
    await genericRedisCacher.cacheHitsAndMissesAsync(objectMap, []);

    await genericRedisCacher.invalidateManyAsync([testKey]);

    const loadedObjectMap = await genericRedisCacher.loadManyAsync([testKey]);
    const cacheLoadResult = loadedObjectMap.get(testKey)!;
    expect(cacheLoadResult.status).toBe(CacheStatus.MISS);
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
