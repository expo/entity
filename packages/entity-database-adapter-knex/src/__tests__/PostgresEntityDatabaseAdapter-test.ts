import { describe, expect, it, jest } from '@jest/globals';
import type { Knex } from 'knex';
import knex from 'knex';

import { PostgresEntityDatabaseAdapter } from '../PostgresEntityDatabaseAdapter.ts';
import { testEntityConfiguration } from './fixtures/TestEntity.ts';

function createRecordingKnex(
  rows: object[] | number,
  config: Omit<Knex.Config, 'client'> = {},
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
    ).resolves.toBe(1);
    expect(recorded).toEqual([
      {
        sql: 'update "test_table" set "string_field" = $1 where "id" = $2',
        bindings: ['after', 'row-1'],
      },
      { sql: 'delete from "test_table" where "id" = $1', bindings: ['row-1'] },
    ]);
  });

  it('returns the old value of each requested column using RETURNING WITH (OLD AS ...), quoted as one identifier', async () => {
    const adapter = new PostgresEntityDatabaseAdapter(testEntityConfiguration);
    const row = { string_field: 'before', 'contact.email': null };
    const { queryInterface, recorded } = createRecordingKnex([row]);
    const columns = [
      'string_field',
      'contact.email',
      'we"ird',
      'a as b',
      'q?x',
      'codes[1]',
      '*',
      'q\\?x',
      'q\\\\?x',
      'a??b',
    ];

    await expect(
      adapter['updateInternalAsync'](
        queryInterface,
        'public.old',
        'id',
        'row-1',
        { string_field: 'after' },
        columns,
      ),
    ).resolves.toEqual({ updatedRowCount: 1, objectBefore: row });
    await expect(
      adapter['deleteInternalAsync'](queryInterface, 'public.old', 'id', 'row-1', columns),
    ).resolves.toEqual({ deletedRowCount: 1, deletedObject: row });
    const returning =
      'returning with (old as "__entity_old__") "__entity_old__"."string_field", "__entity_old__"."contact.email", "__entity_old__"."we""ird", "__entity_old__"."a as b", "__entity_old__"."q?x", "__entity_old__"."codes[1]", "__entity_old__"."*", "__entity_old__".U&"q\\005C\\003Fx", "__entity_old__".U&"q\\005C\\005C\\003Fx", "__entity_old__"."a??b"';
    expect(recorded).toEqual([
      {
        sql: `update "public"."old" set "string_field" = $1 where "id" = $2 ${returning}`,
        bindings: ['after', 'row-1'],
      },
      {
        sql: `delete from "public"."old" where "id" = $1 ${returning}`,
        bindings: ['row-1'],
      },
    ]);
  });

  it('preserves table names, Knex aliases, and qualified write expressions while avoiding old-alias collisions', async () => {
    const adapter = new PostgresEntityDatabaseAdapter(testEntityConfiguration);
    const { queryInterface, recorded } = createRecordingKnex([{ string_field: 'before' }]);

    await adapter['updateInternalAsync'](
      queryInterface,
      'public.members as m',
      'id',
      'row-1',
      {
        counter: queryInterface.raw('?? + ?', ['m.counter', 1]),
        string_field: 'after',
      },
      ['string_field'],
    );
    await adapter['updateInternalAsync'](
      queryInterface,
      'members',
      'id',
      'row-1',
      {
        counter: queryInterface.raw('?? + ?', ['members.counter', 2]),
        string_field: 'after',
      },
      ['string_field'],
    );
    await adapter['deleteInternalAsync'](queryInterface, 'public.members AS old', 'id', 'row-1', [
      'string_field',
    ]);
    await adapter['updateInternalAsync'](
      queryInterface,
      'public.__entity_old__',
      'id',
      'row-1',
      { string_field: 'after' },
      ['string_field'],
    );
    expect(recorded).toEqual([
      {
        sql: 'update "public"."members" as "m" set "counter" = "m"."counter" + $1, "string_field" = $2 where "id" = $3 returning with (old as "__entity_old__") "__entity_old__"."string_field"',
        bindings: [1, 'after', 'row-1'],
      },
      {
        sql: 'update "members" set "counter" = "members"."counter" + $1, "string_field" = $2 where "id" = $3 returning with (old as "__entity_old__") "__entity_old__"."string_field"',
        bindings: [2, 'after', 'row-1'],
      },
      {
        sql: 'delete from "public"."members" as "old" where "id" = $1 returning with (old as "__entity_old__") "__entity_old__"."string_field"',
        bindings: ['row-1'],
      },
      {
        sql: 'update "public"."__entity_old__" set "string_field" = $1 where "id" = $2 returning with (old as "__entity_old_2__") "__entity_old_2__"."string_field"',
        bindings: ['after', 'row-1'],
      },
    ]);
  });

  it('applies a configured wrapIdentifier and avoids colliding with wrapped target names', async () => {
    const adapter = new PostgresEntityDatabaseAdapter(testEntityConfiguration);
    const { queryInterface, recorded } = createRecordingKnex([{}], {
      wrapIdentifier: (value, wrapIdentifierImpl) =>
        wrapIdentifierImpl(value === 'members' ? '__entity_old__' : value.toUpperCase()),
    });

    await adapter['updateInternalAsync'](
      queryInterface,
      'test_table',
      'id',
      'row-1',
      { string_field: 'after' },
      ['contact.email', 'codes[1]', '*', 'q\\?x'],
    );
    await adapter['deleteInternalAsync'](queryInterface, 'members', 'id', 'row-1', [
      'string_field',
    ]);
    expect(recorded).toEqual([
      {
        sql: 'update "TEST_TABLE" set "STRING_FIELD" = $1 where "ID" = $2 returning with (old as "__entity_old__") "__entity_old__"."CONTACT.EMAIL", "__entity_old__"."CODES[1]", "__entity_old__"."*", "__entity_old__".U&"Q\\005C\\003FX"',
        bindings: ['after', 'row-1'],
      },
      {
        sql: 'delete from "__entity_old__" where "ID" = $1 returning with (old as "__entity_old_2__") "__entity_old_2__"."STRING_FIELD"',
        bindings: ['row-1'],
      },
    ]);
  });

  it('handles backslash-question columns from delegating wrapIdentifier and rejects self-quoting ones', async () => {
    const adapter = new PostgresEntityDatabaseAdapter(testEntityConfiguration);
    const delegating = createRecordingKnex([{}], {
      wrapIdentifier: (value, origImpl) => origImpl(value === 'email' ? 'email\\?' : value),
    });
    await adapter['updateInternalAsync'](
      delegating.queryInterface,
      'test_table',
      'id',
      'row-1',
      { string_field: 'after' },
      ['email'],
    );
    expect(delegating.recorded).toEqual([
      {
        sql: 'update "test_table" set "string_field" = $1 where "id" = $2 returning with (old as "__entity_old__") "__entity_old__".U&"email\\005C\\003F"',
        bindings: ['after', 'row-1'],
      },
    ]);

    const selfQuoting = createRecordingKnex([{}], {
      wrapIdentifier: (value) => `"${value.replaceAll('"', '""')}"`,
    });
    await expect(
      adapter['updateInternalAsync'](
        selfQuoting.queryInterface,
        'test_table',
        'id',
        'row-1',
        { string_field: 'after' },
        ['q\\?x'],
      ),
    ).rejects.toThrow('without delegating quoting to the supplied origImpl function');
  });

  it('supports typed legacy subclasses forwarding four-argument deleteInternalAsync', async () => {
    class LegacyPostgresSubclass extends PostgresEntityDatabaseAdapter<any, 'customIdField'> {
      protected override async updateInternalAsync(
        queryInterface: Knex,
        tableName: string,
        tableIdField: string,
        id: any,
        object: object,
      ): Promise<{ updatedRowCount: number; objectBefore?: object | undefined }> {
        return await super.updateInternalAsync(queryInterface, tableName, tableIdField, id, object);
      }

      protected override async deleteInternalAsync(
        queryInterface: Knex,
        tableName: string,
        tableIdField: string,
        id: any,
      ): Promise<number> {
        return await super.deleteInternalAsync(queryInterface, tableName, tableIdField, id);
      }
    }

    const adapter = new LegacyPostgresSubclass(testEntityConfiguration);
    const { queryInterface, recorded } = createRecordingKnex(1);
    await expect(
      adapter['updateInternalAsync'](queryInterface, 'test_table', 'id', 'row-1', {
        string_field: 'after',
      }),
    ).resolves.toEqual({ updatedRowCount: 1 });
    await expect(
      adapter['deleteInternalAsync'](queryInterface, 'test_table', 'id', 'row-1'),
    ).resolves.toBe(1);
    expect(recorded).toEqual([
      {
        sql: 'update "test_table" set "string_field" = $1 where "id" = $2',
        bindings: ['after', 'row-1'],
      },
      { sql: 'delete from "test_table" where "id" = $1', bindings: ['row-1'] },
    ]);
  });
});
