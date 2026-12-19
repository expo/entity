import type { EntityConfiguration } from '@expo/entity';
import { GenericSecondaryEntityCache } from '@expo/entity';
import type { ILocalMemoryCache } from '@expo/entity-cache-adapter-local-memory';
import { GenericLocalMemoryCacher } from '@expo/entity-cache-adapter-local-memory';

function canonicalJSONStringify(value: unknown, ancestors?: Set<object>): string | undefined {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  // Fast path for flat plain objects with 0-3 keys (the common TLoadParams shape):
  // avoid Object.keys() array allocation and keep V8 on its fast JSON.stringify path.
  if (
    value.constructor === Object &&
    typeof (value as { toJSON?: unknown }).toJSON !== 'function'
  ) {
    const obj = value as Record<string, unknown>;
    let k0: string | undefined;
    let k1: string | undefined;
    let k2: string | undefined;
    let count = 0;
    for (const k in obj) {
      if (!Object.hasOwn(obj, k) || k === '__proto__') {
        count = 4;
        break;
      }
      if (count === 0) {
        k0 = k;
      } else if (count === 1) {
        k1 = k;
      } else if (count === 2) {
        k2 = k;
      } else {
        count = 4;
        break;
      }
      count++;
    }
    if (count === 0) {
      return '{}';
    }
    if (count === 1) {
      const v0 = obj[k0!];
      if (v0 === null || typeof v0 !== 'object') {
        return JSON.stringify(obj);
      }
    } else if (count === 2) {
      const v0 = obj[k0!];
      const v1 = obj[k1!];
      if ((v0 === null || typeof v0 !== 'object') && (v1 === null || typeof v1 !== 'object')) {
        return k0! < k1! ? JSON.stringify(obj) : JSON.stringify({ [k1!]: v1, [k0!]: v0 });
      }
    } else if (count === 3) {
      const v0 = obj[k0!];
      const v1 = obj[k1!];
      const v2 = obj[k2!];
      if (
        (v0 === null || typeof v0 !== 'object') &&
        (v1 === null || typeof v1 !== 'object') &&
        (v2 === null || typeof v2 !== 'object')
      ) {
        if (k0! < k1! && k1! < k2!) {
          return JSON.stringify(obj);
        }
        let a = k0!;
        let b = k1!;
        let c = k2!;
        if (a > b) {
          const t = a;
          a = b;
          b = t;
        }
        if (b > c) {
          const t = b;
          b = c;
          c = t;
        }
        if (a > b) {
          const t = a;
          a = b;
          b = t;
        }
        return JSON.stringify({ [a]: obj[a], [b]: obj[b], [c]: obj[c] });
      }
    }
  }

  if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    value = (value as { toJSON: () => unknown }).toJSON();
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }
  }

  if (value instanceof Number || value instanceof String || value instanceof Boolean) {
    return JSON.stringify(value);
  }

  const seen = ancestors ?? new Set<object>();
  if (seen.has(value)) {
    throw new TypeError('Converting circular structure to JSON');
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items = Array.from(value, (item) => canonicalJSONStringify(item, seen) ?? 'null');
      return `[${items.join(',')}]`;
    }

    const keys = Object.keys(value).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const propValue = (value as Record<string, unknown>)[key];
      const serialized = canonicalJSONStringify(propValue, seen);
      if (serialized !== undefined) {
        parts.push(`${JSON.stringify(key)}:${serialized}`);
      }
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

/**
 * A local memory GenericSecondaryEntityCache.
 *
 * @remarks
 *
 * TLoadParams must be JSON stringifyable.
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
    super(
      new GenericLocalMemoryCacher(entityConfiguration, localMemoryCache),
      (params) => canonicalJSONStringify(params) as string,
    );
  }
}
