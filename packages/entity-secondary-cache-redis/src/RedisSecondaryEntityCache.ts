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
    // Capture the prefix and delimiter once at construction, matching GenericRedisCacher's
    // constructor-time validation and keeping read and invalidation keys consistent
    const delimiter = genericRedisCacheContext.cacheKeyDelimiter;
    const escapedKeyPrefix = [
      genericRedisCacheContext.cacheKeyPrefix,
      'secondary',
      cacheKeyNamespace,
    ]
      .map((part) => escapeCacheKeyPart(part, delimiter))
      .join(delimiter);
    const constructRedisKey = (params: Readonly<TLoadParams>): string => {
      const dynamicParts = constructRedisKeyParts(params);
      if (dynamicParts.length === 0) {
        return escapedKeyPrefix;
      }
      return `${escapedKeyPrefix}${delimiter}${dynamicParts
        .map((part) => escapeCacheKeyPart(part, delimiter))
        .join(delimiter)}`;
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
