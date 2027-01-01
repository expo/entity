import type { EntityCompanionDefinition, EntityTransactionalQueryContext } from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  Entity,
  EntityConfiguration,
  EntityEdgeDeletionBehavior,
  EntityMutationTrigger,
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
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { URL } from 'node:url';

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

const RUN_ID = randomUUID().replaceAll('-', '').slice(0, 12);
const MEMBERS_TABLE = `entity_concurrent_mutation_members_${RUN_ID}`;
const REDIS_RUN_PREFIX = `entity-concurrent-mutation-${RUN_ID}-`;

interface MemberFields {
  id: string;
  email: string;
  emailInitial: string;
  name: string;
  nickname: string | null;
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
        tableName: MEMBERS_TABLE,
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          email: new StringField({ columnName: 'email', cache: true }),
          emailInitial: new StringField({ columnName: 'email_initial' }),
          name: new StringField({ columnName: 'name' }),
          nickname: new StringField({ columnName: 'nickname' }),
        },
        compositeFieldDefinitions: [
          { compositeField: ['email', 'name'], cache: true },
          { compositeField: ['email', 'emailInitial'], cache: true },
          { compositeField: ['email', 'nickname'], cache: true },
        ],
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
      privacyPolicyClass: AllowAllPrivacyPolicy,
    };
  }
}

async function createPostgresTablesAsync(knexInstance: Knex): Promise<void> {
  await knexInstance.raw(
    `
    create table ?? (
      id uuid default gen_random_uuid() primary key,
      email text not null unique,
      email_initial text generated always as (left(email, 1)) stored,
      name text not null,
      nickname text,
      unique (email, name),
      unique (email, email_initial),
      unique (email, nickname)
    )
  `,
    [MEMBERS_TABLE],
  );
}

async function dropPostgresTablesAsync(knexInstance: Knex): Promise<void> {
  await knexInstance.raw('drop table if exists ??', [MEMBERS_TABLE]);
}

async function deleteKeysByPrefixAsync(redisClient: Redis, prefix: string): Promise<void> {
  let cursor = '0';
  do {
    const [nextCursor, keys] = await redisClient.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200);
    cursor = nextCursor;
    if (keys.length > 0) {
      await redisClient.del(...keys);
    }
  } while (cursor !== '0');
}

describe('mutation of an entity whose row has since changed', () => {
  let knexInstance: Knex;
  const redisClient = new Redis(new URL(process.env['REDIS_URL']!).toString());
  let genericRedisCacheContext: GenericRedisCacheContext;
  let tableCreated = false;
  let testSequence = 0;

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
    await createPostgresTablesAsync(knexInstance);
    tableCreated = true;
  });

  beforeEach(async () => {
    await knexInstance(MEMBERS_TABLE).truncate();
    testSequence += 1;
    // Isolate each test with its own key prefix instead of flushing unrelated Redis keys
    genericRedisCacheContext = {
      redisClient,
      cacheKeyDelimiter: ':',
      cacheKeyPrefix: `${REDIS_RUN_PREFIX}${testSequence}-`,
      ttlSecondsPositive: 86400, // 1 day
      ttlSecondsNegative: 600, // 10 minutes
      invalidationConfig: {
        invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
      },
    };
  });

  afterAll(async () => {
    try {
      await deleteKeysByPrefixAsync(redisClient, REDIS_RUN_PREFIX);
    } finally {
      try {
        if (tableCreated) {
          await dropPostgresTablesAsync(knexInstance);
        }
      } finally {
        try {
          await knexInstance.destroy();
        } finally {
          redisClient.disconnect();
        }
      }
    }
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

  const loadByEmailAndNameAsync = async (
    email: string,
    name: string,
  ): Promise<MemberEntity | null> =>
    await MemberEntity.loader(createViewerContext()).loadByCompositeFieldEqualingAsync(
      ['email', 'name'],
      { email, name },
    );

  const readRowAsync = async (id: string): Promise<Record<string, unknown> | undefined> =>
    await knexInstance(MEMBERS_TABLE).where('id', id).first();

  // The reload fails, but the transaction still commits
  const updateWithFailedReloadAsync = async (
    entity: MemberEntity,
    fields: { [K in keyof MemberFields]?: MemberFields[K] | undefined },
  ): Promise<void> => {
    const viewerContext = entity.getViewerContext();
    const { privacyPolicy } =
      viewerContext.entityCompanionProvider.getCompanionForEntity(MemberEntity);
    const reloadError = new Error('reload failed');
    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        jest.spyOn(privacyPolicy, 'authorizeReadAsync').mockRejectedValueOnce(reloadError);
        const updater = MemberEntity.updater(entity, queryContext);
        for (const [fieldName, value] of Object.entries(fields)) {
          updater.setField(
            fieldName as keyof MemberFields,
            value as MemberFields[keyof MemberFields],
          );
        }
        await expect(updater.updateAsync()).rejects.toBe(reloadError);
      },
    );
  };

  test('invalidates overwritten single, composite, and deleted keys from a stale entity', async () => {
    // Stale update on a single cacheable key
    const staleEntity = await createMemberAsync(createViewerContext());
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'email', 'B');
    expect(await loadFromAnotherRequestAsync('email', 'B')).not.toBeNull();

    await MemberEntity.updater(staleEntity).setField('email', 'C').updateAsync();

    expect(await loadFromAnotherRequestAsync('email', 'A')).toBeNull();
    expect(await loadFromAnotherRequestAsync('email', 'B')).toBeNull();
    expect(await loadFromAnotherRequestAsync('email', 'C')).not.toBeNull();

    // Stale update on a composite cacheable key, then stale delete on the concurrently updated row
    const staleForComposite = await MemberEntity.loader(createViewerContext()).loadByIDAsync(
      staleEntity.getID(),
    );
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'name', 'name-b');
    expect(await loadByEmailAndNameAsync('C', 'name-b')).not.toBeNull();

    await MemberEntity.updater(staleForComposite).setField('name', 'name-c').updateAsync();

    expect(await loadByEmailAndNameAsync('C', 'name-b')).toBeNull();
    expect(await loadByEmailAndNameAsync('C', 'name-c')).not.toBeNull();

    await updateFromAnotherRequestAsync(staleEntity.getID(), 'email', 'D');
    expect(await loadFromAnotherRequestAsync('email', 'D')).not.toBeNull();

    await MemberEntity.deleter(staleForComposite).deleteAsync();

    expect(await loadFromAnotherRequestAsync('email', 'D')).toBeNull();
  });

  test('invalidates a value primed while the updating transaction is uncommitted', async () => {
    const staleEntity = await createMemberAsync(createViewerContext());
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'email', 'B');

    await staleEntity
      .getViewerContext()
      .runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
        await MemberEntity.updater(staleEntity, queryContext).setField('email', 'C').updateAsync();

        // Not committed yet, so other requests still see B and cache it
        expect(await loadFromAnotherRequestAsync('email', 'B')).not.toBeNull();
      });

    expect(await loadFromAnotherRequestAsync('email', 'B')).toBeNull();
    expect(await loadFromAnotherRequestAsync('email', 'C')).not.toBeNull();
  });

  test('invalidates committed keys when reload fails across changed, undefined, and explicit null fields', async () => {
    const staleEntity = await createMemberAsync(createViewerContext());
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'email', 'B');
    expect(await loadFromAnotherRequestAsync('email', 'B')).not.toBeNull();
    expect(await loadByEmailAndNameAsync('B', 'name-b')).toBeNull();

    // Update a field other than the concurrently changed email
    await updateWithFailedReloadAsync(staleEntity, { name: 'name-b' });
    expect((await loadFromAnotherRequestAsync('email', 'B'))?.getField('name')).toBe('name-b');
    expect(await loadByEmailAndNameAsync('B', 'name-b')).not.toBeNull();

    // Leave email undefined while updating name: email stays B and ("B", "name-c") is invalidated
    expect(await loadByEmailAndNameAsync('B', 'name-c')).toBeNull();
    await updateWithFailedReloadAsync(staleEntity, {
      email: undefined,
      name: 'name-c',
    });
    expect(await readRowAsync(staleEntity.getID())).toMatchObject({
      email: 'B',
      name: 'name-c',
    });
    expect(await loadByEmailAndNameAsync('B', 'name-c')).not.toBeNull();

    // Explicit null clears nickname rather than keeping it
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'nickname', 'nick');
    expect(
      await MemberEntity.loader(createViewerContext()).loadByCompositeFieldEqualingAsync(
        ['email', 'nickname'],
        {
          email: 'B',
          nickname: 'nick',
        },
      ),
    ).not.toBeNull();
    await updateWithFailedReloadAsync(staleEntity, {
      email: 'C',
      nickname: null,
    });
    expect(await readRowAsync(staleEntity.getID())).toMatchObject({
      email: 'C',
      name: 'name-c',
      nickname: null,
    });
    expect(await loadFromAnotherRequestAsync('email', 'B')).toBeNull();
    expect(
      await MemberEntity.loader(createViewerContext()).loadByCompositeFieldEqualingAsync(
        ['email', 'nickname'],
        {
          email: 'B',
          nickname: 'nick',
        },
      ),
    ).toBeNull();

    // Stored generated column returning to its original value ("A") after a concurrent write ("B"):
    // keep the initial prediction ("A2", "A") when reload fails so both tx and shared misses clear
    const genStale = await createMemberAsync(createViewerContext());
    await updateFromAnotherRequestAsync(genStale.getID(), 'email', 'B1');
    const loadByEmailAndInitialAsync = (
      email: string,
      emailInitial: string,
    ): Promise<MemberEntity | null> =>
      MemberEntity.loader(createViewerContext()).loadByCompositeFieldEqualingAsync(
        ['email', 'emailInitial'],
        {
          email,
          emailInitial,
        },
      );
    expect(await loadByEmailAndInitialAsync('A2', 'A')).toBeNull();
    const genViewerContext = genStale.getViewerContext();
    const { privacyPolicy: genPrivacyPolicy } =
      genViewerContext.entityCompanionProvider.getCompanionForEntity(MemberEntity);
    const genReloadError = new Error('generated-column reload failed');
    await genViewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const txLoader = MemberEntity.loader(genViewerContext, queryContext);
        expect(
          await txLoader.loadByCompositeFieldEqualingAsync(['email', 'emailInitial'], {
            email: 'A2',
            emailInitial: 'A',
          }),
        ).toBeNull();
        jest.spyOn(genPrivacyPolicy, 'authorizeReadAsync').mockRejectedValueOnce(genReloadError);
        await expect(
          MemberEntity.updater(genStale, queryContext).setField('email', 'A2').updateAsync(),
        ).rejects.toBe(genReloadError);
        expect(
          await txLoader.loadByCompositeFieldEqualingAsync(['email', 'emailInitial'], {
            email: 'A2',
            emailInitial: 'A',
          }),
        ).not.toBeNull();
      },
    );
    expect(await readRowAsync(genStale.getID())).toMatchObject({
      email: 'A2',
      email_initial: 'A',
    });
    expect(await loadByEmailAndInitialAsync('A2', 'A')).not.toBeNull();
  });

  test('evicts transactional and Redis caches for PostgreSQL FK ON DELETE CASCADE and ON DELETE SET NULL', async () => {
    const parentsTable = `entity_fk_parents_${RUN_ID}`;
    const childrenTable = `entity_fk_children_${RUN_ID}`;
    const survivorsTable = `entity_fk_survivors_${RUN_ID}`;

    interface ParentFields {
      id: string;
      name: string;
    }
    interface ChildFields {
      id: string;
      parentId: string;
      slug: string;
    }
    interface SurvivorFields {
      id: string;
      parentId: string | null;
      slug: string;
    }

    let survivorParentIdInAfterDelete: string | null | undefined = 'unset';
    let childInAfterDelete: unknown = 'unset';
    let parentConfig!: EntityConfiguration<ParentFields, 'id'>;
    let childConfig!: EntityConfiguration<ChildFields, 'id'>;
    let survivorConfig!: EntityConfiguration<SurvivorFields, 'id'>;

    class ParentBeforeDeleteTrigger extends EntityMutationTrigger<
      ParentFields,
      'id',
      ViewerContext,
      ParentEntity
    > {
      async executeAsync(
        vc: ViewerContext,
        qc: EntityTransactionalQueryContext,
        parent: ParentEntity,
      ): Promise<void> {
        // Re-prime both child and survivor in the transactional DataLoader after logical hooks
        expect(
          (await ChildEntity.loader(vc, qc).loadByFieldEqualingAsync('slug', 'fk-child'))?.getField(
            'parentId',
          ),
        ).toBe(parent.getID());
        expect(
          (
            await SurvivorEntity.loader(vc, qc).loadByFieldEqualingAsync('slug', 'fk-survivor')
          )?.getField('parentId'),
        ).toBe(parent.getID());
      }
    }

    class ParentAfterDeleteTrigger extends EntityMutationTrigger<
      ParentFields,
      'id',
      ViewerContext,
      ParentEntity
    > {
      async executeAsync(vc: ViewerContext, qc: EntityTransactionalQueryContext): Promise<void> {
        childInAfterDelete = await ChildEntity.loader(vc, qc).loadByFieldEqualingAsync(
          'slug',
          'fk-child',
        );
        survivorParentIdInAfterDelete = (
          await SurvivorEntity.loader(vc, qc).loadByFieldEqualingAsync('slug', 'fk-survivor')
        )?.getField('parentId');
      }
    }

    class ParentEntity extends Entity<ParentFields, 'id', ViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ParentFields,
        'id',
        ViewerContext,
        ParentEntity,
        AllowAllPrivacyPolicy
      > {
        return {
          entityClass: ParentEntity,
          entityConfiguration: parentConfig,
          privacyPolicyClass: AllowAllPrivacyPolicy,
          mutationTriggers: {
            beforeDelete: [new ParentBeforeDeleteTrigger()],
            afterDelete: [new ParentAfterDeleteTrigger()],
          },
        };
      }
    }
    class ChildEntity extends Entity<ChildFields, 'id', ViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ChildFields,
        'id',
        ViewerContext,
        ChildEntity,
        AllowAllPrivacyPolicy
      > {
        return {
          entityClass: ChildEntity,
          entityConfiguration: childConfig,
          privacyPolicyClass: AllowAllPrivacyPolicy,
        };
      }
    }
    class SurvivorEntity extends Entity<SurvivorFields, 'id', ViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SurvivorFields,
        'id',
        ViewerContext,
        SurvivorEntity,
        AllowAllPrivacyPolicy
      > {
        return {
          entityClass: SurvivorEntity,
          entityConfiguration: survivorConfig,
          privacyPolicyClass: AllowAllPrivacyPolicy,
        };
      }
    }

    parentConfig = new EntityConfiguration<ParentFields, 'id'>({
      idField: 'id',
      tableName: parentsTable,
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        name: new StringField({ columnName: 'name', cache: true }),
      },
      inboundEdges: [ChildEntity, SurvivorEntity],
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    childConfig = new EntityConfiguration<ChildFields, 'id'>({
      idField: 'id',
      tableName: childrenTable,
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        parentId: new UUIDField({
          columnName: 'parent_id',
          association: {
            associatedEntityClass: ParentEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
          },
        }),
        slug: new StringField({ columnName: 'slug', cache: true }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    survivorConfig = new EntityConfiguration<SurvivorFields, 'id'>({
      idField: 'id',
      tableName: survivorsTable,
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        parentId: new UUIDField({
          columnName: 'parent_id',
          association: {
            associatedEntityClass: ParentEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY,
          },
        }),
        slug: new StringField({ columnName: 'slug', cache: true }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    try {
      await knexInstance.raw(
        'create table ?? (id uuid default gen_random_uuid() primary key, name text not null unique)',
        [parentsTable],
      );
      await knexInstance.raw(
        'create table ?? (id uuid default gen_random_uuid() primary key, parent_id uuid not null references ??(id) on delete cascade, slug text not null unique)',
        [childrenTable, parentsTable],
      );
      await knexInstance.raw(
        'create table ?? (id uuid default gen_random_uuid() primary key, parent_id uuid references ??(id) on delete set null, slug text not null unique)',
        [survivorsTable, parentsTable],
      );
      const vc = createViewerContext();
      const parent = await ParentEntity.creator(vc).setField('name', 'p1').createAsync();
      await ChildEntity.creator(vc)
        .setField('parentId', parent.getID())
        .setField('slug', 'fk-child')
        .createAsync();
      await SurvivorEntity.creator(vc)
        .setField('parentId', parent.getID())
        .setField('slug', 'fk-survivor')
        .createAsync();

      // Warm Redis caches from another request before delete
      expect(
        await ChildEntity.loader(createViewerContext()).loadByFieldEqualingAsync(
          'slug',
          'fk-child',
        ),
      ).not.toBeNull();
      expect(
        (
          await SurvivorEntity.loader(createViewerContext()).loadByFieldEqualingAsync(
            'slug',
            'fk-survivor',
          )
        )?.getField('parentId'),
      ).toBe(parent.getID());

      await ParentEntity.deleter(parent).deleteAsync();

      expect(childInAfterDelete).toBeNull();
      expect(survivorParentIdInAfterDelete).toBeNull();
      expect(
        await ChildEntity.loader(createViewerContext()).loadByFieldEqualingAsync(
          'slug',
          'fk-child',
        ),
      ).toBeNull();
      expect(
        (
          await SurvivorEntity.loader(createViewerContext()).loadByFieldEqualingAsync(
            'slug',
            'fk-survivor',
          )
        )?.getField('parentId'),
      ).toBeNull();
    } finally {
      await knexInstance.raw('drop table if exists ??, ??, ??', [
        survivorsTable,
        childrenTable,
        parentsTable,
      ]);
    }
  });
});
