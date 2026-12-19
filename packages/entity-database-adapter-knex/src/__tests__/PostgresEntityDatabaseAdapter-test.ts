import { describe, expect, it } from '@jest/globals';
import knex from 'knex';

import { PostgresEntityDatabaseAdapter } from '../PostgresEntityDatabaseAdapter.ts';
import { testEntityConfiguration } from './fixtures/TestEntity.ts';

describe(PostgresEntityDatabaseAdapter, () => {
  it('applies every single-value equality operand, including repeated ones on a column', () => {
    const adapter = new PostgresEntityDatabaseAdapter(testEntityConfiguration);
    const query = adapter['applyFieldEqualityConjunctionWhereClause'](
      knex({ client: 'pg' }).select().from('test_table'),
      [
        { tableField: 'nullable_field', tableValue: 'a' },
        { tableField: 'nullable_field', tableValue: 'b' },
        { tableField: 'nullable_field', tableValue: null },
      ],
      [],
    );

    expect(query.toSQL().toNative()).toMatchObject({
      sql: 'select * from "test_table" where "nullable_field" = $1 and "nullable_field" = $2 and "nullable_field" is null',
      bindings: ['a', 'b'],
    });
  });
});
