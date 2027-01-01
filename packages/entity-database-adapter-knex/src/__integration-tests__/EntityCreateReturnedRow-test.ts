import type { EntityCompanionDefinition } from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  DateField,
  Entity,
  EntityConfiguration,
  EntityNotAuthorizedError,
  EntityNotFoundError,
  EntityPrivacyPolicy,
  FloatField,
  IntField,
  PrivacyPolicyRule,
  RuleEvaluationResult,
  StringField,
  TransactionalDataLoaderMode,
  UUIDField,
  ViewerContext,
} from '@expo/entity';
import nullthrows from '@expo/nullthrows';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { Knex } from 'knex';
import knex from 'knex';
import { v4 as uuidv4 } from 'uuid';

import { MaybeJSONArrayField } from '../EntityFields.ts';
import { createKnexIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createKnexIntegrationTestEntityCompanionProvider.ts';

const TABLE_NAME = 'returned_row_test_entities';

type TestFields = {
  id: string;
  name: string;
  name_length: number | null;
  status: string | null;
};

class TestEntity extends Entity<TestFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    TestFields,
    'id',
    ViewerContext,
    TestEntity,
    TestEntityPrivacyPolicy
  > {
    return {
      entityClass: TestEntity,
      entityConfiguration: testEntityConfiguration,
      privacyPolicyClass: TestEntityPrivacyPolicy,
    };
  }
}

class DenyIfSecretRule extends PrivacyPolicyRule<TestFields, 'id', ViewerContext, TestEntity> {
  async evaluateAsync(
    _viewerContext: ViewerContext,
    _queryContext: any,
    _evaluationContext: any,
    entity: TestEntity,
  ): Promise<RuleEvaluationResult> {
    return entity.getField('status') === 'secret'
      ? RuleEvaluationResult.DENY
      : RuleEvaluationResult.SKIP;
  }
}

const alwaysAllowRule = new AlwaysAllowPrivacyPolicyRule<
  TestFields,
  'id',
  ViewerContext,
  TestEntity
>();

class TestEntityPrivacyPolicy extends EntityPrivacyPolicy<
  TestFields,
  'id',
  ViewerContext,
  TestEntity
> {
  protected override readonly createRules = [alwaysAllowRule];
  protected override readonly readRules = [new DenyIfSecretRule(), alwaysAllowRule];
  protected override readonly updateRules = [alwaysAllowRule];
  protected override readonly deleteRules = [alwaysAllowRule];
}

const testEntityConfiguration = new EntityConfiguration<TestFields, 'id'>({
  idField: 'id',
  tableName: TABLE_NAME,
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    name: new StringField({ columnName: 'name' }),
    name_length: new IntField({ columnName: 'name_length' }),
    status: new StringField({ columnName: 'status' }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

describe('the row that an INSERT returns', () => {
  let knexInstance: Knex;
  let selectCount = 0;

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
    knexInstance.on('query', ({ sql }: { sql: string }) => {
      if (sql.startsWith('select')) {
        selectCount++;
      }
    });
    // The first trigger writes name_length, and hides the row from readers when its name is "hidden".
    // The second one changes the status of a row with the name "late", which the returned row does not show.
    await knexInstance.raw(`
      DROP TABLE IF EXISTS ${TABLE_NAME};
      CREATE TABLE ${TABLE_NAME} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        name_length integer,
        status text DEFAULT 'new'
      );
      CREATE OR REPLACE FUNCTION ${TABLE_NAME}_before_insert() RETURNS trigger AS $$
        BEGIN
          NEW.name_length = length(NEW.name);
          IF NEW.name = 'hidden' THEN
            NEW.status = 'secret';
          END IF;
          RETURN NEW;
        END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER before_insert BEFORE INSERT ON ${TABLE_NAME}
        FOR EACH ROW EXECUTE FUNCTION ${TABLE_NAME}_before_insert();
      CREATE OR REPLACE FUNCTION ${TABLE_NAME}_after_insert() RETURNS trigger AS $$
        BEGIN
          UPDATE ${TABLE_NAME} SET status = 'changed' WHERE id = NEW.id;
          RETURN NULL;
        END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER after_insert AFTER INSERT ON ${TABLE_NAME}
        FOR EACH ROW WHEN (NEW.name = 'late') EXECUTE FUNCTION ${TABLE_NAME}_after_insert();
    `);
  });

  beforeEach(async () => {
    await knexInstance(TABLE_NAME).truncate();
    selectCount = 0;
  });

  afterAll(async () => {
    await knexInstance.raw(`
      DROP TABLE ${TABLE_NAME};
      DROP FUNCTION ${TABLE_NAME}_before_insert();
      DROP FUNCTION ${TABLE_NAME}_after_insert();
    `);
    await knexInstance.destroy();
  });

  const createViewerContext = (): ViewerContext =>
    new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));

  it('gives the created entity the values of defaults and triggers without another query or filling external cache', async () => {
    const viewerContext = createViewerContext();
    const created = await TestEntity.creator(viewerContext).setField('name', 'abc').createAsync();
    expect(created.getAllFields()).toEqual({
      id: created.getID(),
      name: 'abc',
      name_length: 3,
      status: 'new',
    });
    expect(selectCount).toBe(0);

    // Non-transactional load on the same ViewerContext misses the external cache because create
    // never fills it
    const loaded = await TestEntity.loader(viewerContext).loadByIDAsync(created.getID());
    expect(loaded.getAllFields()).toEqual(created.getAllFields());
    expect(selectCount).toBe(1);
  });

  it('serves loads by ID in the transaction after a prior miss without priming non-ID loads', async () => {
    // Seed a second matching row before the transaction starts so the test uses only the
    // transaction's own connection and does not rely on reading another connection's commit
    await knexInstance(TABLE_NAME).insert({ name: 'abc' });
    selectCount = 0;

    const viewerContext = createViewerContext();
    const knownId = uuidv4();
    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const loader = TestEntity.loader(viewerContext, queryContext);
        // Populate both a negative ID cache entry and a 1-row non-ID cache entry before create
        expect(await loader.loadByIDNullableAsync(knownId)).toBeNull();
        expect(await loader.loadManyByFieldEqualingAsync('name', 'abc')).toHaveLength(1);
        const selectsBeforeCreate = selectCount;

        const created = await TestEntity.creator(viewerContext, queryContext)
          .setField('id', knownId)
          .setField('name', 'abc')
          .createAsync();
        expect(selectCount).toBe(selectsBeforeCreate);

        const loaded = await loader.loadByIDAsync(created.getID());
        expect(loaded.getAllFields()).toEqual(created.getAllFields());
        expect(selectCount).toBe(selectsBeforeCreate);

        await expect(loader.loadManyByFieldEqualingAsync('name', 'abc')).resolves.toHaveLength(2);
        expect(selectCount).toBe(selectsBeforeCreate + 1);

        await TestEntity.updater(created, queryContext).setField('name', 'abcd').updateAsync();
        const loadedAfterUpdate = await loader.loadByIDAsync(created.getID());
        expect(loadedAfterUpdate.getField('name')).toBe('abcd');

        await TestEntity.deleter(loadedAfterUpdate, queryContext).deleteAsync();
        await expect(loader.loadByIDNullableAsync(created.getID())).resolves.toBeNull();
      },
    );
  });

  it.each([
    [TransactionalDataLoaderMode.ENABLED, 'new'],
    [TransactionalDataLoaderMode.ENABLED_BATCH_ONLY, 'changed'],
    [TransactionalDataLoaderMode.DISABLED, 'changed'],
  ] as const)(
    'omits AFTER trigger changes on create and reuses that snapshot on ID loads only in ENABLED (%s)',
    async (transactionalDataLoaderMode, expectedFirstLoadStatus) => {
      const viewerContext = createViewerContext();
      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const created = await TestEntity.creator(viewerContext, queryContext)
            .setField('name', 'late')
            .createAsync();
          expect(created.getField('status')).toBe('new');
          expect(selectCount).toBe(0);

          const loader = TestEntity.loader(viewerContext, queryContext);
          const loaded = await loader.loadByIDAsync(created.getID());
          expect(loaded.getField('status')).toBe(expectedFirstLoadStatus);

          if (transactionalDataLoaderMode === TransactionalDataLoaderMode.ENABLED) {
            expect(selectCount).toBe(0);
            TestEntity.invalidationUtils(viewerContext).invalidateEntityForTransaction(
              queryContext,
              created,
            );
            const reloaded = await loader.loadByIDAsync(created.getID());
            expect(reloaded.getField('status')).toBe('changed');
          } else {
            expect(selectCount).toBe(1);
          }
        },
        { transactionalDataLoaderMode },
      );
    },
  );

  it('reloads Date IDs so sub-millisecond defaults roll back while millisecond defaults commit', async () => {
    type DateIDFields = { dateId: Date; label: string };
    class DateIDBaseEntity extends Entity<DateIDFields, 'dateId', ViewerContext> {}
    const createDateEntityClass = (
      tableName: string,
    ): {
      DateEntity: typeof DateIDBaseEntity & {
        defineCompanionDefinition(): EntityCompanionDefinition<
          DateIDFields,
          'dateId',
          ViewerContext,
          DateIDBaseEntity,
          EntityPrivacyPolicy<DateIDFields, 'dateId', ViewerContext, DateIDBaseEntity>
        >;
      };
    } => {
      const config = new EntityConfiguration<DateIDFields, 'dateId'>({
        idField: 'dateId',
        tableName,
        schema: {
          dateId: new DateField({ columnName: 'date_id', cache: false }),
          label: new StringField({ columnName: 'label' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      class DatePrivacyPolicy extends EntityPrivacyPolicy<
        DateIDFields,
        'dateId',
        ViewerContext,
        DateIDBaseEntity
      > {
        protected override readonly createRules = [
          new AlwaysAllowPrivacyPolicyRule<
            DateIDFields,
            'dateId',
            ViewerContext,
            DateIDBaseEntity
          >(),
        ];
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<
            DateIDFields,
            'dateId',
            ViewerContext,
            DateIDBaseEntity
          >(),
        ];
      }
      class TableDateEntity extends DateIDBaseEntity {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          DateIDFields,
          'dateId',
          ViewerContext,
          DateIDBaseEntity,
          DatePrivacyPolicy
        > {
          return {
            entityClass: TableDateEntity,
            entityConfiguration: config,
            privacyPolicyClass: DatePrivacyPolicy,
          };
        }
      }
      return { DateEntity: TableDateEntity };
    };

    const microTable = `${TABLE_NAME}_date_micro`;
    const milliTable = `${TABLE_NAME}_date_milli`;
    await knexInstance.raw(`
      DROP TABLE IF EXISTS ${microTable};
      CREATE TABLE ${microTable} (
        date_id timestamptz(6) PRIMARY KEY DEFAULT '2025-07-01T00:00:00.123456+00',
        label text NOT NULL
      );
      DROP TABLE IF EXISTS ${milliTable};
      CREATE TABLE ${milliTable} (
        date_id timestamptz(3) PRIMARY KEY DEFAULT '2025-07-01T00:00:00.123+00',
        label text NOT NULL
      );
    `);

    try {
      const { DateEntity: MicroDateEntity } = createDateEntityClass(microTable);
      await expect(
        MicroDateEntity.creator(createViewerContext()).setField('label', 'micro').createAsync(),
      ).rejects.toThrow(EntityNotFoundError);
      await expect(knexInstance(microTable)).resolves.toHaveLength(0);

      const { DateEntity: MilliDateEntity } = createDateEntityClass(milliTable);
      const viewerContext = createViewerContext();
      const createdId = await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const created = await MilliDateEntity.creator(viewerContext, queryContext)
            .setField('label', 'milli')
            .createAsync();
          const loader = MilliDateEntity.loader(viewerContext, queryContext);
          expect((await loader.loadByIDAsync(created.getID())).getField('label')).toBe('milli');
          MilliDateEntity.invalidationUtils(viewerContext).invalidateEntityForTransaction(
            queryContext,
            created,
          );
          expect((await loader.loadByIDAsync(created.getID())).getField('label')).toBe('milli');
          return created.getID();
        },
      );
      const freshLoaded =
        await MilliDateEntity.loader(createViewerContext()).loadByIDAsync(createdId);
      expect(freshLoaded.getField('label')).toBe('milli');
    } finally {
      await knexInstance.raw(`
        DROP TABLE IF EXISTS ${microTable};
        DROP TABLE IF EXISTS ${milliTable};
      `);
    }
  });

  it('observes AFTER trigger changes when createAsync falls back to reloading', async () => {
    const viewerContext = createViewerContext();
    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (parentQueryContext) => {
        // An open child savepoint forces a parent create to reload instead of using the returned row
        await parentQueryContext.runInNestedTransactionAsync(async () => {
          const created = await TestEntity.creator(viewerContext, parentQueryContext)
            .setField('name', 'late')
            .createAsync();
          expect(created.getField('status')).toBe('changed');
          expect(selectCount).toBe(1);
        });
      },
    );
  });

  it('reloads AFTER trigger changes and invalidates modified cached keys when reloadAfterCreate is true', async () => {
    const reloadingConfig = new EntityConfiguration<TestFields, 'id'>({
      idField: 'id',
      tableName: TABLE_NAME,
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        name: new StringField({ columnName: 'name' }),
        name_length: new IntField({ columnName: 'name_length' }),
        status: new StringField({ columnName: 'status', cache: true }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
      reloadAfterCreate: true,
    });
    class ReloadingPrivacyPolicy extends EntityPrivacyPolicy<
      TestFields,
      'id',
      ViewerContext,
      ReloadingEntity
    > {
      protected override readonly createRules = [
        new AlwaysAllowPrivacyPolicyRule<TestFields, 'id', ViewerContext, ReloadingEntity>(),
      ];
      protected override readonly readRules = [
        new AlwaysAllowPrivacyPolicyRule<TestFields, 'id', ViewerContext, ReloadingEntity>(),
      ];
    }
    class ReloadingEntity extends Entity<TestFields, 'id', ViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        TestFields,
        'id',
        ViewerContext,
        ReloadingEntity,
        ReloadingPrivacyPolicy
      > {
        return {
          entityClass: ReloadingEntity,
          entityConfiguration: reloadingConfig,
          privacyPolicyClass: ReloadingPrivacyPolicy,
        };
      }
    }

    const viewerContext = createViewerContext();
    // Populate negative cache entry in external cache before create
    expect(
      await ReloadingEntity.loader(viewerContext).loadByFieldEqualingAsync('status', 'changed'),
    ).toBeNull();
    selectCount = 0;

    const createdId = await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const loader = ReloadingEntity.loader(viewerContext, queryContext);
        // Populate negative entry in transactional DataLoader before create
        expect(await loader.loadByFieldEqualingAsync('status', 'changed')).toBeNull();
        expect(selectCount).toBe(1);

        const created = await ReloadingEntity.creator(viewerContext, queryContext)
          .setField('name', 'late')
          .createAsync();
        expect(created.getField('status')).toBe('changed');
        expect(selectCount).toBe(2);

        // Subsequent ID load in the same ENABLED transaction reuses the reloaded row
        const byID = await loader.loadByIDAsync(created.getID());
        expect(byID.getField('status')).toBe('changed');
        expect(selectCount).toBe(2);

        // Trigger-modified status key was evicted from transactional DataLoaders
        const byStatus = await loader.loadByFieldEqualingAsync('status', 'changed');
        expect(byStatus?.getID()).toBe(created.getID());
        expect(selectCount).toBe(3);

        return created.getID();
      },
    );

    // Trigger-modified status key was invalidated in external cache post-commit
    const afterCommit = await ReloadingEntity.loader(viewerContext).loadByFieldEqualingAsync(
      'status',
      'changed',
    );
    expect(afterCommit?.getID()).toBe(createdId);
  });

  it('reloads unsafe parsed bigint IDs so lossy defaults roll back while string BigInt IDs prime', async () => {
    const unsafeTable = `${TABLE_NAME}_bigint_unsafe`;
    const stringTable = `${TABLE_NAME}_bigint_string`;
    await knexInstance.raw(`
      DROP TABLE IF EXISTS ${unsafeTable};
      CREATE TABLE ${unsafeTable} (
        id bigint PRIMARY KEY DEFAULT 9007199254740993,
        label text NOT NULL
      );
      DROP TABLE IF EXISTS ${stringTable};
      CREATE TABLE ${stringTable} (
        id bigint PRIMARY KEY DEFAULT 9007199254740993,
        label text NOT NULL
      );
    `);

    const pgTypes = knexInstance.client.driver.types;
    const parsedInt8Knex = knex({
      client: 'pg',
      connection: {
        user: nullthrows(process.env['PGUSER']),
        password: nullthrows(process.env['PGPASSWORD']),
        host: 'localhost',
        port: parseInt(nullthrows(process.env['PGPORT']), 10),
        database: nullthrows(process.env['PGDATABASE']),
        // Mirror optional pg.defaults.parseInt8 = true without mutating global pg parsers
        types: {
          getTypeParser: (oid: number, format?: string): ((val: string) => any) => {
            if (oid === 20) {
              return (val: string): number => parseInt(val, 10);
            }
            return pgTypes.getTypeParser(oid, format);
          },
        } as any,
      },
    });

    try {
      type UnsafeIntIDFields = { id: number; label: string };
      const unsafeConfig = new EntityConfiguration<UnsafeIntIDFields, 'id'>({
        idField: 'id',
        tableName: unsafeTable,
        schema: {
          id: new IntField({ columnName: 'id', cache: false }),
          label: new StringField({ columnName: 'label' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      class UnsafeIntPolicy extends EntityPrivacyPolicy<
        UnsafeIntIDFields,
        'id',
        ViewerContext,
        UnsafeIntEntity
      > {
        protected override readonly createRules = [
          new AlwaysAllowPrivacyPolicyRule<
            UnsafeIntIDFields,
            'id',
            ViewerContext,
            UnsafeIntEntity
          >(),
        ];
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<
            UnsafeIntIDFields,
            'id',
            ViewerContext,
            UnsafeIntEntity
          >(),
        ];
      }
      class UnsafeIntEntity extends Entity<UnsafeIntIDFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          UnsafeIntIDFields,
          'id',
          ViewerContext,
          UnsafeIntEntity,
          UnsafeIntPolicy
        > {
          return {
            entityClass: UnsafeIntEntity,
            entityConfiguration: unsafeConfig,
            privacyPolicyClass: UnsafeIntPolicy,
          };
        }
      }

      const unsafeViewerContext = new ViewerContext(
        createKnexIntegrationTestEntityCompanionProvider(parsedInt8Knex),
      );
      await expect(
        UnsafeIntEntity.creator(unsafeViewerContext).setField('label', 'lossy').createAsync(),
      ).rejects.toThrow(EntityNotFoundError);
      await expect(knexInstance(unsafeTable)).resolves.toHaveLength(0);

      // Control: default pg string bigint mapping takes the fast path and reloads cleanly
      type StringBigIntFields = { id: string; label: string };
      const stringConfig = new EntityConfiguration<StringBigIntFields, 'id'>({
        idField: 'id',
        tableName: stringTable,
        schema: {
          id: new StringField({ columnName: 'id', cache: false }),
          label: new StringField({ columnName: 'label' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      class StringBigIntPolicy extends EntityPrivacyPolicy<
        StringBigIntFields,
        'id',
        ViewerContext,
        StringBigIntEntity
      > {
        protected override readonly createRules = [
          new AlwaysAllowPrivacyPolicyRule<
            StringBigIntFields,
            'id',
            ViewerContext,
            StringBigIntEntity
          >(),
        ];
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<
            StringBigIntFields,
            'id',
            ViewerContext,
            StringBigIntEntity
          >(),
        ];
      }
      class StringBigIntEntity extends Entity<StringBigIntFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          StringBigIntFields,
          'id',
          ViewerContext,
          StringBigIntEntity,
          StringBigIntPolicy
        > {
          return {
            entityClass: StringBigIntEntity,
            entityConfiguration: stringConfig,
            privacyPolicyClass: StringBigIntPolicy,
          };
        }
      }

      selectCount = 0;
      const created = await StringBigIntEntity.creator(createViewerContext())
        .setField('label', 'exact')
        .createAsync();
      expect(created.getID()).toBe('9007199254740993');
      expect(selectCount).toBe(0);
      const loaded =
        await StringBigIntEntity.loader(createViewerContext()).loadByIDAsync('9007199254740993');
      expect(loaded.getField('label')).toBe('exact');
    } finally {
      await parsedInt8Knex.destroy();
      await knexInstance.raw(`
        DROP TABLE IF EXISTS ${unsafeTable};
        DROP TABLE IF EXISTS ${stringTable};
      `);
    }
  });

  it('reloads MaybeJSONArrayField jsonb IDs so lossy numeric defaults roll back while exact values commit', async () => {
    const lossyTable = `${TABLE_NAME}_jsonb_lossy`;
    const exactTable = `${TABLE_NAME}_jsonb_exact`;
    await knexInstance.raw(`
      DROP TABLE IF EXISTS ${lossyTable};
      CREATE TABLE ${lossyTable} (
        id jsonb PRIMARY KEY DEFAULT '1.0000000000000001'::jsonb,
        label text NOT NULL
      );
      DROP TABLE IF EXISTS ${exactTable};
      CREATE TABLE ${exactTable} (
        id jsonb PRIMARY KEY DEFAULT '1'::jsonb,
        label text NOT NULL
      );
    `);

    type JsonIDFields = { id: any; label: string };
    const createJsonIDEntity = (tableName: string, idFieldDef: any): any => {
      const config = new EntityConfiguration<JsonIDFields, 'id'>({
        idField: 'id',
        tableName,
        schema: {
          id: idFieldDef,
          label: new StringField({ columnName: 'label' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      class JsonIDPolicy extends EntityPrivacyPolicy<JsonIDFields, 'id', ViewerContext, any> {
        protected override readonly createRules = [
          new AlwaysAllowPrivacyPolicyRule<JsonIDFields, 'id', ViewerContext, any>(),
        ];
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<JsonIDFields, 'id', ViewerContext, any>(),
        ];
      }
      return class JsonIDEntity extends Entity<JsonIDFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          JsonIDFields,
          'id',
          ViewerContext,
          any,
          JsonIDPolicy
        > {
          return {
            entityClass: JsonIDEntity,
            entityConfiguration: config,
            privacyPolicyClass: JsonIDPolicy,
          };
        }
      };
    };

    try {
      const LossyJsonEntity = createJsonIDEntity(
        lossyTable,
        new MaybeJSONArrayField({ columnName: 'id', cache: false }),
      );
      await expect(
        LossyJsonEntity.creator(createViewerContext()).setField('label', 'lossy').createAsync(),
      ).rejects.toThrow(EntityNotFoundError);
      await expect(knexInstance(lossyTable)).resolves.toHaveLength(0);

      // Shared table: second class using FloatField still reloads when the table coordinator's
      // MaybeJSONArrayField forbids ID reuse
      const LossyFloatSiblingEntity = createJsonIDEntity(
        lossyTable,
        new FloatField({ columnName: 'id', cache: false }),
      );
      const sharedLossyVC = createViewerContext();
      // Register coordinator (MaybeJSONArrayField) first on the same companion provider
      sharedLossyVC.getViewerScopedEntityCompanionForClass(LossyJsonEntity);
      await expect(
        LossyFloatSiblingEntity.creator(sharedLossyVC).setField('label', 'sibling').createAsync(),
      ).rejects.toThrow(EntityNotFoundError);
      await expect(knexInstance(lossyTable)).resolves.toHaveLength(0);

      const ExactJsonEntity = createJsonIDEntity(
        exactTable,
        new MaybeJSONArrayField({ columnName: 'id', cache: false }),
      );
      const ExactFloatSiblingEntity = createJsonIDEntity(
        exactTable,
        new FloatField({ columnName: 'id', cache: false }),
      );
      const sharedExactVC = createViewerContext();
      sharedExactVC.getViewerScopedEntityCompanionForClass(ExactJsonEntity);
      const created = await ExactFloatSiblingEntity.creator(sharedExactVC)
        .setField('label', 'exact')
        .createAsync();
      expect(created.getID()).toBe(1);
      const loaded = await ExactJsonEntity.loader(createViewerContext()).loadByIDAsync(1);
      expect(loaded.getField('label')).toBe('exact');
    } finally {
      await knexInstance.raw(`
        DROP TABLE IF EXISTS ${lossyTable};
        DROP TABLE IF EXISTS ${exactTable};
      `);
    }
  });

  it('is authorized against the read rules, which roll the insert back when they deny', async () => {
    await expect(
      TestEntity.creator(createViewerContext()).setField('name', 'hidden').createAsync(),
    ).rejects.toThrow(EntityNotAuthorizedError);
    await expect(knexInstance(TABLE_NAME)).resolves.toHaveLength(0);
  });
});
