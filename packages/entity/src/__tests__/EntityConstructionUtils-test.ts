import { describe, expect, it } from '@jest/globals';
import { instance, mock } from 'ts-mockito';

import { EntityConfiguration } from '../EntityConfiguration.ts';
import { EntityConstructionUtils } from '../EntityConstructionUtils.ts';
import { DateField, IntField, StringField, UUIDField } from '../EntityFields.ts';
import { EntityQueryContext } from '../EntityQueryContext.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { EntityInvalidFieldValueError } from '../errors/EntityInvalidFieldValueError.ts';
import {
  transformCacheObjectToFields,
  transformDatabaseObjectToFields,
} from '../internal/EntityFieldTransformationUtils.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import type { TestFields } from '../utils/__testfixtures__/TestEntity.ts';
import {
  TestEntity,
  testEntityConfiguration,
  TestEntityPrivacyPolicy,
} from '../utils/__testfixtures__/TestEntity.ts';

describe(EntityConstructionUtils, () => {
  const allFields: TestFields = {
    customIdField: 'id',
    testIndexedField: 'index',
    stringField: 'string',
    intField: 1,
    dateField: new Date(0),
    nullableField: null,
  };
  const databaseObject = {
    secret: 'secret',
    nullable_field: allFields.nullableField,
    date_field: allFields.dateField,
    number_field: allFields.intField,
    string_field: allFields.stringField,
    test_index: allFields.testIndexedField,
    custom_id: allFields.customIdField,
  };

  it('gives entities the fields in their schema in schema order', () => {
    const reversedFields = Object.fromEntries(Object.entries(allFields).reverse());
    // Entities that share a table also share its loaded fields, which are read for only one of their
    // configurations
    const configurationWithSecret = new EntityConfiguration<
      TestFields & { secret: string },
      'customIdField'
    >({
      idField: 'customIdField',
      tableName: testEntityConfiguration.tableName,
      schema: {
        customIdField: new UUIDField({ columnName: 'custom_id', cache: true }),
        testIndexedField: new StringField({ columnName: 'test_index' }),
        stringField: new StringField({ columnName: 'string_field' }),
        intField: new IntField({ columnName: 'number_field' }),
        dateField: new DateField({ columnName: 'date_field' }),
        nullableField: new StringField({ columnName: 'nullable_field' }),
        secret: new StringField({ columnName: 'secret' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const constructionUtils = createConstructionUtils(/* entitySelectedFields */ undefined);
    for (const fieldsObject of [
      transformDatabaseObjectToFields(testEntityConfiguration, new Map(), databaseObject),
      transformDatabaseObjectToFields(configurationWithSecret, new Map(), databaseObject),
      transformCacheObjectToFields(testEntityConfiguration, new Map(), reversedFields),
      transformCacheObjectToFields(testEntityConfiguration, new Map(), {
        fieldRemovedFromSchema: 'stale',
        ...reversedFields,
      }),
    ]) {
      const entity = constructionUtils.constructEntity(fieldsObject);
      expect(Object.entries(entity.getAllFields())).toStrictEqual(Object.entries(allFields));
    }
  });

  it('gives entities with selected fields only those fields', () => {
    const entity = createConstructionUtils(['customIdField', 'intField']).constructEntity(
      transformDatabaseObjectToFields(testEntityConfiguration, new Map(), databaseObject),
    );
    expect(entity.getAllFields()).toStrictEqual({ customIdField: 'id', intField: 1 });
  });

  it('copies fields that were not read from a database or cache', () => {
    const fieldsObject = { ...allFields };
    const entity = createConstructionUtils(/* entitySelectedFields */ undefined).constructEntity(
      fieldsObject,
    );
    fieldsObject.stringField = 'changed';
    expect(entity.getField('stringField')).toBe('string');
  });

  it('validates field values through validateFieldAndValues', () => {
    const constructionUtils = createConstructionUtils(/* entitySelectedFields */ undefined);
    expect(() => constructionUtils.validateFieldAndValues('stringField', ['ok'])).not.toThrow();
    expect(() => constructionUtils.validateFieldAndValues('stringField', [123 as any])).toThrow(
      EntityInvalidFieldValueError,
    );
  });
});

function createConstructionUtils(
  entitySelectedFields: (keyof TestFields)[] | undefined,
): EntityConstructionUtils<
  TestFields,
  'customIdField',
  ViewerContext,
  TestEntity,
  TestEntityPrivacyPolicy,
  keyof TestFields
> {
  return new EntityConstructionUtils(
    instance(mock(ViewerContext)),
    instance(mock(EntityQueryContext)),
    { previousValue: null, cascadingDeleteCause: null },
    testEntityConfiguration,
    TestEntity,
    entitySelectedFields,
    new TestEntityPrivacyPolicy(),
    new NoOpEntityMetricsAdapter(),
  );
}
