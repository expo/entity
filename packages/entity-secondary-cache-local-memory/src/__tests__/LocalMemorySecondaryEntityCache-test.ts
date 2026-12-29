import type {
  AuthorizationResultBasedEntityLoader,
  EntityCompanionDefinition,
  EntityConstructionUtils,
  IEntityMetricsAdapter,
} from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  Entity,
  EntityCompanionProvider,
  EntityConfiguration,
  EntityPrivacyPolicy,
  EntitySecondaryCacheLoader,
  mapMapAsync,
  NoOpEntityMetricsAdapter,
  StringField,
  UUIDField,
  ViewerContext,
} from '@expo/entity';
import type {
  ILocalMemoryCache,
  LocalMemoryCacheValue,
} from '@expo/entity-cache-adapter-local-memory';
import { LocalMemoryCacheAdapterProvider } from '@expo/entity-cache-adapter-local-memory';
import { StubDatabaseAdapterProvider, StubQueryContextProvider } from '@expo/entity-testing-utils';
import nullthrows from '@expo/nullthrows';
import { TTLCache } from '@isaacs/ttlcache';
import { describe, expect, it, jest } from '@jest/globals';

import { LocalMemorySecondaryEntityCache } from '../LocalMemorySecondaryEntityCache.ts';

export type LocalMemoryTestEntityFields = {
  id: string;
  name: string;
};

export default class LocalMemoryTestEntity extends Entity<
  LocalMemoryTestEntityFields,
  'id',
  ViewerContext
> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    LocalMemoryTestEntityFields,
    'id',
    ViewerContext,
    LocalMemoryTestEntity,
    LocalMemoryTestEntityPrivacyPolicy
  > {
    return {
      entityClass: LocalMemoryTestEntity,
      entityConfiguration: localMemoryTestEntityConfiguration,
      privacyPolicyClass: LocalMemoryTestEntityPrivacyPolicy,
    };
  }
}

export class LocalMemoryTestEntityPrivacyPolicy extends EntityPrivacyPolicy<
  LocalMemoryTestEntityFields,
  'id',
  ViewerContext,
  LocalMemoryTestEntity
> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<
      LocalMemoryTestEntityFields,
      'id',
      ViewerContext,
      LocalMemoryTestEntity
    >(),
  ];
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<
      LocalMemoryTestEntityFields,
      'id',
      ViewerContext,
      LocalMemoryTestEntity
    >(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<
      LocalMemoryTestEntityFields,
      'id',
      ViewerContext,
      LocalMemoryTestEntity
    >(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<
      LocalMemoryTestEntityFields,
      'id',
      ViewerContext,
      LocalMemoryTestEntity
    >(),
  ];
}

export const localMemoryTestEntityConfiguration = new EntityConfiguration<
  LocalMemoryTestEntityFields,
  'id'
>({
  idField: 'id',
  tableName: 'local_memory_test_entities',
  schema: {
    id: new UUIDField({
      columnName: 'id',
      cache: false,
    }),
    name: new StringField({
      columnName: 'name',
    }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'local-memory',
});

const queryContextProvider = new StubQueryContextProvider();

function createTTLCache<TFields extends Record<string, any>>(): ILocalMemoryCache<TFields> {
  return new TTLCache<string, LocalMemoryCacheValue<TFields>>({
    max: 10000,
    ttl: 10 * 1000, // convert to ms
    updateAgeOnGet: true,
  });
}

export const createTestEntityCompanionProvider = (
  metricsAdapter: IEntityMetricsAdapter = new NoOpEntityMetricsAdapter(),
): EntityCompanionProvider => {
  return new EntityCompanionProvider(
    metricsAdapter,
    new Map([
      [
        'postgres',
        {
          adapterProvider: new StubDatabaseAdapterProvider(),
          queryContextProvider,
        },
      ],
    ]),
    new Map([
      [
        'local-memory',
        {
          cacheAdapterProvider:
            LocalMemoryCacheAdapterProvider.createProviderWithCacheCreator(createTTLCache),
        },
      ],
    ]),
  );
};

class TestViewerContext extends ViewerContext {}

type TestLoadParams = { id: string };

const FAKE_ID = 'fake';

class TestSecondaryLocalMemoryCacheLoader extends EntitySecondaryCacheLoader<
  TestLoadParams,
  LocalMemoryTestEntityFields,
  'id',
  TestViewerContext,
  LocalMemoryTestEntity,
  LocalMemoryTestEntityPrivacyPolicy
> {
  public databaseLoadCount = 0;

  constructor(
    secondaryEntityCache: LocalMemorySecondaryEntityCache<
      LocalMemoryTestEntityFields,
      'id',
      TestLoadParams
    >,
    constructionUtils: EntityConstructionUtils<
      LocalMemoryTestEntityFields,
      'id',
      TestViewerContext,
      LocalMemoryTestEntity,
      LocalMemoryTestEntityPrivacyPolicy,
      keyof LocalMemoryTestEntityFields
    >,
    private readonly entityLoader: AuthorizationResultBasedEntityLoader<
      LocalMemoryTestEntityFields,
      'id',
      TestViewerContext,
      LocalMemoryTestEntity,
      LocalMemoryTestEntityPrivacyPolicy,
      keyof LocalMemoryTestEntityFields
    >,
  ) {
    super(secondaryEntityCache, constructionUtils);
  }

  protected async fetchObjectsFromDatabaseAsync(
    loadParamsArray: readonly Readonly<TestLoadParams>[],
  ): Promise<ReadonlyMap<Readonly<TestLoadParams>, Readonly<LocalMemoryTestEntityFields> | null>> {
    this.databaseLoadCount += loadParamsArray.length;

    const emptyMap = new Map(loadParamsArray.map((p) => [p, null]));
    return await mapMapAsync(emptyMap, async (_value, loadParams) => {
      if (loadParams.id === FAKE_ID) {
        return null;
      }
      return nullthrows(
        (await this.entityLoader.loadManyByFieldEqualingAsync('id', loadParams.id))[0],
      )
        .enforceValue()
        .getAllFields();
    });
  }
}

describe(LocalMemorySecondaryEntityCache, () => {
  it('Loads through secondary loader, caches, and invalidates', async () => {
    const viewerContext = new TestViewerContext(createTestEntityCompanionProvider());

    const createdEntity = await LocalMemoryTestEntity.creator(viewerContext)
      .setField('name', 'wat')
      .createAsync();

    const secondaryCacheLoader = new TestSecondaryLocalMemoryCacheLoader(
      new LocalMemorySecondaryEntityCache(
        localMemoryTestEntityConfiguration,
        createTTLCache<LocalMemoryTestEntityFields>(),
      ),
      EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(
        LocalMemoryTestEntity,
        viewerContext,
      ),
      LocalMemoryTestEntity.loaderWithAuthorizationResults(viewerContext),
    );

    const loadParams = { id: createdEntity.getID() };
    const results = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(nullthrows(results.get(loadParams)).enforceValue().getID()).toEqual(
      createdEntity.getID(),
    );

    expect(secondaryCacheLoader.databaseLoadCount).toEqual(1);

    const results2 = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(nullthrows(results2.get(loadParams)).enforceValue().getID()).toEqual(
      createdEntity.getID(),
    );

    expect(secondaryCacheLoader.databaseLoadCount).toEqual(1);

    await secondaryCacheLoader.invalidateManyAsync([loadParams]);

    const results3 = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(nullthrows(results3.get(loadParams)).enforceValue().getID()).toEqual(
      createdEntity.getID(),
    );

    expect(secondaryCacheLoader.databaseLoadCount).toEqual(2);
  });

  it('correctly handles uncached and unfetchable load params', async () => {
    const viewerContext = new TestViewerContext(createTestEntityCompanionProvider());

    const secondaryCacheLoader = new TestSecondaryLocalMemoryCacheLoader(
      new LocalMemorySecondaryEntityCache(
        localMemoryTestEntityConfiguration,
        createTTLCache<LocalMemoryTestEntityFields>(),
      ),
      EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(
        LocalMemoryTestEntity,
        viewerContext,
      ),
      LocalMemoryTestEntity.loaderWithAuthorizationResults(viewerContext),
    );

    const loadParams = { id: FAKE_ID };
    const results = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(results.size).toBe(1);
    expect(results.get(loadParams)).toBe(null);
  });

  it('shares a cache entry between load params that differ only in property order', async () => {
    const cache = createSecondaryEntityCache();
    const fetcher = createFetcher();
    const loadParams = [
      { a: 1, b: 2 },
      { a: 'x', b: null, list: ['1', '2'] },
      { nested: { a: 1, b: 2 }, z: 1 },
      { list: [{ a: 1, b: 2 }] },
    ];
    const reorderedLoadParams = [
      { b: 2, a: 1 },
      { list: ['1', '2'], b: null, a: 'x' },
      { z: 1, nested: Object.assign(Object.create(null), { b: 2, a: 1 }) },
      { list: [{ b: 2, a: 1 }] },
    ];

    // Loading one order populates the cache and loading the reordered keys hits those entries
    const initialResults = await cache.loadManyThroughAsync(loadParams, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toHaveLength(loadParams.length);
    const fields = loadParams.map((params) => nullthrows(initialResults.get(params)));
    expect(new Set(fields).size).toBe(loadParams.length);

    const reorderedResults = await cache.loadManyThroughAsync(reorderedLoadParams, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(reorderedLoadParams.map((params) => reorderedResults.get(params))).toEqual(fields);

    // Invalidating one order evicts the entry for the other
    await cache.invalidateManyAsync(reorderedLoadParams);
    await cache.loadManyThroughAsync(loadParams, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]![0]).toHaveLength(loadParams.length);
  });

  it('keeps separate cache entries for distinct values, Dates, class instances, and __proto__ keys', async () => {
    class Box {
      constructor(
        public readonly first: number,
        public readonly second: number,
      ) {}
    }

    const loadParams = [
      {},
      JSON.parse('{"__proto__":{"a":1}}'),
      JSON.parse('{"__proto__":{"a":2}}'),
      { at: new Date(0) },
      { at: new Date(1) },
      new Box(1, 2),
      new Box(2, 1),
    ];
    const results = await createSecondaryEntityCache().loadManyThroughAsync(
      loadParams,
      createFetcher(),
    );
    const fields = loadParams.map((params) => nullthrows(results.get(params)));
    expect(new Set(fields).size).toBe(loadParams.length);
  });

  it('calls toJSON on the original load params object', async () => {
    const toJSON = jest.fn(() => 'serialized');
    const loadParams = { b: 2, a: 1, toJSON };
    await createSecondaryEntityCache().loadManyThroughAsync([loadParams], createFetcher());
    expect(toJSON).toHaveBeenCalled();
    expect(toJSON.mock.contexts.every((context) => context === loadParams)).toBe(true);
  });

  it('isolates database adapter flavors that share a backing cache for hits, negative hits, and invalidations', async () => {
    const sharedStore = new Map<string, LocalMemoryCacheValue<LocalMemoryTestEntityFields>>();
    const makeConfig = (
      databaseAdapterFlavor: string,
    ): EntityConfiguration<LocalMemoryTestEntityFields, 'id'> =>
      new EntityConfiguration<LocalMemoryTestEntityFields, 'id'>({
        idField: 'id',
        tableName: 'shared_table',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          name: new StringField({ columnName: 'name' }),
        },
        databaseAdapterFlavor,
        cacheAdapterFlavor: 'local-memory',
      });

    const primaryCache = new LocalMemorySecondaryEntityCache<
      LocalMemoryTestEntityFields,
      'id',
      Record<string, number>
    >(makeConfig('primary'), sharedStore);
    const analyticsCache = new LocalMemorySecondaryEntityCache<
      LocalMemoryTestEntityFields,
      'id',
      Record<string, number>
    >(makeConfig('analytics'), sharedStore);

    const primaryFetcher = jest.fn(
      async (paramsList: readonly Record<string, number>[]) =>
        new Map<Record<string, number>, Readonly<LocalMemoryTestEntityFields> | null>(
          paramsList.map((params) => [
            params,
            params['a'] === 1 ? { id: 'primary-1', name: 'primary' } : null,
          ]),
        ),
    );
    const analyticsFetcher = jest.fn(
      async (paramsList: readonly Record<string, number>[]) =>
        new Map<Record<string, number>, Readonly<LocalMemoryTestEntityFields> | null>(
          paramsList.map((params) => [
            params,
            params['a'] === 1 ? { id: 'analytics-1', name: 'analytics' } : null,
          ]),
        ),
    );

    // Positive hits stay isolated across flavors even with reordered keys
    const primaryHit = await primaryCache.loadManyThroughAsync([{ a: 1, b: 2 }], primaryFetcher);
    const analyticsHit = await analyticsCache.loadManyThroughAsync(
      [{ b: 2, a: 1 }],
      analyticsFetcher,
    );
    expect(Array.from(primaryHit.values())).toEqual([{ id: 'primary-1', name: 'primary' }]);
    expect(Array.from(analyticsHit.values())).toEqual([{ id: 'analytics-1', name: 'analytics' }]);
    expect(primaryFetcher).toHaveBeenCalledTimes(1);
    expect(analyticsFetcher).toHaveBeenCalledTimes(1);

    // Invalidating one flavor does not evict the other
    await primaryCache.invalidateManyAsync([{ b: 2, a: 1 }]);
    const analyticsAfterPrimaryInvalidate = await analyticsCache.loadManyThroughAsync(
      [{ a: 1, b: 2 }],
      analyticsFetcher,
    );
    expect(Array.from(analyticsAfterPrimaryInvalidate.values())).toEqual([
      { id: 'analytics-1', name: 'analytics' },
    ]);
    expect(analyticsFetcher).toHaveBeenCalledTimes(1);

    // Negative hits stay isolated across flavors
    const missParam = { a: 2, b: 3 };
    const primaryMiss = await primaryCache.loadManyThroughAsync([missParam], primaryFetcher);
    expect(primaryMiss.get(missParam)).toBeNull();
    expect(primaryFetcher).toHaveBeenCalledTimes(2);
    const analyticsMiss = await analyticsCache.loadManyThroughAsync(
      [{ b: 3, a: 2 }],
      analyticsFetcher,
    );
    expect(Array.from(analyticsMiss.values())).toEqual([null]);
    expect(analyticsFetcher).toHaveBeenCalledTimes(2);
    await primaryCache.loadManyThroughAsync([{ b: 3, a: 2 }], primaryFetcher);
    expect(primaryFetcher).toHaveBeenCalledTimes(2);
  });
});

function createSecondaryEntityCache(): LocalMemorySecondaryEntityCache<
  LocalMemoryTestEntityFields,
  'id',
  object
> {
  return new LocalMemorySecondaryEntityCache(
    localMemoryTestEntityConfiguration,
    new Map<string, LocalMemoryCacheValue<LocalMemoryTestEntityFields>>(),
  );
}

function createFetcher(): jest.Mock<
  (loadParamsArray: readonly object[]) => Promise<ReadonlyMap<object, LocalMemoryTestEntityFields>>
> {
  return jest.fn(
    async (loadParamsArray) =>
      new Map(loadParamsArray.map((params, i) => [params, { id: `${i}`, name: 'test' }])),
  );
}
