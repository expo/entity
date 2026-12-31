import { describe, expect, it, jest } from '@jest/globals';
import type { Knex } from 'knex';
import knex from 'knex';

import { PostgresEntityDatabaseAdapter } from '../PostgresEntityDatabaseAdapter.ts';
import { testEntityConfiguration } from './fixtures/TestEntity.ts';

function createRecordingKnex(
  rows: unknown,
  config: Knex.Config = {},
): {
  queryInterface: Knex;
  recorded: { sql: string; bindings: readonly unknown[] }[];
} {
  const realKnex = knex({ client: 'pg', ...config });
  const recorded: { sql: string; bindings: readonly unknown[] }[] = [];
  const wrapBuilder = (builder: Knex.QueryBuilder): Knex.QueryBuilder => {
    jest.spyOn(builder, 'then').mockImplementation((onFulfilled) => {
      recorded.push(builder.toSQL().toNative());
      return Promise.resolve(rows).then(onFulfilled);
    });
    return builder;
  };
  const queryInterface = {
    client: realKnex.client,
    update: (...args: any[]) => wrapBuilder((realKnex.update as any)(...args)),
    into: (...args: any[]) => wrapBuilder((realKnex.into as any)(...args)),
    raw: (...args: any[]) => (realKnex.raw as any)(...args),
  } as unknown as Knex;
  return { queryInterface, recorded };
}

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

  it('leaves updates and deletes that return no columns unchanged', async () => {
    const adapter = new PostgresEntityDatabaseAdapter(testEntityConfiguration);
    const { queryInterface, recorded } = createRecordingKnex(1);

    await expect(
      adapter['updateInternalAsync'](
        queryInterface,
        'test_table',
        'id',
        'row-1',
        { string_field: 'after' },
        [],
      ),
    ).resolves.toEqual({ updatedRowCount: 1 });
    await expect(
      adapter['deleteInternalAsync'](queryInterface, 'test_table', 'id', 'row-1', []),
    ).resolves.toEqual({ deletedRowCount: 1 });
    expect(recorded).toEqual([
      {
        sql: 'update "test_table" set "string_field" = $1 where "id" = $2',
        bindings: ['after', 'row-1'],
      },
      { sql: 'delete from "test_table" where "id" = $1', bindings: ['row-1'] },
    ]);
  });

  it('returns prior column values with RETURNING WITH (OLD AS "__entity_old__"), UTF-8/quoted columns, table aliases, and PostgreSQL client subclasses', async () => {
    const adapter = new PostgresEntityDatabaseAdapter(testEntityConfiguration);
    const maxLenAscii = 'a'.repeat(63);
    const maxLenUtf8 = 'é'.repeat(31) + 'a';
    const columns = [
      'string_field',
      'camelCol',
      'col$1',
      'my-col',
      'café',
      '🚀',
      'we"ird',
      maxLenAscii,
      maxLenUtf8,
    ];
    const row = { string_field: 'before', camelCol: null, 'we"ird': 'x' };
    const { queryInterface, recorded } = createRecordingKnex([row]);

    await expect(
      adapter['updateInternalAsync'](
        queryInterface,
        'public.members as m',
        'id',
        'row-1',
        {
          counter: queryInterface.raw('?? + ?', ['m.counter', 1]),
          string_field: 'after',
        },
        columns,
      ),
    ).resolves.toEqual({ updatedRowCount: 1, objectBefore: row });
    await expect(
      adapter['deleteInternalAsync'](queryInterface, 'public.old', 'id', 'row-1', columns),
    ).resolves.toEqual({ deletedRowCount: 1, deletedObject: row });
    await expect(
      adapter['deleteInternalAsync'](queryInterface, 'public.members AS old', 'id', 'row-1', [
        'string_field',
      ]),
    ).resolves.toEqual({ deletedRowCount: 1, deletedObject: row });
    const returningAll =
      'returning with (old as "__entity_old__") ' +
      '"__entity_old__"."string_field", "__entity_old__"."camelCol", "__entity_old__"."col$1", ' +
      '"__entity_old__"."my-col", "__entity_old__"."café", "__entity_old__"."🚀", ' +
      `"__entity_old__"."we""ird", "__entity_old__"."${maxLenAscii}", "__entity_old__"."${maxLenUtf8}"`;
    expect(recorded).toEqual([
      {
        sql: `update "public"."members" as "m" set "counter" = "m"."counter" + $1, "string_field" = $2 where "id" = $3 ${returningAll}`,
        bindings: [1, 'after', 'row-1'],
      },
      {
        sql: `delete from "public"."old" where "id" = $1 ${returningAll}`,
        bindings: ['row-1'],
      },
      {
        sql: 'delete from "public"."members" as "old" where "id" = $1 returning with (old as "__entity_old__") "__entity_old__"."string_field"',
        bindings: ['row-1'],
      },
    ]);

    // PostgreSQL client subclass overriding _query compiles identical SQL and bindings
    const baseClient = knex({ client: 'pg' }).client;
    class DelegatingPgClient extends (baseClient.constructor as new (config: Knex.Config) => any) {
      _query(connection: any, obj: any): Promise<any> {
        return super._query(connection, obj);
      }
    }
    const subclass = createRecordingKnex([row], { client: DelegatingPgClient as any });
    await expect(
      adapter['updateInternalAsync'](
        subclass.queryInterface,
        'public.members as m',
        'id',
        'row-1',
        { string_field: 'after' },
        ['string_field'],
      ),
    ).resolves.toEqual({ updatedRowCount: 1, objectBefore: row });
    await expect(
      adapter['deleteInternalAsync'](subclass.queryInterface, 'public.members', 'id', 'row-1', [
        'string_field',
      ]),
    ).resolves.toEqual({ deletedRowCount: 1, deletedObject: row });
    expect(subclass.recorded).toEqual([
      {
        sql: 'update "public"."members" as "m" set "string_field" = $1 where "id" = $2 returning with (old as "__entity_old__") "__entity_old__"."string_field"',
        bindings: ['after', 'row-1'],
      },
      {
        sql: 'delete from "public"."members" where "id" = $1 returning with (old as "__entity_old__") "__entity_old__"."string_field"',
        bindings: ['row-1'],
      },
    ]);
  });

  it('omits returned row payloads for empty or multi-row results', async () => {
    const adapter = new PostgresEntityDatabaseAdapter(testEntityConfiguration);

    const noRows = createRecordingKnex([]);
    await expect(
      adapter['updateInternalAsync'](
        noRows.queryInterface,
        'test_table',
        'id',
        'missing',
        { string_field: 'after' },
        ['string_field'],
      ),
    ).resolves.toEqual({ updatedRowCount: 0 });
    await expect(
      adapter['deleteInternalAsync'](noRows.queryInterface, 'test_table', 'id', 'missing', [
        'string_field',
      ]),
    ).resolves.toEqual({ deletedRowCount: 0 });

    const twoRows = createRecordingKnex([{ string_field: 'a' }, { string_field: 'b' }]);
    await expect(
      adapter['updateInternalAsync'](
        twoRows.queryInterface,
        'test_table',
        'id',
        'dup',
        { string_field: 'after' },
        ['string_field'],
      ),
    ).resolves.toEqual({ updatedRowCount: 2 });
    await expect(
      adapter['deleteInternalAsync'](twoRows.queryInterface, 'test_table', 'id', 'dup', [
        'string_field',
      ]),
    ).resolves.toEqual({ deletedRowCount: 2 });
  });

  it('fails fast before SQL on non-PostgreSQL dialects, custom hooks, reserved table aliases, or invalid columns', async () => {
    const adapter = new PostgresEntityDatabaseAdapter(testEntityConfiguration);
    const baseClient = knex({ client: 'pg' }).client;
    class CustomPgClient extends (baseClient.constructor as new (config: Knex.Config) => any) {}

    for (const [expectedError, config] of [
      ['with Knex dialect "redshift"', { client: 'redshift' }],
      [
        'custom wrapIdentifier hook',
        { wrapIdentifier: (value: string, origImpl: (v: string) => string) => origImpl(value) },
      ],
      [
        'custom wrapIdentifier hook',
        {
          client: CustomPgClient as any,
          wrapIdentifier: (value: string, origImpl: (v: string) => string) => origImpl(value),
        },
      ],
      ['custom postProcessResponse hook', { postProcessResponse: (result: unknown) => result }],
    ] as const) {
      const custom = createRecordingKnex([{ string_field: 'before' }], config);
      await expect(
        adapter['updateInternalAsync'](
          custom.queryInterface,
          'test_table',
          'id',
          'row-1',
          { string_field: 'after' },
          ['string_field'],
        ),
      ).rejects.toThrow(expectedError);
      await expect(
        adapter['deleteInternalAsync'](custom.queryInterface, 'test_table', 'id', 'row-1', [
          'string_field',
        ]),
      ).rejects.toThrow(expectedError);
      expect(custom.recorded).toEqual([]);
    }

    // Empty projections stay exempt even on non-PostgreSQL dialects
    const emptyRedshift = createRecordingKnex(1, { client: 'redshift' });
    await expect(
      adapter['updateInternalAsync'](
        emptyRedshift.queryInterface,
        'test_table',
        'id',
        'row-1',
        { string_field: 'after' },
        [],
      ),
    ).resolves.toEqual({ updatedRowCount: 1 });

    for (const reservedTable of [
      '__entity_old__',
      'public.__ENTITY_OLD__',
      't as __entity_old__',
    ]) {
      const reserved = createRecordingKnex([{ string_field: 'before' }]);
      await expect(
        adapter['updateInternalAsync'](
          reserved.queryInterface,
          reservedTable,
          'id',
          'row-1',
          { string_field: 'after' },
          ['string_field'],
        ),
      ).rejects.toThrow('reserved RETURNING alias "__entity_old__"');
      expect(reserved.recorded).toEqual([]);
    }

    const sparseSingle: string[] = [];
    sparseSingle.length = 1;
    const sparseInherited = Object.setPrototypeOf(
      (() => {
        const a: string[] = [];
        a.length = 1;
        return a;
      })(),
      ['string_field'],
    ) as string[];
    const sparseInterior: string[] = ['string_field'];
    sparseInterior.length = 3;
    sparseInterior[2] = 'other_field';

    for (const [projection, expectedError] of [
      ['string_field' as unknown as readonly string[], 'must be a dense array of column names'],
      [[''], 'at index 0'],
      [['a'.repeat(64)], 'at index 0'],
      [['é'.repeat(32)], 'at index 0'],
      [['bad\0col'], 'at index 0'],
      [['q?x'], 'at index 0'],
      [['q\\?x'], 'at index 0'],
      [['\uD800'], 'at index 0'],
      [[undefined as unknown as string], 'invalid entry at index 0: undefined'],
      [[1n as unknown as string], 'invalid entry at index 0: bigint'],
      [sparseSingle, 'invalid entry at index 0: empty slot'],
      [sparseInherited, 'invalid entry at index 0: empty slot'],
      [sparseInterior, 'invalid entry at index 1: empty slot'],
    ] as const) {
      const invalid = createRecordingKnex([{}]);
      await expect(
        adapter['updateInternalAsync'](
          invalid.queryInterface,
          'test_table',
          'id',
          'row-1',
          { string_field: 'after' },
          projection,
        ),
      ).rejects.toThrow(expectedError);
      await expect(
        adapter['deleteInternalAsync'](
          invalid.queryInterface,
          'test_table',
          'id',
          'row-1',
          projection,
        ),
      ).rejects.toThrow(expectedError);
      expect(invalid.recorded).toEqual([]);
    }
  });
});
