import nullthrows from '@expo/nullthrows';
import { describe, expect, it } from '@jest/globals';

import type { AuthorizationResultBasedEntityLoader } from '../AuthorizationResultBasedEntityLoader.ts';
import type { EntityConstructionUtils } from '../EntityConstructionUtils.ts';
import { EntitySecondaryCacheLoader } from '../EntitySecondaryCacheLoader.ts';
import { GenericSecondaryEntityCache } from '../GenericSecondaryEntityCache.ts';
import type { IEntityGenericCacher } from '../IEntityGenericCacher.ts';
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
        });
      }
    }
    return cacheResults;
  }

  public async cacheManyAsync(objectMap: ReadonlyMap<string, Readonly<TestFields>>): Promise<void> {
    for (const [key, item] of objectMap) {
      this.localMemoryCache.set(key, item);
    }
  }

  public async cacheDBMissesAsync(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      this.localMemoryCache.set(key, DOES_NOT_EXIST);
    }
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

  it('handles duplicate loadParams and distinct objects mapping to the same cache key', async () => {
    const viewerContext = new ViewerContext(createUnitTestEntityCompanionProvider());
    const createdEntity = await TestEntity.creator(viewerContext)
      .setField('intField', 7)
      .createAsync();

    const secondaryCacheLoader = new TestSecondaryCacheLoader(
      new TestSecondaryEntityCache(
        new TestGenericCacher(),
        (params) => `intValue.${params.intValue}`,
      ),
      EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(TestEntity, viewerContext),
      TestEntity.loaderWithAuthorizationResults(viewerContext),
    );

    const p1 = { intValue: 7 };
    const p2 = { intValue: 7 };
    const results = await secondaryCacheLoader.loadManyAsync([p1, p2, p1]);
    expect(results.get(p1)?.enforceValue().getID()).toBe(createdEntity.getID());
    expect(results.get(p2)?.enforceValue().getID()).toBe(createdEntity.getID());
    expect(secondaryCacheLoader.databaseLoadCount).toBe(1);
  });
});
