import type { EntityConfiguration } from '@expo/entity';
import { GenericSecondaryEntityCache } from '@expo/entity';
import type { GenericRedisCacheContext } from '@expo/entity-cache-adapter-redis';
import { GenericRedisCacher } from '@expo/entity-cache-adapter-redis';

/**
 * A redis GenericSecondaryEntityCache.
 */
export class RedisSecondaryEntityCache<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TLoadParams,
> extends GenericSecondaryEntityCache<TFields, TIDField, TLoadParams> {
  constructor(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    genericRedisCacheContext: GenericRedisCacheContext,
    cacheKeyNamespace: string,
    constructRedisKeyParts: (params: Readonly<TLoadParams>) => readonly string[],
  ) {
    const cacher = new GenericRedisCacher(genericRedisCacheContext, entityConfiguration);
    const delimiter = genericRedisCacheContext.cacheKeyDelimiter;
    const escapedKeyPrefix = [
      genericRedisCacheContext.cacheKeyPrefix,
      'secondary',
      cacheKeyNamespace,
    ]
      .map((part) => escapeCacheKeyPart(part, delimiter))
      .join(delimiter);
    const constructRedisKey = (params: Readonly<TLoadParams>): string => {
      let key = escapedKeyPrefix;
      for (const part of constructRedisKeyParts(params)) {
        key += delimiter + escapeCacheKeyPart(part, delimiter);
      }
      return key;
    };
    super(cacher, constructRedisKey);
  }
}

function escapeCacheKeyPart(part: string, delimiter: string): string {
  // Return parts that need no escaping as they are since replaceAll is slow even when nothing matches
  if (!part.includes('\\') && !part.includes(delimiter)) {
    return part;
  }
  return part.replaceAll('\\', '\\\\').replaceAll(delimiter, `\\${delimiter}`);
}
