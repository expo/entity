import type { IRedis } from '@expo/entity-cache-adapter-redis';
import { RedisCacheInvalidationStrategy } from '@expo/entity-cache-adapter-redis';
import { describe, expect, it } from '@jest/globals';

import { RedisSecondaryEntityCache } from '../RedisSecondaryEntityCache.ts';
import type { RedisTestEntityFields } from '../__testfixtures__/RedisTestEntity.ts';
import { redisTestEntityConfiguration } from '../__testfixtures__/RedisTestEntity.ts';

describe(RedisSecondaryEntityCache, () => {
  it('escapes the delimiter and escape character in every cache key part', () => {
    const cache = new RedisSecondaryEntityCache<RedisTestEntityFields, 'id', readonly string[]>(
      redisTestEntityConfiguration,
      {
        redisClient: {} as IRedis,
        cacheKeyPrefix: 'pre:fix',
        cacheKeyDelimiter: ':',
        ttlSecondsPositive: 1,
        ttlSecondsNegative: 1,
        invalidationConfig: {
          invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
        },
      },
      'name\\space',
      (keyParts) => keyParts,
    );

    expect(cache['constructCacheKey']([])).toBe('pre\\:fix:secondary:name\\\\space');
    expect(cache['constructCacheKey'](['plain', '', 'a:b', 'c\\d', '\\:'])).toBe(
      'pre\\:fix:secondary:name\\\\space:plain::a\\:b:c\\\\d:\\\\\\:',
    );
  });
});
