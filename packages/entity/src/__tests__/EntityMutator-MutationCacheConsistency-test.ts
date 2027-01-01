import { describe, expect, jest, test } from '@jest/globals';

import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityCompanionProvider } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { EntityEdgeDeletionBehavior } from '../EntityFieldDefinition.ts';
import { StringField, UUIDField } from '../EntityFields.ts';
import { EntityInvalidationUtils } from '../EntityInvalidationUtils.ts';
import type { EntityTriggerMutationInfo } from '../EntityMutationInfo.ts';
import { EntityMutationType } from '../EntityMutationInfo.ts';
import {
  EntityMutationTrigger,
  EntityNonTransactionalMutationTrigger,
} from '../EntityMutationTriggerConfiguration.ts';
import { EntityMutatorFactory } from '../EntityMutatorFactory.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityQueryContext, EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { InMemoryFullCacheStubCacheAdapterProvider } from '../utils/__testfixtures__/StubCacheAdapter.ts';
import { StubDatabaseAdapterProvider } from '../utils/__testfixtures__/StubDatabaseAdapterProvider.ts';
import { StubQueryContextProvider } from '../utils/__testfixtures__/StubQueryContextProvider.ts';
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
    ): Promise<string> {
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
      return staleEntity.getID();
    }

    test('invalidates the keys of the current row outside a transaction', async () => {
      const viewerContext = new ViewerContext(createUnitTestEntityCompanionProvider());
      await updateStaleEntityAndVerifyLoadsAsync(
        viewerContext,
        viewerContext.getQueryContextForDatabaseAdapterFlavor('postgres'),
      );
    });

    test('invalidates the keys of the current row within a transaction and keeps the reloaded ID cached', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const entityID = await updateStaleEntityAndVerifyLoadsAsync(viewerContext, queryContext);

          const databaseAdapter =
            companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator
              .databaseAdapter;
          const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
          const loadedEntity = await TestEntity.loader(viewerContext, queryContext).loadByIDAsync(
            entityID,
          );
          expect(loadedEntity.getField('stringField')).toBe('string-2');
          expect(fetchSpy).not.toHaveBeenCalled();
        },
      );
    });

    test('skips reload invalidation when unchanged and skips prior composite estimate when unneeded', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      const invalidateTxSpy = jest.spyOn(
        EntityInvalidationUtils.prototype,
        'invalidateFieldsListForTransaction',
      );
      const invalidateCommitSpy = jest.spyOn(
        EntityInvalidationUtils.prototype,
        'invalidateFieldsAsync',
      );
      try {
        const entity = await TestEntity.creator(viewerContext)
          .setField('testIndexedField', 'index-1')
          .setField('stringField', 'string-1')
          .setField('intField', 1)
          .setField('dateField', new Date(1000))
          .setField('nullableField', 'nullable-1')
          .createAsync();

        // Common case: reloaded row matches the updated fields, so no post-reload invalidation
        // runs (only the immediate pre-reload call and the post-commit call)
        invalidateTxSpy.mockClear();
        invalidateCommitSpy.mockClear();
        const updatedEntity = await TestEntity.updater(entity)
          .setField('stringField', 'string-2')
          .updateAsync();
        expect(invalidateTxSpy).toHaveBeenCalledTimes(2);
        expect(invalidateCommitSpy).toHaveBeenCalledTimes(1);
        expect(invalidateCommitSpy.mock.calls[0]).toHaveLength(2);

        // Concurrent change on an uncached field that does not pair with the updated field in any
        // composite key: invalidates the reloaded row without constructing fieldsBeforeUpdate
        await TestEntity.updater(updatedEntity).setField('dateField', new Date(2000)).updateAsync();
        invalidateTxSpy.mockClear();
        invalidateCommitSpy.mockClear();
        await TestEntity.updater(updatedEntity).setField('intField', 2).updateAsync();
        expect(invalidateTxSpy).toHaveBeenCalledTimes(3);
        expect(invalidateTxSpy.mock.calls[1]?.[1]).toHaveLength(1);
        expect(invalidateCommitSpy).toHaveBeenCalledTimes(1);
        expect(invalidateCommitSpy.mock.calls[0]).toHaveLength(3);

        // Database-side change to the updated field itself: invalidates the reloaded row without
        // constructing fieldsBeforeUpdate
        const latestEntity = await TestEntity.loader(viewerContext).loadByIDAsync(entity.getID());
        const databaseAdapter =
          companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator.databaseAdapter;
        const originalUpdateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
        jest
          .spyOn(databaseAdapter, 'updateAsync')
          .mockImplementationOnce(async (qc, idField, id, object) => {
            return await originalUpdateAsync(qc, idField, id, {
              ...object,
              stringField: 'string-normalized',
            });
          });
        invalidateTxSpy.mockClear();
        invalidateCommitSpy.mockClear();
        await TestEntity.updater(latestEntity).setField('stringField', 'string-3').updateAsync();
        expect(invalidateTxSpy).toHaveBeenCalledTimes(3);
        expect(invalidateTxSpy.mock.calls[1]?.[1]).toHaveLength(1);
        expect(invalidateCommitSpy).toHaveBeenCalledTimes(1);
        expect(invalidateCommitSpy.mock.calls[0]).toHaveLength(3);
      } finally {
        invalidateTxSpy.mockRestore();
        invalidateCommitSpy.mockRestore();
      }
    });
  });

  test('update still invalidates reloaded keys at commit if immediate transactional cleanup throws', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const staleEntity = await TestEntity.creator(viewerContext)
      .setField('testIndexedField', 'index-1')
      .setField('stringField', 'string-1')
      .createAsync();
    await TestEntity.updater(staleEntity).setField('testIndexedField', 'index-2').updateAsync();

    // Warm the shared cache under the concurrently modified key
    expect(
      (
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'testIndexedField',
          'index-2',
        )
      )?.getField('stringField'),
    ).toBe('string-1');

    // Omit returned prior columns so reload discovers the concurrently changed index and runs the
    // second (post-reload) immediate transactional cleanup call
    const { databaseAdapter, dataManager } =
      companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
    const origUpdate = databaseAdapter.updateAsync.bind(databaseAdapter);
    jest
      .spyOn(databaseAdapter, 'updateAsync')
      .mockImplementationOnce(async (qc, idField, id, obj) => {
        await origUpdate(qc, idField, id, obj, []);
        return {};
      });
    const cleanupError = new Error('transactional cleanup failed');
    const originalClear = dataManager.invalidateKeyValuePairsForTransaction.bind(dataManager);
    let callCount = 0;
    jest
      .spyOn(dataManager, 'invalidateKeyValuePairsForTransaction')
      .mockImplementation((qc, pairs) => {
        callCount += 1;
        if (callCount === 2) {
          throw cleanupError;
        }
        originalClear(qc, pairs);
      });

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        await expect(
          TestEntity.updater(staleEntity, queryContext)
            .setField('stringField', 'string-2')
            .updateAsync(),
        ).rejects.toBe(cleanupError);
      },
    );

    expect(
      (
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'testIndexedField',
          'index-2',
        )
      )?.getField('stringField'),
    ).toBe('string-2');
  });

  test('rolling back a nested transaction clears surviving parent DataLoaders across nesting levels', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const entity = await TestEntity.creator(viewerContext)
      .setField('stringField', 'initial')
      .createAsync();
    const dataManager =
      companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator.dataManager;
    const databaseAdapter =
      companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator.databaseAdapter;

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (outerQueryContext) => {
        // Warm parent DataLoader
        await TestEntity.loader(viewerContext, outerQueryContext).loadByIDAsync(entity.getID());

        // 1-level rollback with update through child and through parent while child is open
        for (const updateThroughParent of [false, true]) {
          await expect(
            outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
              const writeContext = updateThroughParent ? outerQueryContext : innerQueryContext;
              await TestEntity.updater(entity, writeContext)
                .setField('stringField', 'uncommitted')
                .updateAsync();
              // Parent reads while savepoint is open and caches uncommitted value
              await TestEntity.loader(viewerContext, outerQueryContext).loadByIDAsync(
                entity.getID(),
              );
              throw new Error('rollback child');
            }),
          ).rejects.toThrow('rollback child');

          const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
          await TestEntity.loader(viewerContext, outerQueryContext).loadByIDAsync(entity.getID());
          expect(fetchSpy).toHaveBeenCalledTimes(1);
          fetchSpy.mockRestore();
        }

        // 2-level rollback: grandchild commits into middle then middle rolls back, and middle
        // writes while grandchild is open and grandchild rolls back
        await expect(
          outerQueryContext.runInNestedTransactionAsync(async (middleQueryContext) => {
            await expect(
              middleQueryContext.runInNestedTransactionAsync(async () => {
                await TestEntity.updater(entity, middleQueryContext)
                  .setField('stringField', 'middle-during-grandchild')
                  .updateAsync();
                await TestEntity.loader(viewerContext, middleQueryContext).loadByIDAsync(
                  entity.getID(),
                );
                throw new Error('rollback grandchild');
              }),
            ).rejects.toThrow('rollback grandchild');

            const middleFetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
            await TestEntity.loader(viewerContext, middleQueryContext).loadByIDAsync(
              entity.getID(),
            );
            expect(middleFetchSpy).toHaveBeenCalledTimes(1);
            middleFetchSpy.mockRestore();

            await middleQueryContext.runInNestedTransactionAsync(async (grandchildQueryContext) => {
              await TestEntity.updater(entity, grandchildQueryContext)
                .setField('stringField', 'grandchild')
                .updateAsync();
            });
            await TestEntity.loader(viewerContext, outerQueryContext).loadByIDAsync(entity.getID());
            throw new Error('rollback middle');
          }),
        ).rejects.toThrow('rollback middle');

        const fetchSpy2 = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
        await TestEntity.loader(viewerContext, outerQueryContext).loadByIDAsync(entity.getID());
        expect(fetchSpy2).toHaveBeenCalledTimes(1);
        expect(dataManager['transactionalDataLoaders'].has(outerQueryContext.transactionId)).toBe(
          true,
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

  test('create invalidates cached keys when insertAsync writes before throwing even if builder is mutated or cleanup fails', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const { databaseAdapter, dataManager } =
      companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;

    // Prime negative cache on cacheable testIndexedField before insertAsync writes and throws
    expect(
      await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'testIndexedField',
        'created-key',
      ),
    ).toBeNull();
    const insertError = new Error('insert failed after write');
    const originalInsertAsync = databaseAdapter.insertAsync.bind(databaseAdapter);
    let markInsertStarted!: () => void;
    const insertStarted = new Promise<void>((resolve) => {
      markInsertStarted = resolve;
    });
    let releaseInsert!: () => void;
    const insertGate = new Promise<void>((resolve) => {
      releaseInsert = resolve;
    });
    const authorizeCreateSpy = jest.spyOn(
      companionProvider.getCompanionForEntity(TestEntity).privacyPolicy,
      'authorizeCreateAsync',
    );
    const boundInputs: Readonly<Partial<Record<string, unknown>>>[] = [];
    jest
      .spyOn(databaseAdapter, 'insertAsync')
      .mockImplementationOnce(async (qc, object) => {
        markInsertStarted();
        await insertGate;
        boundInputs.push({ ...object });
        await originalInsertAsync(qc, object);
        throw insertError;
      })
      .mockImplementationOnce(async (qc, object) => {
        await originalInsertAsync(qc, object);
        throw insertError;
      });

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const loader = TestEntity.loader(viewerContext, queryContext);
        expect(await loader.loadByFieldEqualingAsync('testIndexedField', 'created-key')).toBeNull();
        const creator = TestEntity.creator(viewerContext, queryContext).setField(
          'testIndexedField',
          'created-key',
        );
        const createPromise = creator.createAsync();
        const createSettled = createPromise.then(
          () => 'settled',
          () => 'settled',
        );
        // Mutating the builder right after dispatch and while insertAsync is paused must not
        // change what is authorized, written, or invalidated
        creator.setField('testIndexedField', 'mutated-immediately');
        try {
          const winner = await Promise.race([
            insertStarted.then(() => 'insertStarted'),
            createSettled,
          ]);
          expect(winner).toBe('insertStarted');
          creator.setField('testIndexedField', 'mutated-in-flight');
        } finally {
          releaseInsert();
          await Promise.allSettled([createPromise]);
        }
        await expect(createPromise).rejects.toBe(insertError);
        expect(authorizeCreateSpy.mock.calls[0]?.[3]?.getField('testIndexedField')).toBe(
          'created-key',
        );
        expect(boundInputs).toEqual([{ testIndexedField: 'created-key' }]);
        expect(
          (await loader.loadByFieldEqualingAsync('testIndexedField', 'created-key'))?.getField(
            'testIndexedField',
          ),
        ).toBe('created-key');
      },
    );
    expect(
      (
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'testIndexedField',
          'created-key',
        )
      )?.getField('testIndexedField'),
    ).toBe('created-key');

    // Write failure clears the entire live transaction tree directly without invoking keyed
    // serialization, preserves exact rejection identity (including non-Error rejections), and
    // still schedules post-commit invalidation for known supplied keys
    expect(
      await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'testIndexedField',
        'created-mask',
      ),
    ).toBeNull();
    const keyedCleanupSpy = jest.spyOn(dataManager, 'invalidateKeyValuePairsForTransaction');
    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (outerQueryContext) => {
        const outerLoader = TestEntity.loader(viewerContext, outerQueryContext);
        expect(
          await outerLoader.loadByFieldEqualingAsync('testIndexedField', 'created-mask'),
        ).toBeNull();
        await outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
          const innerLoader = TestEntity.loader(viewerContext, innerQueryContext);
          expect(
            await innerLoader.loadByFieldEqualingAsync('testIndexedField', 'created-mask'),
          ).toBeNull();
          keyedCleanupSpy.mockClear();
          await expect(
            TestEntity.creator(viewerContext, innerQueryContext)
              .setField('testIndexedField', 'created-mask')
              .createAsync(),
          ).rejects.toBe(insertError);
          expect(keyedCleanupSpy).not.toHaveBeenCalled();
          expect(
            (
              await innerLoader.loadByFieldEqualingAsync('testIndexedField', 'created-mask')
            )?.getField('testIndexedField'),
          ).toBe('created-mask');
        });
        expect(
          (
            await outerLoader.loadByFieldEqualingAsync('testIndexedField', 'created-mask')
          )?.getField('testIndexedField'),
        ).toBe('created-mask');
      },
    );
    keyedCleanupSpy.mockRestore();
    expect(
      (
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'testIndexedField',
          'created-mask',
        )
      )?.getField('testIndexedField'),
    ).toBe('created-mask');

    // Targeted local cleanup failure after a successful insert still clears the live transaction
    // tree, propagates the cleanup error, and invalidates the inserted row on commit
    expect(
      await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'testIndexedField',
        'created-cleanup-fail',
      ),
    ).toBeNull();
    const cleanupError = new Error('post-insert local cleanup failed');
    const failCleanupSpy = jest
      .spyOn(dataManager, 'invalidateKeyValuePairsForTransaction')
      .mockImplementationOnce(() => {
        throw cleanupError;
      });
    try {
      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const loader = TestEntity.loader(viewerContext, queryContext);
          expect(
            await loader.loadByFieldEqualingAsync('testIndexedField', 'created-cleanup-fail'),
          ).toBeNull();
          await expect(
            TestEntity.creator(viewerContext, queryContext)
              .setField('testIndexedField', 'created-cleanup-fail')
              .createAsync(),
          ).rejects.toBe(cleanupError);
          expect(
            (
              await loader.loadByFieldEqualingAsync('testIndexedField', 'created-cleanup-fail')
            )?.getField('testIndexedField'),
          ).toBe('created-cleanup-fail');
        },
      );
    } finally {
      failCleanupSpy.mockRestore();
    }
    expect(
      (
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'testIndexedField',
          'created-cleanup-fail',
        )
      )?.getField('testIndexedField'),
    ).toBe('created-cleanup-fail');
  });

  test('update invalidates old and new cached keys when updateAsync writes before throwing and ignores builder mutations in flight', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const { databaseAdapter } =
      companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
    const entity = await TestEntity.creator(viewerContext)
      .setField('testIndexedField', 'before-key')
      .createAsync();

    const expectKeysAsync = async (
      queryContext: EntityQueryContext | undefined,
      expected: { idFieldValue: string; oldKeyExists: boolean; newKeyExists: boolean },
    ): Promise<void> => {
      const loader = TestEntity.loader(viewerContext, queryContext);
      expect((await loader.loadByIDAsync(entity.getID())).getField('testIndexedField')).toBe(
        expected.idFieldValue,
      );
      expect(
        (await loader.loadByFieldEqualingAsync('testIndexedField', 'before-key'))?.getID() ?? null,
      ).toBe(expected.oldKeyExists ? entity.getID() : null);
      expect(
        (await loader.loadByFieldEqualingAsync('testIndexedField', 'after-key'))?.getID() ?? null,
      ).toBe(expected.newKeyExists ? entity.getID() : null);
    };

    // Prime both the existing key (hit) and the target key (negative hit) in shared cache
    await expectKeysAsync(undefined, {
      idFieldValue: 'before-key',
      oldKeyExists: true,
      newKeyExists: false,
    });

    const updateError = new Error('update failed after write');
    const originalUpdateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
    const boundInputs: Readonly<Partial<Record<string, unknown>>>[] = [];
    jest.spyOn(databaseAdapter, 'updateAsync').mockImplementationOnce(async (qc, f, id, obj) => {
      boundInputs.push({ ...obj });
      await originalUpdateAsync(qc, f, id, obj);
      throw updateError;
    });

    const privacyPolicy = companionProvider.getCompanionForEntity(TestEntity).privacyPolicy;
    const originalAuthorizeUpdateAsync = privacyPolicy.authorizeUpdateAsync.bind(privacyPolicy);
    let markAuthStarted!: () => void;
    const authStarted = new Promise<void>((resolve) => {
      markAuthStarted = resolve;
    });
    let releaseAuth!: () => void;
    const authGate = new Promise<void>((resolve) => {
      releaseAuth = resolve;
    });
    let authorizedIndexedField: string | null | undefined;
    jest
      .spyOn(privacyPolicy, 'authorizeUpdateAsync')
      .mockImplementationOnce(async (vc, qc, ctx, candidate, metrics) => {
        markAuthStarted();
        await authGate;
        authorizedIndexedField = candidate.getField('testIndexedField');
        return await originalAuthorizeUpdateAsync(vc, qc, ctx, candidate, metrics);
      });

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        await expectKeysAsync(queryContext, {
          idFieldValue: 'before-key',
          oldKeyExists: true,
          newKeyExists: false,
        });

        const updater = TestEntity.updater(entity, queryContext).setField(
          'testIndexedField',
          'after-key',
        );
        const updatePromise = updater.updateAsync();
        const updateSettled = updatePromise.then(
          () => 'settled',
          () => 'settled',
        );
        try {
          const winner = await Promise.race([authStarted.then(() => 'authStarted'), updateSettled]);
          expect(winner).toBe('authStarted');
          // Mutating the builder while authorization is paused must not alter authorization, SQL
          // bindings, or invalidation
          updater.setField('testIndexedField', 'mutated-in-flight');
        } finally {
          releaseAuth();
          await Promise.allSettled([updatePromise]);
        }
        await expect(updatePromise).rejects.toBe(updateError);
        // Mutating the builder after rejection must not alter the live post-commit list
        updater.setField('testIndexedField', 'mutated-before-commit');

        expect(authorizedIndexedField).toBe('after-key');
        expect(boundInputs).toEqual([{ testIndexedField: 'after-key' }]);
        await expectKeysAsync(queryContext, {
          idFieldValue: 'after-key',
          oldKeyExists: false,
          newKeyExists: true,
        });
      },
    );

    await expectKeysAsync(undefined, {
      idFieldValue: 'after-key',
      oldKeyExists: false,
      newKeyExists: true,
    });
  });

  test('update omits undefined assignments from predicted composite keys on reload, failed reload, and write-then-throw', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const { databaseAdapter } =
      companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
    const { privacyPolicy } = companionProvider.getCompanionForEntity(TestEntity);
    const entity = await TestEntity.creator(viewerContext)
      .setField('stringField', 'string-1')
      .setField('testIndexedField', 'index-1')
      .createAsync();

    // Mirror Knex, which drops keys assigned `undefined` from the SQL UPDATE statement
    const originalUpdateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
    const omitUndefined = (obj: Record<string, any>): Record<string, any> =>
      Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined));

    const invalidateTxSpy = jest.spyOn(
      EntityInvalidationUtils.prototype,
      'invalidateFieldsListForTransaction',
    );
    jest.spyOn(databaseAdapter, 'updateAsync').mockImplementationOnce(async (qc, f, id, obj) => {
      return await originalUpdateAsync(qc, f, id, omitUndefined(obj));
    });
    const updatedEntity = await TestEntity.updater(entity)
      .setField('stringField', 'string-2')
      .setField('testIndexedField', undefined as any)
      .updateAsync();
    // Reload matches the predicted fields once `undefined` is omitted, so no extra reload cleanup
    // runs (only immediate pre-reload cleanup + post-commit cleanup)
    expect(invalidateTxSpy).toHaveBeenCalledTimes(2);
    expect(updatedEntity.getField('testIndexedField')).toBe('index-1');
    invalidateTxSpy.mockRestore();

    // Failed reload on an unchanged row with an `undefined` assignment must still invalidate the
    // predicted composite key combining the updated stringField with the unchanged index
    expect(
      await TestEntity.loader(viewerContext).loadByCompositeFieldEqualingAsync(
        ['stringField', 'testIndexedField'],
        { stringField: 'string-3', testIndexedField: 'index-1' },
      ),
    ).toBeNull();
    const reloadError = new Error('reload failed');
    jest.spyOn(databaseAdapter, 'updateAsync').mockImplementationOnce(async (qc, f, id, obj) => {
      return await originalUpdateAsync(qc, f, id, omitUndefined(obj));
    });
    jest.spyOn(privacyPolicy, 'authorizeReadAsync').mockRejectedValueOnce(reloadError);
    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        await expect(
          TestEntity.updater(updatedEntity, queryContext)
            .setField('stringField', 'string-3')
            .setField('testIndexedField', undefined as any)
            .updateAsync(),
        ).rejects.toBe(reloadError);
      },
    );
    const reloadedAfterFail = await TestEntity.loader(
      viewerContext,
    ).loadByCompositeFieldEqualingAsync(['stringField', 'testIndexedField'], {
      stringField: 'string-3',
      testIndexedField: 'index-1',
    });
    expect(reloadedAfterFail?.getID()).toBe(entity.getID());

    // Write-then-throw with an `undefined` assignment must also invalidate the predicted composite
    expect(
      await TestEntity.loader(viewerContext).loadByCompositeFieldEqualingAsync(
        ['stringField', 'testIndexedField'],
        { stringField: 'string-4', testIndexedField: 'index-1' },
      ),
    ).toBeNull();
    const updateError = new Error('update failed after write');
    jest.spyOn(databaseAdapter, 'updateAsync').mockImplementationOnce(async (qc, f, id, obj) => {
      await originalUpdateAsync(qc, f, id, omitUndefined(obj));
      throw updateError;
    });

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        await expect(
          TestEntity.updater(reloadedAfterFail!, queryContext)
            .setField('stringField', 'string-4')
            .setField('testIndexedField', undefined as any)
            .updateAsync(),
        ).rejects.toBe(updateError);
      },
    );

    expect(
      (
        await TestEntity.loader(viewerContext).loadByCompositeFieldEqualingAsync(
          ['stringField', 'testIndexedField'],
          { stringField: 'string-4', testIndexedField: 'index-1' },
        )
      )?.getID(),
    ).toBe(entity.getID());
  });

  test('delete invalidates cached keys when deleteAsync writes before throwing or local cleanup throws', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const { databaseAdapter, dataManager } =
      companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
    const entity = await TestEntity.creator(viewerContext)
      .setField('testIndexedField', 'delete-key')
      .createAsync();

    expect(
      (
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'testIndexedField',
          'delete-key',
        )
      )?.getID(),
    ).toBe(entity.getID());

    const deleteError = new Error('delete failed after write');
    const originalDeleteAsync = databaseAdapter.deleteAsync.bind(databaseAdapter);
    jest.spyOn(databaseAdapter, 'deleteAsync').mockImplementationOnce(async (qc, f, id) => {
      await originalDeleteAsync(qc, f, id);
      throw deleteError;
    });

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const loader = TestEntity.loader(viewerContext, queryContext);
        expect(await loader.loadByIDNullableAsync(entity.getID())).not.toBeNull();
        expect(
          await loader.loadByFieldEqualingAsync('testIndexedField', 'delete-key'),
        ).not.toBeNull();
        await expect(TestEntity.deleter(entity, queryContext).deleteAsync()).rejects.toBe(
          deleteError,
        );
        expect(await loader.loadByIDNullableAsync(entity.getID())).toBeNull();
        expect(await loader.loadByFieldEqualingAsync('testIndexedField', 'delete-key')).toBeNull();
      },
    );

    expect(await TestEntity.loader(viewerContext).loadByIDNullableAsync(entity.getID())).toBeNull();
    expect(
      await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'testIndexedField',
        'delete-key',
      ),
    ).toBeNull();

    // Targeted local cleanup failure on a leaf delete clears the live transaction tree, preserves
    // the cleanup error, and still publishes post-commit invalidation
    const cleanupEntity = await TestEntity.creator(viewerContext)
      .setField('testIndexedField', 'delete-cleanup-key')
      .createAsync();
    expect(
      (
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'testIndexedField',
          'delete-cleanup-key',
        )
      )?.getID(),
    ).toBe(cleanupEntity.getID());
    const cleanupError = new Error('delete local cleanup failed');
    const cleanupSpy = jest
      .spyOn(dataManager, 'invalidateKeyValuePairsForTransaction')
      .mockImplementationOnce(() => {
        throw cleanupError;
      });
    try {
      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const loader = TestEntity.loader(viewerContext, queryContext);
          expect(await loader.loadByIDNullableAsync(cleanupEntity.getID())).not.toBeNull();
          await expect(TestEntity.deleter(cleanupEntity, queryContext).deleteAsync()).rejects.toBe(
            cleanupError,
          );
          expect(await loader.loadByIDNullableAsync(cleanupEntity.getID())).toBeNull();
        },
      );
    } finally {
      cleanupSpy.mockRestore();
    }
    expect(
      await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'testIndexedField',
        'delete-cleanup-key',
      ),
    ).toBeNull();
  });

  describe('RETURNING prior column invalidation', () => {
    const createDeferred = (): { promise: Promise<void>; resolve: () => void } => {
      let resolve!: () => void;
      const promise = new Promise<void>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const loadCompositeAsync = (
      viewerContext: ViewerContext,
      stringField: string,
      testIndexedField: string,
      queryContext?: EntityQueryContext,
    ): Promise<TestEntity | null> =>
      TestEntity.loader(viewerContext, queryContext).loadByCompositeFieldEqualingAsync(
        ['stringField', 'testIndexedField'],
        { stringField, testIndexedField },
      );

    test('invalidates concurrently written keys on stale update and delete, including two-writer intermediate composites and generated-column resets', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      // Stale update and stale delete evict concurrently written single and composite keys
      const stale = await TestEntity.creator(viewerContext)
        .setField('stringField', 's1')
        .setField('testIndexedField', 'i1')
        .createAsync();
      await TestEntity.updater(stale).setField('testIndexedField', 'i2').updateAsync();
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'i2'),
      ).not.toBeNull();
      await TestEntity.updater(stale).setField('testIndexedField', 'i3').updateAsync();
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'i2'),
      ).toBeNull();
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'i3'),
      ).not.toBeNull();
      await TestEntity.deleter(stale).deleteAsync();
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'i3'),
      ).toBeNull();

      // Both orders of two intervening writers ((a1,k1)->(a1,k2)->(a2,k2) and
      // (a1,k1)->(a2,k1)->(a2,k2)), plus generated-column reset and uncached (`cache: false`)
      // single-field staleness on update and delete
      for (const { tag, changeStringFirst, resetIndexToOriginal } of [
        { tag: 'idx-first', changeStringFirst: false, resetIndexToOriginal: false },
        { tag: 'gen-reset', changeStringFirst: false, resetIndexToOriginal: true },
        { tag: 'str-first', changeStringFirst: true, resetIndexToOriginal: false },
      ]) {
        const a1 = `${tag}-a1`;
        const a2 = `${tag}-a2`;
        const a3 = `${tag}-a3`;
        const k1 = `${tag}-k1`;
        const k2 = `${tag}-k2`;
        const entity = await TestEntity.creator(viewerContext)
          .setField('stringField', a1)
          .setField('testIndexedField', k1)
          .setField('intField', 1)
          .createAsync();
        const unrelated = await TestEntity.creator(viewerContext)
          .setField('stringField', `${tag}-other`)
          .setField('testIndexedField', `${tag}-other-k`)
          .setField('intField', 99)
          .createAsync();
        if (changeStringFirst) {
          await TestEntity.updater(entity).setField('stringField', a2).updateAsync();
        } else {
          await TestEntity.updater(entity).setField('testIndexedField', k2).updateAsync();
        }
        const { databaseAdapter } =
          companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
        const origUpdate = databaseAdapter.updateAsync.bind(databaseAdapter);

        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            const txLoader = TestEntity.loader(viewerContext, queryContext);
            // Warm unrelated row by ID to verify non-ID clearing leaves ID DataLoaders intact
            expect((await txLoader.loadByIDAsync(unrelated.getID())).getID()).toBe(
              unrelated.getID(),
            );
            const intermediateS = changeStringFirst ? a2 : a1;
            const intermediateK = changeStringFirst ? k1 : k2;
            expect(
              await loadCompositeAsync(viewerContext, intermediateS, intermediateK, queryContext),
            ).not.toBeNull();
            if (resetIndexToOriginal) {
              // Prime (a1, k2) in the non-transactional request loader and shared cache, then
              // apply the intervening (a1, k2)->(a2, k2) change directly via the adapter so
              // (a1, k2) stays cached until our stale update evicts its pre-update estimate
              expect(
                await loadCompositeAsync(viewerContext, intermediateS, intermediateK),
              ).not.toBeNull();
              await origUpdate(
                queryContext,
                'customIdField',
                entity.getID(),
                { stringField: a2 },
                [],
              );
            } else if (changeStringFirst) {
              await TestEntity.updater(entity).setField('testIndexedField', k2).updateAsync();
            } else {
              await TestEntity.updater(entity).setField('stringField', a2).updateAsync();
            }
            expect(await loadCompositeAsync(viewerContext, a2, k2, queryContext)).not.toBeNull();

            if (resetIndexToOriginal) {
              jest
                .spyOn(databaseAdapter, 'updateAsync')
                .mockImplementationOnce((qc, idField, id, obj, cols) =>
                  origUpdate(qc, idField, id, { ...obj, testIndexedField: k1 }, cols),
                );
            }
            await TestEntity.updater(entity, queryContext)
              .setField('stringField', a3)
              .updateAsync();

            expect(
              await loadCompositeAsync(viewerContext, intermediateS, intermediateK, queryContext),
            ).toBeNull();
            expect(await loadCompositeAsync(viewerContext, a2, k2, queryContext)).toBeNull();
            expect(
              await loadCompositeAsync(
                viewerContext,
                a3,
                resetIndexToOriginal ? k1 : k2,
                queryContext,
              ),
            ).not.toBeNull();

            // Unrelated row's ID loader and the reloaded row's ID loader both stayed warm
            const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
            expect((await txLoader.loadByIDAsync(unrelated.getID())).getID()).toBe(
              unrelated.getID(),
            );
            expect((await txLoader.loadByIDAsync(entity.getID())).getField('stringField')).toBe(a3);
            expect(fetchSpy).not.toHaveBeenCalled();
            fetchSpy.mockRestore();
          },
        );
        expect(await loadCompositeAsync(viewerContext, a2, k2)).toBeNull();
        if (resetIndexToOriginal) {
          expect(await loadCompositeAsync(viewerContext, a1, k2)).toBeNull();
        }
      }

      // Uncached (`cache: false`) field overwritten by another writer and primed in the transaction
      // is evicted from transactional DataLoaders on both stale update and stale delete
      const uncachedStale = await TestEntity.creator(viewerContext)
        .setField('stringField', 'uc')
        .setField('intField', 10)
        .createAsync();
      await TestEntity.updater(uncachedStale).setField('intField', 20).updateAsync();
      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const txLoader = TestEntity.loader(viewerContext, queryContext);
          expect(await txLoader.loadManyByFieldEqualingAsync('intField', 20)).toHaveLength(1);
          await TestEntity.updater(uncachedStale, queryContext)
            .setField('intField', 30)
            .updateAsync();
          expect(await txLoader.loadManyByFieldEqualingAsync('intField', 20)).toEqual([]);
          expect(await txLoader.loadManyByFieldEqualingAsync('intField', 30)).toHaveLength(1);
        },
      );
      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const txLoader = TestEntity.loader(viewerContext, queryContext);
          expect(await txLoader.loadManyByFieldEqualingAsync('intField', 30)).toHaveLength(1);
          await TestEntity.deleter(uncachedStale, queryContext).deleteAsync();
          expect(await txLoader.loadManyByFieldEqualingAsync('intField', 30)).toEqual([]);
        },
      );
    });

    test.each([
      {
        label: 'changed column',
        patch: { stringField: 's2' },
        concurrentIndex: 'i2',
        expectedComposite: ['s2', 'i2'],
        resetToOriginal: false,
      },
      {
        label: 'undefined assignment preserves locked column',
        patch: { stringField: 's2', testIndexedField: undefined as unknown as string },
        concurrentIndex: 'i2',
        expectedComposite: ['s2', 'i2'],
        resetToOriginal: false,
      },
      {
        label: 'stored generated column resets to original value',
        patch: { stringField: 's2' },
        concurrentIndex: 'i2',
        expectedComposite: ['s2', 'i1'],
        resetToOriginal: true,
      },
    ] as const)(
      'invalidates committed keys on failed reload ($label)',
      async ({ patch, concurrentIndex, expectedComposite, resetToOriginal }) => {
        const companionProvider = createUnitTestEntityCompanionProvider();
        const viewerContext = new ViewerContext(companionProvider);
        const { databaseAdapter } =
          companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
        const { privacyPolicy } = companionProvider.getCompanionForEntity(TestEntity);

        const stale = await TestEntity.creator(viewerContext)
          .setField('stringField', 's1')
          .setField('testIndexedField', 'i1')
          .createAsync();
        await TestEntity.updater(stale).setField('testIndexedField', concurrentIndex).updateAsync();
        expect(await loadCompositeAsync(viewerContext, 's1', concurrentIndex)).not.toBeNull();
        expect(
          await loadCompositeAsync(viewerContext, expectedComposite[0], expectedComposite[1]),
        ).toBeNull();

        const origUpdate = databaseAdapter.updateAsync.bind(databaseAdapter);
        jest
          .spyOn(databaseAdapter, 'updateAsync')
          .mockImplementationOnce((qc, idField, id, obj, cols) => {
            const clean = Object.fromEntries(
              Object.entries(obj).filter(([, value]) => value !== undefined),
            );
            return origUpdate(
              qc,
              idField,
              id,
              resetToOriginal ? { ...clean, testIndexedField: 'i1' } : clean,
              cols,
            );
          });
        const reloadError = new Error('reload denied');
        jest.spyOn(privacyPolicy, 'authorizeReadAsync').mockRejectedValueOnce(reloadError);

        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            expect(
              await loadCompositeAsync(
                viewerContext,
                expectedComposite[0],
                expectedComposite[1],
                queryContext,
              ),
            ).toBeNull();
            const updater = TestEntity.updater(stale, queryContext);
            for (const [key, value] of Object.entries(patch)) {
              updater.setField(key as keyof typeof patch, value);
            }
            await expect(updater.updateAsync()).rejects.toBe(reloadError);
            expect(
              await loadCompositeAsync(
                viewerContext,
                expectedComposite[0],
                expectedComposite[1],
                queryContext,
              ),
            ).not.toBeNull();
          },
        );
        expect(await loadCompositeAsync(viewerContext, 's1', concurrentIndex)).toBeNull();
        expect(
          await loadCompositeAsync(viewerContext, expectedComposite[0], expectedComposite[1]),
        ).not.toBeNull();
      },
    );

    test('reconstructs uncached composites from returned + reloaded values and falls back when adapter omits prior rows', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      const stale = await TestEntity.creator(viewerContext)
        .setField('stringField', 'u1')
        .setField('intField', 1)
        .setField('testIndexedField', 'idx1')
        .createAsync();
      await TestEntity.updater(stale)
        .setField('stringField', 'u2')
        .setField('intField', 2)
        .updateAsync();

      // Warm the same uncached composite in the request-scoped loader as well so post-commit
      // eviction isolates reload reconstruction from the transactional non-ID clear
      const loadUncachedFromRequestAsync = (): Promise<TestEntity | null> =>
        TestEntity.loader(viewerContext).loadByCompositeFieldEqualingAsync(
          ['stringField', 'intField'],
          { stringField: 'u2', intField: 2 },
        );
      expect(await loadUncachedFromRequestAsync()).not.toBeNull();

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const loadUncachedAsync = (): Promise<TestEntity | null> =>
            TestEntity.loader(viewerContext, queryContext).loadByCompositeFieldEqualingAsync(
              ['stringField', 'intField'],
              { stringField: 'u2', intField: 2 },
            );
          expect(await loadUncachedAsync()).not.toBeNull();
          await TestEntity.updater(stale, queryContext).setField('stringField', 'u3').updateAsync();
          expect(await loadUncachedAsync()).toBeNull();
        },
      );
      expect(await loadUncachedFromRequestAsync()).toBeNull();

      // Adapter omitting prior columns ({}) still reconstructs original composite from reload
      const { databaseAdapter } =
        companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
      const origUpdate = databaseAdapter.updateAsync.bind(databaseAdapter);
      const staleFallback = await TestEntity.creator(viewerContext)
        .setField('stringField', 'f1')
        .setField('testIndexedField', 'fi1')
        .createAsync();
      await TestEntity.updater(staleFallback).setField('testIndexedField', 'fi2').updateAsync();
      expect(await loadCompositeAsync(viewerContext, 'f1', 'fi2')).not.toBeNull();
      jest
        .spyOn(databaseAdapter, 'updateAsync')
        .mockImplementationOnce(async (qc, idField, id, obj) => {
          await origUpdate(qc, idField, id, obj, []);
          return {};
        });
      await TestEntity.updater(staleFallback).setField('stringField', 'f2').updateAsync();
      expect(await loadCompositeAsync(viewerContext, 'f1', 'fi2')).toBeNull();
      expect(await loadCompositeAsync(viewerContext, 'f2', 'fi2')).not.toBeNull();
    });

    test('clears transaction tree and schedules post-commit invalidation when decoding or inspecting returned rows throws on update and delete', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      const { databaseAdapter } =
        companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
      const origUpdate = databaseAdapter.updateAsync.bind(databaseAdapter);
      const origDelete = databaseAdapter.deleteAsync.bind(databaseAdapter);

      const entity = await TestEntity.creator(viewerContext)
        .setField('stringField', 'd1')
        .setField('testIndexedField', 'di1')
        .createAsync();
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'di1'),
      ).not.toBeNull();
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'di2'),
      ).toBeNull();

      // Returning an object whose getter throws during inspection triggers catch cleanup
      const inspectError = new Error('returned row inspection failed');
      const throwingRow = Object.defineProperty({}, 'testIndexedField', {
        enumerable: true,
        get: () => {
          throw inspectError;
        },
      });
      jest
        .spyOn(databaseAdapter, 'updateAsync')
        .mockImplementationOnce(async (qc, idField, id, obj, cols) => {
          await origUpdate(qc, idField, id, obj, cols);
          return throwingRow;
        });

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const loader = TestEntity.loader(viewerContext, queryContext);
          expect(await loader.loadByFieldEqualingAsync('testIndexedField', 'di1')).not.toBeNull();
          // Reuse the same updater instance after the first call fails during returned-row inspection
          const reusableUpdater = TestEntity.updater(entity, queryContext).setField(
            'testIndexedField',
            'di2',
          );
          await expect(reusableUpdater.updateAsync()).rejects.toBe(inspectError);
          expect(await loader.loadByFieldEqualingAsync('testIndexedField', 'di1')).toBeNull();
          expect(await loader.loadByFieldEqualingAsync('testIndexedField', 'di2')).not.toBeNull();

          await reusableUpdater.setField('testIndexedField', 'di3').updateAsync();
          expect(await loader.loadByFieldEqualingAsync('testIndexedField', 'di2')).toBeNull();
          expect(await loader.loadByFieldEqualingAsync('testIndexedField', 'di3')).not.toBeNull();
        },
      );
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'di1'),
      ).toBeNull();
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'di2'),
      ).toBeNull();
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'di3'),
      ).not.toBeNull();

      // Delete returned-row inspection failure clears tx tree and invalidates on commit
      jest
        .spyOn(databaseAdapter, 'deleteAsync')
        .mockImplementationOnce(async (qc, idField, id, cols) => {
          await origDelete(qc, idField, id, cols);
          return throwingRow;
        });
      const current = await TestEntity.loader(viewerContext).loadByIDAsync(entity.getID());
      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const loader = TestEntity.loader(viewerContext, queryContext);
          expect(await loader.loadByFieldEqualingAsync('testIndexedField', 'di3')).not.toBeNull();
          await expect(TestEntity.deleter(current, queryContext).deleteAsync()).rejects.toBe(
            inspectError,
          );
          expect(await loader.loadByFieldEqualingAsync('testIndexedField', 'di3')).toBeNull();
        },
      );
      expect(
        await TestEntity.loader(viewerContext).loadByFieldEqualingAsync('testIndexedField', 'di3'),
      ).toBeNull();
    });

    test('invalidates concurrently written keys returned from pre-deletion SET_NULL clears and settled sibling deletes', async () => {
      interface CycleNodeFields {
        id: string;
        slug: string;
        parentId: string | null;
        setNullRefId: string | null;
      }
      class CyclePrivacyPolicy extends EntityPrivacyPolicy<
        CycleNodeFields,
        'id',
        ViewerContext,
        CycleNodeEntity
      > {
        protected override readonly createRules = [
          new AlwaysAllowPrivacyPolicyRule<any, any, any, any>(),
        ];
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<any, any, any, any>(),
        ];
        protected override readonly updateRules = [
          new AlwaysAllowPrivacyPolicyRule<any, any, any, any>(),
        ];
        protected override readonly deleteRules = [
          new AlwaysAllowPrivacyPolicyRule<any, any, any, any>(),
        ];
      }

      let onBeforeDelete: ((entity: CycleNodeEntity) => Promise<void>) | undefined;
      class CycleBeforeDeleteTrigger extends EntityMutationTrigger<
        CycleNodeFields,
        'id',
        ViewerContext,
        CycleNodeEntity
      > {
        async executeAsync(
          _vc: ViewerContext,
          _qc: EntityTransactionalQueryContext,
          entity: CycleNodeEntity,
        ): Promise<void> {
          await onBeforeDelete?.(entity);
        }
      }

      let cycleConfig!: EntityConfiguration<CycleNodeFields, 'id'>;
      class CycleNodeEntity extends Entity<CycleNodeFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          CycleNodeFields,
          'id',
          ViewerContext,
          CycleNodeEntity,
          CyclePrivacyPolicy
        > {
          return {
            entityClass: CycleNodeEntity,
            entityConfiguration: cycleConfig,
            privacyPolicyClass: CyclePrivacyPolicy,
            mutationTriggers: {
              beforeDelete: [new CycleBeforeDeleteTrigger()],
            },
          };
        }
      }
      cycleConfig = new EntityConfiguration<CycleNodeFields, 'id'>({
        idField: 'id',
        tableName: 'cycle_returning_nodes',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          slug: new StringField({ columnName: 'slug', cache: true }),
          parentId: new UUIDField({
            columnName: 'parent_id',
            association: {
              associatedEntityClass: CycleNodeEntity,
              edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
            },
          }),
          setNullRefId: new UUIDField({
            columnName: 'set_null_ref_id',
            association: {
              associatedEntityClass: CycleNodeEntity,
              edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
            },
          }),
        },
        inboundEdges: [CycleNodeEntity],
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      const companion = companionProvider.getCompanionForEntity(CycleNodeEntity);
      const { databaseAdapter } = companion.tableDataCoordinator;

      // 1. Pre-deletion SET_NULL clear returns a concurrently changed slug; failing the
      // subsequent delete before SQL proves the clear's own returned slug invalidated the cached
      // survivor (and a subsequent successful delete publishes once per node)
      const root1 = await CycleNodeEntity.creator(viewerContext)
        .setField('slug', 'root1')
        .setField('parentId', null)
        .setField('setNullRefId', null)
        .createAsync();
      const childA = await CycleNodeEntity.creator(viewerContext)
        .setField('slug', 'a-old')
        .setField('parentId', root1.getID())
        .setField('setNullRefId', null)
        .createAsync();
      const childB = await CycleNodeEntity.creator(viewerContext)
        .setField('slug', 'b-old')
        .setField('parentId', root1.getID())
        .setField('setNullRefId', childA.getID())
        .createAsync();
      await CycleNodeEntity.updater(childA).setField('parentId', childB.getID()).updateAsync();
      const origUpdate = databaseAdapter.updateAsync.bind(databaseAdapter);
      let injectedSlugChange = false;
      jest
        .spyOn(databaseAdapter, 'updateAsync')
        .mockImplementation(async (qc, idField, id, obj, cols) => {
          if (!injectedSlugChange && id === childB.getID()) {
            injectedSlugChange = true;
            await origUpdate(qc, idField, id, { slug: 'b-concurrent' }, []);
            expect(
              (
                await CycleNodeEntity.loader(viewerContext).loadByFieldEqualingAsync(
                  'slug',
                  'b-concurrent',
                )
              )?.getField('setNullRefId'),
            ).toBe(childA.getID());
          }
          return await origUpdate(qc, idField, id, obj, cols);
        });
      const stopBeforeDeleteError = new Error('abort before delete after SET_NULL clear');
      onBeforeDelete = async () => {
        throw stopBeforeDeleteError;
      };
      try {
        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            await expect(CycleNodeEntity.deleter(root1, queryContext).deleteAsync()).rejects.toBe(
              stopBeforeDeleteError,
            );
          },
        );
      } finally {
        onBeforeDelete = undefined;
      }
      expect(injectedSlugChange).toBe(true);
      // Survivor loaded by its concurrently changed slug sees the cleared setNullRefId
      expect(
        (
          await CycleNodeEntity.loader(viewerContext).loadByFieldEqualingAsync(
            'slug',
            'b-concurrent',
          )
        )?.getField('setNullRefId'),
      ).toBeNull();

      // Now delete cleanly and confirm one post-commit invalidation batch per deleted row
      const postCommitSpy = jest.spyOn(
        companion.tableDataCoordinator.dataManager,
        'invalidateKeyValuePairsAsync',
      );
      await CycleNodeEntity.deleter(root1).deleteAsync();
      expect(
        await CycleNodeEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'slug',
          'b-concurrent',
        ),
      ).toBeNull();
      expect(postCommitSpy).toHaveBeenCalledTimes(3);
      postCommitSpy.mockRestore();

      // 2. Settled sibling delete records returned slug when another sibling's beforeDelete fails
      const root2 = await CycleNodeEntity.creator(viewerContext)
        .setField('slug', 'root2')
        .setField('parentId', null)
        .setField('setNullRefId', null)
        .createAsync();
      const sibA = await CycleNodeEntity.creator(viewerContext)
        .setField('slug', 'sib-a-old')
        .setField('parentId', root2.getID())
        .setField('setNullRefId', null)
        .createAsync();
      const sibB = await CycleNodeEntity.creator(viewerContext)
        .setField('slug', 'sib-b')
        .setField('parentId', root2.getID())
        .setField('setNullRefId', null)
        .createAsync();

      const sibAEnteredDelete = createDeferred();
      const sibBFailed = createDeferred();
      const releaseSibADelete = createDeferred();
      const sibBFailError = new Error('sibB beforeDelete failed');
      onBeforeDelete = async (entity) => {
        if (entity.getID() === sibB.getID()) {
          await sibAEnteredDelete.promise;
          sibBFailed.resolve();
          throw sibBFailError;
        }
      };
      const origDelete = databaseAdapter.deleteAsync.bind(databaseAdapter);
      jest
        .spyOn(databaseAdapter, 'deleteAsync')
        .mockImplementationOnce(async (qc, idField, id, cols) => {
          if (id === sibA.getID()) {
            try {
              await origUpdate(qc, idField, id, { slug: 'sib-a-concurrent' }, []);
              expect(
                await CycleNodeEntity.loader(viewerContext).loadByFieldEqualingAsync(
                  'slug',
                  'sib-a-concurrent',
                ),
              ).not.toBeNull();
            } finally {
              sibAEnteredDelete.resolve();
            }
            await releaseSibADelete.promise;
          }
          return await origDelete(qc, idField, id, cols);
        });
      try {
        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            let deleteSettled = false;
            const deletePromise = CycleNodeEntity.deleter(root2, queryContext)
              .deleteAsync()
              .finally(() => {
                deleteSettled = true;
              });
            const deleteSettledOutcome = deletePromise.then(
              () => 'settled',
              () => 'settled',
            );
            try {
              // Hold sibA until sibB has failed and verify the outer delete waits to drain sibA
              const winner = await Promise.race([
                sibBFailed.promise.then(() => 'sibBFailed'),
                deleteSettledOutcome,
              ]);
              expect(winner).toBe('sibBFailed');
              await new Promise((resolve) => setImmediate(resolve));
              expect(deleteSettled).toBe(false);
            } finally {
              releaseSibADelete.resolve();
              await Promise.allSettled([deletePromise]);
            }
            await expect(deletePromise).rejects.toBe(sibBFailError);
          },
        );
      } finally {
        onBeforeDelete = undefined;
        sibAEnteredDelete.resolve();
        sibBFailed.resolve();
        releaseSibADelete.resolve();
      }
      expect(
        await CycleNodeEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'slug',
          'sib-a-concurrent',
        ),
      ).toBeNull();
    });

    test('evicts coordinator cached composites when deleting via a same-table class that omits the composite', async () => {
      type SharedFields = {
        id: string;
        tenantId: string;
        slug: string;
      };
      const makeSharedSchema = (): {
        id: UUIDField<true>;
        tenantId: StringField<false>;
        slug: StringField<false>;
      } => ({
        id: new UUIDField({ columnName: 'id', cache: true }),
        tenantId: new StringField({ columnName: 'tenant_id', cache: false }),
        slug: new StringField({ columnName: 'slug', cache: false }),
      });

      class SharedPrivacyPolicy extends EntityPrivacyPolicy<
        SharedFields,
        'id',
        ViewerContext,
        any
      > {
        protected override readonly createRules = [new AlwaysAllowPrivacyPolicyRule()];
        protected override readonly readRules = [new AlwaysAllowPrivacyPolicyRule()];
        protected override readonly updateRules = [new AlwaysAllowPrivacyPolicyRule()];
        protected override readonly deleteRules = [new AlwaysAllowPrivacyPolicyRule()];
      }

      class CompositeOwnerEntity extends Entity<SharedFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          SharedFields,
          'id',
          ViewerContext,
          CompositeOwnerEntity,
          SharedPrivacyPolicy
        > {
          return {
            entityClass: CompositeOwnerEntity,
            entityConfiguration: new EntityConfiguration<SharedFields, 'id'>({
              idField: 'id',
              tableName: 'shared_composite_table',
              schema: makeSharedSchema(),
              compositeFieldDefinitions: [{ compositeField: ['tenantId', 'slug'], cache: true }],
              databaseAdapterFlavor: 'postgres',
              cacheAdapterFlavor: 'redis',
            }),
            privacyPolicyClass: SharedPrivacyPolicy,
          };
        }
      }

      class OmitCompositeEntity extends Entity<SharedFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          SharedFields,
          'id',
          ViewerContext,
          OmitCompositeEntity,
          SharedPrivacyPolicy
        > {
          return {
            entityClass: OmitCompositeEntity,
            entityConfiguration: new EntityConfiguration<SharedFields, 'id'>({
              idField: 'id',
              tableName: 'shared_composite_table',
              schema: makeSharedSchema(),
              databaseAdapterFlavor: 'postgres',
              cacheAdapterFlavor: 'redis',
            }),
            privacyPolicyClass: SharedPrivacyPolicy,
          };
        }
      }

      const sharedDbProvider = new StubDatabaseAdapterProvider();
      const sharedCacheProvider = new InMemoryFullCacheStubCacheAdapterProvider();
      const sharedQueryContextProvider = new StubQueryContextProvider();
      const makeSharedProvider = (): EntityCompanionProvider =>
        new EntityCompanionProvider(
          new NoOpEntityMetricsAdapter(),
          new Map([
            [
              'postgres',
              {
                adapterProvider: sharedDbProvider,
                queryContextProvider: sharedQueryContextProvider,
              },
            ],
          ]),
          new Map([['redis', { cacheAdapterProvider: sharedCacheProvider }]]),
        );

      const provider1 = makeSharedProvider();
      const vc1 = new ViewerContext(provider1);

      // Initialize the table coordinator with CompositeOwnerEntity, then load a stale copy through
      // OmitCompositeEntity
      const created = await CompositeOwnerEntity.creator(vc1)
        .setField('tenantId', 't1')
        .setField('slug', 'old-slug')
        .createAsync();
      const staleWithoutComposite = await OmitCompositeEntity.loader(vc1).loadByIDAsync(
        created.getID(),
      );

      // Another request updates slug and primes the current composite through CompositeOwnerEntity
      // in both vc1's request loader and the shared cache
      await CompositeOwnerEntity.updater(created).setField('slug', 'new-slug').updateAsync();
      const loadCurrentComposite = async (
        vc: ViewerContext,
      ): Promise<CompositeOwnerEntity | null> =>
        await CompositeOwnerEntity.loader(vc).loadByCompositeFieldEqualingAsync(
          ['tenantId', 'slug'],
          { tenantId: 't1', slug: 'new-slug' },
        );
      expect((await loadCurrentComposite(vc1))?.getID()).toBe(created.getID());

      // Deleting the stale row through OmitCompositeEntity returns the current slug via RETURNING
      // and must evict the coordinator's composite key from both the request loader and shared cache
      await OmitCompositeEntity.deleter(staleWithoutComposite).deleteAsync();
      expect(await loadCurrentComposite(vc1)).toBeNull();

      // Verify a fresh provider sharing the cache also observes the eviction
      const freshVC = new ViewerContext(makeSharedProvider());
      expect(await loadCurrentComposite(freshVC)).toBeNull();

      // Reverse initialization order: OmitCompositeEntity initializes the table coordinator first,
      // then CompositeOwnerEntity caches a miss inside a transaction, creates the matching row,
      // and must evict the transactional miss (and commit cleanly without sending a class-only
      // composite to the shared cache)
      const reversedProvider = new EntityCompanionProvider(
        new NoOpEntityMetricsAdapter(),
        new Map([
          [
            'postgres',
            {
              adapterProvider: new StubDatabaseAdapterProvider(),
              queryContextProvider: new StubQueryContextProvider(),
            },
          ],
        ]),
        new Map([
          ['redis', { cacheAdapterProvider: new InMemoryFullCacheStubCacheAdapterProvider() }],
        ]),
      );
      reversedProvider.getCompanionForEntity(OmitCompositeEntity);
      const reversedVC = new ViewerContext(reversedProvider);
      await reversedVC.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (tx) => {
        const loader = CompositeOwnerEntity.loader(reversedVC, tx);
        expect(
          await loader.loadByCompositeFieldEqualingAsync(['tenantId', 'slug'], {
            tenantId: 't2',
            slug: 'created-in-tx',
          }),
        ).toBeNull();

        const createdInTx = await CompositeOwnerEntity.creator(reversedVC, tx)
          .setField('tenantId', 't2')
          .setField('slug', 'created-in-tx')
          .createAsync();

        const reloadedInTx = await loader.loadByCompositeFieldEqualingAsync(['tenantId', 'slug'], {
          tenantId: 't2',
          slug: 'created-in-tx',
        });
        expect(reloadedInTx?.getID()).toBe(createdInTx.getID());
      });
    });
  });
});
