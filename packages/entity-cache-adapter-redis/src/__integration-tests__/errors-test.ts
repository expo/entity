import { EntityCacheAdapterTransientError, ViewerContext } from '@expo/entity';
import { beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { Redis } from 'ioredis';
import { URL } from 'url';

import type { GenericRedisCacheContext } from '../GenericRedisCacher.ts';
import { GenericRedisCacher, RedisCacheInvalidationStrategy } from '../GenericRedisCacher.ts';
import { RedisTestEntity } from '../__testfixtures__/RedisTestEntity.ts';
import { createRedisIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createRedisIntegrationTestEntityCompanionProvider.ts';

class TestViewerContext extends ViewerContext {}

describe(GenericRedisCacher, () => {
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

  it('throws when redis is disconnected', async () => {
    redisClient.disconnect();

    const vc1 = new TestViewerContext(
      createRedisIntegrationTestEntityCompanionProvider(genericRedisCacheContext),
    );

    await expect(
      RedisTestEntity.creator(vc1).setField('name', 'blah').createAsync(),
    ).rejects.toThrow(EntityCacheAdapterTransientError);
  });

  it('preserves EntityCacheAdapterTransientError when multiple mutations fail post-commit invalidation', async () => {
    redisClient.disconnect();

    const vc1 = new TestViewerContext(
      createRedisIntegrationTestEntityCompanionProvider(genericRedisCacheContext),
    );

    await expect(
      vc1.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
        await RedisTestEntity.creator(vc1, queryContext).setField('name', 'a').createAsync();
        await RedisTestEntity.creator(vc1, queryContext).setField('name', 'b').createAsync();
      }),
    ).rejects.toThrow(EntityCacheAdapterTransientError);
  });
});
