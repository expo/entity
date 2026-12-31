import type {
  CacheLoadResult,
  EntityConfiguration,
  EntityGenericCacherFillResult,
  IEntityGenericCacher,
  IEntityLoadKey,
  IEntityLoadValue,
} from '@expo/entity';
import {
  CacheStatus,
  transformCacheObjectToFields,
  transformFieldsToCacheObject,
} from '@expo/entity';
import { randomUUID } from 'node:crypto';

import { redisTransformerMap } from './RedisCommon.ts';
import { wrapNativeRedisCallAsync } from './errors/wrapNativeRedisCallAsync.ts';
import { getSurroundingCacheKeyVersionsForInvalidation } from './utils/getSurroundingCacheKeyVersionsForInvalidation.ts';

/**
 * Sentinel value stored in Redis to negatively cache a database miss.
 * Distinct from any positively cached JSON-serialized entity object.
 */
export const DOES_NOT_EXIST_REDIS = '';

// Keys per Redis call with markers on, to stay far below the argument limit of one call
const MAX_KEYS_PER_CALL = 1000;

// KEYS: key 1, marker key 1, key 2, marker key 2, and so on.
// ARGV: the oldest load age allowed, in milliseconds. Then for each pair: the marker that the load
// found, the Redis time of the load in milliseconds, the value and its TTL. '' means none.
// Writes a key only if it is absent, its marker is unchanged, and its load is young enough.
// Returns the positions of the pairs it wrote, because a client with a keyPrefix sees prefixed names.
// Redis 4, and Redis 5 and 6 with lua-replicate-commands off, need replicate_commands() before a
// write that follows TIME. INVALIDATE_SCRIPT needs it too.
const FILL_IF_UNCHANGED_SCRIPT = `
if redis.replicate_commands then redis.replicate_commands() end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local maxAge = tonumber(ARGV[1])
local written = {}
for i = 1, #KEYS / 2 do
  local key, markerKey = KEYS[2 * i - 1], KEYS[2 * i]
  local found, loadedAt, value, ttl = ARGV[4 * i - 2], ARGV[4 * i - 1], ARGV[4 * i], ARGV[4 * i + 1]
  if loadedAt == '' or now - tonumber(loadedAt) < maxAge then
    local marker = redis.call('GET', markerKey)
    if ((found == '' and not marker) or marker == found) and redis.call('EXISTS', key) == 0 then
      redis.call('SET', key, value, 'EX', ttl)
      written[#written + 1] = i
    end
  end
end
return written
`;

// KEYS: key 1, marker key 1, key 2, marker key 2, and so on. ARGV: a UUID and the marker TTL.
// Sets each marker key to the UUID plus the Redis time, then deletes its key. Because of the time, a
// call that ioredis sends again after a reconnect writes a new marker, not one that a load has seen.
const INVALIDATE_SCRIPT = `
if redis.replicate_commands then redis.replicate_commands() end
local time = redis.call('TIME')
local marker = ARGV[1] .. ':' .. time[1] .. '.' .. time[2]
for i = 1, #KEYS / 2 do
  redis.call('SET', KEYS[2 * i], marker, 'EX', ARGV[2])
  redis.call('DEL', KEYS[2 * i - 1])
end
`;

interface RedisFillToken {
  readonly found: string;
  // Redis time, the same clock that expires markers
  readonly loadedAtMilliseconds: number;
}

export interface IRedisTransaction {
  set(key: string, value: string, secondsToken: 'EX', seconds: number): this;
  exec(): Promise<any>;
}

export interface IRedis {
  mget(...args: [...keys: string[]]): Promise<(string | null)[]>;
  multi(): IRedisTransaction;
  del(...args: [...keys: string[]]): Promise<any>;
  eval?(script: string, numberOfKeys: number, ...args: (string | number)[]): Promise<unknown>;
  time?(): Promise<(string | number)[]>;
}

/**
 * The strategy for generating the set of cache keys to invalidate in the Redis cache after entity mutation.
 */
export enum RedisCacheInvalidationStrategy {
  /**
   * Invalidate just the cache key(s) for the current cacheKeyVersion of the entity.
   */
  CURRENT_CACHE_KEY_VERSION = 'current-cache-key-version',

  /**
   * Invalidate the cache key(s) for the current cacheKeyVersion and the surrounding cache key versions
   * (e.g. `1`, `2` and `3` if the current version is `2`). This can be useful for deployment safety, where
   * some machines may be operating on an old version of the code and thus an old cacheKeyVersion, and some the new version.
   * This strategy generates cache keys for both old and potential future new versions.
   */
  SURROUNDING_CACHE_KEY_VERSIONS = 'surrounding-cache-key-versions',

  /**
   * Invalidate the cache key(s) for the current cacheKeyVersion and for the cache key versions returned by a
   * user-specified function.
   */
  CUSTOM = 'custom',
}

export type GenericRedisCacheInvalidationConfig =
  | {
      /**
       * Invalidation strategy for the cache.
       */
      readonly invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION;
    }
  | {
      /**
       * Invalidation strategy for the cache.
       */
      readonly invalidationStrategy: RedisCacheInvalidationStrategy.SURROUNDING_CACHE_KEY_VERSIONS;
    }
  | {
      /**
       * Invalidation strategy for the cache.
       */
      readonly invalidationStrategy: RedisCacheInvalidationStrategy.CUSTOM;

      /**
       * Function that takes the current cache key version and returns the cache key versions to invalidate.
       * The current version is invalidated even when the returned list omits it. Returning an empty list is
       * treated as a misconfiguration and throws.
       */
      readonly cacheKeyVersionsToInvalidateFn: (cacheKeyVersion: number) => readonly number[];
    };

// TIME replies with [seconds, microseconds]
function parseRedisTimeMilliseconds(reply: unknown): number {
  if (
    Array.isArray(reply) &&
    reply.length === 2 &&
    reply.every((part) => /^\d+$/.test(String(part))) &&
    Number(reply[1]) < 1_000_000
  ) {
    return Number(reply[0]) * 1000 + Math.floor(Number(reply[1]) / 1000);
  }
  throw new Error(`redisClient.time returned ${JSON.stringify(reply)}`);
}

function validateGenericRedisCacheContext(context: GenericRedisCacheContext): void {
  const { cacheKeyDelimiter } = context;
  const delimiterCodeUnit = cacheKeyDelimiter.charCodeAt(0);
  if (
    cacheKeyDelimiter.length !== 1 ||
    (delimiterCodeUnit >= 0xd800 && delimiterCodeUnit <= 0xdfff)
  ) {
    throw new Error(
      `GenericRedisCacheContext.cacheKeyDelimiter must be a single non-surrogate UTF-16 code unit (got ${JSON.stringify(cacheKeyDelimiter)})`,
    );
  }
  if (cacheKeyDelimiter === '\\') {
    throw new Error(
      `GenericRedisCacheContext.cacheKeyDelimiter must not be the escape character "\\" (got ${JSON.stringify(cacheKeyDelimiter)})`,
    );
  }
  if (!Number.isInteger(context.ttlSecondsPositive) || context.ttlSecondsPositive <= 0) {
    throw new Error(
      `GenericRedisCacheContext.ttlSecondsPositive must be a positive integer (got ${context.ttlSecondsPositive})`,
    );
  }
  if (!Number.isInteger(context.ttlSecondsNegative) || context.ttlSecondsNegative <= 0) {
    throw new Error(
      `GenericRedisCacheContext.ttlSecondsNegative must be a positive integer (got ${context.ttlSecondsNegative})`,
    );
  }
  if (context.ttlSecondsInvalidationMarker !== undefined) {
    if ((context.redisClient as { isCluster?: unknown }).isCluster === true) {
      throw new Error(
        'GenericRedisCacheContext.ttlSecondsInvalidationMarker does not support Redis Cluster, since a key and its marker key can hash to different slots',
      );
    }
    if (
      !Number.isInteger(context.ttlSecondsInvalidationMarker) ||
      context.ttlSecondsInvalidationMarker <= 0
    ) {
      throw new Error(
        `GenericRedisCacheContext.ttlSecondsInvalidationMarker must be a positive integer (got ${context.ttlSecondsInvalidationMarker})`,
      );
    }
    if (
      typeof context.redisClient.eval !== 'function' ||
      typeof context.redisClient.time !== 'function'
    ) {
      throw new Error(
        'GenericRedisCacheContext.ttlSecondsInvalidationMarker requires a redisClient that implements eval and time',
      );
    }
  }
}

export interface GenericRedisCacheContext {
  /**
   * Instance of ioredis.Redis
   */
  readonly redisClient: IRedis;

  /**
   * Single-character delimiter (one non-surrogate UTF-16 code unit, other than `\`) used to
   * join the parts of a Redis cache key (cache key prefix, versions, entity name, field values,
   * etc). Typically `:`.
   *
   * The cacher escapes occurrences of this delimiter (and the escape character `\`) within each
   * part before joining, so the UTF-8 encoding sent to Redis is injective for well-formed Unicode
   * key parts. This prevents a value that happens to contain the delimiter from colliding with a
   * different (key, value) pair.
   */
  readonly cacheKeyDelimiter: string;

  /**
   * Prefix prepended to all entity cache keys. Useful for adding a short, human-readable
   * distintion for entity keys, e.g. `ent-`
   */
  readonly cacheKeyPrefix: string;

  /**
   * TTL for caching database hits. Successive entity loads within this TTL
   * will be read from cache (unless invalidated).
   */
  readonly ttlSecondsPositive: number;

  /**
   * TTL for negatively caching database misses. Successive entity loads within
   * this TTL will be assumed not present in the database (unless invalidated).
   */
  readonly ttlSecondsNegative: number;

  /**
   * Stops a load that read the database before a write committed from caching its older result after
   * the write's invalidation. Off by default. The value is the TTL, in seconds, of the marker key that
   * invalidation sets next to each key.
   *
   * With markers on, a fill writes a key only if:
   * - the key is still absent,
   * - its marker is still the one that the fill's load found,
   * - less than this TTL minus one second has passed since the load, by Redis's clock when the fill
   *   runs. For a TTL of one second, the margin is half a second.
   *
   * Requires `eval` and `time` on the Redis client. Redis Cluster and sharding proxies are not
   * supported. Only an ioredis Cluster client is detected, so do not use a client that wraps one.
   *
   * Every process that loads or invalidates the same keys must use the same value. During a deploy
   * that changes the value, a fill that lands later than the smaller value can cache an older result.
   *
   * The protection assumes that invalidation runs after the write commits, as entity's own mutations
   * do, that loads read from the primary database, and that the Redis clock never moves back by more
   * than the margin, including after a failover.
   *
   * Not protected:
   * - A fill without a fill token. It writes a key only if no marker is set, and its age is not
   *   checked. So a cache adapter or cacher that wraps another must pass the fill tokens, the load
   *   results and the fill results through.
   * - A key whose marker Redis evicts early. The volatile-ttl policy evicts markers first.
   * - A layer above Redis in a ComposedSecondaryEntityCache. It caches what Redis skipped.
   *
   * If Redis refuses to write markers because it is out of memory, invalidation deletes the keys
   * instead.
   */
  readonly ttlSecondsInvalidationMarker?: number;

  /**
   * Configuration for cache invalidation strategy.
   */
  readonly invalidationConfig: GenericRedisCacheInvalidationConfig;
}

export class GenericRedisCacher<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> implements IEntityGenericCacher<TFields, TIDField> {
  constructor(
    private readonly context: GenericRedisCacheContext,
    private readonly entityConfiguration: EntityConfiguration<TFields, TIDField>,
  ) {
    validateGenericRedisCacheContext(context);
  }

  public async loadManyAsync(
    keys: readonly string[],
  ): Promise<ReadonlyMap<string, CacheLoadResult<TFields>>> {
    if (keys.length === 0) {
      return new Map();
    }
    if (this.context.ttlSecondsInvalidationMarker !== undefined) {
      return await this.loadManyWithMarkersAsync(keys);
    }

    const redisResults = await wrapNativeRedisCallAsync(() =>
      this.context.redisClient.mget(...keys),
    );

    const results = new Map<string, CacheLoadResult<TFields>>();
    for (let i = 0; i < keys.length; i++) {
      results.set(keys[i]!, this.makeCacheLoadResult(redisResults[i]));
    }
    return results;
  }

  private async loadManyWithMarkersAsync(
    keys: readonly string[],
  ): Promise<ReadonlyMap<string, CacheLoadResult<TFields>>> {
    const redisClient = this.context.redisClient;
    // The database read starts after this reply. So a write that the read misses commits after this
    // time, and its invalidation sets its marker later still.
    const timePromise = wrapNativeRedisCallAsync(() => redisClient.time!());
    const keyChunks: (readonly string[])[] = [];
    for (let i = 0; i < keys.length; i += MAX_KEYS_PER_CALL) {
      keyChunks.push(keys.slice(i, i + MAX_KEYS_PER_CALL));
    }
    const readPromises = keyChunks.map((chunkKeys) =>
      wrapNativeRedisCallAsync(() =>
        redisClient.mget(...chunkKeys, ...chunkKeys.map((key) => this.makeMarkerKey(key))),
      ),
    );
    const [timeReply, ...chunkResults] = await Promise.all([timePromise, ...readPromises]);
    const loadedAtMilliseconds = parseRedisTimeMilliseconds(timeReply);

    const results = new Map<string, CacheLoadResult<TFields>>();
    keyChunks.forEach((chunkKeys, chunkIndex) => {
      const redisResults = chunkResults[chunkIndex]!;
      chunkKeys.forEach((key, i) => {
        const cacheLoadResult = this.makeCacheLoadResult(redisResults[i]);
        if (cacheLoadResult.status !== CacheStatus.MISS) {
          results.set(key, cacheLoadResult);
          return;
        }
        const fillToken: RedisFillToken = {
          found: redisResults[chunkKeys.length + i] ?? '',
          loadedAtMilliseconds,
        };
        results.set(key, { status: CacheStatus.MISS, fillToken });
      });
    });
    return results;
  }

  private makeCacheLoadResult(redisResult: string | null | undefined): CacheLoadResult<TFields> {
    if (redisResult === DOES_NOT_EXIST_REDIS) {
      return {
        status: CacheStatus.NEGATIVE,
      };
    } else if (redisResult) {
      return {
        status: CacheStatus.HIT,
        item: transformCacheObjectToFields(
          this.entityConfiguration,
          redisTransformerMap,
          JSON.parse(redisResult),
        ),
      };
    } else {
      return {
        status: CacheStatus.MISS,
        fillToken: undefined,
      };
    }
  }

  public async cacheHitsAndMissesAsync(
    objectMap: ReadonlyMap<string, Readonly<TFields>>,
    missKeys: readonly string[],
    fillTokens: ReadonlyMap<string, unknown> | undefined,
  ): Promise<EntityGenericCacherFillResult> {
    if (objectMap.size === 0 && missKeys.length === 0) {
      return { skippedCacheKeys: [] };
    }
    if (this.context.ttlSecondsInvalidationMarker !== undefined) {
      return await this.fillIfUnchangedAsync(
        objectMap,
        missKeys,
        fillTokens,
        this.context.ttlSecondsInvalidationMarker,
      );
    }

    let redisTransaction = this.context.redisClient.multi();
    objectMap.forEach((object, key) => {
      redisTransaction = redisTransaction.set(
        key,
        JSON.stringify(
          transformFieldsToCacheObject(this.entityConfiguration, redisTransformerMap, object),
        ),
        'EX',
        this.context.ttlSecondsPositive,
      );
    });
    missKeys.forEach((key) => {
      redisTransaction = redisTransaction.set(
        key,
        DOES_NOT_EXIST_REDIS,
        'EX',
        this.context.ttlSecondsNegative,
      );
    });
    await wrapNativeRedisCallAsync(() => redisTransaction.exec());
    return { skippedCacheKeys: [] };
  }

  private async fillIfUnchangedAsync(
    objectMap: ReadonlyMap<string, Readonly<TFields>>,
    missKeys: readonly string[],
    fillTokens: ReadonlyMap<string, unknown> | undefined,
    ttlSecondsInvalidationMarker: number,
  ): Promise<EntityGenericCacherFillResult> {
    const fills: [key: string, value: string, ttlSeconds: number][] = [
      ...[...objectMap].map(([key, object]): [string, string, number] => [
        key,
        JSON.stringify(
          transformFieldsToCacheObject(this.entityConfiguration, redisTransformerMap, object),
        ),
        this.context.ttlSecondsPositive,
      ]),
      ...missKeys.map((key): [string, string, number] => [
        key,
        DOES_NOT_EXIST_REDIS,
        this.context.ttlSecondsNegative,
      ]),
    ];
    // The margin covers Redis nodes whose clocks differ after a failover
    const ttlMilliseconds = ttlSecondsInvalidationMarker * 1000;
    const maxLoadAgeMilliseconds = ttlMilliseconds - Math.min(1000, ttlMilliseconds / 2);
    const written = new Set<string>();
    for (let i = 0; i < fills.length; i += MAX_KEYS_PER_CALL) {
      const chunk = fills.slice(i, i + MAX_KEYS_PER_CALL);
      const writtenPositions = await wrapNativeRedisCallAsync(() =>
        this.context.redisClient.eval!(
          FILL_IF_UNCHANGED_SCRIPT,
          2 * chunk.length,
          ...chunk.flatMap(([key]) => [key, this.makeMarkerKey(key)]),
          maxLoadAgeMilliseconds,
          ...chunk.flatMap(([key, value, ttlSeconds]) => {
            // A fill without its load's token cannot know what the load found, so it expects no marker
            const fillToken = fillTokens?.get(key) as RedisFillToken | undefined;
            return [
              fillToken?.found ?? '',
              fillToken?.loadedAtMilliseconds ?? '',
              value,
              ttlSeconds,
            ];
          }),
        ),
      );
      if (
        !Array.isArray(writtenPositions) ||
        !writtenPositions.every((position) => chunk[position - 1] !== undefined)
      ) {
        throw new Error(`redisClient.eval returned ${JSON.stringify(writtenPositions)}`);
      }
      for (const position of writtenPositions as number[]) {
        written.add(chunk[position - 1]![0]);
      }
    }
    return { skippedCacheKeys: fills.map(([key]) => key).filter((key) => !written.has(key)) };
  }

  public async invalidateManyAsync(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }

    const ttlSecondsInvalidationMarker = this.context.ttlSecondsInvalidationMarker;
    if (ttlSecondsInvalidationMarker !== undefined) {
      const marker = randomUUID();
      try {
        await wrapNativeRedisCallAsync(async () => {
          for (let i = 0; i < keys.length; i += MAX_KEYS_PER_CALL) {
            const chunkKeys = keys
              .slice(i, i + MAX_KEYS_PER_CALL)
              .flatMap((key) => [key, this.makeMarkerKey(key)]);
            await this.context.redisClient.eval!(
              INVALIDATE_SCRIPT,
              chunkKeys.length,
              ...chunkKeys,
              marker,
              ttlSecondsInvalidationMarker,
            );
          }
        });
      } catch (e) {
        // A script that failed may have deleted only some of the keys
        await wrapNativeRedisCallAsync(() => this.context.redisClient.del(...keys));
        // Redis refuses SET but allows DEL when it is out of memory with the noeviction policy. Redis 6
        // puts this message inside a longer script error.
        if (!(e instanceof Error) || !e.message.includes('OOM command not allowed')) {
          throw e;
        }
      }
      return;
    }

    await wrapNativeRedisCallAsync(() => this.context.redisClient.del(...keys));
  }

  // An escaped key part has a backslash only before another backslash or the delimiter. So escaping
  // never produces a backslash followed by any other character, and a marker key is never a cache key.
  private makeMarkerKey(key: string): string {
    const delimiter = this.context.cacheKeyDelimiter;
    return key + delimiter + (delimiter === '!' ? '\\?' : '\\!');
  }

  private makeCacheKeyForCacheKeyVersion<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, value: TLoadValue, cacheKeyVersion: number): string {
    const cacheKeyType = key.getLoadMethodType();
    const keyAndValueParts = key.createCacheKeyPartsForLoadValue(this.entityConfiguration, value);
    const allParts = [
      this.context.cacheKeyPrefix,
      cacheKeyType,
      this.entityConfiguration.tableName,
      `v4.${cacheKeyVersion}`,
      ...keyAndValueParts,
    ];
    const delimiter = this.context.cacheKeyDelimiter;
    return allParts.map((part) => escapeCacheKeyPart(part, delimiter)).join(delimiter);
  }

  public makeCacheKeyForStorage<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, value: TLoadValue): string {
    return this.makeCacheKeyForCacheKeyVersion(
      key,
      value,
      this.entityConfiguration.cacheKeyVersion,
    );
  }

  public makeCacheKeysForInvalidation<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, value: TLoadValue): readonly string[] {
    switch (this.context.invalidationConfig.invalidationStrategy) {
      case RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION:
        return [
          this.makeCacheKeyForCacheKeyVersion(key, value, this.entityConfiguration.cacheKeyVersion),
        ];
      case RedisCacheInvalidationStrategy.SURROUNDING_CACHE_KEY_VERSIONS:
        return getSurroundingCacheKeyVersionsForInvalidation(
          this.entityConfiguration.cacheKeyVersion,
        ).map((cacheKeyVersion) =>
          this.makeCacheKeyForCacheKeyVersion(key, value, cacheKeyVersion),
        );
      case RedisCacheInvalidationStrategy.CUSTOM: {
        const currentCacheKeyVersion = this.entityConfiguration.cacheKeyVersion;
        const customCacheKeyVersions =
          this.context.invalidationConfig.cacheKeyVersionsToInvalidateFn(currentCacheKeyVersion);
        if (customCacheKeyVersions.length === 0) {
          throw new Error(
            `GenericRedisCacheContext.invalidationConfig.cacheKeyVersionsToInvalidateFn returned an empty list for cacheKeyVersion ${currentCacheKeyVersion}. Return at least one version, or use RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION to invalidate only the current version.`,
          );
        }
        const cacheKeys = customCacheKeyVersions.map((cacheKeyVersion) =>
          this.makeCacheKeyForCacheKeyVersion(key, value, cacheKeyVersion),
        );
        if (!customCacheKeyVersions.includes(currentCacheKeyVersion)) {
          cacheKeys.push(this.makeCacheKeyForCacheKeyVersion(key, value, currentCacheKeyVersion));
        }
        return cacheKeys;
      }
    }
  }
}

function escapeCacheKeyPart(part: string, delimiter: string): string {
  // Skip the replacements when there is nothing to escape since they are far slower than the check
  if (!part.includes('\\') && !part.includes(delimiter)) {
    return part;
  }
  return part.replaceAll('\\', '\\\\').replaceAll(delimiter, `\\${delimiter}`);
}
