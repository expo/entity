import { describe, expect, jest, test } from '@jest/globals';

import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { UUIDField } from '../EntityFields.ts';
import type { EntityTriggerMutationInfo } from '../EntityMutationInfo.ts';
import { EntityMutationType } from '../EntityMutationInfo.ts';
import { EntityNonTransactionalMutationTrigger } from '../EntityMutationTriggerConfiguration.ts';
import { EntityMutatorFactory } from '../EntityMutatorFactory.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from '../EntityQueryContext.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { IncrementLoadCountEventType } from '../metrics/IEntityMetricsAdapter.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { TestEntity } from '../utils/__testfixtures__/TestEntity.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';

type BlahFields = {
  id: string;
};

class BlahEntityPrivacyPolicy extends EntityPrivacyPolicy<
  BlahFields,
  'id',
  ViewerContext,
  BlahEntity
> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<BlahFields, 'id', ViewerContext, BlahEntity>(),
  ];
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<BlahFields, 'id', ViewerContext, BlahEntity>(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<BlahFields, 'id', ViewerContext, BlahEntity>(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<BlahFields, 'id', ViewerContext, BlahEntity>(),
  ];
}

class BlahEntity extends Entity<BlahFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    BlahFields,
    'id',
    ViewerContext,
    BlahEntity,
    BlahEntityPrivacyPolicy
  > {
    return {
      entityClass: BlahEntity,
      entityConfiguration: new EntityConfiguration<BlahFields, 'id'>({
        idField: 'id',
        tableName: 'blah_table',
        schema: {
          id: new UUIDField({
            columnName: 'id',
            cache: true,
          }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
      privacyPolicyClass: BlahEntityPrivacyPolicy,
      mutationTriggers: {
        afterCommit: [new TestNonTransactionalMutationTrigger()],
      },
    };
  }
}

class TestNonTransactionalMutationTrigger extends EntityNonTransactionalMutationTrigger<
  BlahFields,
  'id',
  ViewerContext,
  BlahEntity
> {
  async executeAsync(
    viewerContext: ViewerContext,
    entity: BlahEntity,
    mutationInfo: EntityTriggerMutationInfo<BlahFields, 'id', ViewerContext, BlahEntity>,
  ): Promise<void> {
    if (mutationInfo.type === EntityMutationType.DELETE) {
      const entityLoaded = await BlahEntity.loader(viewerContext).loadByIDNullableAsync(
        entity.getID(),
      );
      if (entityLoaded) {
        throw new Error(
          'should not have been able to re-load the entity after delete. this means the cache has not been cleared',
        );
      }
    }
  }
}

describe(EntityMutatorFactory, () => {
  test('cache consistency with post-commit callbacks', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);

    // put it in cache
    const entity = await BlahEntity.creator(viewerContext).createAsync();
    const entityLoaded = await BlahEntity.loader(viewerContext).loadByIDAsync(entity.getID());

    await BlahEntity.deleter(entityLoaded).deleteAsync();
  });

  describe('update from an entity whose row has since changed', () => {
    async function updateStaleEntityAndVerifyLoadsAsync(
      viewerContext: ViewerContext,
      queryContext: EntityQueryContext,
    ): Promise<void> {
      const staleEntity = await TestEntity.creator(viewerContext, queryContext)
        .setField('testIndexedField', 'index-1')
        .setField('stringField', 'string-1')
        .createAsync();
      await TestEntity.updater(staleEntity, queryContext)
        .setField('testIndexedField', 'index-2')
        .updateAsync();

      const loader = TestEntity.loader(viewerContext, queryContext);
      const loadStringFieldByIndexAsync = async (): Promise<string | undefined> =>
        (await loader.loadByFieldEqualingAsync('testIndexedField', 'index-2'))?.getField(
          'stringField',
        );
      const existsByCompositeFieldAsync = async (stringField: string): Promise<boolean> =>
        (await loader.loadByCompositeFieldEqualingAsync(['stringField', 'testIndexedField'], {
          stringField,
          testIndexedField: 'index-2',
        })) !== null;

      // Cache the row by the keys it has before the next update and the key it has after
      expect(await loadStringFieldByIndexAsync()).toBe('string-1');
      expect(await existsByCompositeFieldAsync('string-1')).toBe(true);
      expect(await existsByCompositeFieldAsync('string-2')).toBe(false);

      await TestEntity.updater(staleEntity, queryContext)
        .setField('stringField', 'string-2')
        .updateAsync();

      expect(await loadStringFieldByIndexAsync()).toBe('string-2');
      expect(await existsByCompositeFieldAsync('string-1')).toBe(false);
      expect(await existsByCompositeFieldAsync('string-2')).toBe(true);
    }

    test('invalidates the keys of the current row outside a transaction', async () => {
      const viewerContext = new ViewerContext(createUnitTestEntityCompanionProvider());
      await updateStaleEntityAndVerifyLoadsAsync(
        viewerContext,
        viewerContext.getQueryContextForDatabaseAdapterFlavor('postgres'),
      );
    });

    test('invalidates the keys of the current row within a transaction', async () => {
      const viewerContext = new ViewerContext(createUnitTestEntityCompanionProvider());
      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          await updateStaleEntityAndVerifyLoadsAsync(viewerContext, queryContext);
        },
      );
    });
  });

  test('update keeps the reloaded entity in the DataLoader of the transaction', async () => {
    const metricsAdapter = new NoOpEntityMetricsAdapter();
    const viewerContext = new ViewerContext(createUnitTestEntityCompanionProvider(metricsAdapter));
    const entity = await TestEntity.creator(viewerContext)
      .setField('stringField', 'before')
      .createAsync();

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        await TestEntity.updater(entity, queryContext)
          .setField('stringField', 'after')
          .updateAsync();

        const loadCountSpy = jest.spyOn(metricsAdapter, 'incrementDataManagerLoadCount');
        const loadedEntity = await TestEntity.loader(viewerContext, queryContext).loadByIDAsync(
          entity.getID(),
        );
        expect(loadedEntity.getField('stringField')).toBe('after');
        expect(loadCountSpy).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: IncrementLoadCountEventType.DATABASE }),
        );
      },
    );
  });

  test('update invalidates caches when its reload fails but the transaction commits', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const entity = await TestEntity.creator(viewerContext)
      .setField('stringField', 'before')
      .createAsync();
    const cachedEntity = await TestEntity.loader(viewerContext).loadByIDAsync(entity.getID());
    expect(cachedEntity.getField('stringField')).toBe('before');

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const reloadError = new Error('reload failed');
        jest
          .spyOn(
            companionProvider.getCompanionForEntity(TestEntity).privacyPolicy,
            'authorizeReadAsync',
          )
          .mockRejectedValueOnce(reloadError);
        await expect(
          TestEntity.updater(entity, queryContext).setField('stringField', 'after').updateAsync(),
        ).rejects.toBe(reloadError);
      },
    );

    const loadedEntity = await TestEntity.loader(viewerContext).loadByIDAsync(entity.getID());
    expect(loadedEntity.getField('stringField')).toBe('after');
  });
});
