import type { EntityCompanionDefinition } from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  BufferField,
  canViewerDeleteAsync,
  Entity,
  EntityConfiguration,
  EntityEdgeDeletionBehavior,
  EntityNotAuthorizedError,
  EntityPrivacyPolicy,
  PrivacyPolicyRule,
  RuleEvaluationResult,
  SingleFieldHolder,
  SingleFieldValueHolder,
  ViewerContext,
} from '@expo/entity';
import type { GenericRedisCacheContext } from '@expo/entity-cache-adapter-redis';
import {
  GenericRedisCacher,
  RedisCacheInvalidationStrategy,
} from '@expo/entity-cache-adapter-redis';
import nullthrows from '@expo/nullthrows';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { Redis } from 'ioredis';
import type { Knex } from 'knex';
import knex from 'knex';
import { URL } from 'url';

import { createFullIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createFullIntegrationTestEntityCompanionProvider.ts';
import ChildEntity from './entities/ChildEntity.ts';
import ParentEntity from './entities/ParentEntity.ts';

async function createOrTruncatePostgresTablesAsync(knex: Knex): Promise<void> {
  await knex.schema.createTable('parents', (table) => {
    table.uuid('id').defaultTo(knex.raw('gen_random_uuid()')).primary();
  });
  await knex.into('parents').truncate();

  await knex.schema.createTable('children', (table) => {
    table.uuid('id').defaultTo(knex.raw('gen_random_uuid()')).primary();
    table.uuid('parent_id').references('id').inTable('parents').onDelete('cascade').unique();
  });
  await knex.into('children').truncate();

  await knex.schema.createTable('binary_parents', (table) => {
    table.binary('id').primary();
  });
  await knex.schema.createTable('binary_children', (table) => {
    table.binary('id').primary();
    table.binary('parent_id').references('id').inTable('binary_parents');
  });
}

async function dropPostgresTableAsync(knex: Knex): Promise<void> {
  await knex.raw('DROP TABLE IF EXISTS children, parents, binary_children, binary_parents');
}

describe('cascading deletions', () => {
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
    await dropPostgresTableAsync(knexInstance);
    await createOrTruncatePostgresTablesAsync(knexInstance);
    await redisClient.flushdb();
  });

  afterAll(async () => {
    await dropPostgresTableAsync(knexInstance);
    await knexInstance.destroy();
    redisClient.disconnect();
  });

  describe('EntityEdgeDeletionBehavior.INVALIDATE_CACHE', () => {
    it('invalidates the cache', async () => {
      const viewerContext = new ViewerContext(
        createFullIntegrationTestEntityCompanionProvider(knexInstance, genericRedisCacheContext),
      );

      const parent = await ParentEntity.creator(viewerContext).createAsync();
      const child = await ChildEntity.creator(viewerContext)
        .setField('parent_id', parent.getID())
        .createAsync();

      await expect(
        ParentEntity.loader(viewerContext).loadByIDNullableAsync(parent.getID()),
      ).resolves.not.toBeNull();
      await expect(
        ChildEntity.loader(viewerContext).loadByFieldEqualingAsync('parent_id', parent.getID()),
      ).resolves.not.toBeNull();

      await ParentEntity.deleter(parent).deleteAsync();

      await expect(
        ParentEntity.loader(viewerContext).loadByIDNullableAsync(parent.getID()),
      ).resolves.toBeNull();

      await expect(
        ChildEntity.loader(viewerContext).loadByIDNullableAsync(child.getID()),
      ).resolves.toBeNull();
    });
  });

  describe('non-UTF-8 bytea primary keys', () => {
    it('authorizes and cascades deletion to distinct non-UTF-8 binary child rows without collision', async () => {
      type BinaryParentFields = { id: Buffer };
      type BinaryChildFields = { id: Buffer; parent_id: Buffer | null };

      const parentID = Buffer.from([0x7f]);
      const childID1 = Buffer.from([0x80]);
      const childID2 = Buffer.from([0x81]);
      let denyChildID: Buffer | null = childID2;

      class AllowAllBinaryPolicy<
        TFields extends Record<string, any>,
        TEntity extends Entity<TFields, 'id', ViewerContext>,
      > extends EntityPrivacyPolicy<TFields, 'id', ViewerContext, TEntity> {
        private readonly allow = [
          new AlwaysAllowPrivacyPolicyRule<TFields, 'id', ViewerContext, TEntity>(),
        ];
        protected override readonly createRules = this.allow;
        protected override readonly readRules = this.allow;
        protected override readonly updateRules = this.allow;
        protected override readonly deleteRules = this.allow;
      }

      class DenyOneBinaryChildRule extends PrivacyPolicyRule<
        BinaryChildFields,
        'id',
        ViewerContext,
        BinaryChildEntity
      > {
        async evaluateAsync(
          _vc: ViewerContext,
          _qc: any,
          _ctx: any,
          entity: BinaryChildEntity,
        ): Promise<RuleEvaluationResult> {
          return denyChildID && entity.getID().equals(denyChildID)
            ? RuleEvaluationResult.DENY
            : RuleEvaluationResult.ALLOW;
        }
      }

      class BinaryChildPolicy extends AllowAllBinaryPolicy<BinaryChildFields, BinaryChildEntity> {
        protected override readonly deleteRules = [new DenyOneBinaryChildRule()];
      }

      class BinaryParentEntity extends Entity<BinaryParentFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          BinaryParentFields,
          'id',
          ViewerContext,
          BinaryParentEntity,
          AllowAllBinaryPolicy<BinaryParentFields, BinaryParentEntity>
        > {
          return {
            entityClass: BinaryParentEntity,
            entityConfiguration: binaryParentConfig,
            privacyPolicyClass: AllowAllBinaryPolicy,
          };
        }
      }

      class BinaryChildEntity extends Entity<BinaryChildFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          BinaryChildFields,
          'id',
          ViewerContext,
          BinaryChildEntity,
          BinaryChildPolicy
        > {
          return {
            entityClass: BinaryChildEntity,
            entityConfiguration: binaryChildConfig,
            privacyPolicyClass: BinaryChildPolicy,
          };
        }
      }

      const binaryParentConfig = new EntityConfiguration<BinaryParentFields, 'id'>({
        idField: 'id',
        tableName: 'binary_parents',
        inboundEdges: [BinaryChildEntity],
        schema: {
          id: new BufferField({ columnName: 'id', cache: true }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const binaryChildConfig = new EntityConfiguration<BinaryChildFields, 'id'>({
        idField: 'id',
        tableName: 'binary_children',
        schema: {
          id: new BufferField({ columnName: 'id', cache: true }),
          parent_id: new BufferField({
            columnName: 'parent_id',
            association: {
              associatedEntityClass: BinaryParentEntity,
              edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
            },
          }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const companionProvider = createFullIntegrationTestEntityCompanionProvider(
        knexInstance,
        genericRedisCacheContext,
      );
      const viewerContext = new ViewerContext(companionProvider);

      const parent = await BinaryParentEntity.creator(viewerContext)
        .setField('id', parentID)
        .createAsync();
      await BinaryChildEntity.creator(viewerContext)
        .setField('id', childID1)
        .setField('parent_id', parentID)
        .createAsync();
      await BinaryChildEntity.creator(viewerContext)
        .setField('id', childID2)
        .setField('parent_id', parentID)
        .createAsync();

      // Prime Redis caches for both children and verify distinct positive Redis entries directly
      await expect(
        BinaryChildEntity.loader(viewerContext).loadByIDAsync(childID1),
      ).resolves.not.toBeNull();
      await expect(
        BinaryChildEntity.loader(viewerContext).loadByIDAsync(childID2),
      ).resolves.not.toBeNull();

      const childCacher = new GenericRedisCacher(genericRedisCacheContext, binaryChildConfig);
      const child1RedisKey = childCacher.makeCacheKeyForStorage(
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder(childID1),
      );
      const child2RedisKey = childCacher.makeCacheKeyForStorage(
        new SingleFieldHolder('id'),
        new SingleFieldValueHolder(childID2),
      );
      expect(child1RedisKey).not.toBe(child2RedisKey);
      expect(await redisClient.get(child1RedisKey)).toBeTruthy();
      expect(await redisClient.get(child2RedisKey)).toBeTruthy();

      await expect(canViewerDeleteAsync(BinaryParentEntity, parent)).resolves.toBe(false);
      await expect(BinaryParentEntity.deleter(parent).deleteAsync()).rejects.toThrow(
        EntityNotAuthorizedError,
      );

      denyChildID = null;
      await expect(canViewerDeleteAsync(BinaryParentEntity, parent)).resolves.toBe(true);
      await BinaryParentEntity.deleter(parent).deleteAsync();

      // Both Redis entries must be invalidated immediately on commit before any subsequent read
      expect(await redisClient.get(child1RedisKey)).toBeNull();
      expect(await redisClient.get(child2RedisKey)).toBeNull();

      // Fresh companion provider and viewer confirm both rows are deleted in PostgreSQL
      const freshVC = new ViewerContext(
        createFullIntegrationTestEntityCompanionProvider(knexInstance, genericRedisCacheContext),
      );
      await expect(
        BinaryParentEntity.loader(freshVC).loadByIDNullableAsync(parentID),
      ).resolves.toBeNull();
      await expect(
        BinaryChildEntity.loader(freshVC).loadByIDNullableAsync(childID1),
      ).resolves.toBeNull();
      await expect(
        BinaryChildEntity.loader(freshVC).loadByIDNullableAsync(childID2),
      ).resolves.toBeNull();
    });
  });
});
