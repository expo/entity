import type { EntityCompanionDefinition } from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  Entity,
  EntityConfiguration,
  EntityPrivacyPolicy,
  StringField,
  UUIDField,
  ViewerContext,
} from '@expo/entity';
import type { GenericRedisCacheContext } from '@expo/entity-cache-adapter-redis';
import { RedisCacheInvalidationStrategy } from '@expo/entity-cache-adapter-redis';
import nullthrows from '@expo/nullthrows';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { Redis } from 'ioredis';
import type { Knex } from 'knex';
import knex from 'knex';
import { setTimeout } from 'timers/promises';
import { URL } from 'url';

import { createFullIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createFullIntegrationTestEntityCompanionProvider.ts';

class AllowAllPrivacyPolicy extends EntityPrivacyPolicy<any, 'id', ViewerContext, any, any> {
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<any, 'id', ViewerContext, any, any>(),
  ];
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<any, 'id', ViewerContext, any, any>(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<any, 'id', ViewerContext, any, any>(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<any, 'id', ViewerContext, any, any>(),
  ];
}

interface MemberFields {
  id: string;
  email: string;
  name: string;
}

class MemberEntity extends Entity<MemberFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    MemberFields,
    'id',
    ViewerContext,
    MemberEntity,
    AllowAllPrivacyPolicy
  > {
    return {
      entityClass: MemberEntity,
      entityConfiguration: new EntityConfiguration<MemberFields, 'id'>({
        idField: 'id',
        tableName: 'members',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          email: new StringField({ columnName: 'email', cache: true }),
          name: new StringField({ columnName: 'name' }),
        },
        compositeFieldDefinitions: [{ compositeField: ['email', 'name'], cache: true }],
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
      privacyPolicyClass: AllowAllPrivacyPolicy,
    };
  }
}

async function createPostgresTablesAsync(knex: Knex): Promise<void> {
  await knex.schema.createTable('members', (table) => {
    table.uuid('id').defaultTo(knex.raw('gen_random_uuid()')).primary();
    table.text('email').notNullable();
    table.text('name').notNullable();
  });
}

async function dropPostgresTablesAsync(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('members');
}

describe('mutation of an entity whose row has since changed', () => {
  let knexInstance: Knex;
  const redisClient = new Redis(new URL(process.env['REDIS_URL']!).toString());
  let genericRedisCacheContext: GenericRedisCacheContext;

  beforeAll(() => {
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
    genericRedisCacheContext = {
      redisClient,
      cacheKeyDelimiter: ':',
      cacheKeyPrefix: 'test-',
      ttlSecondsPositive: 86400, // 1 day
      ttlSecondsNegative: 600, // 10 minutes
      invalidationConfig: {
        invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
      },
    };
  });

  beforeEach(async () => {
    await dropPostgresTablesAsync(knexInstance);
    await createPostgresTablesAsync(knexInstance);
    await redisClient.flushdb();
  });

  afterAll(async () => {
    await dropPostgresTablesAsync(knexInstance);
    await knexInstance.destroy();
    redisClient.disconnect();
  });

  // A new companion provider per viewer context, so each one acts like a separate request
  const createViewerContext = (): ViewerContext =>
    new ViewerContext(
      createFullIntegrationTestEntityCompanionProvider(knexInstance, genericRedisCacheContext),
    );

  const createMemberAsync = async (viewerContext: ViewerContext): Promise<MemberEntity> =>
    await MemberEntity.creator(viewerContext)
      .setField('email', 'A')
      .setField('name', 'name-a')
      .createAsync();

  const updateFromAnotherRequestAsync = async <K extends keyof MemberFields>(
    id: string,
    fieldName: K,
    value: MemberFields[K],
  ): Promise<void> => {
    const entity = await MemberEntity.loader(createViewerContext()).loadByIDAsync(id);
    await MemberEntity.updater(entity).setField(fieldName, value).updateAsync();
  };

  const loadFromAnotherRequestAsync = async <K extends keyof MemberFields>(
    fieldName: K,
    value: NonNullable<MemberFields[K]>,
  ): Promise<MemberEntity | null> =>
    await MemberEntity.loader(createViewerContext()).loadByFieldEqualingAsync(fieldName, value);

  // The reload fails, but the transaction still commits
  const updateWithFailedReloadAsync = async <K extends keyof MemberFields>(
    entity: MemberEntity,
    fieldName: K,
    value: MemberFields[K],
  ): Promise<void> => {
    const viewerContext = entity.getViewerContext();
    const { privacyPolicy } =
      viewerContext.entityCompanionProvider.getCompanionForEntity(MemberEntity);
    const reloadError = new Error('reload failed');
    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        jest.spyOn(privacyPolicy, 'authorizeReadAsync').mockRejectedValueOnce(reloadError);
        await expect(
          MemberEntity.updater(entity, queryContext).setField(fieldName, value).updateAsync(),
        ).rejects.toBe(reloadError);
      },
    );
  };

  test('update invalidates a cached value that it overwrites', async () => {
    const staleEntity = await createMemberAsync(createViewerContext());
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'email', 'B');
    expect(await loadFromAnotherRequestAsync('email', 'B')).not.toBeNull();

    await MemberEntity.updater(staleEntity).setField('email', 'C').updateAsync();

    expect(await loadFromAnotherRequestAsync('email', 'A')).toBeNull();
    expect(await loadFromAnotherRequestAsync('email', 'B')).toBeNull();
    expect(await loadFromAnotherRequestAsync('email', 'C')).not.toBeNull();
  });

  test('update invalidates a cached composite value that it overwrites', async () => {
    const staleEntity = await createMemberAsync(createViewerContext());
    const loadByNameAsync = async (name: string): Promise<MemberEntity | null> =>
      await MemberEntity.loader(createViewerContext()).loadByCompositeFieldEqualingAsync(
        ['email', 'name'],
        { email: 'A', name },
      );
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'name', 'name-b');
    expect(await loadByNameAsync('name-b')).not.toBeNull();

    await MemberEntity.updater(staleEntity).setField('name', 'name-c').updateAsync();

    expect(await loadByNameAsync('name-b')).toBeNull();
    expect(await loadByNameAsync('name-c')).not.toBeNull();
  });

  test('update invalidates the value that a transaction it waits for commits', async () => {
    const staleEntity = await createMemberAsync(createViewerContext());
    const viewerContext = staleEntity.getViewerContext();
    const otherTransaction = await knexInstance.transaction();
    await otherTransaction('members').update({ email: 'B' });

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const updatePromise = MemberEntity.updater(staleEntity, queryContext)
          .setField('email', 'C')
          .updateAsync();
        await setTimeout(100);
        await otherTransaction.commit();
        await updatePromise;

        // Not committed yet, so other requests still see B
        expect(await loadFromAnotherRequestAsync('email', 'B')).not.toBeNull();
      },
    );

    expect(await loadFromAnotherRequestAsync('email', 'B')).toBeNull();
    expect(await loadFromAnotherRequestAsync('email', 'C')).not.toBeNull();
  });

  test('update invalidates changed values when its reload fails but the transaction commits', async () => {
    const staleEntity = await createMemberAsync(createViewerContext());
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'email', 'B');
    expect(await loadFromAnotherRequestAsync('email', 'B')).not.toBeNull();

    // Set a field other than email
    const loadByNewEmailAndNameAsync = async (): Promise<MemberEntity | null> =>
      await MemberEntity.loader(createViewerContext()).loadByCompositeFieldEqualingAsync(
        ['email', 'name'],
        { email: 'B', name: 'name-c' },
      );
    expect(await loadByNewEmailAndNameAsync()).toBeNull();
    await updateWithFailedReloadAsync(staleEntity, 'name', 'name-c');
    const loadedEntity = await loadFromAnotherRequestAsync('email', 'B');
    expect(loadedEntity?.getField('name')).toBe('name-c');
    expect(await loadByNewEmailAndNameAsync()).not.toBeNull();

    // Set email itself
    await updateWithFailedReloadAsync(staleEntity, 'email', 'C');
    expect(await loadFromAnotherRequestAsync('email', 'B')).toBeNull();
  });

  test('delete invalidates the values in the deleted row', async () => {
    const staleEntity = await createMemberAsync(createViewerContext());
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'email', 'B');
    expect(await loadFromAnotherRequestAsync('email', 'B')).not.toBeNull();

    await MemberEntity.deleter(staleEntity).deleteAsync();

    expect(await loadFromAnotherRequestAsync('email', 'B')).toBeNull();
  });
});
