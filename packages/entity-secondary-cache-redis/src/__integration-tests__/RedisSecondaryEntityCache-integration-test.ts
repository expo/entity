import type { AuthorizationResultBasedEntityLoader, EntityConstructionUtils } from '@expo/entity';
import { EntitySecondaryCacheLoader, mapMapAsync, ViewerContext } from '@expo/entity';
import type { GenericRedisCacheContext } from '@expo/entity-cache-adapter-redis';
import { RedisCacheInvalidationStrategy } from '@expo/entity-cache-adapter-redis';
import nullthrows from '@expo/nullthrows';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { Redis } from 'ioredis';
import { URL } from 'url';

import { RedisSecondaryEntityCache } from '../RedisSecondaryEntityCache.ts';
import type {
  RedisTestEntityFields,
  RedisTestEntityPrivacyPolicy,
} from '../__testfixtures__/RedisTestEntity.ts';
import {
  RedisTestEntity,
  redisTestEntityConfiguration,
} from '../__testfixtures__/RedisTestEntity.ts';
import { createRedisIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createRedisIntegrationTestEntityCompanionProvider.ts';

class TestViewerContext extends ViewerContext {}

type TestLoadParams = { id: string };

const FAKE_ID = 'fake';

class TestSecondaryRedisCacheLoader extends EntitySecondaryCacheLoader<
  TestLoadParams,
  RedisTestEntityFields,
  'id',
  TestViewerContext,
  RedisTestEntity,
  RedisTestEntityPrivacyPolicy
> {
  public databaseLoadCount = 0;

  constructor(
    secondaryEntityCache: RedisSecondaryEntityCache<RedisTestEntityFields, 'id', TestLoadParams>,
    constructionUtils: EntityConstructionUtils<
      RedisTestEntityFields,
      'id',
      TestViewerContext,
      RedisTestEntity,
      RedisTestEntityPrivacyPolicy,
      keyof RedisTestEntityFields
    >,
    private readonly entityLoader: AuthorizationResultBasedEntityLoader<
      RedisTestEntityFields,
      'id',
      TestViewerContext,
      RedisTestEntity,
      RedisTestEntityPrivacyPolicy,
      keyof RedisTestEntityFields
    >,
  ) {
    super(secondaryEntityCache, constructionUtils);
  }

  protected async fetchObjectsFromDatabaseAsync(
    loadParamsArray: readonly Readonly<TestLoadParams>[],
  ): Promise<ReadonlyMap<Readonly<TestLoadParams>, Readonly<RedisTestEntityFields> | null>> {
    this.databaseLoadCount += loadParamsArray.length;

    const emptyMap = new Map(loadParamsArray.map((p) => [p, null]));
    return await mapMapAsync(emptyMap, async (_value, loadParams) => {
      if (loadParams.id === FAKE_ID) {
        return null;
      }
      return nullthrows(
        (await this.entityLoader.loadManyByFieldEqualingAsync('id', loadParams.id))[0],
      )
        .enforceValue()
        .getAllFields();
    });
  }
}

describe(RedisSecondaryEntityCache, () => {
  const redisClient = new Redis(new URL(process.env['REDIS_URL']!).toString());
  let genericRedisCacheContext: GenericRedisCacheContext;

  beforeAll(() => {
    genericRedisCacheContext = {
      redisClient,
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
    await redisClient.flushdb();
  });
  afterAll(async () => {
    redisClient.disconnect();
  });

  it('Loads through secondary loader, caches, and invalidates', async () => {
    const viewerContext = new TestViewerContext(
      createRedisIntegrationTestEntityCompanionProvider(genericRedisCacheContext),
    );

    const createdEntity = await RedisTestEntity.creator(viewerContext)
      .setField('name', 'wat')
      .createAsync();

    const secondaryCacheLoader = new TestSecondaryRedisCacheLoader(
      new RedisSecondaryEntityCache(
        redisTestEntityConfiguration,
        genericRedisCacheContext,
        'test-namespace',
        (loadParams) => ['test-key', loadParams.id],
      ),
      EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(RedisTestEntity, viewerContext),
      RedisTestEntity.loaderWithAuthorizationResults(viewerContext),
    );

    const loadParams = { id: createdEntity.getID() };
    const results = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(nullthrows(results.get(loadParams)).enforceValue().getID()).toEqual(
      createdEntity.getID(),
    );

    expect(secondaryCacheLoader.databaseLoadCount).toEqual(1);

    const results2 = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(nullthrows(results2.get(loadParams)).enforceValue().getID()).toEqual(
      createdEntity.getID(),
    );

    expect(secondaryCacheLoader.databaseLoadCount).toEqual(1);

    await secondaryCacheLoader.invalidateManyAsync([loadParams]);

    const results3 = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(nullthrows(results3.get(loadParams)).enforceValue().getID()).toEqual(
      createdEntity.getID(),
    );

    expect(secondaryCacheLoader.databaseLoadCount).toEqual(2);
  });

  it('does not cache a load that read the database before an invalidation, with invalidation markers', async () => {
    const secondaryEntityCache = new RedisSecondaryEntityCache<
      RedisTestEntityFields,
      'id',
      TestLoadParams
    >(
      redisTestEntityConfiguration,
      { ...genericRedisCacheContext, ttlSecondsInvalidationMarker: 10 },
      'test-namespace',
      (loadParams) => ['test-key', loadParams.id],
    );
    const loadParams = { id: 'marker-id' };

    // a write commits and invalidates after the fetcher read the old row and before the fill
    await secondaryEntityCache.loadManyThroughAsync([loadParams], async (loadParamsArray) => {
      await secondaryEntityCache.invalidateManyAsync([loadParams]);
      return new Map(loadParamsArray.map((p) => [p, { id: p.id, name: 'old' }]));
    });
    const results = await secondaryEntityCache.loadManyThroughAsync(
      [loadParams],
      async (loadParamsArray) =>
        new Map(loadParamsArray.map((p) => [p, { id: p.id, name: 'new' }])),
    );

    expect(results.get(loadParams)).toEqual({ id: 'marker-id', name: 'new' });
  });

  it('correctly handles uncached and unfetchable load params', async () => {
    const viewerContext = new TestViewerContext(
      createRedisIntegrationTestEntityCompanionProvider(genericRedisCacheContext),
    );

    const secondaryCacheLoader = new TestSecondaryRedisCacheLoader(
      new RedisSecondaryEntityCache(
        redisTestEntityConfiguration,
        genericRedisCacheContext,
        'test-namespace',
        (loadParams) => ['test-key', loadParams.id],
      ),
      EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(RedisTestEntity, viewerContext),
      RedisTestEntity.loaderWithAuthorizationResults(viewerContext),
    );

    const loadParams = { id: FAKE_ID };
    const results = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(results.size).toBe(1);
    expect(results.get(loadParams)).toBe(null);
  });

  it('does not collapse cache keys with delimiter-bearing parts and uses namespace', async () => {
    const viewerContext = new TestViewerContext(
      createRedisIntegrationTestEntityCompanionProvider(genericRedisCacheContext),
    );

    const id = 'id-with-delimiter-' + genericRedisCacheContext.cacheKeyDelimiter;

    const createdEntity = await RedisTestEntity.creator(viewerContext)
      .setField('id', id)
      .setField('name', 'wat')
      .createAsync();

    const secondaryCacheLoader = new TestSecondaryRedisCacheLoader(
      new RedisSecondaryEntityCache(
        redisTestEntityConfiguration,
        genericRedisCacheContext,
        'test-namespace',
        (loadParams) => ['test-key', loadParams.id],
      ),
      EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(RedisTestEntity, viewerContext),
      RedisTestEntity.loaderWithAuthorizationResults(viewerContext),
    );

    const loadParams = { id };
    const results = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(results.size).toBe(1);
    expect(nullthrows(results.get(loadParams)).enforceValue().getID()).toEqual(
      createdEntity.getID(),
    );

    const redisKey = `${genericRedisCacheContext.cacheKeyPrefix}:secondary:test-namespace:test-key:id-with-delimiter-\\${genericRedisCacheContext.cacheKeyDelimiter}`;
    const redisValues = await genericRedisCacheContext.redisClient.mget(redisKey);
    expect(redisValues[0]).toBeTruthy();
  });
});
