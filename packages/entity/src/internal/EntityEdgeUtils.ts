import { types } from 'node:util';

import type { AnyEntityClass } from '../Entity.ts';
import type { EntityCompanionProvider } from '../EntityCompanionProvider.ts';
import type { EntityConfiguration } from '../EntityConfiguration.ts';
import type { EntityAssociationDefinition } from '../EntityFieldDefinition.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';

declare const SerializedCascadeEntityIDBrand: unique symbol;

/**
 * Sentinel returned by {@link canonicalizePlainJSONValue} when a value cannot be represented as
 * lossless pure JSON (for example custom class instances, `toJSON` hooks, non-finite numbers,
 * `undefined`, sparse arrays, or cycles).
 *
 * @internal
 */
export const UNSUPPORTED_PLAIN_JSON_VALUE: unique symbol = Symbol('unsupportedPlainJSONValue');

/**
 * One-way lookup key for entity IDs in cascade planning, ordering, SET_NULL row matching, and
 * delete preflight. Primitives keep value identity (with NUL-prefixed strings escaped), Dates
 * serialize by epoch milliseconds across realms, Buffers and Uint8Arrays serialize as base64, and
 * pure JSON objects/arrays serialize via canonical JSON. Custom class instances and non-JSON
 * objects throw explicitly rather than risking lossy `toJSON()` collisions or infinite cycles from
 * fresh per-read wrappers.
 *
 * @internal
 */
export type SerializedCascadeEntityID = (string | number | boolean | bigint | symbol) & {
  readonly [SerializedCascadeEntityIDBrand]: true;
};

/**
 * Serialize an entity ID into a one-way Map/Set lookup key for cascade deletion and delete
 * preflight cycle detection. Throws on unsupported object IDs (such as custom class instances or
 * non-JSON objects) before traversal so lossy `toJSON` hooks cannot skip authorization and fresh
 * wrapper instances cannot cause unbounded recursion.
 *
 * @internal
 */
export function serializeEntityIDForCascade(id: unknown): SerializedCascadeEntityID {
  if (typeof id === 'string') {
    return (id.charCodeAt(0) === 0 ? `\0s:${id}` : id) as SerializedCascadeEntityID;
  }
  if (typeof id !== 'object' || id === null) {
    return id as SerializedCascadeEntityID;
  }
  if (types.isDate(id)) {
    return `\0D:${Date.prototype.getTime.call(id)}` as SerializedCascadeEntityID;
  }
  if (Buffer.isBuffer(id)) {
    return `\0B:${id.toString('base64')}` as SerializedCascadeEntityID;
  }
  if (types.isUint8Array(id)) {
    return `\0U:${Buffer.from(id.buffer, id.byteOffset, id.byteLength).toString('base64')}` as SerializedCascadeEntityID;
  }
  const canonicalJSON = canonicalizePlainJSONValue(id, new Set());
  if (canonicalJSON !== UNSUPPORTED_PLAIN_JSON_VALUE) {
    return `\0J:${JSON.stringify(canonicalJSON)}` as SerializedCascadeEntityID;
  }
  const constructorName = typeof id.constructor === 'function' ? id.constructor.name : '';
  const typeName =
    constructorName.length > 0 ? constructorName : Object.prototype.toString.call(id);
  throw new Error(
    `Unsupported entity ID value of type ${typeName} during cascade deletion. Cascade deletion and delete preflight require a primitive, Date, Buffer, Uint8Array, or plain JSON ID to track entities reliably across database reads; normalize custom ID values in your database adapter's field transformer.`,
  );
}

/**
 * Recursively canonicalize a pure JSON tree (plain objects with only enumerable string data
 * properties, plain dense arrays with no extra own properties, finite numbers, no `toJSON` hooks
 * or cycles), or return {@link UNSUPPORTED_PLAIN_JSON_VALUE}.
 *
 * @internal
 */
export function canonicalizePlainJSONValue(value: unknown, ancestors: Set<object>): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : UNSUPPORTED_PLAIN_JSON_VALUE;
  }
  if (typeof value !== 'object') {
    return UNSUPPORTED_PLAIN_JSON_VALUE;
  }
  if (ancestors.has(value)) {
    return UNSUPPORTED_PLAIN_JSON_VALUE;
  }
  if (Array.isArray(value)) {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (!Array.isArray(prototype) || !isPlainObject(prototype)) {
      return UNSUPPORTED_PLAIN_JSON_VALUE;
    }
    if (Reflect.ownKeys(value).length !== value.length + 1) {
      return UNSUPPORTED_PLAIN_JSON_VALUE;
    }
    ancestors.add(value);
    const result: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, i);
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
        ancestors.delete(value);
        return UNSUPPORTED_PLAIN_JSON_VALUE;
      }
      const item = canonicalizePlainJSONValue(descriptor.value, ancestors);
      if (item === UNSUPPORTED_PLAIN_JSON_VALUE) {
        ancestors.delete(value);
        return UNSUPPORTED_PLAIN_JSON_VALUE;
      }
      result.push(item);
    }
    ancestors.delete(value);
    return result;
  }
  if (!isPlainObject(value)) {
    return UNSUPPORTED_PLAIN_JSON_VALUE;
  }
  const ownKeys = Reflect.ownKeys(value);
  const stringKeys: string[] = [];
  for (const key of ownKeys) {
    if (typeof key !== 'string') {
      return UNSUPPORTED_PLAIN_JSON_VALUE;
    }
    stringKeys.push(key);
  }
  stringKeys.sort();
  ancestors.add(value);
  const result: Record<string, unknown> = {};
  for (const key of stringKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !('value' in descriptor)) {
      ancestors.delete(value);
      return UNSUPPORTED_PLAIN_JSON_VALUE;
    }
    const entry = canonicalizePlainJSONValue(descriptor.value, ancestors);
    if (entry === UNSUPPORTED_PLAIN_JSON_VALUE) {
      ancestors.delete(value);
      return UNSUPPORTED_PLAIN_JSON_VALUE;
    }
    // Define own data property so keys such as "__proto__" stay plain JSON keys
    Object.defineProperty(result, key, {
      value: entry,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  ancestors.delete(value);
  return result;
}

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/**
 * A field through which other entities can reference a specific entity.
 *
 * @internal
 */
export interface InboundEdge {
  /**
   * Class of the referencing entities.
   */
  readonly entityClass: AnyEntityClass;

  /**
   * Configuration of the referencing entities' table.
   */
  readonly entityConfiguration: EntityConfiguration<any, any>;

  /**
   * Field of the referencing entities that holds the reference.
   */
  readonly fieldName: string;

  /**
   * Value of that field in entities that reference the specific entity.
   */
  readonly fieldValue: unknown;

  readonly association: EntityAssociationDefinition<any, any, any, any, any, any>;
}

/**
 * Find the edges through which other entities can reference an entity. Edges that look up the
 * entity by a field that is null are omitted since nothing can reference the entity through them.
 *
 * @internal
 */
export function getInboundEdges(
  companionProvider: EntityCompanionProvider,
  entityClass: AnyEntityClass,
  entity: ReadonlyEntity<any, any, any, any>,
): readonly InboundEdge[] {
  const { entityConfiguration } =
    companionProvider.getCompanionForEntity(entityClass).entityCompanionDefinition;

  const inboundEdges: InboundEdge[] = [];
  for (const inboundEntityClass of entityConfiguration.inboundEdges) {
    const inboundEntityConfiguration =
      companionProvider.getCompanionForEntity(inboundEntityClass).entityCompanionDefinition
        .entityConfiguration;

    for (const [fieldName, { association }] of inboundEntityConfiguration.schema) {
      if (!association) {
        continue;
      }

      const associatedConfiguration = companionProvider.getCompanionForEntity(
        association.associatedEntityClass,
      ).entityCompanionDefinition.entityConfiguration;
      if (associatedConfiguration !== entityConfiguration) {
        continue;
      }

      // Read the database fields since the entity's class might not select the lookup field
      const fieldValue = association.associatedEntityLookupByField
        ? entity.getAllDatabaseFields()[association.associatedEntityLookupByField]
        : entity.getID();
      if (fieldValue === null || fieldValue === undefined) {
        continue;
      }

      inboundEdges.push({
        entityClass: inboundEntityClass,
        entityConfiguration: inboundEntityConfiguration,
        fieldName: String(fieldName),
        fieldValue,
        association,
      });
    }
  }
  return inboundEdges;
}
