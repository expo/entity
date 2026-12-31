import type { EntityCompanionDefinition, EntityTriggerMutationInfo } from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  BufferField,
  DateField,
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
import { randomUUID } from 'crypto';
import { Redis } from 'ioredis';
import type { Knex } from 'knex';
import knex from 'knex';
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

const RUN_ID = randomUUID().replaceAll('-', '').slice(0, 12);
const MEMBERS_TABLE = `entity_concurrent_mutation_members_${RUN_ID}`;
const BUFFER_ID_TABLE = `entity_concurrent_mutation_buf_ids_${RUN_ID}`;
const BUFFER_ID_CHILD_TABLE = `entity_concurrent_mutation_buf_children_${RUN_ID}`;
const REDIS_RUN_PREFIX = `entity-concurrent-mutation-${RUN_ID}-`;

interface MemberFields {
  id: string;
  email: string;
  emailInitial: string;
  name: string;
  nickname: string | null;
  updatedAt: Date | null;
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
          updatedAt: new DateField({ columnName: 'updated_at' }),
        },
        compositeFieldDefinitions: [
          { compositeField: ['email', 'name'], cache: true },
          { compositeField: ['email', 'emailInitial'], cache: true },
          { compositeField: ['email', 'nickname'], cache: true },
          { compositeField: ['email', 'updatedAt'], cache: true },
        ],
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
      privacyPolicyClass: AllowAllPrivacyPolicy,
    };
  }
}

interface BufferIDItemFields {
  id: Buffer;
  label: string;
}

const observedBufferIDHookEvents: {
  readonly hook: string;
  readonly entityHex: string;
  readonly previousHex?: string;
}[] = [];

let onBufferIDHook:
  | ((
      hook: string,
      entity: BufferIDItemEntity,
      mutationInfo: EntityTriggerMutationInfo<
        BufferIDItemFields,
        'id',
        ViewerContext,
        BufferIDItemEntity
      >,
    ) => void)
  | undefined;

class RecordBufferIDHookTrigger extends EntityMutationTrigger<
  BufferIDItemFields,
  'id',
  ViewerContext,
  BufferIDItemEntity
> {
  constructor(private readonly hook: string) {
    super();
  }

  async executeAsync(
    _viewerContext: ViewerContext,
    _queryContext: any,
    entity: BufferIDItemEntity,
    mutationInfo: EntityTriggerMutationInfo<
      BufferIDItemFields,
      'id',
      ViewerContext,
      BufferIDItemEntity
    >,
  ): Promise<void> {
    const previousHex =
      'previousValue' in mutationInfo && mutationInfo.previousValue
        ? mutationInfo.previousValue.getID().toString('hex')
        : undefined;
    observedBufferIDHookEvents.push({
      hook: this.hook,
      entityHex: entity.getID().toString('hex'),
      ...(previousHex !== undefined ? { previousHex } : {}),
    });
    onBufferIDHook?.(this.hook, entity, mutationInfo);
  }
}

interface BufferIDChildFields {
  id: string;
  parentId: Buffer;
}

class BufferIDChildEntity extends Entity<BufferIDChildFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    BufferIDChildFields,
    'id',
    ViewerContext,
    BufferIDChildEntity,
    AllowAllPrivacyPolicy
  > {
    return {
      entityClass: BufferIDChildEntity,
      entityConfiguration: new EntityConfiguration<BufferIDChildFields, 'id'>({
        idField: 'id',
        tableName: BUFFER_ID_CHILD_TABLE,
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          parentId: new BufferField({
            columnName: 'parent_id',
            cache: false,
            association: {
              associatedEntityClass: BufferIDItemEntity,
              edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
            },
          }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
      privacyPolicyClass: AllowAllPrivacyPolicy,
    };
  }
}

class BufferIDItemEntity extends Entity<BufferIDItemFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    BufferIDItemFields,
    'id',
    ViewerContext,
    BufferIDItemEntity,
    AllowAllPrivacyPolicy
  > {
    return {
      entityClass: BufferIDItemEntity,
      entityConfiguration: new EntityConfiguration<BufferIDItemFields, 'id'>({
        idField: 'id',
        tableName: BUFFER_ID_TABLE,
        schema: {
          id: new BufferField({ columnName: 'id', cache: true }),
          label: new StringField({ columnName: 'label' }),
        },
        inboundEdges: [BufferIDChildEntity],
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
      privacyPolicyClass: AllowAllPrivacyPolicy,
      mutationTriggers: {
        beforeUpdate: [new RecordBufferIDHookTrigger('beforeUpdate')],
        afterUpdate: [new RecordBufferIDHookTrigger('afterUpdate')],
        beforeDelete: [new RecordBufferIDHookTrigger('beforeDelete')],
        afterDelete: [new RecordBufferIDHookTrigger('afterDelete')],
      },
    };
  }
}

async function createPostgresTablesAsync(knexInstance: Knex): Promise<void> {
  await knexInstance.transaction(async (trx) => {
    await trx.raw(
      `
      create table ?? (
        id uuid default gen_random_uuid() primary key,
        email text not null unique,
        email_initial text generated always as (left(email, 1)) stored,
        name text not null,
        nickname text,
        updated_at timestamptz,
        unique (email, name),
        unique (email, email_initial),
        unique (email, nickname),
        unique (email, updated_at)
      )
    `,
      [MEMBERS_TABLE],
    );
    await trx.raw(
      `
      create table ?? (
        id bytea primary key,
        label text not null
      )
    `,
      [BUFFER_ID_TABLE],
    );
    await trx.raw(
      `
      create table ?? (
        id uuid default gen_random_uuid() primary key,
        parent_id bytea not null references ?? (id)
      )
    `,
      [BUFFER_ID_CHILD_TABLE, BUFFER_ID_TABLE],
    );
  });
}

async function dropPostgresTablesAsync(knexInstance: Knex): Promise<void> {
  // Drop all three run-owned tables in one statement so PostgreSQL resolves the child-to-parent
  // foreign key without CASCADE and propagates any failure instead of leaving tables behind
  await knexInstance.raw('drop table if exists ??, ??, ??', [
    BUFFER_ID_CHILD_TABLE,
    BUFFER_ID_TABLE,
    MEMBERS_TABLE,
  ]);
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
    observedBufferIDHookEvents.length = 0;
    onBufferIDHook = undefined;
    await knexInstance(BUFFER_ID_CHILD_TABLE).del();
    await knexInstance(BUFFER_ID_TABLE).del();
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

  test('clones assigned Date before SQL binding so mutating it on query emission cannot diverge from invalidation', async () => {
    const t0 = 1_700_000_000_000;
    const t1 = 1_700_000_001_000;
    const t2 = 1_700_000_002_000;
    const entity = await MemberEntity.creator(createViewerContext())
      .setField('email', 'A')
      .setField('name', 'name-a')
      .setField('updatedAt', new Date(t0))
      .createAsync();

    const loadSharedAsync = (updatedAt: Date): Promise<MemberEntity | null> =>
      MemberEntity.loader(createViewerContext()).loadByCompositeFieldEqualingAsync(
        ['email', 'updatedAt'],
        {
          email: 'A',
          updatedAt,
        },
      );
    expect(await loadSharedAsync(new Date(t1))).toBeNull();
    expect(await loadSharedAsync(new Date(t2))).toBeNull();

    const viewerContext = entity.getViewerContext();
    const { privacyPolicy } =
      viewerContext.entityCompanionProvider.getCompanionForEntity(MemberEntity);
    const reloadError = new Error('reload failed');
    let queryListenerRan = false;
    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const txLoader = MemberEntity.loader(viewerContext, queryContext);
        expect(
          await txLoader.loadByCompositeFieldEqualingAsync(['email', 'updatedAt'], {
            email: 'A',
            updatedAt: new Date(t1),
          }),
        ).toBeNull();
        expect(
          await txLoader.loadByCompositeFieldEqualingAsync(['email', 'updatedAt'], {
            email: 'A',
            updatedAt: new Date(t2),
          }),
        ).toBeNull();

        const whenInput = new Date(t1);
        const onQuery = (query: { sql?: string }): void => {
          if (query.sql?.startsWith('update ')) {
            queryListenerRan = true;
            whenInput.setTime(t2);
          }
        };
        knexInstance.on('query', onQuery);
        jest.spyOn(privacyPolicy, 'authorizeReadAsync').mockRejectedValueOnce(reloadError);
        try {
          await expect(
            MemberEntity.updater(entity, queryContext)
              .setField('updatedAt', whenInput)
              .updateAsync(),
          ).rejects.toBe(reloadError);
        } finally {
          knexInstance.off('query', onQuery);
        }

        expect(
          await txLoader.loadByCompositeFieldEqualingAsync(['email', 'updatedAt'], {
            email: 'A',
            updatedAt: new Date(t1),
          }),
        ).not.toBeNull();
        expect(
          await txLoader.loadByCompositeFieldEqualingAsync(['email', 'updatedAt'], {
            email: 'A',
            updatedAt: new Date(t2),
          }),
        ).toBeNull();
      },
    );

    expect(queryListenerRan).toBe(true);
    expect(await readRowAsync(entity.getID())).toMatchObject({
      email: 'A',
      updated_at: new Date(t1),
    });
    expect(await loadSharedAsync(new Date(t1))).not.toBeNull();
    expect(await loadSharedAsync(new Date(t2))).toBeNull();
  });

  test('detaches mutable Buffer IDs across hooks, cascades, SQL binding, and eviction on UPDATE and DELETE', async () => {
    const idA = Buffer.from([0x01]);
    const idB = Buffer.from([0x02]);
    const idC = Buffer.from([0x03]);
    await BufferIDItemEntity.creator(createViewerContext())
      .setField('id', Buffer.from(idA))
      .setField('label', 'row-a')
      .createAsync();
    await BufferIDItemEntity.creator(createViewerContext())
      .setField('id', Buffer.from(idB))
      .setField('label', 'row-b')
      .createAsync();
    const childOfB = await BufferIDChildEntity.creator(createViewerContext())
      .setField('parentId', Buffer.from(idB))
      .createAsync();

    // Prime B positively in Redis using an independent Buffer
    expect(
      (
        await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
          Buffer.from([0x02]),
        )
      )?.getField('label'),
    ).toBe('row-b');

    // Mutate A's live ID reference at Knex query emission during an UPDATE (with explicit same-ref id)
    const entityAForUpdate = await BufferIDItemEntity.loader(createViewerContext()).loadByIDAsync(
      Buffer.from([0x01]),
    );
    const liveUpdateID = entityAForUpdate.getID();
    let updateMutated = false;
    const onUpdateQuery = (query: { sql?: string }): void => {
      if (!updateMutated && query.sql?.startsWith('update ')) {
        updateMutated = true;
        liveUpdateID[0] = 0x02;
      }
    };
    knexInstance.on('query', onUpdateQuery);
    try {
      const updatedA = await BufferIDItemEntity.updater(entityAForUpdate)
        .setField('id', liveUpdateID)
        .setField('label', 'row-a-updated')
        .updateAsync();
      expect(updatedA.getID()).toEqual(Buffer.from([0x01]));
      expect(updatedA.getField('label')).toBe('row-a-updated');
    } finally {
      knexInstance.off('query', onUpdateQuery);
    }
    expect(updateMutated).toBe(true);
    expect(observedBufferIDHookEvents).toEqual([
      { hook: 'beforeUpdate', entityHex: '01', previousHex: '01' },
      { hook: 'afterUpdate', entityHex: '01', previousHex: '01' },
    ]);
    expect(
      (
        await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
          Buffer.from([0x02]),
        )
      )?.getField('label'),
    ).toBe('row-b');

    // Verify A's updated label is visible through a fresh provider before deleting A
    const entityAForDelete = await BufferIDItemEntity.loader(createViewerContext()).loadByIDAsync(
      Buffer.from([0x01]),
    );
    expect(entityAForDelete.getField('label')).toBe('row-a-updated');

    // Mutate A's live ID immediately on the same turn before Knex transaction entry: cascade
    // planning, hooks, DELETE, and eviction must all stay bound to A (01) and leave B + childOfB intact
    observedBufferIDHookEvents.length = 0;
    const liveDeleteID = entityAForDelete.getID();
    const pendingDeleteA = BufferIDItemEntity.deleter(entityAForDelete).deleteAsync();
    liveDeleteID[0] = 0x02;
    await pendingDeleteA;

    expect(observedBufferIDHookEvents).toEqual([
      { hook: 'beforeDelete', entityHex: '01' },
      { hook: 'afterDelete', entityHex: '01' },
    ]);
    expect(
      await knexInstance(BUFFER_ID_TABLE)
        .where('id', Buffer.from([0x01]))
        .first(),
    ).toBeUndefined();
    expect(
      await knexInstance(BUFFER_ID_TABLE)
        .where('id', Buffer.from([0x02]))
        .first(),
    ).toMatchObject({ label: 'row-b' });
    expect(
      await BufferIDChildEntity.loader(createViewerContext()).loadByIDNullableAsync(
        childOfB.getID(),
      ),
    ).not.toBeNull();
    expect(
      await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
        Buffer.from([0x01]),
      ),
    ).toBeNull();
    expect(
      (
        await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
          Buffer.from([0x02]),
        )
      )?.getField('label'),
    ).toBe('row-b');

    // Control case: deleting a parent (03) that actually owns a child still cascades to its child
    // even when the caller mutates the parent's live ID on the same turn
    const parentC = await BufferIDItemEntity.creator(createViewerContext())
      .setField('id', Buffer.from(idC))
      .setField('label', 'row-c')
      .createAsync();
    const childOfC = await BufferIDChildEntity.creator(createViewerContext())
      .setField('parentId', Buffer.from(idC))
      .createAsync();
    const liveParentCID = parentC.getID();
    const pendingDeleteC = BufferIDItemEntity.deleter(parentC).deleteAsync();
    liveParentCID[0] = 0x02;
    await pendingDeleteC;
    expect(
      await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
        Buffer.from([0x03]),
      ),
    ).toBeNull();
    expect(
      await BufferIDChildEntity.loader(createViewerContext()).loadByIDNullableAsync(
        childOfC.getID(),
      ),
    ).toBeNull();
    expect(
      await BufferIDChildEntity.loader(createViewerContext()).loadByIDNullableAsync(
        childOfB.getID(),
      ),
    ).not.toBeNull();
  });

  test('keeps SQL writes and eviction bound to the captured Buffer ID when triggers mutate callback entities', async () => {
    const idA = Buffer.from([0x01]);
    const idB = Buffer.from([0x02]);
    await BufferIDItemEntity.creator(createViewerContext())
      .setField('id', Buffer.from(idA))
      .setField('label', 'row-a')
      .createAsync();
    await BufferIDItemEntity.creator(createViewerContext())
      .setField('id', Buffer.from(idB))
      .setField('label', 'row-b')
      .createAsync();
    const childOfB = await BufferIDChildEntity.creator(createViewerContext())
      .setField('parentId', Buffer.from(idB))
      .createAsync();

    // Prime B positively in Redis, then run a label-only update on A whose beforeUpdate trigger
    // mutates both previousValue.getID() and entity.getID() to point at B
    expect(
      (
        await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
          Buffer.from([0x02]),
        )
      )?.getField('label'),
    ).toBe('row-b');
    const entityA = await BufferIDItemEntity.loader(createViewerContext()).loadByIDAsync(
      Buffer.from([0x01]),
    );
    observedBufferIDHookEvents.length = 0;
    let updateTriggerMutated = false;
    onBufferIDHook = (hook, entity, mutationInfo): void => {
      if (hook === 'beforeUpdate') {
        updateTriggerMutated = true;
        entity.getID()[0] = 0x02;
        if ('previousValue' in mutationInfo && mutationInfo.previousValue) {
          mutationInfo.previousValue.getID()[0] = 0x02;
        }
      }
    };
    try {
      const updatedA = await BufferIDItemEntity.updater(entityA)
        .setField('label', 'row-a-trigger-mutated')
        .updateAsync();
      expect(updatedA.getID()).toEqual(Buffer.from([0x01]));
      expect(updatedA.getField('label')).toBe('row-a-trigger-mutated');
    } finally {
      onBufferIDHook = undefined;
    }
    expect(updateTriggerMutated).toBe(true);
    expect(observedBufferIDHookEvents).toEqual([
      { hook: 'beforeUpdate', entityHex: '01', previousHex: '01' },
      { hook: 'afterUpdate', entityHex: '01', previousHex: '01' },
    ]);
    expect(
      await knexInstance(BUFFER_ID_TABLE)
        .where('id', Buffer.from([0x01]))
        .first(),
    ).toMatchObject({ label: 'row-a-trigger-mutated' });
    expect(
      await knexInstance(BUFFER_ID_TABLE)
        .where('id', Buffer.from([0x02]))
        .first(),
    ).toMatchObject({ label: 'row-b' });
    expect(
      (
        await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
          Buffer.from([0x01]),
        )
      )?.getField('label'),
    ).toBe('row-a-trigger-mutated');
    expect(
      (
        await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
          Buffer.from([0x02]),
        )
      )?.getField('label'),
    ).toBe('row-b');

    // Prime A positively in Redis, then delete B while its beforeDelete trigger mutates
    // entity.getID() to point at A. B and childOfB must be deleted while A stays intact in DB and cache.
    const entityB = await BufferIDItemEntity.loader(createViewerContext()).loadByIDAsync(
      Buffer.from([0x02]),
    );
    observedBufferIDHookEvents.length = 0;
    let deleteTriggerMutated = false;
    onBufferIDHook = (hook, entity): void => {
      if (hook === 'beforeDelete') {
        deleteTriggerMutated = true;
        entity.getID()[0] = 0x01;
      }
    };
    try {
      await BufferIDItemEntity.deleter(entityB).deleteAsync();
    } finally {
      onBufferIDHook = undefined;
    }
    expect(deleteTriggerMutated).toBe(true);
    expect(observedBufferIDHookEvents).toEqual([
      { hook: 'beforeDelete', entityHex: '02' },
      { hook: 'afterDelete', entityHex: '02' },
    ]);
    expect(
      await knexInstance(BUFFER_ID_TABLE)
        .where('id', Buffer.from([0x01]))
        .first(),
    ).toMatchObject({ label: 'row-a-trigger-mutated' });
    expect(
      await knexInstance(BUFFER_ID_TABLE)
        .where('id', Buffer.from([0x02]))
        .first(),
    ).toBeUndefined();
    expect(
      (
        await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
          Buffer.from([0x01]),
        )
      )?.getField('label'),
    ).toBe('row-a-trigger-mutated');
    expect(
      await BufferIDItemEntity.loader(createViewerContext()).loadByIDNullableAsync(
        Buffer.from([0x02]),
      ),
    ).toBeNull();
    expect(
      await BufferIDChildEntity.loader(createViewerContext()).loadByIDNullableAsync(
        childOfB.getID(),
      ),
    ).toBeNull();
  });

  test('invalidates a composite Date key when the caller mutates the Date input before commit', async () => {
    const t0 = 1_700_000_000_000;
    const t1 = 1_700_000_001_000;
    const t2 = 1_700_000_002_000;
    const t3 = 1_700_000_003_000;
    const staleEntity = await MemberEntity.creator(createViewerContext())
      .setField('email', 'A')
      .setField('name', 'name-a')
      .setField('updatedAt', new Date(t0))
      .createAsync();
    await updateFromAnotherRequestAsync(staleEntity.getID(), 'email', 'B');

    const loadByEmailAndUpdatedAtAsync = (updatedAt: Date): Promise<MemberEntity | null> =>
      MemberEntity.loader(createViewerContext()).loadByCompositeFieldEqualingAsync(
        ['email', 'updatedAt'],
        {
          email: 'B',
          updatedAt,
        },
      );

    for (const { mode, targetTime, mutatedTime } of [
      { mode: 'reload succeeds', targetTime: t1, mutatedTime: t2 },
      { mode: 'reload fails', targetTime: t2, mutatedTime: t3 },
    ] as const) {
      // Prime a Redis miss for ("B", targetTime)
      expect(await loadByEmailAndUpdatedAtAsync(new Date(targetTime))).toBeNull();

      await staleEntity
        .getViewerContext()
        .runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
          const when = new Date(targetTime);
          const updater = MemberEntity.updater(staleEntity, queryContext).setField(
            'updatedAt',
            when,
          );
          if (mode === 'reload fails') {
            const reloadError = new Error('reload failed');
            jest
              .spyOn(
                staleEntity
                  .getViewerContext()
                  .entityCompanionProvider.getCompanionForEntity(MemberEntity).privacyPolicy,
                'authorizeReadAsync',
              )
              .mockRejectedValueOnce(reloadError);
            await expect(updater.updateAsync()).rejects.toBe(reloadError);
          } else {
            await updater.updateAsync();
          }
          // Caller mutates the input Date before committing the transaction
          when.setTime(mutatedTime);
        });

      expect(await readRowAsync(staleEntity.getID())).toMatchObject({
        email: 'B',
        updated_at: new Date(targetTime),
      });
      expect(await loadByEmailAndUpdatedAtAsync(new Date(targetTime))).not.toBeNull();
    }
  });
});
