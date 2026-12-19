import invariant from 'invariant';

import type { EntityConfiguration } from '../EntityConfiguration.ts';
import { getDatabaseFieldForEntityField } from './EntityFieldTransformationUtils.ts';
import type { IEntityLoadKey, IEntityLoadValue } from './EntityLoadInterfaces.ts';
import { EntityLoadMethodType, LoadValueMap } from './EntityLoadInterfaces.ts';

declare const SingleFieldValueHolderSerializedBrand: unique symbol;

/**
 * Serialized SingleFieldValueHolder. Equal Date or Buffer values serialize to equal strings. Other
 * objects serialize to themselves, so they compare by reference.
 *
 * @internal
 */
export type SerializedSingleFieldValueHolder = (string | number | boolean | bigint | object) & {
  readonly [SingleFieldValueHolderSerializedBrand]: true;
};

/**
 * A load key that represents a single field (fieldName) on an entity.
 *
 * @internal
 */
export class SingleFieldHolder<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  N extends keyof TFields,
> implements IEntityLoadKey<
  TFields,
  TIDField,
  SerializedSingleFieldValueHolder,
  SingleFieldValueHolder<TFields, N>
> {
  constructor(public readonly fieldName: N) {}

  toString(): string {
    return `SingleField(${String(this.fieldName)})`;
  }

  public isCacheable(entityConfiguration: EntityConfiguration<TFields, TIDField>): boolean {
    return entityConfiguration.cacheableKeys.has(this.fieldName);
  }

  public getDatabaseColumns(entityConfiguration: EntityConfiguration<TFields, TIDField>): string[] {
    return [getDatabaseFieldForEntityField(entityConfiguration, this.fieldName)];
  }

  getDatabaseValues(value: SingleFieldValueHolder<TFields, N>): readonly any[] {
    return [value.fieldValue];
  }

  getLoadValueForObject(object: Readonly<TFields>): SingleFieldValueHolder<TFields, N> | null {
    const value = object[this.fieldName];
    if (value === null || value === undefined) {
      return null;
    }
    return new SingleFieldValueHolder(value);
  }

  createCacheKeyPartsForLoadValue(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    value: SingleFieldValueHolder<TFields, N>,
  ): readonly string[] {
    const columnName = entityConfiguration.entityToDBFieldsKeyMapping.get(this.fieldName);
    invariant(columnName, `database field mapping missing for ${String(this.fieldName)}`);
    return [columnName, String(value.serialize())];
  }

  getLoadMethodType(): EntityLoadMethodType {
    return EntityLoadMethodType.SINGLE;
  }

  getDataManagerDataLoaderKey(): string {
    return this.fieldName as string;
  }

  serializeLoadValue(value: SingleFieldValueHolder<TFields, N>): SerializedSingleFieldValueHolder {
    return value.serialize();
  }

  deserializeLoadValue(
    value: SerializedSingleFieldValueHolder,
  ): SingleFieldValueHolder<TFields, N> {
    return SingleFieldValueHolder.deserialize(value);
  }

  validateRuntimeLoadValuesForDataManagerDataLoader(
    values: readonly SingleFieldValueHolder<TFields, N>[],
    entityClassName: string,
  ): void {
    const nullOrUndefinedValueIndex = values.findIndex(
      (value) => value.fieldValue === null || value.fieldValue === undefined,
    );
    if (nullOrUndefinedValueIndex >= 0) {
      throw new Error(
        `Invalid load: ${entityClassName} (${String(this.fieldName)} = ${
          values[nullOrUndefinedValueIndex]?.fieldValue
        })`,
      );
    }
  }

  vendNewLoadValueMap<V>(): LoadValueMap<
    SerializedSingleFieldValueHolder,
    SingleFieldValueHolder<TFields, N>,
    V
  > {
    return new SingleFieldValueHolderMap();
  }
}

/**
 * A load value for a SingleFieldHolder.
 *
 * @internal
 */
export class SingleFieldValueHolder<
  TFields extends Record<string, any>,
  N extends keyof TFields,
> implements IEntityLoadValue<SerializedSingleFieldValueHolder> {
  constructor(public readonly fieldValue: NonNullable<TFields[N]>) {}

  toString(): string {
    return `SingleFieldValue(${String(this.fieldValue)})`;
  }

  serialize(): SerializedSingleFieldValueHolder {
    return SingleFieldValueHolder.serializeValue(this.fieldValue);
  }

  static areValuesEqual(a: unknown, b: unknown): boolean {
    const serializedA: unknown = SingleFieldValueHolder.serializeValue(a);
    const serializedB: unknown = SingleFieldValueHolder.serializeValue(b);
    return serializedA === serializedB || (Number.isNaN(serializedA) && Number.isNaN(serializedB));
  }

  static serializeValue(value: unknown): SerializedSingleFieldValueHolder {
    if (typeof value === 'string') {
      // Escape strings that start with NUL, which marks serialized Dates and Buffers. Other
      // strings are returned as they are, without allocating.
      return (
        value.charCodeAt(0) === 0 ? `\0s:${value}` : value
      ) as SerializedSingleFieldValueHolder;
    }
    if (value instanceof Date) {
      return `\0d:${value.getTime()}` as SerializedSingleFieldValueHolder;
    }
    if (Buffer.isBuffer(value)) {
      return `\0b:${value.toString('base64')}` as SerializedSingleFieldValueHolder;
    }
    return value as SerializedSingleFieldValueHolder;
  }

  static deserialize<TFields extends Record<string, any>, N extends keyof TFields>(
    serializedValue: SerializedSingleFieldValueHolder,
  ): SingleFieldValueHolder<TFields, N> {
    if (typeof serializedValue === 'string' && serializedValue.charCodeAt(0) === 0) {
      if (serializedValue[2] === ':') {
        switch (serializedValue[1]) {
          case 's':
            return new SingleFieldValueHolder(serializedValue.slice(3) as NonNullable<TFields[N]>);
          case 'd':
            return new SingleFieldValueHolder(
              new Date(Number(serializedValue.slice(3))) as NonNullable<TFields[N]>,
            );
          case 'b':
            return new SingleFieldValueHolder(
              Buffer.from(serializedValue.slice(3), 'base64') as NonNullable<TFields[N]>,
            );
        }
      }
      invariant(
        false,
        `Cannot deserialize load value ${JSON.stringify(serializedValue)} because its tag is unknown. Pass a value returned by SingleFieldValueHolder.serialize.`,
      );
    }
    return new SingleFieldValueHolder(serializedValue as NonNullable<TFields[N]>);
  }
}

/**
 * @internal
 */
export class SingleFieldValueHolderMap<
  TFields extends Record<string, any>,
  N extends keyof TFields,
  V,
> extends LoadValueMap<SerializedSingleFieldValueHolder, SingleFieldValueHolder<TFields, N>, V> {
  protected override deserializeKey(
    serializedKey: SerializedSingleFieldValueHolder,
  ): SingleFieldValueHolder<TFields, N> {
    return SingleFieldValueHolder.deserialize(serializedKey);
  }
}
