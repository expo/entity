import { describe, expect, it } from '@jest/globals';
import { anyOfClass, anything, deepEqual, instance, mock, spy, verify, when } from 'ts-mockito';

import { EntityNonTransactionalQueryContext } from '../EntityQueryContext.ts';
import type { ISecondaryEntityCache } from '../EntitySecondaryCacheLoader.ts';
import { EntitySecondaryCacheLoader } from '../EntitySecondaryCacheLoader.ts';
import { ViewerContext } from '../ViewerContext.ts';
import type {
  SimpleTestEntityPrivacyPolicy,
  SimpleTestFields,
} from '../utils/__testfixtures__/SimpleTestEntity.ts';
import { SimpleTestEntity } from '../utils/__testfixtures__/SimpleTestEntity.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';

type TestLoadParams = { id: string };

class TestSecondaryRedisCacheLoader extends EntitySecondaryCacheLoader<
  TestLoadParams,
  SimpleTestFields,
  'id',
  ViewerContext,
  SimpleTestEntity,
  SimpleTestEntityPrivacyPolicy
> {
  protected async fetchObjectsFromDatabaseAsync(
    _loadParamsArray: readonly Readonly<TestLoadParams>[],
  ): Promise<ReadonlyMap<Readonly<TestLoadParams>, Readonly<SimpleTestFields>>> {
    // unused
    return new Map();
  }
}

describe(EntitySecondaryCacheLoader, () => {
  describe('loadManyAsync', () => {
    it('calls into secondary cache with correct params', async () => {
      const vc1 = new ViewerContext(createUnitTestEntityCompanionProvider());

      const createdEntity = await SimpleTestEntity.creator(vc1).createAsync();
      const loadParams = { id: createdEntity.getID() };

      const secondaryEntityCacheMock =
        mock<ISecondaryEntityCache<SimpleTestFields, TestLoadParams>>();
      when(
        secondaryEntityCacheMock.loadManyThroughAsync(deepEqual([loadParams]), anything()),
      ).thenResolve(new Map());
      const secondaryEntityCache = instance(secondaryEntityCacheMock);

      const secondaryCacheLoader = new TestSecondaryRedisCacheLoader(
        secondaryEntityCache,
        EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(SimpleTestEntity, vc1),
      );

      await secondaryCacheLoader.loadManyAsync([loadParams]);

      verify(
        secondaryEntityCacheMock.loadManyThroughAsync(deepEqual([loadParams]), anything()),
      ).once();
    });

    it('constructs and authorizes entities', async () => {
      const vc1 = new ViewerContext(createUnitTestEntityCompanionProvider());

      const createdEntity = await SimpleTestEntity.creator(vc1).createAsync();
      const loadParams = { id: createdEntity.getID() };

      const secondaryEntityCacheMock =
        mock<ISecondaryEntityCache<SimpleTestFields, TestLoadParams>>();
      when(
        secondaryEntityCacheMock.loadManyThroughAsync(deepEqual([loadParams]), anything()),
      ).thenResolve(new Map([[loadParams, createdEntity.getAllFields()]]));
      const secondaryEntityCache = instance(secondaryEntityCacheMock);

      const spiedPrivacyPolicy = spy(
        vc1.entityCompanionProvider.getCompanionForEntity(SimpleTestEntity).privacyPolicy,
      );
      const secondaryCacheLoader = new TestSecondaryRedisCacheLoader(
        secondaryEntityCache,
        EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(SimpleTestEntity, vc1),
      );

      const result = await secondaryCacheLoader.loadManyAsync([loadParams]);
      expect(result.get(loadParams)?.enforceValue().getID()).toEqual(createdEntity.getID());

      verify(
        spiedPrivacyPolicy.authorizeReadAsync(
          vc1,
          anyOfClass(EntityNonTransactionalQueryContext),
          anything(),
          anything(),
          anything(),
        ),
      ).once();
    });

    it('fills missing and undefined entries with null for sparse maps returned by fetchObjectsFromDatabaseAsync', async () => {
      const vc1 = new ViewerContext(createUnitTestEntityCompanionProvider());

      const createdEntity = await SimpleTestEntity.creator(vc1).createAsync();
      const foundParams: TestLoadParams = { id: createdEntity.getID() };
      const nullParams: TestLoadParams = { id: 'explicit-null' };
      const undefinedParams: TestLoadParams = { id: 'explicit-undefined' };
      const missingParams: TestLoadParams = { id: 'missing-key' };

      class SparseTestSecondaryCacheLoader extends EntitySecondaryCacheLoader<
        TestLoadParams,
        SimpleTestFields,
        'id',
        ViewerContext,
        SimpleTestEntity,
        SimpleTestEntityPrivacyPolicy
      > {
        protected async fetchObjectsFromDatabaseAsync(
          _loadParamsArray: readonly Readonly<TestLoadParams>[],
        ): Promise<
          ReadonlyMap<Readonly<TestLoadParams>, Readonly<SimpleTestFields> | null | undefined>
        > {
          return new Map<Readonly<TestLoadParams>, Readonly<SimpleTestFields> | null | undefined>([
            [foundParams, createdEntity.getAllFields()],
            [nullParams, null],
            [undefinedParams, undefined],
          ]);
        }
      }

      let normalizedMapFromFetcher: ReadonlyMap<
        Readonly<TestLoadParams>,
        Readonly<SimpleTestFields> | null
      > | null = null;
      const passThroughCache: ISecondaryEntityCache<SimpleTestFields, TestLoadParams> = {
        async loadManyThroughAsync(loadParamsArray, fetcher) {
          normalizedMapFromFetcher = await fetcher(loadParamsArray);
          return normalizedMapFromFetcher;
        },
        async invalidateManyAsync() {},
      };

      const secondaryCacheLoader = new SparseTestSecondaryCacheLoader(
        passThroughCache,
        EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(SimpleTestEntity, vc1),
      );

      const loadParamsArray = [foundParams, nullParams, undefinedParams, missingParams];
      const result = await secondaryCacheLoader.loadManyAsync(loadParamsArray);

      expect(normalizedMapFromFetcher).not.toBeNull();
      expect(normalizedMapFromFetcher!.size).toBe(4);
      expect(normalizedMapFromFetcher!.get(foundParams)).toEqual(createdEntity.getAllFields());
      expect(normalizedMapFromFetcher!.has(nullParams)).toBe(true);
      expect(normalizedMapFromFetcher!.get(nullParams)).toBeNull();
      expect(normalizedMapFromFetcher!.has(undefinedParams)).toBe(true);
      expect(normalizedMapFromFetcher!.get(undefinedParams)).toBeNull();
      expect(normalizedMapFromFetcher!.has(missingParams)).toBe(true);
      expect(normalizedMapFromFetcher!.get(missingParams)).toBeNull();

      expect(result.size).toBe(4);
      expect(result.get(foundParams)?.enforceValue().getID()).toEqual(createdEntity.getID());
      expect(result.has(nullParams)).toBe(true);
      expect(result.get(nullParams)).toBeNull();
      expect(result.has(undefinedParams)).toBe(true);
      expect(result.get(undefinedParams)).toBeNull();
      expect(result.has(missingParams)).toBe(true);
      expect(result.get(missingParams)).toBeNull();
    });
  });

  describe('invalidateManyAsync', () => {
    it('calls invalidate on the secondary cache', async () => {
      const vc1 = new ViewerContext(createUnitTestEntityCompanionProvider());

      const createdEntity = await SimpleTestEntity.creator(vc1).createAsync();
      const loadParams = { id: createdEntity.getID() };

      const secondaryEntityCacheMock =
        mock<ISecondaryEntityCache<SimpleTestFields, TestLoadParams>>();
      const secondaryEntityCache = instance(secondaryEntityCacheMock);
      const secondaryCacheLoader = new TestSecondaryRedisCacheLoader(
        secondaryEntityCache,
        EntitySecondaryCacheLoader.getConstructionUtilsForEntityClass(SimpleTestEntity, vc1),
      );
      await secondaryCacheLoader.invalidateManyAsync([loadParams]);

      verify(secondaryEntityCacheMock.invalidateManyAsync(deepEqual([loadParams]))).once();
    });
  });
});
