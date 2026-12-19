import type {
  AuthorizationResultBasedEntityLoader,
  EntityConstructionUtils,
  IEntityDatabaseAdapterProvider,
} from '@expo/entity';
import {
  EntityCompanionProvider,
  EntitySecondaryCacheLoader,
  getDatabaseFieldForEntityField,
} from '@expo/entity';
import type {
  ILocalMemoryCache,
  LocalMemoryCacheValue,
} from '@expo/entity-cache-adapter-local-memory';
import type { GenericRedisCacheContext } from '@expo/entity-cache-adapter-redis';
import {
  RedisCacheAdapterProvider,
  RedisCacheInvalidationStrategy,
} from '@expo/entity-cache-adapter-redis';
import { entityField, sql, SQLExpression } from '@expo/entity-database-adapter-knex';
import { LocalMemorySecondaryEntityCache } from '@expo/entity-secondary-cache-local-memory';
import assert from 'node:assert/strict';

import {
  CountingInMemoryRedisClient,
  CountingMetricsAdapter,
  CountingStubPostgresDatabaseAdapterProvider,
  InMemoryQueryContextProvider,
} from './counters.ts';
import type { BenchItemFields, BenchUserFields } from './entities.ts';
import {
  BenchUserEntity,
  BenchUserPrivacyPolicy,
  BenchViewerContext,
  benchUserConfiguration,
} from './entities.ts';

export interface BenchmarkHarness {
  readonly redisClient: CountingInMemoryRedisClient;
  readonly dbProvider: CountingStubPostgresDatabaseAdapterProvider;
  readonly metricsAdapter: CountingMetricsAdapter;
  createViewerContext(): BenchViewerContext;
}

export interface BenchmarkScenario<TPrepared = any, TResult = any> {
  readonly id: string;
  readonly name: string;
  /**
   * Stateful scenarios mutate Redis or Postgres state and must reset before every timed iteration.
   */
  readonly stateful: boolean;
  createHarness(): BenchmarkHarness;
  /**
   * Runs once to populate initial DB/Redis fixtures before timing starts.
   */
  seed(harness: BenchmarkHarness): Promise<void>;
  /**
   * Captures a fresh per-iteration input/context outside the timed region.
   */
  prepare(harness: BenchmarkHarness): TPrepared;
  /**
   * The single logical operation being timed and counted.
   */
  run(prepared: TPrepared, harness: BenchmarkHarness): Promise<TResult> | TResult;
  /**
   * Validates the operation produced the expected output so broken fixtures fail loudly.
   */
  verify(result: TResult, prepared: TPrepared): void;
}

function deterministicUuid(index: number): string {
  const hex = index.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
}

export function createBenchmarkHarness(): BenchmarkHarness {
  const redisClient = new CountingInMemoryRedisClient();
  const dbProvider = new CountingStubPostgresDatabaseAdapterProvider();
  const metricsAdapter = new CountingMetricsAdapter();
  const queryContextProvider = new InMemoryQueryContextProvider();

  const redisContext: GenericRedisCacheContext = {
    redisClient: redisClient.asRedisClient(),
    cacheKeyPrefix: 'bench-',
    cacheKeyDelimiter: ':',
    ttlSecondsPositive: 86400,
    ttlSecondsNegative: 600,
    invalidationConfig: {
      invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
    },
  };
  const cacheProvider = new RedisCacheAdapterProvider(redisContext);

  const databaseAdapterFlavors = new Map<
    string,
    {
      adapterProvider: IEntityDatabaseAdapterProvider;
      queryContextProvider: InMemoryQueryContextProvider;
    }
  >([
    [
      'postgres',
      {
        adapterProvider: dbProvider,
        queryContextProvider,
      },
    ],
  ]);

  const cacheAdapterFlavors = new Map([
    [
      'redis',
      {
        cacheAdapterProvider: cacheProvider,
      },
    ],
  ]);

  return {
    redisClient,
    dbProvider,
    metricsAdapter,
    createViewerContext(): BenchViewerContext {
      const companionProvider = new EntityCompanionProvider(
        metricsAdapter,
        databaseAdapterFlavors,
        cacheAdapterFlavors,
      );
      return new BenchViewerContext(companionProvider);
    },
  };
}

function seedUsersInDataStore(
  dbProvider: CountingStubPostgresDatabaseAdapterProvider,
  count: number,
): BenchUserFields[] {
  const users: BenchUserFields[] = [];
  const rows: Record<string, any>[] = [];
  const baseTime = Date.parse('2025-01-01T00:00:00.000Z');
  for (let i = 1; i <= count; i++) {
    const id = deterministicUuid(i);
    const email = `user${i}@example.com`;
    const createdAt = new Date(baseTime + i * 1000);
    users.push({ id, email, name: `User ${i}`, createdAt });
    rows.push({
      id,
      email,
      name: `User ${i}`,
      created_at: createdAt,
    });
  }
  dbProvider.dataStore.set('bench_users', rows);
  return users;
}

function seedItemsInDataStore(
  dbProvider: CountingStubPostgresDatabaseAdapterProvider,
  items: readonly BenchItemFields[],
): void {
  dbProvider.dataStore.set(
    'bench_items',
    items.map((item) => ({
      id: item.id,
      owner_id: item.ownerId,
      reviewer_id: item.reviewerId,
      title: item.title,
      rank: item.rank,
    })),
  );
}

class InMemoryLocalCache<
  TFields extends Record<string, any>,
> implements ILocalMemoryCache<TFields> {
  private readonly map = new Map<string, LocalMemoryCacheValue<TFields>>();

  public get(key: string): LocalMemoryCacheValue<TFields> | undefined {
    return this.map.get(key);
  }

  public set(key: string, value: LocalMemoryCacheValue<TFields>): void {
    this.map.set(key, value);
  }

  public delete(key: string): void {
    this.map.delete(key);
  }
}

type SecondaryLoadParams = { email: string; tier: number; region: string };

class BenchUserSecondaryCacheLoader extends EntitySecondaryCacheLoader<
  SecondaryLoadParams,
  BenchUserFields,
  'id',
  BenchViewerContext,
  BenchUserEntity,
  BenchUserPrivacyPolicy
> {
  constructor(
    secondaryEntityCache: LocalMemorySecondaryEntityCache<
      BenchUserFields,
      'id',
      SecondaryLoadParams
    >,
    constructionUtils: EntityConstructionUtils<
      BenchUserFields,
      'id',
      BenchViewerContext,
      BenchUserEntity,
      BenchUserPrivacyPolicy,
      keyof BenchUserFields
    >,
    private readonly entityLoader: AuthorizationResultBasedEntityLoader<
      BenchUserFields,
      'id',
      BenchViewerContext,
      BenchUserEntity,
      BenchUserPrivacyPolicy,
      keyof BenchUserFields
    >,
  ) {
    super(secondaryEntityCache, constructionUtils);
  }

  protected async fetchObjectsFromDatabaseAsync(
    loadParamsArray: readonly Readonly<SecondaryLoadParams>[],
  ): Promise<ReadonlyMap<Readonly<SecondaryLoadParams>, Readonly<BenchUserFields> | null>> {
    const result = new Map<Readonly<SecondaryLoadParams>, Readonly<BenchUserFields> | null>();
    const entities = await this.entityLoader.loadManyByFieldEqualingManyAsync(
      'email',
      loadParamsArray.map((p) => p.email),
    );
    for (const params of loadParamsArray) {
      const entity = entities.get(params.email)?.[0]?.value ?? null;
      result.set(params, entity ? entity.getAllDatabaseFields() : null);
    }
    return result;
  }
}

export function createBenchmarkScenarios(): readonly BenchmarkScenario<any, any>[] {
  const user1Id = deterministicUuid(1);
  const missingId = deterministicUuid(999999);

  // 1. DataLoader hit (warm per-request DataLoader; 0 Redis, 0 Postgres)
  let dlHitViewerContext: BenchViewerContext;
  const loadByIdDataLoaderHit: BenchmarkScenario<BenchViewerContext, BenchUserEntity> = {
    id: 'load-by-id-dataloader-hit',
    name: 'loadByID (DataLoader hit)',
    stateful: false,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 1);
      dlHitViewerContext = harness.createViewerContext();
      await BenchUserEntity.loader(dlHitViewerContext).loadByIDAsync(user1Id);
    },
    prepare() {
      return dlHitViewerContext;
    },
    run(vc) {
      return BenchUserEntity.loader(vc).loadByIDAsync(user1Id);
    },
    verify(entity) {
      assert.equal(entity.getID(), user1Id);
    },
  };

  // 2. Redis hit (fresh request, warm Redis; 1 MGET, 0 Postgres)
  const loadByIdRedisHit: BenchmarkScenario<BenchViewerContext, BenchUserEntity> = {
    id: 'load-by-id-redis-hit',
    name: 'loadByID (Redis hit)',
    stateful: false,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 1);
      const primerVc = harness.createViewerContext();
      await BenchUserEntity.loader(primerVc).loadByIDAsync(user1Id);
    },
    prepare(harness) {
      return harness.createViewerContext();
    },
    run(vc) {
      return BenchUserEntity.loader(vc).loadByIDAsync(user1Id);
    },
    verify(entity) {
      assert.equal(entity.getID(), user1Id);
    },
  };

  // 3. Redis negative hit (fresh request, cached absence in Redis; 1 MGET neg, 0 Postgres)
  const loadByIdRedisNegHit: BenchmarkScenario<BenchViewerContext, BenchUserEntity | null> = {
    id: 'load-by-id-redis-neg-hit',
    name: 'loadByID (Redis neg hit)',
    stateful: false,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 1);
      const primerVc = harness.createViewerContext();
      await BenchUserEntity.loader(primerVc).loadByIDNullableAsync(missingId);
    },
    prepare(harness) {
      return harness.createViewerContext();
    },
    run(vc) {
      return BenchUserEntity.loader(vc).loadByIDNullableAsync(missingId);
    },
    verify(entity) {
      assert.equal(entity, null);
    },
  };

  // 4. Redis miss -> Postgres hit -> Redis SET
  let missDbSnapshot: Map<string, Readonly<{ [key: string]: any }>[]>;
  const loadByIdRedisMiss: BenchmarkScenario<BenchViewerContext, BenchUserEntity> = {
    id: 'load-by-id-redis-miss',
    name: 'loadByID (Redis miss)',
    stateful: true,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 1);
      missDbSnapshot = harness.dbProvider.snapshotDataStore();
    },
    prepare(harness) {
      harness.redisClient.clearStore();
      harness.dbProvider.restoreDataStore(missDbSnapshot);
      return harness.createViewerContext();
    },
    run(vc) {
      return BenchUserEntity.loader(vc).loadByIDAsync(user1Id);
    },
    verify(entity) {
      assert.equal(entity.getID(), user1Id);
    },
  };

  // 5. Missing row (cold Redis -> 0-row Postgres SELECT -> Redis negative SET)
  let missingDbSnapshot: Map<string, Readonly<{ [key: string]: any }>[]>;
  const loadByIdMissingRow: BenchmarkScenario<BenchViewerContext, BenchUserEntity | null> = {
    id: 'load-by-id-missing-row',
    name: 'loadByID (missing row)',
    stateful: true,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 1);
      missingDbSnapshot = harness.dbProvider.snapshotDataStore();
    },
    prepare(harness) {
      harness.redisClient.clearStore();
      harness.dbProvider.restoreDataStore(missingDbSnapshot);
      return harness.createViewerContext();
    },
    run(vc) {
      return BenchUserEntity.loader(vc).loadByIDNullableAsync(missingId);
    },
    verify(entity) {
      assert.equal(entity, null);
    },
  };

  // 6. Batched loadMany of 100 IDs with 50% Redis hits / 50% misses
  let batch100Ids: string[] = [];
  let batch100RedisSnapshot: Map<string, string>;
  let batch100DbSnapshot: Map<string, Readonly<{ [key: string]: any }>[]>;
  const loadMany100HalfHit: BenchmarkScenario<
    BenchViewerContext,
    ReadonlyMap<string, BenchUserEntity>
  > = {
    id: 'load-many-100-half-hit',
    name: 'loadMany (100 IDs, 50% hit)',
    stateful: true,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      const users = seedUsersInDataStore(harness.dbProvider, 100);
      batch100Ids = users.map((u) => u.id);
      batch100DbSnapshot = harness.dbProvider.snapshotDataStore();
      const primerVc = harness.createViewerContext();
      await BenchUserEntity.loader(primerVc).loadManyByIDsAsync(batch100Ids.slice(0, 50));
      batch100RedisSnapshot = harness.redisClient.snapshotStore();
    },
    prepare(harness) {
      harness.redisClient.restoreStore(batch100RedisSnapshot);
      harness.dbProvider.restoreDataStore(batch100DbSnapshot);
      return harness.createViewerContext();
    },
    run(vc) {
      return BenchUserEntity.loader(vc).loadManyByIDsAsync(batch100Ids);
    },
    verify(result) {
      assert.equal(result.size, 100);
    },
  };

  // 7. Create with 2 cached keys (id + email)
  let createDbSnapshot: Map<string, Readonly<{ [key: string]: any }>[]>;
  const createTwoCachedKeys: BenchmarkScenario<BenchViewerContext, BenchUserEntity> = {
    id: 'create-two-cached-keys',
    name: 'create (2 cached keys)',
    stateful: true,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 1);
      createDbSnapshot = harness.dbProvider.snapshotDataStore();
    },
    prepare(harness) {
      harness.redisClient.clearStore();
      harness.dbProvider.restoreDataStore(createDbSnapshot);
      return harness.createViewerContext();
    },
    run(vc) {
      return BenchUserEntity.creator(vc)
        .setField('email', 'new@example.com')
        .setField('name', 'New User')
        .setField('createdAt', new Date('2025-02-01T00:00:00.000Z'))
        .createAsync();
    },
    verify(entity) {
      assert.equal(entity.getField('email'), 'new@example.com');
    },
  };

  // 8. Update entity with 2 cached keys (id + email), mutating non-cached name field
  let updateDbSnapshot: Map<string, Readonly<{ [key: string]: any }>[]>;
  let updateRedisSnapshot: Map<string, string>;
  let updateOriginalEntity: BenchUserEntity;
  const updateTwoCachedKeys: BenchmarkScenario<BenchUserEntity, BenchUserEntity> = {
    id: 'update-two-cached-keys',
    name: 'update (2 cached keys)',
    stateful: true,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 1);
      updateDbSnapshot = harness.dbProvider.snapshotDataStore();
      const primerVc = harness.createViewerContext();
      updateOriginalEntity = await BenchUserEntity.loader(primerVc).loadByIDAsync(user1Id);
      updateRedisSnapshot = harness.redisClient.snapshotStore();
    },
    prepare(harness) {
      harness.redisClient.restoreStore(updateRedisSnapshot);
      harness.dbProvider.restoreDataStore(updateDbSnapshot);
      const vc = harness.createViewerContext();
      // Attach entity to fresh request ViewerContext without adding a load to the timed op.
      return new BenchUserEntity({
        viewerContext: vc,
        id: updateOriginalEntity.getID(),
        databaseFields: updateOriginalEntity.getAllDatabaseFields(),
        selectedFields: updateOriginalEntity.getAllDatabaseFields(),
      });
    },
    run(entity) {
      return BenchUserEntity.updater(entity).setField('name', 'Updated Name').updateAsync();
    },
    verify(entity) {
      assert.equal(entity.getField('name'), 'Updated Name');
    },
  };

  // 9. Cascade delete (parent with 10 CASCADE_DELETE children)
  let cascade10DbSnapshot: Map<string, Readonly<{ [key: string]: any }>[]>;
  let cascade10RedisSnapshot: Map<string, string>;
  let cascade10Parent: BenchUserEntity;
  const cascadeDelete10Children: BenchmarkScenario<BenchUserEntity, void> = {
    id: 'cascade-delete-10-children',
    name: 'cascade delete (10 children)',
    stateful: true,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 1);
      const items: BenchItemFields[] = [];
      for (let i = 1; i <= 10; i++) {
        items.push({
          id: deterministicUuid(1000 + i),
          ownerId: user1Id,
          reviewerId: null,
          title: `Item ${i}`,
          rank: i,
        });
      }
      seedItemsInDataStore(harness.dbProvider, items);
      cascade10DbSnapshot = harness.dbProvider.snapshotDataStore();
      const primerVc = harness.createViewerContext();
      cascade10Parent = await BenchUserEntity.loader(primerVc).loadByIDAsync(user1Id);
      cascade10RedisSnapshot = harness.redisClient.snapshotStore();
    },
    prepare(harness) {
      harness.redisClient.restoreStore(cascade10RedisSnapshot);
      harness.dbProvider.restoreDataStore(cascade10DbSnapshot);
      const vc = harness.createViewerContext();
      return new BenchUserEntity({
        viewerContext: vc,
        id: cascade10Parent.getID(),
        databaseFields: cascade10Parent.getAllDatabaseFields(),
        selectedFields: cascade10Parent.getAllDatabaseFields(),
      });
    },
    run(parent) {
      return BenchUserEntity.deleter(parent).deleteAsync();
    },
    verify() {},
  };

  // 10. Cascade delete with mixed edges (5 CASCADE_DELETE + 5 SET_NULL items owned by another user)
  let cascadeMixedDbSnapshot: Map<string, Readonly<{ [key: string]: any }>[]>;
  let cascadeMixedRedisSnapshot: Map<string, string>;
  let cascadeMixedParent: BenchUserEntity;
  const cascadeDeleteMixedSetNull: BenchmarkScenario<BenchUserEntity, void> = {
    id: 'cascade-delete-mixed-set-null',
    name: 'cascade delete (5 + 5 SET_NULL)',
    stateful: true,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 2);
      const user2Id = deterministicUuid(2);
      const items: BenchItemFields[] = [];
      for (let i = 1; i <= 5; i++) {
        items.push({
          id: deterministicUuid(2000 + i),
          ownerId: user1Id,
          reviewerId: null,
          title: `Owned ${i}`,
          rank: i,
        });
      }
      for (let i = 1; i <= 5; i++) {
        items.push({
          id: deterministicUuid(3000 + i),
          ownerId: user2Id,
          reviewerId: user1Id,
          title: `Reviewed ${i}`,
          rank: i,
        });
      }
      seedItemsInDataStore(harness.dbProvider, items);
      cascadeMixedDbSnapshot = harness.dbProvider.snapshotDataStore();
      const primerVc = harness.createViewerContext();
      cascadeMixedParent = await BenchUserEntity.loader(primerVc).loadByIDAsync(user1Id);
      cascadeMixedRedisSnapshot = harness.redisClient.snapshotStore();
    },
    prepare(harness) {
      harness.redisClient.restoreStore(cascadeMixedRedisSnapshot);
      harness.dbProvider.restoreDataStore(cascadeMixedDbSnapshot);
      const vc = harness.createViewerContext();
      return new BenchUserEntity({
        viewerContext: vc,
        id: cascadeMixedParent.getID(),
        databaseFields: cascadeMixedParent.getAllDatabaseFields(),
        selectedFields: cascadeMixedParent.getAllDatabaseFields(),
      });
    },
    run(parent) {
      return BenchUserEntity.deleter(parent).deleteAsync();
    },
    verify() {},
  };

  // 11. Local-memory secondary cache hit (exercises SecondaryEntityCache key construction + hit path)
  let secondaryLoader: BenchUserSecondaryCacheLoader;
  const secondaryParams: SecondaryLoadParams = {
    email: 'user1@example.com',
    tier: 2,
    region: 'us-west',
  };
  const localMemorySecondaryHit: BenchmarkScenario<
    BenchUserSecondaryCacheLoader,
    BenchUserEntity | null
  > = {
    id: 'local-memory-secondary-hit',
    name: 'secondary cache (local hit)',
    stateful: false,
    createHarness: createBenchmarkHarness,
    async seed(harness) {
      seedUsersInDataStore(harness.dbProvider, 1);
      const vc = harness.createViewerContext();
      const localCache = new InMemoryLocalCache<BenchUserFields>();
      const secondaryCache = new LocalMemorySecondaryEntityCache<
        BenchUserFields,
        'id',
        SecondaryLoadParams
      >(benchUserConfiguration, localCache);
      secondaryLoader = new BenchUserSecondaryCacheLoader(
        secondaryCache,
        EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(BenchUserEntity, vc),
        BenchUserEntity.loaderWithAuthorizationResults(vc),
      );
      await secondaryLoader.loadManyAsync([secondaryParams]);
    },
    prepare() {
      return secondaryLoader;
    },
    async run(loader) {
      const results = await loader.loadManyAsync([secondaryParams]);
      const result = results.get(secondaryParams);
      return result ? result.enforceValue() : null;
    },
    verify(entity) {
      assert.equal(entity?.getID(), user1Id);
    },
  };

  // 12. Pure CPU: Knex SQLOperator fragment building (inArray + anyArray + coalesce)
  const idList = Array.from({ length: 20 }, (_, i) => deterministicUuid(i + 1));
  const getColumnForField = (fieldName: string): string =>
    getDatabaseFieldForEntityField(benchUserConfiguration, fieldName as keyof BenchUserFields);
  const sqlOperatorBuild: BenchmarkScenario<null, { sql: string; bindings: readonly unknown[] }> = {
    id: 'sql-operator-build',
    name: 'SQL builder (20-item IN + ANY)',
    stateful: false,
    createHarness: createBenchmarkHarness,
    async seed() {},
    prepare() {
      return null;
    },
    run() {
      const fragment = SQLExpression.and<BenchUserFields>(
        SQLExpression.inArray<BenchUserFields, 'id'>('id', idList),
        SQLExpression.anyArray<BenchUserFields, 'email'>('email', [
          'a@example.com',
          'b@example.com',
          'null',
        ]),
        SQLExpression.coalesce<BenchUserFields>(
          sql<BenchUserFields>`${entityField<BenchUserFields, 'name'>('name')}`,
          'anon',
        ).eq('User 1'),
      );
      return {
        sql: fragment.sql,
        bindings: fragment.getKnexBindings(getColumnForField),
      };
    },
    verify(compiled) {
      assert.ok(compiled.sql.length > 0);
      assert.ok(compiled.bindings.length > 0);
    },
  };

  return [
    loadByIdDataLoaderHit,
    loadByIdRedisHit,
    loadByIdRedisNegHit,
    loadByIdRedisMiss,
    loadByIdMissingRow,
    loadMany100HalfHit,
    createTwoCachedKeys,
    updateTwoCachedKeys,
    cascadeDelete10Children,
    cascadeDeleteMixedSetNull,
    localMemorySecondaryHit,
    sqlOperatorBuild,
  ];
}
