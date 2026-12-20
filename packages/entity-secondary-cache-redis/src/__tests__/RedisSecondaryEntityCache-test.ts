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

  it('keeps the prefix and delimiter captured at construction if the context object is mutated later', () => {
    const context = {
      redisClient: {} as IRedis,
      cacheKeyPrefix: 'v1',
      cacheKeyDelimiter: ':',
      ttlSecondsPositive: 1,
      ttlSecondsNegative: 1,
      invalidationConfig: {
        invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION as const,
      },
    };
    const cache = new RedisSecondaryEntityCache<RedisTestEntityFields, 'id', readonly string[]>(
      redisTestEntityConfiguration,
      context,
      'ns',
      (keyParts) => keyParts,
    );

    const keyBeforeMutation = cache['constructCacheKey'](['a:b']);
    expect(keyBeforeMutation).toBe('v1:secondary:ns:a\\:b');

    context.cacheKeyPrefix = 'v2';
    context.cacheKeyDelimiter = '';
    expect(cache['constructCacheKey'](['a:b'])).toBe(keyBeforeMutation);
  });
});
