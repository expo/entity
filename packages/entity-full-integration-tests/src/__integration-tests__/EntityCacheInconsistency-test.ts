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
import type { GenericRedisCacheContext, IRedis } from '@expo/entity-cache-adapter-redis';
import { RedisCacheInvalidationStrategy } from '@expo/entity-cache-adapter-redis';
import nullthrows from '@expo/nullthrows';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { Redis } from 'ioredis';
import type { Knex } from 'knex';
import knex from 'knex';
import { URL } from 'url';

import { createFullIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createFullIntegrationTestEntityCompanionProvider.ts';

interface TestFields {
  id: string;
  other_string: string;
  third_string: string;
}

class TestEntityPrivacyPolicy extends EntityPrivacyPolicy<
  TestFields,
  'id',
  ViewerContext,
  TestEntity
> {
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<TestFields, 'id', ViewerContext, TestEntity>(),
  ];
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<TestFields, 'id', ViewerContext, TestEntity>(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<TestFields, 'id', ViewerContext, TestEntity>(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<TestFields, 'id', ViewerContext, TestEntity>(),
  ];
}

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

const testEntityConfiguration = new EntityConfiguration<TestFields, 'id'>({
  idField: 'id',
  tableName: 'testentities',
  schema: {
    id: new UUIDField({
      columnName: 'id',
      cache: true,
    }),
    other_string: new StringField({
      columnName: 'other_string',
      cache: true,
    }),
    third_string: new StringField({
      columnName: 'third_string',
    }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

async function createOrTruncatePostgresTablesAsync(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('testentities'))) {
    await knex.schema.createTable('testentities', (table) => {
      table.uuid('id').defaultTo(knex.raw('gen_random_uuid()')).primary();
      table.string('other_string').notNullable().unique();
      table.string('third_string').notNullable();
    });
  }
  await knex.into('testentities').truncate();
}

async function dropPostgresTableAsync(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable('testentities')) {
    await knex.schema.dropTable('testentities');
  }
}

describe('Entity cache inconsistency', () => {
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
    await createOrTruncatePostgresTablesAsync(knexInstance);
    await redisClient.flushdb();
  });

  afterAll(async () => {
    await dropPostgresTableAsync(knexInstance);
    await knexInstance.destroy();
    redisClient.disconnect();
  });

  test('lots of updates in long-ish running transactions', async () => {
    const viewerContext = new ViewerContext(
      createFullIntegrationTestEntityCompanionProvider(knexInstance, genericRedisCacheContext),
    );

    const entity1 = await TestEntity.creator(viewerContext)
      .setField('other_string', 'hello')
      .setField('third_string', 'initial')
      .createAsync();

    // put entities in cache and dataloader
    await TestEntity.loader(viewerContext).loadByIDAsync(entity1.getID());
    await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('other_string', 'hello');

    let openBarrier1: () => void;
    const barrier1 = new Promise<void>((resolve) => {
      openBarrier1 = resolve;
    });

    let openBarrier2: () => void;
    const barrier2 = new Promise<void>((resolve) => {
      openBarrier2 = resolve;
    });

    await Promise.all([
      // do a load after the transaction below updates the entity but before transaction commits to ensure
      // that the cache is cleared after the transaction commits rather than in the middle where the changes
      // may not be visible by other requests (ViewerContexts) which would cache the incorrect
      // value during the read-through cache.
      (async () => {
        await barrier1;

        const viewerContextInternal = new ViewerContext(
          createFullIntegrationTestEntityCompanionProvider(knexInstance, genericRedisCacheContext),
        );
        await TestEntity.loader(viewerContextInternal).loadByIDAsync(entity1.getID());

        openBarrier2!();
      })(),
      viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          await TestEntity.updater(entity1, queryContext)
            .setField('third_string', 'updated')
            .updateAsync();

          openBarrier1();

          // wait for to ensure the transaction isn't committed until after load above occurs
          await barrier2;
        },
      ),
    ]);

    // ensure cache consistency
    const viewerContextLast = new ViewerContext(
      createFullIntegrationTestEntityCompanionProvider(knexInstance, genericRedisCacheContext),
    );

    const loadedById = await TestEntity.loader(viewerContextLast).loadByIDAsync(entity1.getID());
    const loadedByField = await TestEntity.loader(viewerContextLast).loadByFieldEqualingAsync(
      'other_string',
      'hello',
    );

    expect(loadedById.getField('third_string')).toEqual('updated');
    expect(loadedByField!.getField('third_string')).toEqual('updated');
  });
  test('load that reads before a commit and fills the cache after its invalidation', async () => {
    const contextWithMarkers = { ...genericRedisCacheContext, ttlSecondsInvalidationMarker: 10 };
    const viewerContext = new ViewerContext(
      createFullIntegrationTestEntityCompanionProvider(knexInstance, contextWithMarkers),
    );
    const entity1 = await TestEntity.creator(viewerContext)
      .setField('other_string', 'hello')
      .setField('third_string', 'initial')
      .createAsync();

    let openFillBarrier: () => void;
    const fillBarrier = new Promise<void>((resolve) => {
      openFillBarrier = resolve;
    });
    let fillReached: () => void;
    const fillReachedPromise = new Promise<void>((resolve) => {
      fillReached = resolve;
    });
    // fills the cache like redisClient, except that the first fill waits for fillBarrier
    let holdNextFill = true;
    const holdingRedisClient: IRedis = {
      mget: async (...keys) => await redisClient.mget(...keys),
      multi: () => redisClient.multi(),
      del: async (...keys) => await redisClient.del(...keys),
      eval: async (script, numberOfKeys, ...args) => {
        if (holdNextFill) {
          holdNextFill = false;
          fillReached!();
          await fillBarrier;
        }
        return await redisClient.eval(script, numberOfKeys, ...args);
      },
      time: async () => await redisClient.time(),
    };
    const readerViewerContext = new ViewerContext(
      createFullIntegrationTestEntityCompanionProvider(knexInstance, {
        ...contextWithMarkers,
        redisClient: holdingRedisClient,
      }),
    );

    // the reader reads the row before the update and fills the cache after the update is invalidated
    const readerLoad = TestEntity.loader(readerViewerContext).loadByIDAsync(entity1.getID());
    await fillReachedPromise;
    await TestEntity.updater(entity1).setField('third_string', 'updated').updateAsync();
    openFillBarrier!();
    await readerLoad;

    const viewerContextLast = new ViewerContext(
      createFullIntegrationTestEntityCompanionProvider(knexInstance, contextWithMarkers),
    );
    const loadedById = await TestEntity.loader(viewerContextLast).loadByIDAsync(entity1.getID());
    expect(loadedById.getField('third_string')).toEqual('updated');
  });
  test('load after an update caches the entity again when markers are on', async () => {
    const contextWithMarkers = { ...genericRedisCacheContext, ttlSecondsInvalidationMarker: 10 };
    const viewerContext = new ViewerContext(
      createFullIntegrationTestEntityCompanionProvider(knexInstance, contextWithMarkers),
    );
    const entity1 = await TestEntity.creator(viewerContext)
      .setField('other_string', 'hello')
      .setField('third_string', 'initial')
      .createAsync();
    await TestEntity.updater(entity1).setField('third_string', 'updated').updateAsync();

    await TestEntity.loader(
      new ViewerContext(
        createFullIntegrationTestEntityCompanionProvider(knexInstance, contextWithMarkers),
      ),
    ).loadByIDAsync(entity1.getID());

    const cachedKeys = (await redisClient.keys(`*:id:${entity1.getID()}`)).filter(
      (cacheKey) => !cacheKey.endsWith(':\\!'),
    );
    expect(cachedKeys).toHaveLength(1);
    expect(JSON.parse((await redisClient.get(cachedKeys[0]!))!)).toMatchObject({
      third_string: 'updated',
    });
  });
});
