import type { EntityCompanionDefinition } from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  DateField,
  EntityConfiguration,
  EntityPrivacyPolicy,
  IntField,
  PolymorphicEntityLoader,
  StringField,
  UUIDField,
  ViewerContext,
} from '@expo/entity';
import nullthrows from '@expo/nullthrows';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { Knex } from 'knex';
import knex from 'knex';
import { v4 as uuidv4 } from 'uuid';

import type { StandardPaginationSpecification } from '../AuthorizationResultBasedKnexEntityLoader.ts';
import { OrderByOrdering } from '../BasePostgresEntityDatabaseAdapter.ts';
import { PaginationStrategy } from '../PaginationStrategy.ts';
import { PostgresEntity } from '../PostgresEntity.ts';
import { entityField, sql, SQLFragment } from '../SQLOperator.ts';
import { PostgresTestEntity } from '../__testfixtures__/PostgresTestEntity.ts';
import { createKnexIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createKnexIntegrationTestEntityCompanionProvider.ts';
import {
  polymorphicKnexLoader,
  polymorphicKnexLoaderWithAuthorizationResults,
} from '../polymorphicKnexLoader.ts';

type TextActorFields = {
  id: string;
  kind: 'user' | 'sso' | 'robot';
  groupId: string;
  numericKind: number;
  createdAt: Date;
};

const textActorConfig = new EntityConfiguration<TextActorFields, 'id'>({
  idField: 'id',
  tableName: 'poly_actors',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    kind: new StringField({ columnName: 'kind' }),
    groupId: new StringField({ columnName: 'group_id' }),
    numericKind: new IntField({ columnName: 'numeric_kind' }),
    createdAt: new DateField({ columnName: 'created_at' }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

class TextActorPolicy<
  TEntity extends PostgresEntity<TextActorFields, 'id', ViewerContext>,
> extends EntityPrivacyPolicy<TextActorFields, 'id', ViewerContext, TEntity> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<TextActorFields, 'id', ViewerContext, TEntity>(),
  ];
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<TextActorFields, 'id', ViewerContext, TEntity>(),
  ];
}

class TextUserEntity extends PostgresEntity<TextActorFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    TextActorFields,
    'id',
    ViewerContext,
    TextUserEntity,
    TextActorPolicy<TextUserEntity>
  > {
    return {
      entityClass: TextUserEntity,
      entityConfiguration: textActorConfig,
      privacyPolicyClass: TextActorPolicy,
    };
  }
}

class TextSsoEntity extends PostgresEntity<TextActorFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    TextActorFields,
    'id',
    ViewerContext,
    TextSsoEntity,
    TextActorPolicy<TextSsoEntity>
  > {
    return {
      entityClass: TextSsoEntity,
      entityConfiguration: textActorConfig,
      privacyPolicyClass: TextActorPolicy,
    };
  }
}

const HumanTextActors = PolymorphicEntityLoader.byField('kind', {
  user: TextUserEntity,
  sso: TextSsoEntity,
});

const HumanNumericActors = PolymorphicEntityLoader.byField(
  'numericKind',
  new Map<number, typeof TextUserEntity | typeof TextSsoEntity>([
    [1, TextUserEntity],
    [2, TextSsoEntity],
  ]),
);

describe('polymorphic knex entity loader integration', () => {
  let knexInstance: Knex;

  beforeAll(async () => {
    knexInstance = knex({
      client: 'pg',
      connection: {
        user: nullthrows(process.env['PGUSER']),
        password: nullthrows(process.env['PGPASSWORD']),
        host: 'localhost',
        port: parseInt(nullthrows(process.env['PGPORT']), 10),
        database: nullthrows(process.env['PGDATABASE']),
      },
    });
    await knexInstance.raw(`
      CREATE TABLE IF NOT EXISTS poly_actors (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        kind text NOT NULL,
        group_id text NOT NULL,
        numeric_kind integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  });

  beforeEach(async () => {
    await PostgresTestEntity.createOrTruncatePostgresTableAsync(knexInstance);
    await knexInstance.into('poly_actors').truncate();
  });

  afterAll(async () => {
    await PostgresTestEntity.dropPostgresTableAsync(knexInstance);
    await knexInstance.schema.dropTableIfExists('poly_actors');
    await knexInstance.destroy();
  });

  const probeRowLockFromOtherConnectionAsync = async (
    id: string,
    lockMode: 'FOR UPDATE' | 'FOR SHARE' = 'FOR UPDATE',
  ): Promise<'locked' | 'unlocked'> => {
    try {
      const result = await knexInstance.raw(
        `SELECT id FROM poly_actors WHERE id = ? ${lockMode} NOWAIT`,
        [id],
      );
      if (result.rows.length !== 1 || result.rows[0]?.id !== id) {
        throw new Error(`Expected row ${id} in poly_actors while probing ${lockMode} NOWAIT`);
      }
      return 'unlocked';
    } catch (e) {
      if ((e as { code?: string }).code === '55P03') {
        return 'locked';
      }
      throw e;
    }
  };

  it('locks only mapped subtypes in ID loads while loadByFieldEqualingFromDatabaseAsync locks matched raw rows', async () => {
    const vc = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));
    const user = await TextUserEntity.creator(vc)
      .setField('kind', 'user')
      .setField('groupId', 'g1')
      .setField('numericKind', 1)
      .setField('createdAt', new Date('2026-01-01T00:00:00.000Z'))
      .createAsync();
    const sso = await TextUserEntity.creator(vc)
      .setField('kind', 'sso')
      .setField('groupId', 'g2')
      .setField('numericKind', 2)
      .setField('createdAt', new Date('2026-01-02T00:00:00.000Z'))
      .createAsync();
    const robot = await TextUserEntity.creator(vc)
      .setField('kind', 'robot')
      .setField('groupId', 'g-robot')
      .setField('numericKind', 3)
      .setField('createdAt', new Date('2026-01-03T00:00:00.000Z'))
      .createAsync();

    // Probe fails on nonexistent IDs rather than mistaking 0 rows for an unlocked row
    await expect(probeRowLockFromOtherConnectionAsync(uuidv4())).rejects.toThrow('Expected row');

    await vc.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
      const loader = polymorphicKnexLoader(HumanTextActors, vc, queryContext);

      // FOR SHARE on a mapped row allows another FOR SHARE while blocking FOR UPDATE; unmapped robot stays unlocked
      expect(
        await loader.loadByIDNullableFromDatabaseAsync(user.getID(), { forShare: true }),
      ).toBeInstanceOf(TextUserEntity);
      expect(
        await loader.loadByIDNullableFromDatabaseAsync(robot.getID(), { forShare: true }),
      ).toBeNull();
      expect(await probeRowLockFromOtherConnectionAsync(user.getID(), 'FOR SHARE')).toBe(
        'unlocked',
      );
      expect(await probeRowLockFromOtherConnectionAsync(user.getID(), 'FOR UPDATE')).toBe('locked');
      expect(await probeRowLockFromOtherConnectionAsync(robot.getID(), 'FOR UPDATE')).toBe(
        'unlocked',
      );

      // FOR UPDATE batch ID load locks user and sso exclusively while leaving unmapped robot unlocked
      const batch = await loader.loadManyByIDsNullableFromDatabaseAsync(
        [user.getID(), sso.getID(), robot.getID()],
        { forUpdate: true },
      );
      expect(batch.get(user.getID())).toBeInstanceOf(TextUserEntity);
      expect(batch.get(sso.getID())).toBeInstanceOf(TextSsoEntity);
      expect(batch.get(robot.getID())).toBeNull();
      expect(await probeRowLockFromOtherConnectionAsync(user.getID(), 'FOR SHARE')).toBe('locked');
      expect(await probeRowLockFromOtherConnectionAsync(sso.getID(), 'FOR UPDATE')).toBe('locked');
      expect(await probeRowLockFromOtherConnectionAsync(robot.getID(), 'FOR UPDATE')).toBe(
        'unlocked',
      );

      // loadByFieldEqualingFromDatabaseAsync omits pushdown for table-wide uniqueness so it locks robot
      expect(
        await loader.loadByFieldEqualingFromDatabaseAsync('groupId', 'g-robot', {
          forUpdate: true,
        }),
      ).toBeNull();
      expect(await probeRowLockFromOtherConnectionAsync(robot.getID(), 'FOR UPDATE')).toBe(
        'locked',
      );
    });
  });

  it('pushes string and integer discriminators into counts, LIMIT 1, SQL fragments, and forward/backward pagination', async () => {
    const vc = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));
    // Create an earlier robot row so LIMIT 1 and pagination must skip it in SQL
    await TextUserEntity.creator(vc)
      .setField('kind', 'robot')
      .setField('groupId', 'g1')
      .setField('numericKind', 3)
      .setField('createdAt', new Date('2026-01-01T00:00:00.000Z'))
      .createAsync();
    const user = await TextUserEntity.creator(vc)
      .setField('kind', 'user')
      .setField('groupId', 'g1')
      .setField('numericKind', 1)
      .setField('createdAt', new Date('2026-01-02T00:00:00.000Z'))
      .createAsync();
    const sso = await TextUserEntity.creator(vc)
      .setField('kind', 'sso')
      .setField('groupId', 'g2')
      .setField('numericKind', 2)
      .setField('createdAt', new Date('2026-01-03T00:00:00.000Z'))
      .createAsync();

    for (const def of [HumanTextActors, HumanNumericActors]) {
      const loader = polymorphicKnexLoader(def, vc);

      // LIMIT 1 skips the earlier robot row in SQL and returns user
      const first = await loader.loadFirstByFieldEqualityConjunctionAsync(
        [{ fieldName: 'groupId', fieldValue: 'g1' }],
        { orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }] },
      );
      expect(first).toBeInstanceOf(TextUserEntity);
      expect(first!.getID()).toBe(user.getID());

      expect(
        await loader.countByFieldEqualityConjunctionAsync([
          { fieldName: 'groupId', fieldValues: ['g1', 'g2'] },
        ]),
      ).toBe(2);

      // Parenthesized OR fragment excludes robot
      const sqlRows = await loader
        .loadManyBySQL(
          sql`${entityField('groupId')} = ${'g1'} OR ${entityField('groupId')} = ${'g2'}`,
        )
        .orderBy('createdAt', OrderByOrdering.ASCENDING)
        .executeAsync();
      expect(sqlRows.map((row) => row.getID())).toEqual([user.getID(), sso.getID()]);
      expect(sqlRows[0]).toBeInstanceOf(TextUserEntity);
      expect(sqlRows[1]).toBeInstanceOf(TextSsoEntity);
      expect(
        await loader.countBySQLAsync(
          sql`${entityField('groupId')} = ${'g1'} OR ${entityField('groupId')} = ${'g2'}`,
        ),
      ).toBe(2);

      // Empty SQLFragment.concat() works on counts, loadManyBySQL, and loadPageAsync without invalid SQL
      expect(await loader.countBySQLAsync(SQLFragment.concat())).toBe(2);
      const emptySqlRows = await loader
        .loadManyBySQL(SQLFragment.concat())
        .orderBy('createdAt', OrderByOrdering.ASCENDING)
        .executeAsync();
      expect(emptySqlRows.map((row) => row.getID())).toEqual([user.getID(), sso.getID()]);
      const emptyWherePage = await loader.loadPageAsync({
        first: 10,
        where: SQLFragment.concat(),
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
        },
      });
      expect(emptyWherePage.edges.map((e) => e.node.getID())).toEqual([user.getID(), sso.getID()]);
    }

    // Forward and backward pagination (including prototype-getter args) skips robot accurately
    const enforcingLoader = polymorphicKnexLoader(HumanTextActors, vc);
    const resultLoader = polymorphicKnexLoaderWithAuthorizationResults(HumanTextActors, vc);
    const pagination: StandardPaginationSpecification<TextActorFields, keyof TextActorFields> = {
      strategy: PaginationStrategy.STANDARD,
      orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
    };

    const page1 = await enforcingLoader.loadPageAsync({ first: 1, pagination });
    expect(page1.edges.map((e) => e.node.getID())).toEqual([user.getID()]);
    expect(page1.pageInfo.hasNextPage).toBe(true);

    class ForwardGetterArgs {
      constructor(private readonly cursor: string) {}
      get first(): number {
        return 1;
      }
      get after(): string {
        return this.cursor;
      }
      get pagination(): StandardPaginationSpecification<TextActorFields, keyof TextActorFields> {
        return pagination;
      }
    }
    const page2 = await enforcingLoader.loadPageAsync(
      new ForwardGetterArgs(nullthrows(page1.pageInfo.endCursor)),
    );
    expect(page2.edges.map((e) => e.node.getID())).toEqual([sso.getID()]);
    expect(page2.pageInfo.hasNextPage).toBe(false);

    class BackwardGetterArgs {
      constructor(private readonly cursor: string) {}
      get last(): number {
        return 1;
      }
      get before(): string {
        return this.cursor;
      }
      get pagination(): StandardPaginationSpecification<TextActorFields, keyof TextActorFields> {
        return pagination;
      }
    }
    const prevPage = await resultLoader.loadPageAsync(
      new BackwardGetterArgs(nullthrows(page2.pageInfo.startCursor)),
    );
    expect(prevPage.edges.map((e) => e.node.getID())).toEqual([user.getID()]);
    expect(prevPage.pageInfo.hasPreviousPage).toBe(false);
  });
});
