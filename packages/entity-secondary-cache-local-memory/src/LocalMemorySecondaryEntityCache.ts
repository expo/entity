import type { EntityConfiguration } from '@expo/entity';
import { GenericSecondaryEntityCache } from '@expo/entity';
import type { ILocalMemoryCache } from '@expo/entity-cache-adapter-local-memory';
import { GenericLocalMemoryCacher } from '@expo/entity-cache-adapter-local-memory';

/**
 * A local memory GenericSecondaryEntityCache.
 *
 * @remarks
 *
 * `TLoadParams` must be JSON-serializable (primitives, arrays, and plain objects).
 *
 * When composed with another secondary cache layer, every layer must treat the same load params as
 * equivalent (for example, by using a canonical key order in lower layers) so invalidations stay
 * consistent across layers.
 *
 * Plain objects that differ only in property order share a cache entry.
 */
export class LocalMemorySecondaryEntityCache<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TLoadParams,
> extends GenericSecondaryEntityCache<TFields, TIDField, TLoadParams> {
  constructor(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    localMemoryCache: ILocalMemoryCache<TFields>,
  ) {
    const cacher = new GenericLocalMemoryCacher(entityConfiguration, localMemoryCache);
    super(cacher, (params) => cacher.makeCacheKeyForSecondary(serializeLoadParams(params)));
  }
}

/**
 * Serializes load params to JSON with plain-object keys sorted so property order does not split
 * cache entries.
 */
function serializeLoadParams(params: unknown): string {
  return JSON.stringify(params, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return value;
    }
    const prototype: object | null = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return value;
    }
    const object = value as Record<string, unknown>;
    // Use a null-prototype object so own "__proto__" keys stay ordinary data properties
    const sortedObject: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(object).sort()) {
      sortedObject[key] = object[key];
    }
    return sortedObject;
  });
}
