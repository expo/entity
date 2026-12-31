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

  it('sets no invalidation marker on a cache key, for any delimiter and key parts', async () => {
    const characters = ['x', '!', '?', '\\', ':'];
    const parts = [''];
    for (const a of characters) {
      parts.push(a);
      for (const b of characters) {
        parts.push(a + b);
      }
    }
    const keyPartsUpTo = (length: number): string[][] => {
      let lists: string[][] = [[]];
      const all: string[][] = [];
      for (let i = 0; i < length; i++) {
        lists = lists.flatMap((list) => parts.map((part) => [...list, part]));
        all.push(...lists);
      }
      return all;
    };

    for (const cacheKeyDelimiter of [':', '!', '?']) {
      const markerKeys: string[] = [];
      const cache = new RedisSecondaryEntityCache<RedisTestEntityFields, 'id', readonly string[]>(
        redisTestEntityConfiguration,
        {
          redisClient: {
            mget: async () => [],
            multi: () => {
              throw new Error('unused');
            },
            del: async () => {},
            eval: async (_script: string, numberOfKeys: number, ...args: (string | number)[]) => {
              markerKeys.push(...(args.slice(0, numberOfKeys) as string[]).filter((_, i) => i % 2));
            },
            time: async () => [],
          },
          cacheKeyPrefix: 'pre',
          cacheKeyDelimiter,
          ttlSecondsPositive: 1,
          ttlSecondsNegative: 1,
          ttlSecondsInvalidationMarker: 10,
          invalidationConfig: {
            invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
          },
        },
        'ns',
        (keyParts) => keyParts,
      );

      await cache.invalidateManyAsync(keyPartsUpTo(2));
      const cacheKeys = new Set(
        keyPartsUpTo(3).map((keyParts) => cache['constructCacheKey'](keyParts)),
      );

      expect(markerKeys).toHaveLength(31 + 31 * 31);
      expect(markerKeys.filter((markerKey) => cacheKeys.has(markerKey))).toEqual([]);
    }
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
