import invariant from 'invariant';

import type { EntityConfiguration } from '../EntityConfiguration.ts';

/**
 * @internal
 */
export interface FieldTransformer<T> {
  /**
   * Transformation to apply when a value is read from an adapter.
   */
  readonly read?: (value: any) => T | null;

  /**
   * Transformation to apply when a value is written to an adapter.
   */
  readonly write?: (value: T | null) => any;
}

/**
 * Map from concrete EntityFieldDefinition implementation class name to field transformer.
 *
 * @internal
 */
export type FieldTransformerMap = ReadonlyMap<string, FieldTransformer<any>>;

/**
 * Maps each fields object read from a database or cache to the configuration it was read for, unless
 * the object has fields that the configuration's schema lacks.
 */
const configurationsBySchemaOnlyFieldsObject = new WeakMap<object, EntityConfiguration<any, any>>();

/**
 * Whether a fields object was read from a database or cache for this configuration and has only
 * fields in its schema.
 *
 * @internal
 */
export const isSchemaOnlyFieldsObject = <
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  fieldsObject: Readonly<TFields>,
): boolean => configurationsBySchemaOnlyFieldsObject.get(fieldsObject) === entityConfiguration;

/**
 * @internal
 */
export const getDatabaseFieldForEntityField = <
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  entityField: keyof TFields,
): string => {
  const databaseField = entityConfiguration.entityToDBFieldsKeyMapping.get(entityField);
  invariant(databaseField, 'database field mapping missing for %s', String(entityField));
  return databaseField;
};

/**
 * @internal
 */
export const transformDatabaseObjectToFields = <
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  fieldTransformerMap: FieldTransformerMap,
  databaseObject: { [key: string]: any },
): Readonly<TFields> => {
  const fields: Partial<TFields> = {};
  for (const [columnName, fieldName] of entityConfiguration.dbToEntityFieldsKeyMapping) {
    if (Object.hasOwn(databaseObject, columnName)) {
      fields[fieldName] = readFieldValue(
        entityConfiguration,
        fieldTransformerMap,
        fieldName,
        databaseObject[columnName],
      );
    }
  }
  configurationsBySchemaOnlyFieldsObject.set(fields, entityConfiguration);
  return fields as Readonly<TFields>;
};

/**
 * Transform the own columns of a partial database row, such as the columns that an update or
 * delete returns, into entity fields. Unlike `transformDatabaseObjectToFields`, it takes time
 * proportional to the columns present and doesn't mark the result as a full row.
 *
 * @internal
 */
export const transformPartialDatabaseObjectToFields = <
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  fieldTransformerMap: FieldTransformerMap,
  databaseObject: { [key: string]: any },
): Partial<TFields> => {
  const fields: Partial<TFields> = {};
  for (const columnName of Object.getOwnPropertyNames(databaseObject)) {
    const fieldName = entityConfiguration.dbToEntityFieldsKeyMapping.get(columnName);
    if (fieldName !== undefined) {
      fields[fieldName] = readFieldValue(
        entityConfiguration,
        fieldTransformerMap,
        fieldName,
        databaseObject[columnName],
      );
    }
  }
  return fields;
};

/**
 * @internal
 */
export const transformFieldsToDatabaseObject = <
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  fieldTransformerMap: FieldTransformerMap,
  fields: Readonly<Partial<TFields>>,
): object => {
  const databaseObject: { [key: string]: any } = {};
  for (const k in fields) {
    const val = fields[k]!;
    const databaseKey = entityConfiguration.entityToDBFieldsKeyMapping.get(k);
    invariant(databaseKey, 'must be database key for field: %s', k);
    const write = getFieldTransformer(entityConfiguration, fieldTransformerMap, k)?.write;
    databaseObject[databaseKey] = write ? write(val) : val;
  }
  return databaseObject;
};

/**
 * @internal
 */
export const transformCacheObjectToFields = <
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  fieldTransformerMap: FieldTransformerMap,
  cacheObject: { [key: string]: any },
): Readonly<TFields> => {
  const fields: Partial<TFields> = {};
  for (const fieldName of entityConfiguration.schema.keys()) {
    if (Object.hasOwn(cacheObject, fieldName)) {
      const val = cacheObject[fieldName as string];
      const read = getFieldTransformer(entityConfiguration, fieldTransformerMap, fieldName)?.read;
      fields[fieldName] = read ? read(val) : val;
    }
  }

  // Keep fields that the schema lacks since another deployed version of it may have cached them
  if (Object.keys(fields).length !== Object.keys(cacheObject).length) {
    return { ...cacheObject, ...fields } as Readonly<TFields>;
  }

  configurationsBySchemaOnlyFieldsObject.set(fields, entityConfiguration);
  return fields as Readonly<TFields>;
};

/**
 * @internal
 */
export const transformFieldsToCacheObject = <
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  fieldTransformerMap: FieldTransformerMap,
  fields: Readonly<Partial<TFields>>,
): object => {
  const cacheObject: { [key: string]: any } = {};
  for (const fieldsKey in fields) {
    const val = fields[fieldsKey]!;
    const write = getFieldTransformer(entityConfiguration, fieldTransformerMap, fieldsKey)?.write;
    cacheObject[fieldsKey] = write ? write(val) : val;
  }
  return cacheObject;
};

const readFieldValue = <TFields extends Record<string, any>, TIDField extends keyof TFields>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  fieldTransformerMap: FieldTransformerMap,
  fieldName: keyof TFields,
  value: any,
): any => {
  const read = getFieldTransformer(entityConfiguration, fieldTransformerMap, fieldName)?.read;
  return read ? read(value) : value;
};

const getFieldTransformer = <TFields extends Record<string, any>, TIDField extends keyof TFields>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  fieldTransformerMap: FieldTransformerMap,
  fieldName: keyof TFields,
): FieldTransformer<any> | undefined => {
  if (fieldTransformerMap.size === 0) {
    return undefined;
  }
  const fieldTypeName = entityConfiguration.fieldTypeNames.get(fieldName);
  return fieldTypeName !== undefined ? fieldTransformerMap.get(fieldTypeName) : undefined;
};
