import { describe, expect, jest, test } from '@jest/globals';

import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { UUIDField } from '../EntityFields.ts';
import { EntityInvalidationUtils } from '../EntityInvalidationUtils.ts';
import type { EntityTriggerMutationInfo } from '../EntityMutationInfo.ts';
import { EntityMutationType } from '../EntityMutationInfo.ts';
import { EntityNonTransactionalMutationTrigger } from '../EntityMutationTriggerConfiguration.ts';
import { EntityMutatorFactory } from '../EntityMutatorFactory.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from '../EntityQueryContext.ts';
import { ViewerContext } from '../ViewerContext.ts';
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

        // Concurrent change on fields that do not pair with the updated field in any composite key:
        // invalidates the reloaded row without constructing fieldsBeforeUpdate
        await TestEntity.updater(updatedEntity)
          .setField('dateField', new Date(2000))
          .setField('nullableField', 'nullable-2')
          .updateAsync();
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

    const dataManager =
      companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator.dataManager;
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
});
