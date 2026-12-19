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
import { describe, expect, it } from '@jest/globals';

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

  it('produces identical cache keys regardless of loadParams property insertion order', async () => {
    type Params = { a: number; b?: { x: number; y: number }; c?: string };
    const cache = new LocalMemorySecondaryEntityCache<LocalMemoryTestEntityFields, 'id', Params>(
      localMemoryTestEntityConfiguration,
      createTTLCache<LocalMemoryTestEntityFields>(),
    );

    let fetchCount = 0;
    const flat1: Params = { a: 1, c: 'hi' };
    const flat2: Params = { c: 'hi', a: 1 };
    const p1: Params = { a: 1, b: { x: 10, y: 20 } };
    const p2: Params = { b: { y: 20, x: 10 }, a: 1 };

    await cache.loadManyThroughAsync([flat1, p1], async () => {
      fetchCount++;
      return new Map<Params, LocalMemoryTestEntityFields>([
        [flat1, { id: 'e0', name: 'flat-v1' }],
        [p1, { id: 'e1', name: 'v1' }],
      ]);
    });
    expect(fetchCount).toBe(1);

    // Loading with reordered keys hits cache on both flat and nested params
    const hit = await cache.loadManyThroughAsync([flat2, p2], async () => {
      fetchCount++;
      return new Map<Params, LocalMemoryTestEntityFields>([
        [flat2, { id: 'e0', name: 'flat-v2' }],
        [p2, { id: 'e1', name: 'v2' }],
      ]);
    });
    expect(fetchCount).toBe(1);
    expect(hit.get(flat2)?.name).toBe('flat-v1');
    expect(hit.get(p2)?.name).toBe('v1');

    // Invalidating with reordered keys evicts the original entries
    await cache.invalidateManyAsync([flat2, p2]);
    const afterInvalidation = await cache.loadManyThroughAsync([flat1, p1], async () => {
      fetchCount++;
      return new Map<Params, LocalMemoryTestEntityFields>([
        [flat1, { id: 'e0', name: 'flat-v2' }],
        [p1, { id: 'e1', name: 'v2' }],
      ]);
    });
    expect(fetchCount).toBe(2);
    expect(afterInvalidation.get(flat1)?.name).toBe('flat-v2');
    expect(afterInvalidation.get(p1)?.name).toBe('v2');
  });

  it('distinguishes boxed primitives and handles sparse arrays cleanly', async () => {
    const cache = new LocalMemorySecondaryEntityCache<
      LocalMemoryTestEntityFields,
      'id',
      Record<string, unknown>
    >(localMemoryTestEntityConfiguration, createTTLCache<LocalMemoryTestEntityFields>());

    const pNum1 = { a: new Number(1) };
    const pNum2 = { a: new Number(2) };
    const pBoxedStr = { a: new String('ab') };
    const pObj = { a: { 0: 'a', 1: 'b' } };
    const sparse: (number | undefined)[] = [];
    sparse[0] = 1;
    sparse[2] = 3;
    const pSparse = { a: sparse };
    const pDense = { a: [1, null, 3] };

    await cache.loadManyThroughAsync([pNum1, pBoxedStr, pSparse], async () => {
      return new Map<Record<string, unknown>, LocalMemoryTestEntityFields>([
        [pNum1, { id: 'e1', name: 'num1' }],
        [pBoxedStr, { id: 'e2', name: 'str' }],
        [pSparse, { id: 'e3', name: 'sparse' }],
      ]);
    });

    let missedForNum2AndObj = 0;
    const res = await cache.loadManyThroughAsync([pNum2, pObj, pDense], async (missing) => {
      missedForNum2AndObj = missing.length;
      return new Map(missing.map((m) => [m, null]));
    });
    expect(missedForNum2AndObj).toBe(2); // pNum2 and pObj miss; pDense matches pSparse JSON
    expect(res.get(pNum2)).toBeNull();
    expect(res.get(pObj)).toBeNull();
    expect(res.get(pDense)?.name).toBe('sparse');
  });
});
