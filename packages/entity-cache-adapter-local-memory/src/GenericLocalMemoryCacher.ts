import type {
  EntityGenericCacherFillResult,
  CacheLoadResult,
  EntityConfiguration,
  IEntityGenericCacher,
  IEntityLoadKey,
  IEntityLoadValue,
} from '@expo/entity';
import { CacheStatus } from '@expo/entity';

// Sentinel value we store in local memory to negatively cache a database miss.
// The sentinel value is distinct from any (positively) cached value.
export const DOES_NOT_EXIST_LOCAL_MEMORY_CACHE = Symbol('doesNotExist');

const CACHE_KEY_DELIMITER = ':';

/**
 * Type of value stored in the local memory cache. This is either the cached fields, or the
 * DOES_NOT_EXIST_LOCAL_MEMORY_CACHE sentinel value.
 */
export type LocalMemoryCacheValue<TFields extends Record<string, any>> =
  | Readonly<TFields>
  | typeof DOES_NOT_EXIST_LOCAL_MEMORY_CACHE;

/**
 * Interface for a local memory cache used by GenericLocalMemoryCacher. Most often, this is something like
 * a TTLCache from the `@isaacs/ttlcache` package or an lru-cache.
 */
export interface ILocalMemoryCache<TFields extends Record<string, any>> {
  /**
   * Gets a value from the cache for specified key.
   * @param key - key to get
   * @returns the cached value, or undefined if not present
   */
  get(key: string): LocalMemoryCacheValue<TFields> | undefined;

  /**
   * Sets a value in the cache for specified key.
   * @param key - key to set
   * @param value - value to set
   */
  set(key: string, value: LocalMemoryCacheValue<TFields>): void;

  /**
   * Deletes a value from the cache for specified key.
   * @param key - key to delete
   */
  delete(key: string): void;
}

export class GenericLocalMemoryCacher<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> implements IEntityGenericCacher<TFields, TIDField> {
  private readonly cacheKeyPrefix: string;

  constructor(
    private readonly entityConfiguration: EntityConfiguration<TFields, TIDField>,
    private readonly localMemoryCache: ILocalMemoryCache<TFields>,
  ) {
    this.cacheKeyPrefix = [
      escapeCacheKeyPart(entityConfiguration.databaseAdapterFlavor),
      escapeCacheKeyPart(entityConfiguration.tableName),
      entityConfiguration.cacheKeyVersion,
    ].join(CACHE_KEY_DELIMITER);
  }

  static createNoOpCache<TFields extends Record<string, any>>(): ILocalMemoryCache<TFields> {
    return {
      get(_key: string): LocalMemoryCacheValue<TFields> | undefined {
        return undefined;
      },
      set(_key: string, _value: LocalMemoryCacheValue<TFields>): void {},
      delete(_key: string): void {},
    };
  }

  public async loadManyAsync(
    keys: readonly string[],
  ): Promise<ReadonlyMap<string, CacheLoadResult<TFields>>> {
    const cacheResults = new Map<string, CacheLoadResult<TFields>>();
    for (const key of keys) {
      const cacheResult = this.localMemoryCache.get(key);
      if (cacheResult === DOES_NOT_EXIST_LOCAL_MEMORY_CACHE) {
        cacheResults.set(key, {
          status: CacheStatus.NEGATIVE,
        });
      } else if (cacheResult) {
        cacheResults.set(key, {
          status: CacheStatus.HIT,
          item: cacheResult as unknown as TFields,
        });
      } else {
        cacheResults.set(key, {
          status: CacheStatus.MISS,
          fillToken: undefined,
        });
      }
    }
    return cacheResults;
  }

  public async cacheHitsAndMissesAsync(
    objectMap: ReadonlyMap<string, Readonly<TFields>>,
    missKeys: readonly string[],
  ): Promise<EntityGenericCacherFillResult> {
    for (const [key, item] of objectMap) {
      this.localMemoryCache.set(key, item);
    }
    for (const key of missKeys) {
      this.localMemoryCache.set(key, DOES_NOT_EXIST_LOCAL_MEMORY_CACHE);
    }
    return { skippedCacheKeys: [] };
  }

  public async invalidateManyAsync(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      this.localMemoryCache.delete(key);
    }
  }

  public makeCacheKeyForStorage<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, value: TLoadValue): string {
    let cacheKey = this.cacheKeyPrefix + CACHE_KEY_DELIMITER + key.getLoadMethodType();
    for (const part of key.createCacheKeyPartsForLoadValue(this.entityConfiguration, value)) {
      cacheKey += CACHE_KEY_DELIMITER + escapeCacheKeyPart(part);
    }
    return cacheKey;
  }

  public makeCacheKeyForSecondary(key: string): string {
    return `${this.cacheKeyPrefix}${CACHE_KEY_DELIMITER}secondary${CACHE_KEY_DELIMITER}${key}`;
  }

  public makeCacheKeysForInvalidation<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey, value: TLoadValue): readonly string[] {
    // for local memory caches, we don't need to invalidate old versions of the cache keys
    // since they are not persisted across deploys
    return [this.makeCacheKeyForStorage(key, value)];
  }
}

function escapeCacheKeyPart(part: string): string {
  // Skip replaceAll when there is nothing to escape because it is most of the cost of making a key
  if (!part.includes('\\') && !part.includes(CACHE_KEY_DELIMITER)) {
    return part;
  }
  return part.replaceAll('\\', '\\\\').replaceAll(CACHE_KEY_DELIMITER, `\\${CACHE_KEY_DELIMITER}`);
}
