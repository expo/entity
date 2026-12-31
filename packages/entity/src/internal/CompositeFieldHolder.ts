import invariant from 'invariant';

import type {
  EntityCompositeField,
  EntityCompositeFieldValue,
  EntityConfiguration,
} from '../EntityConfiguration.ts';
import { pick } from '../entityUtils.ts';
import type { IEntityLoadKey, IEntityLoadValue } from '../internal/EntityLoadInterfaces.ts';
import { EntityLoadMethodType, LoadValueMap } from '../internal/EntityLoadInterfaces.ts';
import { getDatabaseFieldForEntityField } from './EntityFieldTransformationUtils.ts';
import type { SerializedSingleFieldValueHolder } from './SingleFieldHolder.ts';
import { SingleFieldValueHolder } from './SingleFieldHolder.ts';

declare const CompositeFieldHolderSerializedBrand: unique symbol;

/**
 * @internal
 */
export type SerializedCompositeFieldHolder = string & {
  readonly [CompositeFieldHolderSerializedBrand]: true;
};

/**
 * A load key that represents a composite field (set of fieldName) on an entity.
 * Must be defined in the entity configuration composite field definition.
 *
 * @internal
 */
export class CompositeFieldHolder<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> implements IEntityLoadKey<
  TFields,
  TIDField,
  SerializedCompositeFieldValueHolder,
  CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>>
> {
  public readonly compositeField: EntityCompositeField<TFields>;

  constructor(compositeFieldInput: EntityCompositeField<TFields>) {
    this.compositeField = [...compositeFieldInput].sort();
  }

  toString(): string {
    return `CompositeField(${this.compositeField.join(',')})`;
  }

  public getFieldSet(): ReadonlySet<keyof TFields> {
    return new Set(this.compositeField);
  }

  public extractCompositeFieldValueHolderFromObjectFields(
    objectFields: Readonly<Partial<TFields>>,
  ): CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>> | null {
    const selection = pick(objectFields, this.compositeField);
    for (const fieldName of this.compositeField) {
      const value = selection[fieldName];
      if (value === undefined || value === null) {
        return null;
      }
    }
    return new CompositeFieldValueHolder(
      selection as EntityCompositeFieldValue<TFields, EntityCompositeField<TFields>>,
    );
  }

  public serialize(): SerializedCompositeFieldHolder {
    return JSON.stringify(this.compositeField) as SerializedCompositeFieldHolder;
  }

  isCacheable(entityConfiguration: EntityConfiguration<TFields, TIDField>): boolean {
    return entityConfiguration.compositeFieldInfo.canCacheCompositeField(this.compositeField);
  }

  getDatabaseColumns(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
  ): readonly string[] {
    return this.compositeField.map((fieldName) =>
      getDatabaseFieldForEntityField(entityConfiguration, fieldName),
    );
  }

  getDatabaseValues(
    value: CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>>,
  ): readonly any[] {
    return this.compositeField.map((fieldName) => value.compositeFieldValue[fieldName]);
  }

  getLoadValueForObject(
    object: Readonly<TFields>,
  ): CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>> | null {
    return this.extractCompositeFieldValueHolderFromObjectFields(object);
  }

  createCacheKeyPartsForLoadValue(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    value: CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>>,
  ): readonly string[] {
    const columnNames = this.compositeField.map((fieldName) => {
      const columnName = entityConfiguration.entityToDBFieldsKeyMapping.get(fieldName);
      invariant(columnName, 'database field mapping missing for %s', String(fieldName));
      return columnName;
    });
    const fieldValues = this.compositeField.map(
      (fieldName) => value.compositeFieldValue[fieldName],
    );
    if (!fieldValues.some((fieldValue) => typeof fieldValue === 'object' && fieldValue !== null)) {
      return [...columnNames, ...fieldValues.map(String)];
    }
    // Encode composites with Date, Buffer, or structured values once into a 3-part 't' (typed)
    // key: 1-byte per-member type tags preserve value types without double JSON encoding, the
    // odd part count stays disjoint from legacy even (2k) v4 keys, and one JSON values part
    // prevents cross-part collisions even under multi-character delimiters
    return [
      't',
      JSON.stringify(columnNames),
      JSON.stringify(fieldValues.map(encodeCompositeCacheKeyValue)),
    ];
  }

  getLoadMethodType(): EntityLoadMethodType {
    return EntityLoadMethodType.COMPOSITE;
  }

  getDataManagerDataLoaderKey(): string {
    return this.serialize();
  }

  serializeLoadValue(
    value: CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>>,
  ): SerializedCompositeFieldValueHolder {
    return value.serialize();
  }

  deserializeLoadValue(
    value: SerializedCompositeFieldValueHolder,
  ): CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>> {
    return CompositeFieldValueHolder.deserialize(value);
  }

  validateRuntimeLoadValuesForDataManagerDataLoader(
    values: readonly CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>>[],
    entityClassName: string,
  ): void {
    const isInvalidRuntimeCompositeFieldValue = (
      value: CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>>,
    ): boolean =>
      Object.values(value.compositeFieldValue).some(
        (fieldValue) => fieldValue === undefined || fieldValue === null,
      );

    const invalidValueIndex = values.findIndex(isInvalidRuntimeCompositeFieldValue);
    if (invalidValueIndex >= 0) {
      throw new Error(
        `Invalid load: ${entityClassName} (${String(this.compositeField)} = ${
          values[invalidValueIndex]
        })`,
      );
    }
  }

  vendNewLoadValueMap<V>(): LoadValueMap<
    SerializedCompositeFieldValueHolder,
    CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>>,
    V
  > {
    return new CompositeFieldValueHolderMap();
  }
}

declare const CompositeFieldValueHolderSerializedBrand: unique symbol;

/**
 * @internal
 */
export type SerializedCompositeFieldValueHolder = string & {
  readonly [CompositeFieldValueHolderSerializedBrand]: true;
};

/**
 * A load value for a CompositeFieldHolder.
 *
 * @internal
 */
export class CompositeFieldValueHolder<
  TFields extends Record<string, any>,
  TCompositeField extends EntityCompositeField<TFields>,
> implements IEntityLoadValue<SerializedCompositeFieldValueHolder> {
  constructor(
    public readonly compositeFieldValue: EntityCompositeFieldValue<TFields, TCompositeField>,
  ) {}

  toString(): string {
    return `CompositeFieldValue(${Object.entries(this.compositeFieldValue)
      .map(([fieldName, fieldValue]) => `${fieldName}=${fieldValue}`)
      .join(',')})`;
  }

  public getFieldSet(): ReadonlySet<keyof TFields> {
    return new Set(Object.keys(this.compositeFieldValue) as (keyof TFields)[]);
  }

  public static deserialize<
    TFields extends Record<string, any>,
    TCompositeField extends EntityCompositeField<TFields>,
  >(
    serialized: SerializedCompositeFieldValueHolder,
  ): CompositeFieldValueHolder<TFields, TCompositeField> {
    const entries = JSON.parse(serialized) as readonly (readonly [
      string,
      SerializedSingleFieldValueHolder,
    ])[];
    const compositeFieldValue: Record<string, unknown> = {};
    for (const [fieldName, serializedValue] of entries) {
      compositeFieldValue[fieldName] = SingleFieldValueHolder.deserializeValue(serializedValue);
    }
    return new CompositeFieldValueHolder(
      compositeFieldValue as EntityCompositeFieldValue<TFields, TCompositeField>,
    );
  }

  public serialize(): SerializedCompositeFieldValueHolder {
    // Sort by field name so that equal values serialize equally whatever their property order
    const fieldValues: Readonly<Record<string, any>> = this.compositeFieldValue;
    const entries = Object.keys(fieldValues)
      .sort()
      .map((fieldName) => [fieldName, serializeCompositeFieldMember(fieldValues[fieldName])]);
    return JSON.stringify(entries) as SerializedCompositeFieldValueHolder;
  }
}

// 1-byte tags: lowercase for primitives (s=string, n=number, b=boolean, i=bigint),
// uppercase for objects (D=Date, B=Buffer, J=JSON)
type EncodedCompositeCacheKeyValue =
  | readonly ['s', string]
  | readonly ['n', string]
  | readonly ['b', boolean]
  | readonly ['i', string]
  | readonly ['D', string]
  | readonly ['B', string]
  | readonly ['J', unknown];

function encodeCompositeCacheKeyValue(value: unknown): EncodedCompositeCacheKeyValue {
  if (typeof value === 'string') {
    return ['s', value];
  }
  if (typeof value === 'number') {
    return ['n', String(value)];
  }
  if (typeof value === 'boolean') {
    return ['b', value];
  }
  if (typeof value === 'bigint') {
    return ['i', value.toString()];
  }
  if (value instanceof Date) {
    return ['D', String(value.getTime())];
  }
  if (Buffer.isBuffer(value)) {
    return ['B', value.toString('base64')];
  }
  return ['J', SingleFieldValueHolder.canonicalizeObject(value)];
}

function serializeCompositeFieldMember(value: unknown): unknown {
  const serialized: unknown = SingleFieldValueHolder.serializeValue(value);
  return serialized !== null && typeof serialized === 'object'
    ? SingleFieldValueHolder.canonicalizeObject(serialized)
    : serialized;
}

/**
 * @internal
 */
export class CompositeFieldValueHolderMap<
  TFields extends Record<string, any>,
  N extends EntityCompositeField<TFields>,
  V,
> extends LoadValueMap<
  SerializedCompositeFieldValueHolder,
  CompositeFieldValueHolder<TFields, N>,
  V
> {
  protected override deserializeKey(
    serializedKey: SerializedCompositeFieldValueHolder,
  ): CompositeFieldValueHolder<TFields, N> {
    return CompositeFieldValueHolder.deserialize(serializedKey);
  }
}
