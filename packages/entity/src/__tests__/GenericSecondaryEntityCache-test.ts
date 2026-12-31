import nullthrows from '@expo/nullthrows';
import { describe, expect, it, jest } from '@jest/globals';

import type { AuthorizationResultBasedEntityLoader } from '../AuthorizationResultBasedEntityLoader.ts';
import type { EntityConstructionUtils } from '../EntityConstructionUtils.ts';
import { EntitySecondaryCacheLoader } from '../EntitySecondaryCacheLoader.ts';
import { GenericSecondaryEntityCache } from '../GenericSecondaryEntityCache.ts';
import type {
  EntityGenericCacherFillResult,
  IEntityGenericCacher,
} from '../IEntityGenericCacher.ts';
import { ViewerContext } from '../ViewerContext.ts';
import type { IEntityLoadKey, IEntityLoadValue } from '../internal/EntityLoadInterfaces.ts';
import type { CacheLoadResult } from '../internal/ReadThroughEntityCache.ts';
import { CacheStatus } from '../internal/ReadThroughEntityCache.ts';
import type { TestEntityPrivacyPolicy, TestFields } from '../utils/__testfixtures__/TestEntity.ts';
import { TestEntity } from '../utils/__testfixtures__/TestEntity.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';
import { mapMapAsync } from '../utils/collections/maps.ts';

type TestLoadParams = { intValue: number };

const DOES_NOT_EXIST = Symbol('doesNotExist');

class TestGenericCacher implements IEntityGenericCacher<TestFields, 'customIdField'> {
  private readonly localMemoryCache = new Map<
    string,
    Readonly<TestFields> | typeof DOES_NOT_EXIST
  >();

  public async loadManyAsync(
    keys: readonly string[],
  ): Promise<ReadonlyMap<string, CacheLoadResult<TestFields>>> {
    const cacheResults = new Map<string, CacheLoadResult<TestFields>>();
    for (const key of keys) {
      const cacheResult = this.localMemoryCache.get(key);
      if (cacheResult === DOES_NOT_EXIST) {
        cacheResults.set(key, {
          status: CacheStatus.NEGATIVE,
        });
      } else if (cacheResult) {
        cacheResults.set(key, {
          status: CacheStatus.HIT,
          item: cacheResult as unknown as TestFields,
        });
      } else {
        cacheResults.set(key, {
          status: CacheStatus.MISS,
          fillToken: undefined,
        });
      }
    }
    return cacheResults;
  }

  public async cacheHitsAndMissesAsync(
    objectMap: ReadonlyMap<string, Readonly<TestFields>>,
    missKeys: readonly string[],
    _fillTokens: ReadonlyMap<string, unknown> | undefined,
  ): Promise<EntityGenericCacherFillResult> {
    for (const [key, item] of objectMap) {
      this.localMemoryCache.set(key, item);
    }
    for (const key of missKeys) {
      this.localMemoryCache.set(key, DOES_NOT_EXIST);
    }
    return { skippedCacheKeys: [] };
  }

  public async invalidateManyAsync(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      this.localMemoryCache.delete(key);
    }
  }

  makeCacheKeyForStorage<
    TLoadKey extends IEntityLoadKey<TestFields, 'customIdField', TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(_key: TLoadKey, _value: TLoadValue): string {
    throw new Error('Method not used by this test.');
  }

  makeCacheKeysForInvalidation<
    TLoadKey extends IEntityLoadKey<TestFields, 'customIdField', TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(_key: TLoadKey, _value: TLoadValue): readonly string[] {
    throw new Error('Method not used by this test.');
  }
}

class TestSecondaryEntityCache<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TLoadParams,
> extends GenericSecondaryEntityCache<TFields, TIDField, TLoadParams> {}

class TestSecondaryCacheLoader extends EntitySecondaryCacheLoader<
  TestLoadParams,
  TestFields,
  'customIdField',
  ViewerContext,
  TestEntity,
  TestEntityPrivacyPolicy
> {
  public databaseLoadCount = 0;

  constructor(
    secondaryEntityCache: TestSecondaryEntityCache<TestFields, 'customIdField', TestLoadParams>,
    constructionUtils: EntityConstructionUtils<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      TestEntityPrivacyPolicy,
      keyof TestFields
    >,
    private readonly entityLoader: AuthorizationResultBasedEntityLoader<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      TestEntityPrivacyPolicy,
      keyof TestFields
    >,
  ) {
    super(secondaryEntityCache, constructionUtils);
  }

  protected override async fetchObjectsFromDatabaseAsync(
    loadParamsArray: readonly Readonly<TestLoadParams>[],
  ): Promise<ReadonlyMap<Readonly<Readonly<TestLoadParams>>, Readonly<TestFields> | null>> {
    this.databaseLoadCount += loadParamsArray.length;

    const emptyMap = new Map(loadParamsArray.map((p) => [p, null]));
    return await mapMapAsync(emptyMap, async (_value, loadParams) => {
      return (
        (await this.entityLoader.loadManyByFieldEqualingAsync('intField', loadParams.intValue))[0]
          ?.enforceValue()
          ?.getAllFields() ?? null
      );
    });
  }
}

describe(GenericSecondaryEntityCache, () => {
  it('Loads through secondary loader, caches, and invalidates', async () => {
    const viewerContext = new ViewerContext(createUnitTestEntityCompanionProvider());

    const createdEntity = await TestEntity.creator(viewerContext)
      .setField('intField', 1)
      .createAsync();

    const secondaryCacheLoader = new TestSecondaryCacheLoader(
      new TestSecondaryEntityCache(
        new TestGenericCacher(),
        (params) => `intValue.${params.intValue}`,
      ),
      EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(TestEntity, viewerContext),
      TestEntity.loaderWithAuthorizationResults(viewerContext),
    );

    const loadParams = { intValue: 1 };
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
    const viewerContext = new ViewerContext(createUnitTestEntityCompanionProvider());

    const secondaryCacheLoader = new TestSecondaryCacheLoader(
      new TestSecondaryEntityCache(
        new TestGenericCacher(),
        (params) => `intValue.${params.intValue}`,
      ),
      EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(TestEntity, viewerContext),
      TestEntity.loaderWithAuthorizationResults(viewerContext),
    );

    const loadParams = { intValue: 2 };
    const results = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(results.size).toBe(1);
    expect(results.get(loadParams)).toBe(null);
    expect(secondaryCacheLoader.databaseLoadCount).toEqual(1);

    // second call should be served from the negative cache and still return null
    const results2 = await secondaryCacheLoader.loadManyAsync([loadParams]);
    expect(results2.size).toBe(1);
    expect(results2.get(loadParams)).toBe(null);
    expect(secondaryCacheLoader.databaseLoadCount).toEqual(1);
  });

  it('keeps results matched when the caller mutates loadParamsArray while loading', async () => {
    const makeFields = (intField: number): TestFields => ({
      customIdField: `id-${intField}`,
      testIndexedField: `unique-${intField}`,
      stringField: 'hello',
      intField,
      dateField: new Date(),
      nullableField: null,
    });
    const fieldsA = makeFields(1);
    const fieldsB = makeFields(2);
    const paramsA = { intValue: 1 };
    const paramsB = { intValue: 2 };
    const params = [paramsA, paramsB];

    let resolveLoad!: (value: ReadonlyMap<string, CacheLoadResult<TestFields>>) => void;
    class DeferredCacher extends TestGenericCacher {
      public override loadManyAsync(): Promise<ReadonlyMap<string, CacheLoadResult<TestFields>>> {
        return new Promise((resolve) => {
          resolveLoad = resolve;
        });
      }
    }

    const secondaryEntityCache = new TestSecondaryEntityCache<
      TestFields,
      'customIdField',
      TestLoadParams
    >(new DeferredCacher(), (p) => `intValue.${p.intValue}`);

    const resultPromise = secondaryEntityCache.loadManyThroughAsync(params, async () => new Map());
    params.reverse();
    resolveLoad(
      new Map([
        ['intValue.1', { status: CacheStatus.HIT, item: fieldsA }],
        ['intValue.2', { status: CacheStatus.HIT, item: fieldsB }],
      ]),
    );

    const results = await resultPromise;
    expect(results.get(paramsA)).toBe(fieldsA);
    expect(results.get(paramsB)).toBe(fieldsB);
  });

  it('rejects an unexpected cache key even when cacheLoadResults matches the requested count', async () => {
    const fieldsA: TestFields = {
      customIdField: 'id-1',
      testIndexedField: 'unique-1',
      stringField: 'hello',
      intField: 1,
      dateField: new Date(),
      nullableField: null,
    };
    class ExtraKeyCacher extends TestGenericCacher {
      public override async loadManyAsync(): Promise<
        ReadonlyMap<string, CacheLoadResult<TestFields>>
      > {
        return new Map([
          ['intValue.1', { status: CacheStatus.HIT, item: fieldsA }],
          ['unexpected', { status: CacheStatus.HIT, item: fieldsA }],
        ]);
      }
    }

    const secondaryEntityCache = new TestSecondaryEntityCache<
      TestFields,
      'customIdField',
      TestLoadParams
    >(new ExtraKeyCacher(), (p) => `intValue.${p.intValue}`);

    await expect(
      secondaryEntityCache.loadManyThroughAsync(
        [{ intValue: 1 }, { intValue: 2 }],
        async () => new Map(),
      ),
    ).rejects.toThrow('load params should be in cache key map');
  });

  it('rejects duplicate cache keys before querying the cacher or fetcher', async () => {
    const cacher = new TestGenericCacher();
    const loadManySpy = jest.spyOn(cacher, 'loadManyAsync');
    const fetcher = jest.fn(async () => new Map<Readonly<TestLoadParams>, Readonly<TestFields>>());
    const secondaryEntityCache = new TestSecondaryEntityCache<
      TestFields,
      'customIdField',
      TestLoadParams
    >(cacher, (p) => `intValue.${p.intValue}`);

    const sameParams = { intValue: 1 };
    await expect(
      secondaryEntityCache.loadManyThroughAsync([sameParams, sameParams], fetcher),
    ).rejects.toThrow(/duplicate cache keys/);
    await expect(
      secondaryEntityCache.loadManyThroughAsync([{ intValue: 1 }, { intValue: 1 }], fetcher),
    ).rejects.toThrow(/duplicate cache keys/);
    expect(loadManySpy).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('gives the cacher the fill tokens of its load', async () => {
    const cacher = new TestGenericCacher();
    jest.spyOn(cacher, 'loadManyAsync').mockImplementation(async (keys) => {
      return new Map(
        keys.map((key) => [key, { status: CacheStatus.MISS, fillToken: `${key}-token` }]),
      );
    });
    const cacheHitsAndMissesSpy = jest.spyOn(cacher, 'cacheHitsAndMissesAsync');
    const secondaryEntityCache = new TestSecondaryEntityCache<
      TestFields,
      'customIdField',
      TestLoadParams
    >(cacher, (p) => `intValue.${p.intValue}`);

    await secondaryEntityCache.loadManyThroughAsync([{ intValue: 1 }], async () => new Map());

    expect(cacheHitsAndMissesSpy).toHaveBeenCalledWith(
      new Map(),
      ['intValue.1'],
      new Map([['intValue.1', 'intValue.1-token']]),
    );
  });

  it('combines hits and misses into one cacher call on mixed reads', async () => {
    const cacher = new TestGenericCacher();
    const cacheWriteCalls: [ReadonlyMap<string, Readonly<TestFields>>, readonly string[]][] = [];
    const originalCacheHitsAndMisses = cacher.cacheHitsAndMissesAsync.bind(cacher);
    cacher.cacheHitsAndMissesAsync = async (objectMap, missKeys, fillTokens) => {
      cacheWriteCalls.push([objectMap, missKeys]);
      return await originalCacheHitsAndMisses(objectMap, missKeys, fillTokens);
    };

    const fieldsA: TestFields = {
      customIdField: 'id-1',
      testIndexedField: 'unique-1',
      stringField: 'hello',
      intField: 1,
      dateField: new Date(),
      nullableField: null,
    };
    const secondaryEntityCache = new TestSecondaryEntityCache<
      TestFields,
      'customIdField',
      TestLoadParams
    >(cacher, (p) => `intValue.${p.intValue}`);

    const paramsHit = { intValue: 1 };
    const paramsMiss = { intValue: 2 };
    const results = await secondaryEntityCache.loadManyThroughAsync(
      [paramsHit, paramsMiss],
      async () =>
        new Map<Readonly<TestLoadParams>, Readonly<TestFields> | null>([
          [paramsHit, fieldsA],
          [paramsMiss, null],
        ]),
    );
    expect(results.get(paramsHit)).toBe(fieldsA);
    expect(results.get(paramsMiss)).toBe(null);
    expect(cacheWriteCalls).toHaveLength(1);
    expect(cacheWriteCalls[0]![0].get('intValue.1')).toBe(fieldsA);
    expect(cacheWriteCalls[0]![1]).toEqual(['intValue.2']);
  });
});
