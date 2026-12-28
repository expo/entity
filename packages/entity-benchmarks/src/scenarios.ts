import type { IEntityCacheAdapterProvider } from '@expo/entity';
import {
  ComposedEntityCacheAdapter,
  EntitySecondaryCacheLoader,
  GenericEntityCacheAdapter,
  ViewerContext,
} from '@expo/entity';
import { GenericLocalMemoryCacher } from '@expo/entity-cache-adapter-local-memory';
import { entityField, sql, SQLExpression } from '@expo/entity-database-adapter-knex';
import { LocalMemorySecondaryEntityCache } from '@expo/entity-secondary-cache-local-memory';
import assert from 'node:assert/strict';

import type {
  BenchActorEntity,
  BenchActorFields,
  BenchActorKind,
  BenchItemFields,
  BenchPrivacyPolicy,
  BenchUserFields,
} from './entities.ts';
import {
  benchActorClassesByKind,
  benchActorConfiguration,
  BenchActorTypeMismatchError,
  benchItemConfiguration,
  BenchPartnerActorEntity,
  BenchRegularActorEntity,
  BenchRobotActorEntity,
  BenchSSOActorEntity,
  benchUserConfiguration,
  BenchUserEntity,
  getBenchActorLoader,
} from './entities.ts';
import type { Harness } from './harness.ts';
import type { Scenario, ScenarioSteps } from './runner.ts';

export const scenarios: readonly Scenario[] = [
  defineScenario('loadByID (DataLoader hit)', async (harness) => {
    const [user] = seedUsers(harness, 1);
    const viewerContext = harness.createViewerContext();
    await BenchUserEntity.loader(viewerContext).loadByIDAsync(user.id);
    return { createInput: () => viewerContext, ...loadUserSteps(user.id) };
  }),

  defineScenario('loadByID (local cache hit)', async (harness) => {
    const [user] = seedUsers(harness, 1);
    const localCache = new Map();
    const cacheAdapterProvider: IEntityCacheAdapterProvider = {
      getCacheAdapter: (entityConfiguration) =>
        new ComposedEntityCacheAdapter([
          new GenericEntityCacheAdapter(
            new GenericLocalMemoryCacher(entityConfiguration, localCache),
          ),
          harness.redisCacheAdapterProvider.getCacheAdapter(entityConfiguration),
        ]),
    };
    const createInput = (): ViewerContext => harness.createViewerContext(cacheAdapterProvider);
    await BenchUserEntity.loader(createInput()).loadByIDAsync(user.id);
    return { createInput, ...loadUserSteps(user.id) };
  }),

  defineScenario('loadByID (Redis hit)', async (harness) => {
    const [user] = seedUsers(harness, 1);
    await BenchUserEntity.loader(harness.createViewerContext()).loadByIDAsync(user.id);
    return { createInput: harness.createViewerContext, ...loadUserSteps(user.id) };
  }),

  defineScenario('loadByID (Redis negative hit)', async (harness) => {
    const id = createUUID(1);
    await BenchUserEntity.loader(harness.createViewerContext()).loadByIDNullableAsync(id);
    return { createInput: harness.createViewerContext, ...loadMissingUserSteps(id) };
  }),

  defineScenario('loadByID (Redis miss)', async (harness) => {
    const [user] = seedUsers(harness, 1);
    return {
      restoreState: harness.saveState(),
      createInput: harness.createViewerContext,
      ...loadUserSteps(user.id),
    };
  }),

  defineScenario('loadByID (missing row)', async (harness) => ({
    restoreState: harness.saveState(),
    createInput: harness.createViewerContext,
    ...loadMissingUserSteps(createUUID(1)),
  })),

  defineScenario('loadMany (100 IDs, 50 cached)', async (harness) => {
    const ids = seedUsers(harness, 100).map(({ id }) => id);
    return await setUpLoadManyAsync(harness, {
      ids,
      existingIDs: ids,
      cachedIDs: ids.slice(0, 50),
    });
  }),

  defineScenario('loadMany (100 IDs, 50 cached, 25 missing)', async (harness) => {
    const existingIDs = seedUsers(harness, 75).map(({ id }) => id);
    const missingIDs = Array.from({ length: 25 }, (_, index) => createUUID(1000 + index));
    return await setUpLoadManyAsync(harness, {
      ids: [...existingIDs, ...missingIDs],
      existingIDs,
      cachedIDs: existingIDs.slice(0, 50),
    });
  }),

  defineScenario('loadByID (102 concurrent, 50 cached)', async (harness) => {
    const ids = seedUsers(harness, 100).map(({ id }) => id);
    await BenchUserEntity.loader(harness.createViewerContext()).loadManyByIDsAsync(
      ids.slice(0, 50),
    );
    // Include one cached duplicate and one uncached duplicate to cover DataLoader deduplication
    const requestedIDs = [...ids, ids[0]!, ids[50]!];
    return {
      restoreState: harness.saveState(),
      createInput: harness.createViewerContext,
      run: (viewerContext: ViewerContext) =>
        Promise.all(
          requestedIDs.map((id) => BenchUserEntity.loader(viewerContext).loadByIDAsync(id)),
        ),
      verify: (users: readonly BenchUserEntity[]) => {
        assert.equal(users.length, requestedIDs.length);
        for (let i = 0; i < requestedIDs.length; i++) {
          assert.equal(users[i]!.getID(), requestedIDs[i]);
        }
      },
    };
  }),

  defineScenario('polymorphic loadByID (DataLoader hit)', async (harness) => {
    const actorLoader = getBenchActorLoader();
    const [actor] = seedActors(harness, 1);
    const viewerContext = harness.createViewerContext();
    await actorLoader.loader(viewerContext).loadByIDAsync(actor.id);
    return {
      createInput: () => viewerContext,
      run: (vc: ViewerContext) => actorLoader.loader(vc).loadByIDAsync(actor.id),
      verify: (entity: BenchActorEntity) => {
        assert.equal(entity.getID(), actor.id);
      },
    };
  }),

  defineScenario('4-loader fan-out loadByID (DataLoader hit)', async (harness) => {
    const [actor] = seedActors(harness, 1);
    const viewerContext = harness.createViewerContext();
    await fanOutLoadActorByIDAsync(viewerContext, actor.id);
    return {
      createInput: () => viewerContext,
      run: (vc: ViewerContext) => fanOutLoadActorByIDAsync(vc, actor.id),
      verify: (entity: BenchActorEntity | null) => {
        assert.equal(entity?.getID(), actor.id);
      },
    };
  }),

  defineScenario('polymorphic loadByID (Redis hit)', async (harness) => {
    const actorLoader = getBenchActorLoader();
    const [actor] = seedActors(harness, 1);
    await actorLoader.loader(harness.createViewerContext()).loadByIDAsync(actor.id);
    return {
      createInput: harness.createViewerContext,
      run: (vc: ViewerContext) => actorLoader.loader(vc).loadByIDAsync(actor.id),
      verify: (entity: BenchActorEntity) => {
        assert.equal(entity.getID(), actor.id);
      },
    };
  }),

  defineScenario('4-loader fan-out loadByID (Redis hit)', async (harness) => {
    const [actor] = seedActors(harness, 1);
    await fanOutLoadActorByIDAsync(harness.createViewerContext(), actor.id);
    return {
      createInput: harness.createViewerContext,
      run: (vc: ViewerContext) => fanOutLoadActorByIDAsync(vc, actor.id),
      verify: (entity: BenchActorEntity | null) => {
        assert.equal(entity?.getID(), actor.id);
      },
    };
  }),

  defineScenario('polymorphic loadByID (Redis miss)', async (harness) => {
    const actorLoader = getBenchActorLoader();
    const [actor] = seedActors(harness, 1);
    return {
      restoreState: harness.saveState(),
      createInput: harness.createViewerContext,
      run: (vc: ViewerContext) => actorLoader.loader(vc).loadByIDAsync(actor.id),
      verify: (entity: BenchActorEntity) => {
        assert.equal(entity.getID(), actor.id);
      },
    };
  }),

  defineScenario('4-loader fan-out loadByID (Redis miss)', async (harness) => {
    const [actor] = seedActors(harness, 1);
    return {
      restoreState: harness.saveState(),
      createInput: harness.createViewerContext,
      run: (vc: ViewerContext) => fanOutLoadActorByIDAsync(vc, actor.id),
      verify: (entity: BenchActorEntity | null) => {
        assert.equal(entity?.getID(), actor.id);
      },
    };
  }),

  defineScenario('polymorphic loadMany (100 IDs, 4 subtypes, 50 cached)', async (harness) => {
    const actorLoader = getBenchActorLoader();
    const actors = seedActors(harness, 100);
    const ids = actors.map(({ id }) => id);
    await actorLoader.loader(harness.createViewerContext()).loadManyByIDsAsync(ids.slice(0, 50));
    return {
      restoreState: harness.saveState(),
      createInput: harness.createViewerContext,
      run: (vc: ViewerContext) => actorLoader.loader(vc).loadManyByIDsAsync(ids),
      verify: (entities: ReadonlyMap<string, BenchActorEntity>) => {
        assert.equal(entities.size, ids.length);
        for (const actor of actors) {
          const entity = entities.get(actor.id);
          assert.ok(entity instanceof benchActorClassesByKind[actor.kind]);
          assert.equal(entity.getID(), actor.id);
        }
      },
    };
  }),

  defineScenario('4-loader fan-out loadMany (100 IDs, 4 subtypes, 50 cached)', async (harness) => {
    const actors = seedActors(harness, 100);
    const ids = actors.map(({ id }) => id);
    await fanOutLoadManyActorsByIDsAsync(harness.createViewerContext(), ids.slice(0, 50));
    return {
      restoreState: harness.saveState(),
      createInput: harness.createViewerContext,
      run: (vc: ViewerContext) => fanOutLoadManyActorsByIDsAsync(vc, ids),
      verify: (entities: ReadonlyMap<string, BenchActorEntity>) => {
        assert.equal(entities.size, ids.length);
        for (const actor of actors) {
          const entity = entities.get(actor.id);
          assert.ok(entity instanceof benchActorClassesByKind[actor.kind]);
          assert.equal(entity.getID(), actor.id);
        }
      },
    };
  }),

  defineScenario('create (2 cached fields)', async (harness) => ({
    restoreState: harness.saveState(),
    createInput: harness.createViewerContext,
    run: (viewerContext: ViewerContext) =>
      BenchUserEntity.creator(viewerContext)
        .setField('email', 'new@example.com')
        .setField('name', 'New User')
        .setField('createdAt', new Date(0))
        .createAsync(),
    verify: (user: BenchUserEntity) => {
      assert.equal(user.getField('email'), 'new@example.com');
    },
  })),

  defineScenario('update (2 cached fields)', async (harness) => {
    const [user] = seedUsers(harness, 1);
    return {
      restoreState: harness.saveState(),
      createInput: () => createUserEntity(harness.createViewerContext(), user),
      run: (entity: BenchUserEntity) =>
        BenchUserEntity.updater(entity).setField('name', 'New Name').updateAsync(),
      verify: (entity: BenchUserEntity) => {
        assert.equal(entity.getField('name'), 'New Name');
      },
    };
  }),

  defineScenario('update (cached email, populated cache)', async (harness) => {
    const [user] = seedUsers(harness, 1);
    const updatedEmail = 'updated@example.com';
    const setupLoader = BenchUserEntity.loader(harness.createViewerContext());
    await setupLoader.loadByIDAsync(user.id);
    await setupLoader.loadByFieldEqualingAsync('email', user.email);
    await setupLoader.loadByFieldEqualingAsync('email', updatedEmail);
    assert.equal(harness.redis.store.size, 3);

    return {
      restoreState: harness.saveState(),
      createInput: () => createUserEntity(harness.createViewerContext(), user),
      run: (entity: BenchUserEntity) =>
        BenchUserEntity.updater(entity).setField('email', updatedEmail).updateAsync(),
      verify: (entity: BenchUserEntity) => {
        assert.equal(entity.getField('email'), updatedEmail);
        // Every primed cache entry (id, old email, and negative new email) must be invalidated
        assert.equal(harness.redis.store.size, 0);
      },
    };
  }),

  defineScenario('delete (cascades to 10 rows)', async (harness) => {
    const [user] = seedUsers(harness, 1);
    seedItems(
      harness,
      Array.from({ length: 10 }, () => ({ ownerId: user.id, reviewerId: null })),
    );
    return deleteUserSteps(harness, user, []);
  }),

  defineScenario('delete (cascades to 5 rows, nulls 5)', async (harness) => {
    const [user, otherUser] = seedUsers(harness, 2);
    seedItems(harness, [
      ...Array.from({ length: 5 }, () => ({ ownerId: user.id, reviewerId: null })),
      ...Array.from({ length: 5 }, () => ({ ownerId: otherUser!.id, reviewerId: user.id })),
    ]);
    return deleteUserSteps(
      harness,
      user,
      Array.from({ length: 5 }, () => null),
    );
  }),

  defineScenario('secondary cache (local hit)', async (harness) => {
    const [user] = seedUsers(harness, 1);
    const loader = new BenchUserSecondaryCacheLoader(harness);
    const loadParams = { email: user.email, region: 'us-west' };
    await loader.loadManyAsync([loadParams]);
    return {
      createInput: () => loader,
      run: async (secondaryLoader: BenchUserSecondaryCacheLoader) => {
        const users = await secondaryLoader.loadManyAsync([loadParams]);
        return users.get(loadParams)!.enforceValue();
      },
      verify: (entity: BenchUserEntity) => {
        assert.equal(entity.getID(), user.id);
      },
    };
  }),

  defineScenario('SQL builder (IN, ANY, COALESCE)', async () => {
    const ids = Array.from({ length: 20 }, (_, index) => createUUID(index));
    const expectedSQL = `(?? IN (${ids.map(() => '?').join(', ')})) AND (?? = ANY(?)) AND (COALESCE(??, ?) = ?)`;
    const expectedBindings = [
      'id',
      ...ids,
      'email',
      ['a@example.com', 'null'],
      'name',
      'anonymous',
      'User 1',
    ];
    return {
      createInput: () => ids,
      run: () => {
        const fragment = SQLExpression.and<BenchUserFields>(
          SQLExpression.inArray<BenchUserFields, 'id'>('id', ids),
          SQLExpression.anyArray<BenchUserFields, 'email'>('email', ['a@example.com', 'null']),
          SQLExpression.coalesce<BenchUserFields>(
            sql<BenchUserFields>`${entityField<BenchUserFields, 'name'>('name')}`,
            'anonymous',
          ).eq('User 1'),
        );
        return {
          sql: fragment.sql,
          bindings: fragment.getKnexBindings((fieldName) => String(fieldName)),
        };
      },
      verify: ({ sql: sqlString, bindings }) => {
        assert.equal(sqlString, expectedSQL);
        assert.deepEqual(bindings, expectedBindings);
      },
    };
  }),
];

/** Infers and checks the input and result types that the steps of a scenario share. */
function defineScenario<TInput, TResult>(
  name: string,
  setUpAsync: (harness: Harness) => Promise<ScenarioSteps<TInput, TResult>>,
): Scenario {
  return { name, setUpAsync };
}

function loadUserSteps(
  id: string,
): Pick<ScenarioSteps<ViewerContext, BenchUserEntity>, 'run' | 'verify'> {
  return {
    run: (viewerContext) => BenchUserEntity.loader(viewerContext).loadByIDAsync(id),
    verify: (user) => {
      assert.equal(user.getID(), id);
    },
  };
}

function loadMissingUserSteps(
  id: string,
): Pick<ScenarioSteps<ViewerContext, BenchUserEntity | null>, 'run' | 'verify'> {
  return {
    run: (viewerContext) => BenchUserEntity.loader(viewerContext).loadByIDNullableAsync(id),
    verify: (user) => {
      assert.equal(user, null);
    },
  };
}

async function setUpLoadManyAsync(
  harness: Harness,
  {
    ids,
    existingIDs,
    cachedIDs,
  }: {
    ids: readonly string[];
    existingIDs: readonly string[];
    cachedIDs: readonly string[];
  },
): Promise<ScenarioSteps<ViewerContext, ReadonlyMap<string, BenchUserEntity | null>>> {
  const existingIDSet = new Set(existingIDs);
  await BenchUserEntity.loader(harness.createViewerContext()).loadManyByIDsAsync(cachedIDs);
  return {
    restoreState: harness.saveState(),
    createInput: harness.createViewerContext,
    run: (viewerContext) => BenchUserEntity.loader(viewerContext).loadManyByIDsNullableAsync(ids),
    verify: (users) => {
      assert.equal(users.size, ids.length);
      for (const id of ids) {
        const user = users.get(id);
        if (existingIDSet.has(id)) {
          assert.equal(user?.getID(), id);
        } else {
          assert.equal(user, null);
        }
      }
    },
  };
}

function deleteUserSteps(
  harness: Harness,
  user: BenchUserFields,
  expectedReviewerIDs: readonly (string | null)[],
): ScenarioSteps<BenchUserEntity, void> {
  return {
    restoreState: harness.saveState(),
    createInput: () => createUserEntity(harness.createViewerContext(), user),
    run: (entity) => BenchUserEntity.deleter(entity).deleteAsync(),
    verify: () => {
      const users = harness.database.getRows(benchUserConfiguration.tableName);
      const items = harness.database.getRows(benchItemConfiguration.tableName);
      assert.ok(users.every(({ id }) => id !== user.id));
      assert.deepEqual(
        items.map(({ reviewerId }) => reviewerId),
        expectedReviewerIDs,
      );
    },
  };
}

type SecondaryLoadParams = { email: string; region: string };

class BenchUserSecondaryCacheLoader extends EntitySecondaryCacheLoader<
  SecondaryLoadParams,
  BenchUserFields,
  'id',
  ViewerContext,
  BenchUserEntity,
  BenchPrivacyPolicy<BenchUserFields, BenchUserEntity>
> {
  constructor(private readonly harness: Harness) {
    super(
      new LocalMemorySecondaryEntityCache(benchUserConfiguration, new Map()),
      EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(
        BenchUserEntity,
        harness.createViewerContext(),
      ),
    );
  }

  protected async fetchObjectsFromDatabaseAsync(
    loadParamsArray: readonly Readonly<SecondaryLoadParams>[],
  ): Promise<ReadonlyMap<Readonly<SecondaryLoadParams>, Readonly<BenchUserFields> | null>> {
    // Use a new viewer context, whose empty DataLoaders make a cache miss visible as I/O
    const users = await BenchUserEntity.loader(
      this.harness.createViewerContext(),
    ).loadManyByFieldEqualingManyAsync(
      'email',
      loadParamsArray.map(({ email }) => email),
    );
    return new Map(
      loadParamsArray.map((loadParams) => [
        loadParams,
        users.get(loadParams.email)?.[0]?.getAllDatabaseFields() ?? null,
      ]),
    );
  }
}

/** Creates an entity as if this viewer context had loaded it, without recording a load. */
function createUserEntity(viewerContext: ViewerContext, user: BenchUserFields): BenchUserEntity {
  return new BenchUserEntity({
    viewerContext,
    id: user.id,
    databaseFields: user,
    selectedFields: user,
  });
}

function seedUsers({ database }: Harness, count: number): [BenchUserFields, ...BenchUserFields[]] {
  const createUser = (index: number): BenchUserFields => ({
    id: createUUID(index),
    email: `user${index}@example.com`,
    name: `User ${index}`,
    createdAt: new Date(index),
  });
  const users: [BenchUserFields, ...BenchUserFields[]] = [createUser(0)];
  while (users.length < count) {
    users.push(createUser(users.length));
  }
  database.tables.set(benchUserConfiguration.tableName, users);
  return users;
}

const BENCH_ACTOR_KINDS: readonly BenchActorKind[] = ['regular', 'sso', 'robot', 'partner'];

function seedActors(
  { database }: Harness,
  count: number,
): [BenchActorFields, ...BenchActorFields[]] {
  const createActor = (index: number): BenchActorFields => {
    const kind = BENCH_ACTOR_KINDS[index % BENCH_ACTOR_KINDS.length]!;
    return {
      id: createUUID(index),
      kind,
      username: kind === 'robot' ? null : `actor_${index}`,
      email: kind === 'regular' || kind === 'partner' ? `actor${index}@example.com` : null,
    };
  };
  const actors: [BenchActorFields, ...BenchActorFields[]] = [createActor(0)];
  while (actors.length < count) {
    actors.push(createActor(actors.length));
  }
  database.tables.set(benchActorConfiguration.tableName, actors);
  return actors;
}

function seedItems({ database }: Harness, items: readonly Omit<BenchItemFields, 'id'>[]): void {
  database.tables.set(
    benchItemConfiguration.tableName,
    items.map((item, index) => ({ id: createUUID(index), ...item })),
  );
}

function createUUID(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

async function handleActorMismatchAsync<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch (e) {
    if (e instanceof BenchActorTypeMismatchError) {
      return null;
    }
    throw e;
  }
}

async function fanOutLoadActorByIDAsync(
  viewerContext: ViewerContext,
  id: string,
): Promise<BenchActorEntity | null> {
  const [regular, sso, robot, partner] = await Promise.all([
    handleActorMismatchAsync(
      BenchRegularActorEntity.loader(viewerContext).loadByIDNullableAsync(id),
    ),
    handleActorMismatchAsync(BenchSSOActorEntity.loader(viewerContext).loadByIDNullableAsync(id)),
    handleActorMismatchAsync(BenchRobotActorEntity.loader(viewerContext).loadByIDNullableAsync(id)),
    handleActorMismatchAsync(
      BenchPartnerActorEntity.loader(viewerContext).loadByIDNullableAsync(id),
    ),
  ]);
  return regular ?? sso ?? robot ?? partner;
}

async function fanOutLoadManyActorsByIDsAsync(
  viewerContext: ViewerContext,
  ids: readonly string[],
): Promise<ReadonlyMap<string, BenchActorEntity>> {
  const [regularMap, ssoMap, robotMap, partnerMap] = await Promise.all([
    BenchRegularActorEntity.loaderWithAuthorizationResults(
      viewerContext,
    ).loadManyByIDsNullableAsync(ids),
    BenchSSOActorEntity.loaderWithAuthorizationResults(viewerContext).loadManyByIDsNullableAsync(
      ids,
    ),
    BenchRobotActorEntity.loaderWithAuthorizationResults(viewerContext).loadManyByIDsNullableAsync(
      ids,
    ),
    BenchPartnerActorEntity.loaderWithAuthorizationResults(
      viewerContext,
    ).loadManyByIDsNullableAsync(ids),
  ]);
  const entities = new Map<string, BenchActorEntity>();
  const maps = [regularMap, ssoMap, robotMap, partnerMap];
  for (const id of ids) {
    for (const map of maps) {
      const entityResult = map.get(id);
      if (entityResult?.ok) {
        entities.set(id, entityResult.value);
        break;
      }
    }
  }
  return entities;
}
