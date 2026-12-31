import { EntityConfiguration, UUIDField } from '@expo/entity';
import { describeFieldTestCase } from '@expo/entity-testing-utils';
import { describe, expect, it } from '@jest/globals';

import { BigIntField, JSONArrayField, MaybeJSONArrayField } from '../EntityFields.ts';

describeFieldTestCase(
  new JSONArrayField({ columnName: 'wat' }),
  [[[1, 2]], [['hello']]],
  [1, 'hello'],
);
describeFieldTestCase(
  new MaybeJSONArrayField({ columnName: 'wat' }),
  [1, 'hello', [['hello']]],
  [],
);
describeFieldTestCase(
  new BigIntField({ columnName: 'wat' }),
  ['123457682149816498126412896', '123', '-1', '-124147812641876482716841'],
  [1, false, -1, 1e6, {}],
);

describe('mutability metadata', () => {
  it('marks JSONArrayField and MaybeJSONArrayField as mutable and BigIntField as immutable', () => {
    expect(new JSONArrayField({ columnName: 'a' }).isMutableValue).toBe(true);
    expect(new MaybeJSONArrayField({ columnName: 'b' }).isMutableValue).toBe(true);
    expect(new BigIntField({ columnName: 'c' }).isMutableValue).toBe(false);

    expect(
      () =>
        new EntityConfiguration<{ id: string; items: unknown[] }, 'id'>({
          idField: 'id',
          tableName: 'json_array_cache_table',
          schema: {
            id: new UUIDField({ columnName: 'id', cache: true }),
            items: new JSONArrayField({ columnName: 'items', cache: true }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        }),
    ).toThrow('cannot cache mutable field "items" (JSONArrayField)');

    expect(
      () =>
        new EntityConfiguration<{ id: string; bigId: string }, 'id'>({
          idField: 'id',
          tableName: 'bigint_cache_table',
          schema: {
            id: new UUIDField({ columnName: 'id', cache: true }),
            bigId: new BigIntField({ columnName: 'big_id', cache: true }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        }),
    ).not.toThrow();
  });
});
