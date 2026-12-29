import { describe, expect, it } from '@jest/globals';
import { capture, instance, mock } from 'ts-mockito';

import { EntityInvalidationUtils } from '../EntityInvalidationUtils.ts';
import type { EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import type { ViewerContext } from '../ViewerContext.ts';
import { EntityDataManager } from '../internal/EntityDataManager.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import type { TestEntity, TestFields } from '../utils/__testfixtures__/TestEntity.ts';
import { testEntityConfiguration } from '../utils/__testfixtures__/TestEntity.ts';

describe(EntityInvalidationUtils, () => {
  const createUtils = (): {
    dataManagerMock: EntityDataManager<TestFields, 'customIdField'>;
    invalidationUtils: EntityInvalidationUtils<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      keyof TestFields
    >;
  } => {
    const dataManagerMock = mock<EntityDataManager<TestFields, 'customIdField'>>(EntityDataManager);
    const invalidationUtils = new EntityInvalidationUtils<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      keyof TestFields
    >(testEntityConfiguration, instance(dataManagerMock), new NoOpEntityMetricsAdapter());
    return { dataManagerMock, invalidationUtils };
  };

  it('lists the columns of cacheable keys', () => {
    const { invalidationUtils } = createUtils();
    expect(new Set(invalidationUtils.getLoadKeyColumns())).toEqual(
      new Set(['test_index', 'string_field', 'nullable_field']),
    );
  });

  it('invalidates each distinct key of a list of fields objects once', async () => {
    const { dataManagerMock, invalidationUtils } = createUtils();

    const fields: TestFields = {
      customIdField: 'id',
      testIndexedField: '0',
      stringField: '',
      intField: 0,
      dateField: new Date(0),
      nullableField: null,
    };
    await invalidationUtils.invalidateFieldsListAsync([
      fields,
      { ...fields, nullableField: '' },
      { ...fields, intField: NaN },
      { ...fields, intField: NaN },
      fields,
    ]);

    const [keyValuePairs] = capture(dataManagerMock.invalidateKeyValuePairsAsync).last();
    expect(keyValuePairs.map(([key, value]) => [String(key), value.serialize()])).toEqual([
      ['SingleField(customIdField)', 'id'],
      ['SingleField(testIndexedField)', '0'],
      ['SingleField(stringField)', ''],
      ['SingleField(intField)', 0],
      ['SingleField(dateField)', fields.dateField],
      ['CompositeField(intField,stringField)', '{"intField":0,"stringField":""}'],
      ['CompositeField(stringField,testIndexedField)', '{"stringField":"","testIndexedField":"0"}'],
      ['SingleField(nullableField)', ''],
      [
        'CompositeField(nullableField,testIndexedField)',
        '{"nullableField":"","testIndexedField":"0"}',
      ],
      ['SingleField(intField)', NaN],
      ['CompositeField(intField,stringField)', '{"intField":null,"stringField":""}'],
    ]);
  });

  it('omits keys shared with excluded versions when invalidating a transaction', () => {
    const { dataManagerMock, invalidationUtils } = createUtils();
    const queryContext = instance(mock<EntityTransactionalQueryContext>());
    const fields: TestFields = {
      customIdField: 'id',
      testIndexedField: '0',
      stringField: 'old',
      intField: 1,
      dateField: new Date(0),
      nullableField: null,
    };

    invalidationUtils.invalidateFieldsListForTransaction(
      queryContext,
      [{ ...fields, stringField: 'new' }],
      [fields],
    );

    const [, keyValuePairs] = capture(dataManagerMock.invalidateKeyValuePairsForTransaction).last();
    expect(keyValuePairs.map(([key, value]) => [String(key), value.serialize()])).toEqual([
      ['SingleField(stringField)', 'new'],
      ['CompositeField(intField,stringField)', '{"intField":1,"stringField":"new"}'],
      [
        'CompositeField(stringField,testIndexedField)',
        '{"stringField":"new","testIndexedField":"0"}',
      ],
    ]);
  });
});
