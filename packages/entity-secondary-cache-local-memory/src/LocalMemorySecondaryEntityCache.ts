import type { EntityConfiguration } from '@expo/entity';
import { GenericSecondaryEntityCache } from '@expo/entity';
import type { ILocalMemoryCache } from '@expo/entity-cache-adapter-local-memory';
import { GenericLocalMemoryCacher } from '@expo/entity-cache-adapter-local-memory';

/**
 * A local memory GenericSecondaryEntityCache.
 *
 * @remarks
 *
 * TLoadParams must be JSON stringifyable. Load params whose plain objects differ only in property order
 * share a cache entry.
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
    super(new GenericLocalMemoryCacher(entityConfiguration, localMemoryCache), (params) =>
      JSON.stringify(sortPlainObjectKeys(params)),
    );
  }
}

/**
 * Copies plain objects, including those nested in arrays and other plain objects, with their keys in
 * sorted order. Other values, including any object with a toJSON method, are returned as is for
 * JSON.stringify to serialize.
 */
function sortPlainObjectKeys(value: unknown): unknown {
  if (
    value === null ||
    typeof value !== 'object' ||
    ('toJSON' in value && typeof value.toJSON === 'function')
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) {
      items.push(sortPlainObjectKeys(item));
    }
    return items;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }

  const object = value as Record<string, unknown>;
  const sortedObject: Record<string, unknown> = {};
  for (const key of getSortedKeys(object)) {
    const propertyValue = sortPlainObjectKeys(object[key]);
    if (key === '__proto__') {
      // Define the property because assigning to "__proto__" sets the prototype instead
      Object.defineProperty(sortedObject, key, { value: propertyValue, enumerable: true });
    } else {
      sortedObject[key] = propertyValue;
    }
  }
  return sortedObject;
}

function getSortedKeys(object: Record<string, unknown>): string[] {
  const keys = Object.keys(object);
  if (keys.length > 16) {
    return keys.sort();
  }
  // Use an insertion sort for short lists because it is faster than Array.prototype.sort for them and
  // every cache read sorts the keys of its load params
  for (let i = 1; i < keys.length; i++) {
    const key = keys[i]!;
    let insertionIndex = i;
    while (insertionIndex > 0 && keys[insertionIndex - 1]! > key) {
      keys[insertionIndex] = keys[insertionIndex - 1]!;
      insertionIndex--;
    }
    keys[insertionIndex] = key;
  }
  return keys;
}
