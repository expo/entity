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
    const compositeFieldValues = this.compositeField.map(
      (fieldName) => value.compositeFieldValue[fieldName],
    );
    return [...columnNames, ...compositeFieldValues.map((value) => String(value))];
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
    const entries = JSON.parse(serialized) as readonly (readonly [string, string, unknown])[];
    const reconstructed: Record<string, unknown> = {};
    for (const [key, tag, rawValue] of entries) {
      if (tag === 'd') {
        reconstructed[key] = new Date(rawValue as number);
      } else if (tag === 'b') {
        reconstructed[key] = Buffer.from(rawValue as string, 'base64');
      } else {
        reconstructed[key] = rawValue;
      }
    }
    return new CompositeFieldValueHolder(
      reconstructed as EntityCompositeFieldValue<TFields, TCompositeField>,
    );
  }

  public serialize(): SerializedCompositeFieldValueHolder {
    // Serialize fields in sorted key order with type tags so key order does not affect
    // equality and Date / Buffer values keep their types across round-trips.
    const entries = Object.keys(this.compositeFieldValue)
      .sort()
      .map((key) => {
        const value: unknown = (this.compositeFieldValue as Record<string, unknown>)[key];
        if (value instanceof Date) {
          return [key, 'd', value.getTime()] as const;
        }
        if (Buffer.isBuffer(value)) {
          return [key, 'b', value.toString('base64')] as const;
        }
        return [key, 'v', value] as const;
      });
    return JSON.stringify(entries) as SerializedCompositeFieldValueHolder;
  }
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
