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
    objectFields: TFields,
  ): CompositeFieldValueHolder<TFields, EntityCompositeField<TFields>> | null {
    const selection = pick(objectFields, this.compositeField);
    if (Object.values(selection).some((value) => value === undefined || value === null)) {
      return null;
    }
    return new CompositeFieldValueHolder(selection);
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
      invariant(columnName, `database field mapping missing for ${String(fieldName)}`);
      return columnName;
    });
    const serializedFieldValues = this.compositeField.map((fieldName) => {
      const serialized = serializeCompositeFieldMember(value.compositeFieldValue[fieldName]);
      return serialized !== null && typeof serialized === 'object'
        ? JSON.stringify(serialized)
        : String(serialized);
    });
    return [...columnNames, ...serializedFieldValues];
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
    return new CompositeFieldValueHolder(
      Object.fromEntries(
        entries.map(([fieldName, serializedValue]) => [
          fieldName,
          SingleFieldValueHolder.deserialize(serializedValue).fieldValue,
        ]),
      ) as EntityCompositeFieldValue<TFields, TCompositeField>,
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

function serializeCompositeFieldMember(value: unknown): unknown {
  const serialized: unknown = SingleFieldValueHolder.serializeValue(value);
  return serialized !== null && typeof serialized === 'object'
    ? canonicalizeObjectForSerialization(serialized)
    : serialized;
}

function canonicalizeObjectForSerialization(value: unknown): unknown {
  if (
    value === null ||
    typeof value !== 'object' ||
    ('toJSON' in value && typeof value.toJSON === 'function')
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeObjectForSerialization);
  }
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonicalizeObjectForSerialization(record[key])]),
  );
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
