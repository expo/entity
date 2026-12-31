import { describe, expect, jest, test } from '@jest/globals';
import { setImmediate } from 'node:timers/promises';

import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { EntityEdgeDeletionBehavior, EntityFieldDefinition } from '../EntityFieldDefinition.ts';
import { BufferField, DateField, StringField, UUIDField } from '../EntityFields.ts';
import { EntityInvalidationUtils } from '../EntityInvalidationUtils.ts';
import type { EntityTriggerMutationInfo } from '../EntityMutationInfo.ts';
import { EntityMutationType } from '../EntityMutationInfo.ts';
import {
  EntityMutationTrigger,
  EntityNonTransactionalMutationTrigger,
} from '../EntityMutationTriggerConfiguration.ts';
import { EntityMutatorFactory } from '../EntityMutatorFactory.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from '../EntityQueryContext.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { EntityInvalidFieldValueError } from '../errors/EntityInvalidFieldValueError.ts';
import type { FieldTransformer } from '../internal/EntityFieldTransformationUtils.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { StubDatabaseAdapter } from '../utils/__testfixtures__/StubDatabaseAdapter.ts';
import type { TestFields } from '../utils/__testfixtures__/TestEntity.ts';
import { TestEntity } from '../utils/__testfixtures__/TestEntity.ts';
import { TestViewerContext } from '../utils/__testfixtures__/TestViewerContext.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';
import type { TestEntityClass } from '../utils/__testfixtures__/defineTestEntityClass.ts';
import {
  AllowAllTestPrivacyPolicy,
  createTestEdgeField,
  createTestMutationTrigger,
  defineTestEntityClass,
} from '../utils/__testfixtures__/defineTestEntityClass.ts';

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

function createDeferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function cloneMutableFieldValues<T extends Record<string, any>>(obj: T): T {
  const cloned = { ...obj };
  for (const key of Object.keys(cloned) as (keyof T)[]) {
    const val: unknown = cloned[key];
    if (val instanceof Date) {
      cloned[key] = new Date(val.getTime()) as T[keyof T];
    } else if (Buffer.isBuffer(val)) {
      cloned[key] = Buffer.from(val) as T[keyof T];
    }
  }
  return cloned;
}

/**
 * Copy Date and Buffer values across the stub database adapter boundary like PostgreSQL does, so
 * mutating caller or entity references does not mutate stored rows.
 */
function wrapAdapterWithMutableBoundary<TFields extends Record<string, any>>(
  databaseAdapter: ReturnType<
    ReturnType<typeof createUnitTestEntityCompanionProvider>['getCompanionForEntity']
  >['tableDataCoordinator']['databaseAdapter'],
): void {
  const originalInsert = databaseAdapter.insertAsync.bind(databaseAdapter);
  jest.spyOn(databaseAdapter, 'insertAsync').mockImplementation(async (qc, obj) => {
    const inserted = await originalInsert(qc, cloneMutableFieldValues(obj));
    return cloneMutableFieldValues(inserted);
  });
  const originalUpdate = databaseAdapter.updateAsync.bind(databaseAdapter);
  jest
    .spyOn(databaseAdapter, 'updateAsync')
    .mockImplementation(
      async (qc, idField, id, obj, cols) =>
        await originalUpdate(qc, idField, id, cloneMutableFieldValues(obj), cols),
    );
  const originalFetchManyWhere = databaseAdapter.fetchManyWhereAsync.bind(databaseAdapter);
  jest.spyOn(databaseAdapter, 'fetchManyWhereAsync').mockImplementation(async (qc, key, values) => {
    const results = (await originalFetchManyWhere(qc, key, values)) as Map<
      any,
      readonly Readonly<TFields>[]
    >;
    for (const [k, rows] of results.entries()) {
      results.set(
        k,
        rows.map((row) => cloneMutableFieldValues(row)),
      );
    }
    return results;
  });
}

function createTestEntityLoaders(
  companionProvider: ReturnType<typeof createUnitTestEntityCompanionProvider>,
): {
  loadByIndexAsync: (testIndexedField: string) => Promise<TestEntity | null>;
  loadByCompositeAsync: (
    stringField: string,
    testIndexedField: string,
  ) => Promise<TestEntity | null>;
} {
  return {
    loadByIndexAsync: (testIndexedField) =>
      TestEntity.loader(new ViewerContext(companionProvider)).loadByFieldEqualingAsync(
        'testIndexedField',
        testIndexedField,
      ),
    loadByCompositeAsync: (stringField, testIndexedField) =>
      TestEntity.loader(new ViewerContext(companionProvider)).loadByCompositeFieldEqualingAsync(
        ['stringField', 'testIndexedField'],
        {
          stringField,
          testIndexedField,
        },
      ),
  };
}

// Mimic Knex dropping undefined entries during a single update call on the stub adapter
function stripUndefinedOnUpdateOnce(
  companionProvider: ReturnType<typeof createUnitTestEntityCompanionProvider>,
): void {
  const { databaseAdapter } =
    companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
  const originalUpdateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
  jest
    .spyOn(databaseAdapter, 'updateAsync')
    .mockImplementationOnce((queryContext, idField, id, object, columnsToReturn) =>
      originalUpdateAsync(
        queryContext,
        idField,
        id,
        Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)),
        columnsToReturn,
      ),
    );
}

// Make reading string columns throw while `runAsync` runs, as a failing read transformer does
async function withThrowingReadTransformerAsync(
  companionProvider: ReturnType<typeof createUnitTestEntityCompanionProvider>,
  readError: Error,
  runAsync: () => Promise<void>,
): Promise<void> {
  const fieldTransformerMap = companionProvider.getCompanionForEntity(TestEntity)
    .tableDataCoordinator.databaseAdapter['fieldTransformerMap'] as Map<
    string,
    FieldTransformer<any>
  >;
  fieldTransformerMap.set(StringField.name, {
    read: () => {
      throw readError;
    },
  });
  try {
    await runAsync();
  } finally {
    fieldTransformerMap.delete(StringField.name);
  }
}

// Update the entity in a transaction that catches the failure of the reload or of reading the
// values that the update returns, and commits
async function updateAndCommitAfterFailureAsync(
  companionProvider: ReturnType<typeof createUnitTestEntityCompanionProvider>,
  entity: TestEntity,
  fields: { [K in keyof TestFields]?: TestFields[K] | undefined },
  failure: 'reload' | 'read' = 'reload',
): Promise<void> {
  const error = new Error(`${failure} failed`);
  const updateAndCommitAsync = (): Promise<void> =>
    new ViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const updater = TestEntity.updater(entity, queryContext);
        for (const [fieldName, value] of Object.entries(fields)) {
          updater.setField(fieldName as keyof TestFields, value as TestFields[keyof TestFields]);
        }
        await expect(updater.updateAsync()).rejects.toBe(error);
      },
    );
  if (failure === 'read') {
    await withThrowingReadTransformerAsync(companionProvider, error, updateAndCommitAsync);
  } else {
    const { privacyPolicy } = companionProvider.getCompanionForEntity(TestEntity);
    jest.spyOn(privacyPolicy, 'authorizeReadAsync').mockRejectedValueOnce(error);
    await updateAndCommitAsync();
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

        // Concurrent change on a cacheable column that the adapter returns before the update:
        // covered pre-reload, so no post-reload transactional invalidation runs
        const latestBeforeCacheableChange = await TestEntity.loader(viewerContext).loadByIDAsync(
          entity.getID(),
        );
        await TestEntity.updater(latestBeforeCacheableChange)
          .setField('nullableField', 'nullable-2')
          .updateAsync();
        invalidateTxSpy.mockClear();
        invalidateCommitSpy.mockClear();
        await TestEntity.updater(latestBeforeCacheableChange).setField('intField', 3).updateAsync();
        expect(invalidateTxSpy).toHaveBeenCalledTimes(2);
        expect(invalidateCommitSpy).toHaveBeenCalledTimes(1);
        expect(invalidateCommitSpy.mock.calls[0]).toHaveLength(4);

        // Database-side change to the updated field itself: invalidates the reloaded row without
        // constructing fieldsBeforeUpdate
        const latestEntity = await TestEntity.loader(viewerContext).loadByIDAsync(entity.getID());
        const databaseAdapter =
          companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator.databaseAdapter;
        const originalUpdateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
        jest
          .spyOn(databaseAdapter, 'updateAsync')
          .mockImplementationOnce(async (qc, idField, id, object, columnsToReturn) => {
            return await originalUpdateAsync(
              qc,
              idField,
              id,
              {
                ...object,
                stringField: 'string-normalized',
              },
              columnsToReturn,
            );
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

    test('invalidates keys that another writer set on update and delete', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { loadByIndexAsync, loadByCompositeAsync } = createTestEntityLoaders(companionProvider);
      const staleEntity = await TestEntity.creator(new ViewerContext(companionProvider))
        .setField('testIndexedField', 'index-1')
        .setField('stringField', 'string-1')
        .createAsync();
      await TestEntity.updater(staleEntity).setField('testIndexedField', 'index-2').updateAsync();
      expect(await loadByIndexAsync('index-2')).not.toBeNull();
      expect(await loadByCompositeAsync('string-1', 'index-2')).not.toBeNull();

      await TestEntity.updater(staleEntity).setField('testIndexedField', 'index-3').updateAsync();
      expect(await loadByIndexAsync('index-2')).toBeNull();
      expect(await loadByCompositeAsync('string-1', 'index-2')).toBeNull();
      expect(await loadByIndexAsync('index-3')).not.toBeNull();

      await TestEntity.deleter(staleEntity).deleteAsync();
      expect(await loadByIndexAsync('index-3')).toBeNull();
    });

    test('invalidates prior and predicted keys when reload fails and the transaction commits', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { loadByCompositeAsync } = createTestEntityLoaders(companionProvider);
      const staleEntity = await TestEntity.creator(new ViewerContext(companionProvider))
        .setField('testIndexedField', 'index-1')
        .setField('stringField', 'string-1')
        .createAsync();
      await TestEntity.updater(staleEntity).setField('testIndexedField', 'index-2').updateAsync();
      expect(await loadByCompositeAsync('string-1', 'index-2')).not.toBeNull();
      expect(await loadByCompositeAsync('string-2', 'index-2')).toBeNull();

      await updateAndCommitAfterFailureAsync(companionProvider, staleEntity, {
        stringField: 'string-2',
      });

      expect(await loadByCompositeAsync('string-1', 'index-2')).toBeNull();
      expect(await loadByCompositeAsync('string-2', 'index-2')).not.toBeNull();
    });

    test.each([
      { failure: 'reload', isRowChanged: true, concurrentIndex: 'index-2' },
      { failure: 'reload', isRowChanged: false, concurrentIndex: 'index-1' },
      { failure: 'read', isRowChanged: false, concurrentIndex: 'index-1' },
    ] as const)(
      'predicts committed keys when an undefined assignment leaves a column unchanged and $failure fails (row changed: $isRowChanged)',
      async ({ failure, concurrentIndex }) => {
        const companionProvider = createUnitTestEntityCompanionProvider();
        const { loadByCompositeAsync } = createTestEntityLoaders(companionProvider);
        const staleEntity = await TestEntity.creator(new ViewerContext(companionProvider))
          .setField('testIndexedField', 'index-1')
          .setField('stringField', 'string-1')
          .createAsync();
        await TestEntity.updater(staleEntity)
          .setField('testIndexedField', concurrentIndex)
          .updateAsync();
        expect(await loadByCompositeAsync('string-2', concurrentIndex)).toBeNull();

        stripUndefinedOnUpdateOnce(companionProvider);
        await updateAndCommitAfterFailureAsync(
          companionProvider,
          staleEntity,
          { testIndexedField: undefined, stringField: 'string-2' },
          failure,
        );

        expect(await loadByCompositeAsync('string-2', concurrentIndex)).not.toBeNull();
      },
    );

    test('keeps the initial prediction for a database-recomputed composite key and omits null-cleared composite predictions on failed reload', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { loadByCompositeAsync } = createTestEntityLoaders(companionProvider);
      const staleEntity = await TestEntity.creator(new ViewerContext(companionProvider))
        .setField('stringField', 'a1')
        .setField('testIndexedField', 'a')
        .createAsync();
      await TestEntity.updater(staleEntity)
        .setField('stringField', 'b1')
        .setField('testIndexedField', 'b')
        .updateAsync();

      // Prime both a shared miss and a transaction-local miss for ("a2", "a")
      expect(await loadByCompositeAsync('a2', 'a')).toBeNull();

      // Simulate a stored generated column recomputing testIndexedField back to "a" for "a2"
      const { databaseAdapter } =
        companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator;
      const originalUpdateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
      jest
        .spyOn(databaseAdapter, 'updateAsync')
        .mockImplementationOnce((qc, idField, id, obj, cols) =>
          originalUpdateAsync(qc, idField, id, { ...obj, testIndexedField: 'a' }, cols),
        );

      const reloadError = new Error('reload failed');
      const { privacyPolicy } = companionProvider.getCompanionForEntity(TestEntity);
      await new ViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const txLoader = TestEntity.loader(new ViewerContext(companionProvider), queryContext);
          expect(
            await txLoader.loadByCompositeFieldEqualingAsync(['stringField', 'testIndexedField'], {
              stringField: 'a2',
              testIndexedField: 'a',
            }),
          ).toBeNull();
          jest.spyOn(privacyPolicy, 'authorizeReadAsync').mockRejectedValueOnce(reloadError);
          await expect(
            TestEntity.updater(staleEntity, queryContext)
              .setField('stringField', 'a2')
              .updateAsync(),
          ).rejects.toBe(reloadError);
          expect(
            await txLoader.loadByCompositeFieldEqualingAsync(['stringField', 'testIndexedField'], {
              stringField: 'a2',
              testIndexedField: 'a',
            }),
          ).not.toBeNull();
        },
      );
      expect(await loadByCompositeAsync('a2', 'a')).not.toBeNull();

      // Explicit null clears a composite key member instead of predicting it with the prior value
      const companion = companionProvider.getCompanionForEntity(TestEntity);
      const { entityConfiguration } = companion.entityCompanionDefinition;
      const postCommitSpy = jest.spyOn(
        companion.tableDataCoordinator.dataManager,
        'invalidateKeyValuePairsAsync',
      );
      try {
        await updateAndCommitAfterFailureAsync(companionProvider, staleEntity, {
          stringField: 'c1',
          testIndexedField: null as unknown as string,
        });
        const invalidatedTuples = postCommitSpy.mock.calls.flatMap(([pairs]) =>
          pairs.map(([key, value]) => ({
            columns: key.getDatabaseColumns(entityConfiguration),
            values: key.getDatabaseValues(value),
          })),
        );
        expect(invalidatedTuples).toContainEqual({
          columns: ['string_field', 'test_index'],
          values: ['a2', 'a'],
        });
        expect(invalidatedTuples).not.toContainEqual({
          columns: ['string_field', 'test_index'],
          values: ['c1', 'a'],
        });
      } finally {
        postCommitSpy.mockRestore();
      }
    });

    test('preserves raw field validation and ID stability for Date and Buffer IDs', async () => {
      class StrictDefinedStringField extends EntityFieldDefinition<string, false> {
        public override validateInputValue(value: string | null | undefined): boolean {
          return typeof value === 'string';
        }
        protected override validateInputValueInternal(value: string): boolean {
          return typeof value === 'string';
        }
      }
      interface DateIDFields {
        id: Date;
        label: string;
      }
      const DateIDEntity: TestEntityClass<DateIDFields> = defineTestEntityClass<DateIDFields>(
        'DateIDValidationEntity',
        () => dateIDConfig,
      );
      const dateIDConfig = new EntityConfiguration<DateIDFields, 'id'>({
        idField: 'id',
        tableName: 'date_id_validation_entities',
        schema: {
          id: new DateField({ columnName: 'id', cache: true }),
          label: new StrictDefinedStringField({
            columnName: 'label',
            cache: true,
          }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const companionProvider = createUnitTestEntityCompanionProvider();
      const { databaseAdapter } =
        companionProvider.getCompanionForEntity(DateIDEntity).tableDataCoordinator;
      const idDate = new Date(1_700_000_000_000);
      (databaseAdapter as StubDatabaseAdapter<DateIDFields, 'id'>)
        .getObjectCollectionForTable(dateIDConfig.tableName)
        .push({ id: idDate, label: 'initial' });
      const entity = await DateIDEntity.loader(new ViewerContext(companionProvider)).loadByIDAsync(
        idDate,
      );

      // Same-reference Date ID passes stability check
      const updated = await DateIDEntity.updater(entity)
        .setField('id', entity.getID())
        .setField('label', 'next')
        .updateAsync();
      expect(updated.getField('label')).toBe('next');

      // Distinct equal-valued Date ID, explicit undefined ID, unknown field set to undefined, and
      // custom validateInputValue rejecting undefined are checked on raw assignments
      await expect(
        DateIDEntity.updater(updated)
          .setField('id', new Date(updated.getID().getTime()))
          .setField('label', 'x')
          .updateAsync(),
      ).rejects.toThrow('id field updates not supported');
      await expect(
        DateIDEntity.updater(updated)
          .setField('id', undefined as unknown as Date)
          .setField('label', 'x')
          .updateAsync(),
      ).rejects.toThrow('id field updates not supported');
      await expect(
        DateIDEntity.updater(updated)
          .setField('unknownField' as keyof DateIDFields, undefined as unknown as never)
          .setField('label', 'x')
          .updateAsync(),
      ).rejects.toThrow('must have field definition for field = unknownField');
      await expect(
        DateIDEntity.updater(updated)
          .setField('label', undefined as unknown as string)
          .updateAsync(),
      ).rejects.toThrow(EntityInvalidFieldValueError);

      // Proxies with a throwing getPrototypeOf trap and a Date with a throwing getTime() fail
      // StringField validation with their original reference before any cloning runs
      const throwingGetTimeDate = Object.assign(new Date(1_700_000_002_000), {
        getTime() {
          throw new Error('getTime should not run before validation');
        },
        toString: () => 'throwing-date',
      });
      for (const badInput of [
        new Proxy(
          { toString: () => 'bad' },
          {
            getPrototypeOf() {
              throw new Error('getPrototypeOf trap should not run');
            },
          },
        ),
        new Proxy(
          Object.assign(new Date(1_700_000_002_000), {
            toString: () => 'bad-date',
          }),
          {
            getPrototypeOf() {
              throw new Error('getPrototypeOf trap should not run');
            },
          },
        ),
        throwingGetTimeDate,
      ]) {
        let caughtError: unknown;
        try {
          await DateIDEntity.updater(updated)
            .setField('label', badInput as unknown as string)
            .updateAsync();
        } catch (e) {
          caughtError = e;
        }
        expect(caughtError).toBeInstanceOf(EntityInvalidFieldValueError);
        expect(
          (caughtError as EntityInvalidFieldValueError<any, any, any, any, any, any>).fieldValue,
        ).toBe(badInput);
      }

      // Same-reference Buffer ID also passes stability check
      interface BufferIDFields {
        id: Buffer;
        label: string;
      }
      const BufferIDEntity: TestEntityClass<BufferIDFields> = defineTestEntityClass<BufferIDFields>(
        'BufferIDValidationEntity',
        () => bufferIDConfig,
      );
      const bufferIDConfig = new EntityConfiguration<BufferIDFields, 'id'>({
        idField: 'id',
        tableName: 'buffer_id_validation_entities',
        schema: {
          id: new BufferField({ columnName: 'id', cache: true }),
          label: new StringField({ columnName: 'label', cache: true }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      const idBuf = Buffer.from([0x01, 0x02]);
      const bufferAdapter = companionProvider.getCompanionForEntity(BufferIDEntity)
        .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<BufferIDFields, 'id'>;
      bufferAdapter
        .getObjectCollectionForTable(bufferIDConfig.tableName)
        .push({ id: idBuf, label: 'a' });
      const bufEntity = await BufferIDEntity.loader(
        new ViewerContext(companionProvider),
      ).loadByIDAsync(idBuf);
      const bufUpdated = await BufferIDEntity.updater(bufEntity)
        .setField('id', bufEntity.getID())
        .setField('label', 'b')
        .updateAsync();
      expect(bufUpdated.getField('label')).toBe('b');
    });

    test('preserves custom field definitions, subclasses, proxies, and metadata on Date and Buffer values', async () => {
      const zoneSymbol = Symbol('zone');
      type SymbolDate = Date & { [zoneSymbol]: string };
      type TaggedBuffer = Buffer & { tag: string };

      class ZonedDate extends Date {
        constructor(
          time: number,
          readonly zone: string,
        ) {
          super(time);
        }
      }
      class SymbolDateField extends DateField<false> {
        protected override validateInputValueInternal(value: Date): boolean {
          return (
            super.validateInputValueInternal(value) &&
            typeof (value as SymbolDate)[zoneSymbol] === 'string'
          );
        }
      }
      class TaggedBufferField extends BufferField<false> {
        protected override validateInputValueInternal(value: Buffer): boolean {
          return (
            super.validateInputValueInternal(value) &&
            typeof (value as TaggedBuffer).tag === 'string'
          );
        }
      }

      class NumericBoxField extends EntityFieldDefinition<{ n: number }, false> {
        protected override validateInputValueInternal(value: { n: number }): boolean {
          return typeof value === 'object' && value !== null && typeof value.n === 'number';
        }
      }

      interface CustomMetaFields {
        id: string;
        symbolDate: SymbolDate | null;
        taggedBuffer: TaggedBuffer | null;
        plainDate: Date | null;
        plainBuffer: Buffer | null;
        numericBox: { n: number } | null;
      }
      const serializedSymbolDates: string[] = [];
      const serializedTaggedBuffers: string[] = [];
      const serializedNumericBoxes: unknown[] = [];
      const observedInBeforeUpdate: unknown[] = [];
      const observedInAdapter: {
        plainDate?: unknown;
        plainBuffer?: unknown;
      }[] = [];

      const CustomMetaEntity: TestEntityClass<CustomMetaFields> =
        defineTestEntityClass<CustomMetaFields>('CustomMetaEntity', () => customMetaConfig, {
          mutationTriggers: {
            beforeUpdate: [
              createTestMutationTrigger(async (_vc, _qc, entity) => {
                observedInBeforeUpdate.push(entity.getField('plainDate'));
              }),
            ],
          },
        });
      const customMetaConfig = new EntityConfiguration<CustomMetaFields, 'id'>({
        idField: 'id',
        tableName: 'custom_meta_entities',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          symbolDate: new SymbolDateField({ columnName: 'symbol_date' }),
          taggedBuffer: new TaggedBufferField({ columnName: 'tagged_buffer' }),
          plainDate: new DateField({ columnName: 'plain_date' }),
          plainBuffer: new BufferField({ columnName: 'plain_buffer' }),
          numericBox: new NumericBoxField({ columnName: 'numeric_box' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const companionProvider = createUnitTestEntityCompanionProvider();
      const adapter =
        companionProvider.getCompanionForEntity(CustomMetaEntity).tableDataCoordinator
          .databaseAdapter;
      const transformerMap = adapter['fieldTransformerMap'] as Map<string, FieldTransformer<any>>;
      transformerMap.set(SymbolDateField.name, {
        write: (value: SymbolDate | null) => {
          if (value === null) {
            return null;
          }
          const encoded = JSON.stringify([value.getTime(), value[zoneSymbol]]);
          serializedSymbolDates.push(encoded);
          return encoded;
        },
        read: (raw: string | null) => {
          if (raw === null) {
            return null;
          }
          const [ms, zone] = JSON.parse(raw) as [number, string];
          return Object.assign(new Date(ms), { [zoneSymbol]: zone });
        },
      });
      transformerMap.set(TaggedBufferField.name, {
        write: (value: TaggedBuffer | null) => {
          if (value === null) {
            return null;
          }
          const encoded = JSON.stringify([value[0], value.tag]);
          serializedTaggedBuffers.push(encoded);
          return encoded;
        },
        read: (raw: string | null) => {
          if (raw === null) {
            return null;
          }
          const [byte, tag] = JSON.parse(raw) as [number, string];
          return Object.assign(Buffer.from([byte]), { tag });
        },
      });
      transformerMap.set(NumericBoxField.name, {
        write: (value: { n: number } | null) => {
          if (value === null) {
            return null;
          }
          serializedNumericBoxes.push(value);
          return value.n;
        },
        read: (raw: number | null) => (raw === null ? null : { n: raw }),
      });
      const originalUpdate = adapter.updateAsync.bind(adapter);
      jest.spyOn(adapter, 'updateAsync').mockImplementation(async (qc, idField, id, obj, cols) => {
        observedInAdapter.push({
          plainDate: obj.plainDate,
          plainBuffer: obj.plainBuffer,
        });
        return await originalUpdate(qc, idField, id, obj, cols);
      });

      const entity = await CustomMetaEntity.creator(new ViewerContext(companionProvider))
        .setField('symbolDate', null)
        .setField('taggedBuffer', null)
        .setField('plainDate', null)
        .setField('plainBuffer', null)
        .setField('numericBox', null)
        .createAsync();

      // Subclasses of DateField / BufferField with symbol or string metadata reach their write
      // transformers intact; ZonedDate and custom Buffer prototypes reach the adapter intact
      const symDate = Object.assign(new Date(1_700_000_005_000), {
        [zoneSymbol]: 'UTC',
      });
      const taggedBuf = Object.assign(Buffer.from([1]), { tag: 'UTC' });
      const zoned = new ZonedDate(1_700_000_006_000, 'America/Los_Angeles');
      const customBufferProto = Object.create(Buffer.prototype);
      const customBuffer = Object.setPrototypeOf(Buffer.from([0xaa, 0xbb]), customBufferProto);

      const updated1 = await CustomMetaEntity.updater(entity)
        .setField('symbolDate', symDate)
        .setField('taggedBuffer', taggedBuf)
        .setField('plainDate', zoned)
        .setField('plainBuffer', customBuffer)
        .updateAsync();
      expect(serializedSymbolDates).toEqual([JSON.stringify([1_700_000_005_000, 'UTC'])]);
      expect(serializedTaggedBuffers).toEqual([JSON.stringify([1, 'UTC'])]);
      expect(observedInBeforeUpdate[0]).toBe(zoned);
      expect(observedInAdapter[0]?.plainDate).toBe(zoned);
      expect((observedInAdapter[0]!.plainDate as ZonedDate).zone).toBe('America/Los_Angeles');
      expect(observedInAdapter[0]?.plainBuffer).toBe(customBuffer);
      expect(Object.getPrototypeOf(observedInAdapter[0]?.plainBuffer)).toBe(customBufferProto);

      // Symbol-decorated Date on built-in DateField and proxies with throwing ownKeys or
      // getPrototypeOf traps pass through preparation and invalidation without firing traps
      const plainSymDate = Object.assign(new Date(1_700_000_007_000), {
        [zoneSymbol]: 'CET',
      });
      const updated2 = await CustomMetaEntity.updater(updated1)
        .setField('plainDate', plainSymDate)
        .updateAsync();
      expect(observedInAdapter[1]?.plainDate).toBe(plainSymDate);
      expect((observedInAdapter[1]!.plainDate as SymbolDate)[zoneSymbol]).toBe('CET');

      const underlyingDate = new Date(1_700_000_008_000);
      const ownKeysTrappingDateProxy = new Proxy(underlyingDate, {
        get(target, prop) {
          return prop === 'getTime' ? () => target.getTime() : Reflect.get(target, prop);
        },
        ownKeys() {
          throw new Error('ownKeys trap should not run');
        },
      });
      const protoTrappingBoxProxy = new Proxy(
        { n: 1 },
        {
          getPrototypeOf() {
            throw new Error('unexpected reflection');
          },
        },
      );
      const updated3 = await CustomMetaEntity.updater(updated2)
        .setField('plainDate', ownKeysTrappingDateProxy)
        .setField('numericBox', protoTrappingBoxProxy)
        .updateAsync();
      expect(observedInAdapter[2]?.plainDate).toBe(ownKeysTrappingDateProxy);
      expect(serializedNumericBoxes).toHaveLength(1);
      expect(serializedNumericBoxes[0]).toBe(protoTrappingBoxProxy);
      expect(updated3.getField('numericBox')).toEqual({ n: 1 });
    });

    test('validates and detaches plain Date and Buffer inputs synchronously at updateAsync entry before transaction start', async () => {
      class NonZeroBufferField extends BufferField<false> {
        protected override validateInputValueInternal(value: Buffer): boolean {
          return super.validateInputValueInternal(value) && value[0] !== 0;
        }
      }
      interface SameTurnFields {
        id: string;
        payload: Buffer;
        when: Date;
      }
      const SameTurnEntity: TestEntityClass<SameTurnFields> = defineTestEntityClass<SameTurnFields>(
        'SameTurnEntity',
        () => sameTurnConfig,
      );
      const sameTurnConfig = new EntityConfiguration<SameTurnFields, 'id'>({
        idField: 'id',
        tableName: 'same_turn_entities',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          payload: new NonZeroBufferField({
            columnName: 'payload',
            cache: true,
          }),
          when: new DateField({ columnName: 'when', cache: true }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      const companionProvider = createUnitTestEntityCompanionProvider();
      const sameTurnEntity = await SameTurnEntity.creator(new ViewerContext(companionProvider))
        .setField('payload', Buffer.from([1]))
        .setField('when', new Date(1_700_000_000_000))
        .createAsync();

      const qcp = companionProvider.getQueryContextProviderForDatabaseAdapterFlavor('postgres');
      const originalRunInTx = qcp.runInTransactionAsync.bind(qcp);
      const runInTxSpy = jest
        .spyOn(qcp, 'runInTransactionAsync')
        .mockImplementation(async (runner, config) => {
          // Defer transaction entry to a microtask like Knex's transaction container does
          await Promise.resolve();
          return await originalRunInTx(runner, config);
        });
      try {
        // Preparation runs synchronously at updateAsync() entry before the transaction callback
        const invalidBytes = Buffer.from([0]);
        const invalidPending = SameTurnEntity.updater(sameTurnEntity)
          .setField('payload', invalidBytes)
          .updateAsync();
        invalidBytes[0] = 1;
        await expect(invalidPending).rejects.toThrow(EntityInvalidFieldValueError);

        // Plain DateField cloning also runs synchronously before the transaction callback
        const validDate = new Date(1_700_000_009_000);
        const validPending = SameTurnEntity.updater(sameTurnEntity)
          .setField('when', validDate)
          .updateAsync();
        validDate.setTime(Number.NaN);
        const validUpdated = await validPending;
        expect(validUpdated.getField('when').getTime()).toBe(1_700_000_009_000);
      } finally {
        runInTxSpy.mockRestore();
      }
    });

    test('reconstructs a prior uncached composite key from returned and reloaded values', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      const staleEntity = await TestEntity.creator(viewerContext)
        .setField('testIndexedField', 'index-1')
        .setField('stringField', 's1')
        .setField('intField', 1)
        .createAsync();
      await TestEntity.updater(staleEntity)
        .setField('stringField', 's2')
        .setField('intField', 2)
        .updateAsync();

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          // The pair is uncached, so only the transaction's DataLoader holds it
          const loadPairAsync = (): Promise<TestEntity | null> =>
            TestEntity.loader(viewerContext, queryContext).loadByCompositeFieldEqualingAsync(
              ['stringField', 'intField'],
              {
                stringField: 's2',
                intField: 2,
              },
            );
          expect(await loadPairAsync()).not.toBeNull();

          // The update returns "s2", which belongs to a cacheable composite key, but not the
          // integer, which the reload supplies
          await TestEntity.updater(staleEntity, queryContext)
            .setField('stringField', 's3')
            .updateAsync();

          expect(await loadPairAsync()).toBeNull();
        },
      );
    });

    test('evicts known keys in the transaction and at commit when decoding returned values throws', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { loadByIndexAsync } = createTestEntityLoaders(companionProvider);
      const entity = await TestEntity.creator(new ViewerContext(companionProvider))
        .setField('testIndexedField', 'index-1')
        .setField('stringField', 'string-1')
        .createAsync();
      expect(await loadByIndexAsync('index-1')).not.toBeNull();
      expect(await loadByIndexAsync('index-2')).toBeNull();

      const updateReadError = new Error('update read failed');
      await new ViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const txLoader = TestEntity.loader(new ViewerContext(companionProvider), queryContext);
          // Prime transactional DataLoaders for the ID, old key, and a miss for the new key
          expect((await txLoader.loadByIDAsync(entity.getID())).getField('testIndexedField')).toBe(
            'index-1',
          );
          expect(
            await txLoader.loadByFieldEqualingAsync('testIndexedField', 'index-1'),
          ).not.toBeNull();
          expect(await txLoader.loadByFieldEqualingAsync('testIndexedField', 'index-2')).toBeNull();

          await withThrowingReadTransformerAsync(companionProvider, updateReadError, async () => {
            await expect(
              TestEntity.updater(entity, queryContext)
                .setField('testIndexedField', 'index-2')
                .updateAsync(),
            ).rejects.toBe(updateReadError);
          });

          // Inside the transaction, known keys are evicted immediately even though decoding threw
          expect((await txLoader.loadByIDAsync(entity.getID())).getField('testIndexedField')).toBe(
            'index-2',
          );
          expect(await txLoader.loadByFieldEqualingAsync('testIndexedField', 'index-1')).toBeNull();
          expect(
            await txLoader.loadByFieldEqualingAsync('testIndexedField', 'index-2'),
          ).not.toBeNull();
        },
      );
      expect(await loadByIndexAsync('index-1')).toBeNull();
      expect(await loadByIndexAsync('index-2')).not.toBeNull();

      const updatedEntity = await TestEntity.loader(
        new ViewerContext(companionProvider),
      ).loadByIDAsync(entity.getID());
      const deleteReadError = new Error('delete read failed');
      await new ViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const txLoader = TestEntity.loader(new ViewerContext(companionProvider), queryContext);
          expect(await txLoader.loadByIDNullableAsync(entity.getID())).not.toBeNull();
          expect(
            await txLoader.loadByFieldEqualingAsync('testIndexedField', 'index-2'),
          ).not.toBeNull();

          await withThrowingReadTransformerAsync(companionProvider, deleteReadError, async () => {
            await expect(
              TestEntity.deleter(updatedEntity, queryContext).deleteAsync(),
            ).rejects.toBe(deleteReadError);
          });

          expect(await txLoader.loadByIDNullableAsync(entity.getID())).toBeNull();
          expect(await txLoader.loadByFieldEqualingAsync('testIndexedField', 'index-2')).toBeNull();
        },
      );
      expect(
        await TestEntity.loader(new ViewerContext(companionProvider)).loadByIDNullableAsync(
          entity.getID(),
        ),
      ).toBeNull();
      expect(await loadByIndexAsync('index-2')).toBeNull();

      // Immediate cleanup failing after a decode error must not mask the original decode error
      const entity2 = await TestEntity.creator(new ViewerContext(companionProvider))
        .setField('testIndexedField', 'index-3')
        .setField('stringField', 'string-1')
        .createAsync();
      expect(await loadByIndexAsync('index-4')).toBeNull();
      const dataManager =
        companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator.dataManager;
      jest
        .spyOn(dataManager, 'invalidateKeyValuePairsForTransaction')
        .mockImplementationOnce(() => {
          throw new Error('cleanup failed');
        });
      await updateAndCommitAfterFailureAsync(
        companionProvider,
        entity2,
        { testIndexedField: 'index-4' },
        'read',
      );
      expect(await loadByIndexAsync('index-3')).toBeNull();
      expect(await loadByIndexAsync('index-4')).not.toBeNull();
    });

    test.each([
      {
        label: 'defined assignments',
        initialFields: { testIndexedField: 'index-2' as string | undefined },
        primedComposite: null,
        expectedIndex: 'index-2',
        expectedString: 'string-1',
      },
      {
        label: 'omitted undefined assignment',
        initialFields: { testIndexedField: undefined, stringField: 'string-2' },
        primedComposite: {
          stringField: 'string-2',
          testIndexedField: 'index-1',
        },
        expectedIndex: 'index-1',
        expectedString: 'string-2',
      },
    ])(
      'preserves completed write invalidation when an updater is reused after a decode failure ($label)',
      async ({ initialFields, primedComposite, expectedIndex, expectedString }) => {
        const companionProvider = createUnitTestEntityCompanionProvider();
        const { loadByIndexAsync, loadByCompositeAsync } =
          createTestEntityLoaders(companionProvider);
        const entity = await TestEntity.creator(new ViewerContext(companionProvider))
          .setField('testIndexedField', 'index-1')
          .setField('stringField', 'string-1')
          .createAsync();
        if (primedComposite) {
          expect(
            await loadByCompositeAsync(
              primedComposite.stringField,
              primedComposite.testIndexedField,
            ),
          ).toBeNull();
        } else {
          expect(await loadByIndexAsync(expectedIndex)).toBeNull();
        }

        stripUndefinedOnUpdateOnce(companionProvider);
        const readError = new Error('read failed');
        const retryAuthError = new Error('retry unauthorized');
        const { privacyPolicy } = companionProvider.getCompanionForEntity(TestEntity);
        await new ViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            const updater = TestEntity.updater(entity, queryContext);
            for (const [fieldName, value] of Object.entries(initialFields)) {
              updater.setField(
                fieldName as keyof TestFields,
                value as TestFields[keyof TestFields],
              );
            }
            await withThrowingReadTransformerAsync(companionProvider, readError, async () => {
              await expect(updater.updateAsync()).rejects.toBe(readError);
            });

            // Reuse the updater with a different value and fail authorization before SQL runs
            jest.spyOn(privacyPolicy, 'authorizeUpdateAsync').mockRejectedValueOnce(retryAuthError);
            await expect(
              updater.setField('testIndexedField', 'index-retry').updateAsync(),
            ).rejects.toBe(retryAuthError);
          },
        );

        const stored = await TestEntity.loader(new ViewerContext(companionProvider)).loadByIDAsync(
          entity.getID(),
        );
        expect(stored.getField('testIndexedField')).toBe(expectedIndex);
        expect(stored.getField('stringField')).toBe(expectedString);
        if (primedComposite) {
          expect(
            await loadByCompositeAsync(
              primedComposite.stringField,
              primedComposite.testIndexedField,
            ),
          ).not.toBeNull();
        } else {
          expect(await loadByIndexAsync(expectedIndex)).not.toBeNull();
        }
      },
    );

    test('ignores builder mutations made while an update is in flight', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { loadByIndexAsync } = createTestEntityLoaders(companionProvider);
      const entity = await TestEntity.creator(new ViewerContext(companionProvider))
        .setField('testIndexedField', 'index-1')
        .setField('stringField', 'string-1')
        .createAsync();
      expect(await loadByIndexAsync('index-2')).toBeNull();

      const authStarted = createDeferred();
      const authReleased = createDeferred();
      const { privacyPolicy } = companionProvider.getCompanionForEntity(TestEntity);
      const originalAuthorize = privacyPolicy.authorizeUpdateAsync.bind(privacyPolicy);
      jest
        .spyOn(privacyPolicy, 'authorizeUpdateAsync')
        .mockImplementationOnce(async (vc, qc, evalCtx, entityArg, metrics) => {
          authStarted.resolve();
          await authReleased.promise;
          return await originalAuthorize(vc, qc, evalCtx, entityArg, metrics);
        });

      const updater = TestEntity.updater(entity).setField('testIndexedField', 'index-2');
      const pendingUpdate = updater.updateAsync();
      try {
        const winner = await Promise.race([
          authStarted.promise.then(() => 'auth'),
          pendingUpdate.then(
            () => 'resolved',
            () => 'rejected',
          ),
        ]);
        expect(winner).toBe('auth');
        updater.setField('testIndexedField', 'index-mutated');
      } finally {
        authReleased.resolve();
        await Promise.allSettled([pendingUpdate]);
      }
      const updated = await pendingUpdate;
      expect(updated.getField('testIndexedField')).toBe('index-2');
      expect(await loadByIndexAsync('index-2')).not.toBeNull();
    });

    test.each([
      { field: 'when', mode: 'reload succeeds' },
      { field: 'when', mode: 'reload fails' },
      { field: 'token', mode: 'reload succeeds' },
      { field: 'token', mode: 'reload fails' },
    ] as const)(
      'preserves invalidation when caller mutates an assigned $field before commit ($mode)',
      async ({ field, mode }) => {
        interface MutableKeyFields {
          id: string;
          email: string;
          when: Date;
          token: Buffer;
        }
        const MutableKeyEntity: TestEntityClass<MutableKeyFields> =
          defineTestEntityClass<MutableKeyFields>('MutableKeyEntity', () => config);
        const config = new EntityConfiguration<MutableKeyFields, 'id'>({
          idField: 'id',
          tableName: 'mutable_key_entities',
          schema: {
            id: new UUIDField({ columnName: 'id', cache: true }),
            email: new StringField({ columnName: 'email', cache: true }),
            when: new DateField({ columnName: 'when', cache: true }),
            token: new BufferField({ columnName: 'token', cache: true }),
          },
          compositeFieldDefinitions: [
            { compositeField: ['email', 'when'], cache: true },
            { compositeField: ['email', 'token'], cache: true },
          ],
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });

        const companionProvider = createUnitTestEntityCompanionProvider();
        wrapAdapterWithMutableBoundary<MutableKeyFields>(
          companionProvider.getCompanionForEntity(MutableKeyEntity).tableDataCoordinator
            .databaseAdapter,
        );

        const t0 = 1_700_000_000_000;
        const t1 = 1_700_000_001_000;
        const t2 = 1_700_000_002_000;
        const staleEntity = await MutableKeyEntity.creator(new ViewerContext(companionProvider))
          .setField('email', 'A')
          .setField('when', new Date(t0))
          .setField('token', Buffer.from([0x01, 0x02]))
          .createAsync();
        await MutableKeyEntity.updater(staleEntity).setField('email', 'B').updateAsync();

        const loadByWhenAsync = (
          when: Date,
        ): Promise<Entity<MutableKeyFields, 'id', ViewerContext> | null> =>
          MutableKeyEntity.loader(
            new ViewerContext(companionProvider),
          ).loadByCompositeFieldEqualingAsync(['email', 'when'], {
            email: 'B',
            when,
          });
        const loadByTokenAsync = (
          token: Buffer,
        ): Promise<Entity<MutableKeyFields, 'id', ViewerContext> | null> =>
          MutableKeyEntity.loader(
            new ViewerContext(companionProvider),
          ).loadByCompositeFieldEqualingAsync(['email', 'token'], {
            email: 'B',
            token,
          });

        // Test each mutable field in its own transaction so a second update cannot repair a missed copy
        if (field === 'when') {
          expect(await loadByWhenAsync(new Date(t1))).toBeNull();
        } else {
          expect(await loadByTokenAsync(Buffer.from([0x11, 0x22]))).toBeNull();
        }

        await new ViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            const runUpdateAsync = async (runAsync: () => Promise<unknown>): Promise<void> => {
              if (mode === 'reload fails') {
                const reloadError = new Error('reload failed');
                jest
                  .spyOn(
                    companionProvider.getCompanionForEntity(MutableKeyEntity).privacyPolicy,
                    'authorizeReadAsync',
                  )
                  .mockRejectedValueOnce(reloadError);
                await expect(runAsync()).rejects.toBe(reloadError);
              } else {
                await runAsync();
              }
            };
            if (field === 'when') {
              const whenInput = new Date(t1);
              await runUpdateAsync(() =>
                MutableKeyEntity.updater(staleEntity, queryContext)
                  .setField('when', whenInput)
                  .updateAsync(),
              );
              whenInput.setTime(t2);
            } else {
              const tokenInput = Buffer.from([0x11, 0x22]);
              await runUpdateAsync(() =>
                MutableKeyEntity.updater(staleEntity, queryContext)
                  .setField('token', tokenInput)
                  .updateAsync(),
              );
              tokenInput.fill(0xff);
            }
          },
        );

        const stored = await MutableKeyEntity.loader(
          new ViewerContext(companionProvider),
        ).loadByIDAsync(staleEntity.getID());
        if (field === 'when') {
          expect(stored.getField('when').getTime()).toBe(t1);
          expect(await loadByWhenAsync(new Date(t1))).not.toBeNull();
        } else {
          expect(stored.getField('token')).toEqual(Buffer.from([0x11, 0x22]));
          expect(await loadByTokenAsync(Buffer.from([0x11, 0x22]))).not.toBeNull();
        }
      },
    );

    test.each(['when', 'token'] as const)(
      'clones assigned %s before SQL binding so mutating it pre-bind cannot diverge from invalidation on denied reload',
      async (field) => {
        interface MutableBindFields {
          id: string;
          email: string;
          when: Date;
          token: Buffer;
        }
        const MutableBindEntity: TestEntityClass<MutableBindFields> =
          defineTestEntityClass<MutableBindFields>('MutableBindEntity', () => config);
        const config = new EntityConfiguration<MutableBindFields, 'id'>({
          idField: 'id',
          tableName: 'mutable_bind_entities',
          schema: {
            id: new UUIDField({ columnName: 'id', cache: true }),
            email: new StringField({ columnName: 'email', cache: true }),
            when: new DateField({ columnName: 'when', cache: true }),
            token: new BufferField({ columnName: 'token', cache: true }),
          },
          compositeFieldDefinitions: [
            { compositeField: ['email', 'when'], cache: true },
            { compositeField: ['email', 'token'], cache: true },
          ],
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });

        const companionProvider = createUnitTestEntityCompanionProvider();
        const { databaseAdapter } =
          companionProvider.getCompanionForEntity(MutableBindEntity).tableDataCoordinator;
        const originalUpdate = databaseAdapter.updateAsync.bind(databaseAdapter);
        let preBindMutate: (() => void) | undefined;
        jest
          .spyOn(databaseAdapter, 'updateAsync')
          .mockImplementation(async (qc, idField, id, obj, cols) => {
            // Mutate the caller's reference right before the adapter binds and writes it
            preBindMutate?.();
            return await originalUpdate(qc, idField, id, obj, cols);
          });

        const t0 = 1_700_000_000_000;
        const t1 = 1_700_000_001_000;
        const t2 = 1_700_000_002_000;
        const entity = await MutableBindEntity.creator(new ViewerContext(companionProvider))
          .setField('email', 'A')
          .setField('when', new Date(t0))
          .setField('token', Buffer.from([0x01, 0x02]))
          .createAsync();

        const loadSharedWhenAsync = (
          when: Date,
        ): Promise<Entity<MutableBindFields, 'id', ViewerContext> | null> =>
          MutableBindEntity.loader(
            new ViewerContext(companionProvider),
          ).loadByCompositeFieldEqualingAsync(['email', 'when'], {
            email: 'A',
            when,
          });
        const loadSharedTokenAsync = (
          token: Buffer,
        ): Promise<Entity<MutableBindFields, 'id', ViewerContext> | null> =>
          MutableBindEntity.loader(
            new ViewerContext(companionProvider),
          ).loadByCompositeFieldEqualingAsync(['email', 'token'], {
            email: 'A',
            token,
          });

        if (field === 'when') {
          expect(await loadSharedWhenAsync(new Date(t1))).toBeNull();
          expect(await loadSharedWhenAsync(new Date(t2))).toBeNull();
        } else {
          expect(await loadSharedTokenAsync(Buffer.from([0x11, 0x22]))).toBeNull();
          expect(await loadSharedTokenAsync(Buffer.from([0xff, 0xff]))).toBeNull();
        }

        const reloadError = new Error('reload denied');
        const { privacyPolicy } = companionProvider.getCompanionForEntity(MutableBindEntity);
        await new ViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            const txLoader = MutableBindEntity.loader(
              new ViewerContext(companionProvider),
              queryContext,
            );
            jest.spyOn(privacyPolicy, 'authorizeReadAsync').mockRejectedValueOnce(reloadError);
            if (field === 'when') {
              expect(
                await txLoader.loadByCompositeFieldEqualingAsync(['email', 'when'], {
                  email: 'A',
                  when: new Date(t1),
                }),
              ).toBeNull();
              expect(
                await txLoader.loadByCompositeFieldEqualingAsync(['email', 'when'], {
                  email: 'A',
                  when: new Date(t2),
                }),
              ).toBeNull();
              const whenInput = new Date(t1);
              preBindMutate = () => whenInput.setTime(t2);
              await expect(
                MutableBindEntity.updater(entity, queryContext)
                  .setField('when', whenInput)
                  .updateAsync(),
              ).rejects.toBe(reloadError);
              expect(
                await txLoader.loadByCompositeFieldEqualingAsync(['email', 'when'], {
                  email: 'A',
                  when: new Date(t1),
                }),
              ).not.toBeNull();
              expect(
                await txLoader.loadByCompositeFieldEqualingAsync(['email', 'when'], {
                  email: 'A',
                  when: new Date(t2),
                }),
              ).toBeNull();
            } else {
              expect(
                await txLoader.loadByCompositeFieldEqualingAsync(['email', 'token'], {
                  email: 'A',
                  token: Buffer.from([0x11, 0x22]),
                }),
              ).toBeNull();
              expect(
                await txLoader.loadByCompositeFieldEqualingAsync(['email', 'token'], {
                  email: 'A',
                  token: Buffer.from([0xff, 0xff]),
                }),
              ).toBeNull();
              const tokenInput = Buffer.from([0x11, 0x22]);
              preBindMutate = () => tokenInput.fill(0xff);
              await expect(
                MutableBindEntity.updater(entity, queryContext)
                  .setField('token', tokenInput)
                  .updateAsync(),
              ).rejects.toBe(reloadError);
              expect(
                await txLoader.loadByCompositeFieldEqualingAsync(['email', 'token'], {
                  email: 'A',
                  token: Buffer.from([0x11, 0x22]),
                }),
              ).not.toBeNull();
              expect(
                await txLoader.loadByCompositeFieldEqualingAsync(['email', 'token'], {
                  email: 'A',
                  token: Buffer.from([0xff, 0xff]),
                }),
              ).toBeNull();
            }
          },
        );

        const stored = await MutableBindEntity.loader(
          new ViewerContext(companionProvider),
        ).loadByIDAsync(entity.getID());
        if (field === 'when') {
          expect(stored.getField('when').getTime()).toBe(t1);
          expect(await loadSharedWhenAsync(new Date(t1))).not.toBeNull();
          expect(await loadSharedWhenAsync(new Date(t2))).toBeNull();
        } else {
          expect(stored.getField('token')).toEqual(Buffer.from([0x11, 0x22]));
          expect(await loadSharedTokenAsync(Buffer.from([0x11, 0x22]))).not.toBeNull();
          expect(await loadSharedTokenAsync(Buffer.from([0xff, 0xff]))).toBeNull();
        }
      },
    );

    test.each(['when', 'token'] as const)(
      'detaches entity-owned %s values when mutating the entity reference before commit on update and delete',
      async (field) => {
        interface AliasedKeyFields {
          id: string;
          when: Date;
          otherWhen: Date;
          token: Buffer;
          otherToken: Buffer;
        }
        const AliasedKeyEntity: TestEntityClass<AliasedKeyFields> =
          defineTestEntityClass<AliasedKeyFields>('AliasedKeyEntity', () => config);
        const config = new EntityConfiguration<AliasedKeyFields, 'id'>({
          idField: 'id',
          tableName: 'aliased_key_entities',
          schema: {
            id: new UUIDField({ columnName: 'id', cache: true }),
            when: new DateField({ columnName: 'when', cache: true }),
            otherWhen: new DateField({ columnName: 'other_when', cache: true }),
            token: new BufferField({ columnName: 'token', cache: true }),
            otherToken: new BufferField({
              columnName: 'other_token',
              cache: true,
            }),
          },
          compositeFieldDefinitions: [
            { compositeField: ['when', 'otherWhen'], cache: true },
            { compositeField: ['token', 'otherToken'], cache: true },
          ],
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });

        const companionProvider = createUnitTestEntityCompanionProvider();
        wrapAdapterWithMutableBoundary<AliasedKeyFields>(
          companionProvider.getCompanionForEntity(AliasedKeyEntity).tableDataCoordinator
            .databaseAdapter,
        );

        const t0 = 1_700_000_000_000;
        const t1 = 1_700_000_001_000;
        const t2 = 1_700_000_002_000;
        const entity = await AliasedKeyEntity.creator(new ViewerContext(companionProvider))
          .setField('when', new Date(t0))
          .setField('otherWhen', new Date(t1))
          .setField('token', Buffer.from([0x01, 0x02]))
          .setField('otherToken', Buffer.from([0x03, 0x04]))
          .createAsync();

        const loadPairAsync = (): Promise<Entity<AliasedKeyFields, 'id', ViewerContext> | null> =>
          field === 'when'
            ? AliasedKeyEntity.loader(
                new ViewerContext(companionProvider),
              ).loadByCompositeFieldEqualingAsync(['when', 'otherWhen'], {
                when: new Date(t0),
                otherWhen: new Date(t0),
              })
            : AliasedKeyEntity.loader(
                new ViewerContext(companionProvider),
              ).loadByCompositeFieldEqualingAsync(['token', 'otherToken'], {
                token: Buffer.from([0x01, 0x02]),
                otherToken: Buffer.from([0x01, 0x02]),
              });

        // Prime negative miss before aliased update
        expect(await loadPairAsync()).toBeNull();
        await new ViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            if (field === 'when') {
              const borrowed = entity.getField('when');
              await AliasedKeyEntity.updater(entity, queryContext)
                .setField('otherWhen', borrowed)
                .updateAsync();
              borrowed.setTime(t2);
            } else {
              const borrowed = entity.getField('token');
              await AliasedKeyEntity.updater(entity, queryContext)
                .setField('otherToken', borrowed)
                .updateAsync();
              borrowed.fill(0xff);
            }
          },
        );
        expect(await loadPairAsync()).not.toBeNull();

        // Now prime positive hit and mutate entity-owned value before committing delete
        const fresh = await AliasedKeyEntity.loader(
          new ViewerContext(companionProvider),
        ).loadByIDAsync(entity.getID());
        expect(await loadPairAsync()).not.toBeNull();
        await new ViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            if (field === 'when') {
              const borrowed = fresh.getField('when');
              await AliasedKeyEntity.deleter(fresh, queryContext).deleteAsync();
              borrowed.setTime(t2);
            } else {
              const borrowed = fresh.getField('token');
              await AliasedKeyEntity.deleter(fresh, queryContext).deleteAsync();
              borrowed.fill(0xff);
            }
          },
        );
        expect(await loadPairAsync()).toBeNull();
      },
    );

    test('detaches root, callback, and inbound referencing entities with mutable Buffer fields during cascade deletion and update', async () => {
      interface BufferParentFields {
        id: Buffer;
        label: string;
        updatedAt: Date;
      }
      interface BufferChildFields {
        id: string;
        parentId: Buffer;
      }
      interface BufferSetNullChildFields {
        id: Buffer;
        parentId: Buffer | null;
        cascadeParentId: Buffer | null;
      }
      let mutateParentInAuth = false;
      let mutateParentInBeforeDelete = false;
      let mutateParentInBeforeUpdate = false;
      let mutateLoadedSetNullChildID = false;
      const observedReloadPreviousHex: string[] = [];
      const observedAfterUpdatePreviousHex: string[] = [];
      const observedAfterDeleteEntityHex: string[] = [];
      const observedCascadeCauseHex: string[] = [];
      class MutatingParentPrivacyPolicy extends AllowAllTestPrivacyPolicy {
        override async authorizeReadAsync(
          viewerContext: ViewerContext,
          queryContext: EntityQueryContext,
          evaluationContext: any,
          entity: any,
          metricsAdapter: any,
        ): Promise<any> {
          if (evaluationContext.previousValue) {
            observedReloadPreviousHex.push(evaluationContext.previousValue.getID().toString('hex'));
          }
          return await super.authorizeReadAsync(
            viewerContext,
            queryContext,
            evaluationContext,
            entity,
            metricsAdapter,
          );
        }
        override async authorizeDeleteAsync(
          viewerContext: ViewerContext,
          queryContext: EntityQueryContext,
          evaluationContext: any,
          entity: any,
          metricsAdapter: any,
        ): Promise<any> {
          if (mutateParentInAuth) {
            entity.getID()[0] = 0x02;
          }
          return await super.authorizeDeleteAsync(
            viewerContext,
            queryContext,
            evaluationContext,
            entity,
            metricsAdapter,
          );
        }
      }
      class MutatingParentTrigger extends EntityMutationTrigger<any, any, any, any> {
        constructor(
          private readonly kind: 'beforeDelete' | 'afterDelete' | 'beforeUpdate' | 'afterUpdate',
        ) {
          super();
        }
        async executeAsync(
          _viewerContext: any,
          _queryContext: any,
          entity: any,
          mutationInfo: any,
        ): Promise<void> {
          if (this.kind === 'beforeDelete' && mutateParentInBeforeDelete) {
            entity.getID()[0] = 0x02;
          } else if (this.kind === 'afterDelete') {
            observedAfterDeleteEntityHex.push(entity.getID().toString('hex'));
          } else if (this.kind === 'beforeUpdate' && mutateParentInBeforeUpdate) {
            entity.getID()[0] = 0x02;
            mutationInfo.previousValue.getID()[0] = 0x02;
            entity.getField('updatedAt').setTime(1_700_000_099_000);
          } else if (this.kind === 'afterUpdate') {
            observedAfterUpdatePreviousHex.push(mutationInfo.previousValue.getID().toString('hex'));
          }
        }
      }
      const BufferChildEntity: TestEntityClass<BufferChildFields> =
        defineTestEntityClass<BufferChildFields>('BufferChildEntity', () => childConfig);
      const BufferSetNullChildEntity: TestEntityClass<BufferSetNullChildFields> =
        defineTestEntityClass<BufferSetNullChildFields>(
          'BufferSetNullChildEntity',
          () => setNullChildConfig,
        );
      const BufferParentEntity: TestEntityClass<BufferParentFields> =
        defineTestEntityClass<BufferParentFields>('BufferParentEntity', () => parentConfig, {
          privacyPolicyClass: MutatingParentPrivacyPolicy,
          mutationTriggers: {
            beforeDelete: [new MutatingParentTrigger('beforeDelete')],
            afterDelete: [new MutatingParentTrigger('afterDelete')],
            beforeUpdate: [new MutatingParentTrigger('beforeUpdate')],
            afterUpdate: [new MutatingParentTrigger('afterUpdate')],
          },
        });
      const childConfig = new EntityConfiguration<BufferChildFields, 'id'>({
        idField: 'id',
        tableName: 'buffer_cascade_children',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          parentId: new BufferField({
            columnName: 'parent_id',
            cache: false,
            association: {
              associatedEntityClass: BufferParentEntity,
              edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
            },
          }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      const setNullChildConfig = new EntityConfiguration<BufferSetNullChildFields, 'id'>({
        idField: 'id',
        tableName: 'buffer_set_null_children',
        schema: {
          id: new BufferField({ columnName: 'id', cache: true }),
          parentId: new BufferField({
            columnName: 'parent_id',
            cache: false,
            association: {
              associatedEntityClass: BufferParentEntity,
              edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
            },
          }),
          cascadeParentId: new BufferField({
            columnName: 'cascade_parent_id',
            cache: false,
            association: {
              associatedEntityClass: BufferParentEntity,
              edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
            },
          }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      const parentConfig = new EntityConfiguration<BufferParentFields, 'id'>({
        idField: 'id',
        tableName: 'buffer_cascade_parents',
        schema: {
          id: new BufferField({ columnName: 'id', cache: true }),
          label: new StringField({ columnName: 'label' }),
          updatedAt: new DateField({ columnName: 'updated_at', cache: false }),
        },
        inboundEdges: [BufferChildEntity, BufferSetNullChildEntity],
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const companionProvider = createUnitTestEntityCompanionProvider();
      const parentAdapter = companionProvider.getCompanionForEntity(BufferParentEntity)
        .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<BufferParentFields, 'id'>;
      const setNullAdapter = companionProvider.getCompanionForEntity(BufferSetNullChildEntity)
        .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<
        BufferSetNullChildFields,
        'id'
      >;
      wrapAdapterWithMutableBoundary<BufferParentFields>(parentAdapter);
      wrapAdapterWithMutableBoundary<BufferChildFields>(
        companionProvider.getCompanionForEntity(BufferChildEntity).tableDataCoordinator
          .databaseAdapter,
      );
      wrapAdapterWithMutableBoundary<BufferSetNullChildFields>(setNullAdapter);
      const t0 = 1_700_000_000_000;
      const t1 = 1_700_000_001_000;
      parentAdapter
        .getObjectCollectionForTable(parentConfig.tableName)
        .push(
          { id: Buffer.from([0x01]), label: 'a', updated_at: new Date(t0) },
          { id: Buffer.from([0x02]), label: 'b', updated_at: new Date(t0) },
        );
      setNullAdapter.getObjectCollectionForTable(setNullChildConfig.tableName).push(
        { id: Buffer.from([0x10]), parent_id: Buffer.from([0x01]), cascade_parent_id: null },
        { id: Buffer.from([0x20]), parent_id: Buffer.from([0x02]), cascade_parent_id: null },
        {
          id: Buffer.from([0x30]),
          parent_id: Buffer.from([0x01]),
          cascade_parent_id: Buffer.from([0x01]),
        },
      );
      const childOfA = await BufferChildEntity.creator(new ViewerContext(companionProvider))
        .setField('parentId', Buffer.from([0x01]))
        .createAsync();
      const childOfB = await BufferChildEntity.creator(new ViewerContext(companionProvider))
        .setField('parentId', Buffer.from([0x02]))
        .createAsync();

      // Mutating entity.getID(), previousValue.getID(), and assigned Date in beforeUpdate must not
      // redirect SQL predicates, SQL bindings, reloads, later hooks, or eviction
      const parentAForUpdate = await BufferParentEntity.loader(
        new ViewerContext(companionProvider),
      ).loadByIDAsync(Buffer.from([0x01]));
      mutateParentInBeforeUpdate = true;
      try {
        const updatedA = await BufferParentEntity.updater(parentAForUpdate)
          .setField('label', 'a-updated')
          .setField('updatedAt', new Date(t1))
          .updateAsync();
        expect(updatedA.getID()).toEqual(Buffer.from([0x01]));
        expect(updatedA.getField('label')).toBe('a-updated');
        expect(updatedA.getField('updatedAt').getTime()).toBe(t1);
      } finally {
        mutateParentInBeforeUpdate = false;
      }
      expect(observedReloadPreviousHex).toEqual(['01']);
      expect(observedAfterUpdatePreviousHex).toEqual(['01']);
      expect(
        (
          await BufferParentEntity.loader(new ViewerContext(companionProvider)).loadByIDAsync(
            Buffer.from([0x02]),
          )
        ).getField('label'),
      ).toBe('b');

      // Spy on BufferSetNullChildEntity's authorizeReadAsync so we record the cascade cause ID and
      // capture the surviving SET_NULL child (0x10). Mutate its live Buffer ID to 0x30 (which is
      // planned for CASCADE_DELETE in the same configuration) before rowDeletions matching runs in
      // nullifyReferencesAsync; 0x10 must still be nullified while 0x30 is deleted and 0x20 stays
      // untouched. Also mutate parent A's ID in caller, authorizeDeleteAsync, and beforeDelete.
      const setNullCompanion = companionProvider.getCompanionForEntity(BufferSetNullChildEntity);
      const origAuthorizeRead = setNullCompanion.privacyPolicy.authorizeReadAsync.bind(
        setNullCompanion.privacyPolicy,
      );
      let loadedSurvivingSetNullEntity: any;
      const readSpy = jest
        .spyOn(setNullCompanion.privacyPolicy, 'authorizeReadAsync')
        .mockImplementation(async (vc, qc, evalCtx, entity, metrics) => {
          if (
            mutateLoadedSetNullChildID &&
            evalCtx.cascadingDeleteCause !== null &&
            evalCtx.previousValue === null
          ) {
            observedCascadeCauseHex.push(
              evalCtx.cascadingDeleteCause.entity.getID().toString('hex'),
            );
            if (entity.getID()[0] === 0x10) {
              loadedSurvivingSetNullEntity = entity;
            }
          }
          return await origAuthorizeRead(vc, qc, evalCtx, entity, metrics);
        });
      const parentA = await BufferParentEntity.loader(
        new ViewerContext(companionProvider),
      ).loadByIDAsync(Buffer.from([0x01]));
      const qcp = companionProvider.getQueryContextProviderForDatabaseAdapterFlavor('postgres');
      const originalRunInTx = qcp.runInTransactionAsync.bind(qcp);
      const runInTxSpy = jest
        .spyOn(qcp, 'runInTransactionAsync')
        .mockImplementation(async (runner, config) => {
          await Promise.resolve();
          return await originalRunInTx(runner, config);
        });
      // Mutate the loaded 0x10 entity's live ID to 0x30 when nullifyReferencesAsync builds
      // rowDeletions (strictly after planning captures it and strictly before rowDeletions matching)
      let mutatedBeforeRowMatching = false;
      const origGetCompanion = companionProvider.getCompanionForEntity.bind(companionProvider);
      const getCompanionSpy = jest
        .spyOn(companionProvider, 'getCompanionForEntity')
        .mockImplementation((entityClass) => {
          if (
            !mutatedBeforeRowMatching &&
            loadedSurvivingSetNullEntity &&
            (entityClass as unknown) === BufferParentEntity
          ) {
            mutatedBeforeRowMatching = true;
            loadedSurvivingSetNullEntity.getID()[0] = 0x30;
          }
          return origGetCompanion(entityClass);
        });
      mutateParentInAuth = true;
      mutateParentInBeforeDelete = true;
      mutateLoadedSetNullChildID = true;
      try {
        const liveID = parentA.getID();
        const pending = BufferParentEntity.deleter(parentA).deleteAsync();
        liveID[0] = 0x02;
        await pending;
      } finally {
        mutateParentInAuth = false;
        mutateParentInBeforeDelete = false;
        mutateLoadedSetNullChildID = false;
        getCompanionSpy.mockRestore();
        readSpy.mockRestore();
        runInTxSpy.mockRestore();
      }
      expect(mutatedBeforeRowMatching).toBe(true);
      expect(observedCascadeCauseHex.length).toBeGreaterThan(0);
      expect(observedCascadeCauseHex.every((hex) => hex === '01')).toBe(true);
      expect(observedAfterDeleteEntityHex).toEqual(['01']);

      const freshVC = new ViewerContext(companionProvider);
      expect(
        await BufferParentEntity.loader(freshVC).loadByIDNullableAsync(Buffer.from([0x01])),
      ).toBeNull();
      expect(
        await BufferChildEntity.loader(freshVC).loadByIDNullableAsync(childOfA.getID()),
      ).toBeNull();
      expect(
        await BufferSetNullChildEntity.loader(freshVC).loadByIDNullableAsync(Buffer.from([0x30])),
      ).toBeNull();
      expect(
        (
          await BufferSetNullChildEntity.loader(freshVC).loadByIDAsync(Buffer.from([0x10]))
        ).getField('parentId'),
      ).toBeNull();
      expect(
        (
          await BufferSetNullChildEntity.loader(freshVC).loadByIDAsync(Buffer.from([0x20]))
        ).getField('parentId'),
      ).toEqual(Buffer.from([0x02]));
      expect(
        (
          await BufferParentEntity.loader(freshVC).loadByIDNullableAsync(Buffer.from([0x02]))
        )?.getField('label'),
      ).toBe('b');
      expect(
        await BufferChildEntity.loader(freshVC).loadByIDNullableAsync(childOfB.getID()),
      ).not.toBeNull();
    });

    test('falls back to post-reload composite reconstruction when adapter omits pre-update columns', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      const staleEntity = await TestEntity.creator(viewerContext)
        .setField('testIndexedField', 'fb-1')
        .setField('stringField', 's-1')
        .createAsync();
      await TestEntity.updater(staleEntity).setField('testIndexedField', 'fb-2').updateAsync();

      // Warm cache on the concurrently changed composite key
      expect(
        await TestEntity.loader(viewerContext).loadByCompositeFieldEqualingAsync(
          ['stringField', 'testIndexedField'],
          { stringField: 's-1', testIndexedField: 'fb-2' },
        ),
      ).not.toBeNull();

      // Simulate a custom adapter that does not return objectBefore
      const adapter =
        companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator.databaseAdapter;
      const originalUpdate = adapter.updateAsync.bind(adapter);
      jest.spyOn(adapter, 'updateAsync').mockImplementationOnce(async (qc, idField, id, obj) => {
        await originalUpdate(qc, idField, id, obj);
        return {};
      });

      await TestEntity.updater(staleEntity).setField('stringField', 's-2').updateAsync();
      expect(
        await TestEntity.loader(viewerContext).loadByCompositeFieldEqualingAsync(
          ['stringField', 'testIndexedField'],
          { stringField: 's-1', testIndexedField: 'fb-2' },
        ),
      ).toBeNull();
    });
  });

  describe('deletion of a cycle that clears a SET_NULL reference to a row that another writer changed', () => {
    interface NodeFields {
      id: string;
      slug: string;
      cascade_id: string | null;
      set_null_id: string | null;
    }

    type Failure = 'none' | 'trigger' | 'sibling after clear' | 'sibling during clear';

    const failureError = new Error('failure after the clear');

    // B references A through SET_NULL and A references B through CASCADE_DELETE, so deleting B
    // clears B's reference, deletes A and then deletes B. C survives and references B through
    // SET_NULL, so the deletion also nullifies C's reference alongside the clear.
    async function setUpAsync(
      failure: Failure,
      options: { simulateConcurrentWriter?: boolean } = {},
    ): Promise<{
      companionProvider: ReturnType<typeof createUnitTestEntityCompanionProvider>;
      NodeEntity: TestEntityClass<NodeFields>;
      nodeA: Entity<NodeFields, 'id', TestViewerContext>;
      nodeB: Entity<NodeFields, 'id', TestViewerContext>;
      events: string[];
      releaseClear: () => void;
      siblingFailure: Promise<void>;
    }> {
      const NodeEntity: TestEntityClass<NodeFields> = defineTestEntityClass<NodeFields>(
        'NodeEntity',
        () => nodeEntityConfiguration,
        {
          mutationTriggers: {
            beforeDelete: [
              createTestMutationTrigger(async (_viewerContext, _queryContext, entity) => {
                if (failure === 'trigger' && entity.getField('slug') === 'a') {
                  throw failureError;
                }
              }),
            ],
          },
        },
      );
      const nodeEntityConfiguration = new EntityConfiguration<NodeFields, 'id'>({
        idField: 'id',
        tableName: 'nodes',
        schema: {
          id: new StringField({ columnName: 'id', cache: true }),
          slug: new StringField({ columnName: 'slug', cache: true }),
          cascade_id: createTestEdgeField(
            'cascade_id',
            NodeEntity,
            EntityEdgeDeletionBehavior.CASCADE_DELETE,
          ),
          set_null_id: createTestEdgeField(
            'set_null_id',
            NodeEntity,
            EntityEdgeDeletionBehavior.SET_NULL,
          ),
        },
        compositeFieldDefinitions: [{ compositeField: ['set_null_id', 'slug'], cache: true }],
        inboundEdges: [NodeEntity],
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new TestViewerContext(companionProvider);
      const createNodeAsync = (
        fields: Partial<NodeFields>,
      ): Promise<Entity<NodeFields, 'id', TestViewerContext>> => {
        const creator = NodeEntity.creator(viewerContext);
        for (const [fieldName, value] of Object.entries(fields)) {
          creator.setField(fieldName as keyof NodeFields, value);
        }
        return creator.createAsync();
      };
      const unlinkedB = await createNodeAsync({
        slug: 'b-old',
        cascade_id: null,
        set_null_id: null,
      });
      const nodeA = await createNodeAsync({
        slug: 'a',
        cascade_id: unlinkedB.getID(),
        set_null_id: null,
      });
      const nodeB = await NodeEntity.updater(unlinkedB)
        .setField('set_null_id', nodeA.getID())
        .updateAsync();
      const nodeC = await createNodeAsync({
        slug: 'c',
        cascade_id: null,
        set_null_id: nodeB.getID(),
      });

      // Another writer changes B's slug after the deletion loads B and before it clears B's
      // reference, and a reader then caches B by its new keys
      const { databaseAdapter } =
        companionProvider.getCompanionForEntity(NodeEntity).tableDataCoordinator;
      const updateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
      const clearStarted = createDeferred();
      const clearReleased = createDeferred();
      const clearFinished = createDeferred();
      const events: string[] = [];
      if (options.simulateConcurrentWriter ?? true) {
        jest
          .spyOn(databaseAdapter, 'updateAsync')
          .mockImplementation(async (queryContext, idField, id, object, columnsToReturn) => {
            if (id !== nodeB.getID()) {
              return await updateAsync(queryContext, idField, id, object, columnsToReturn);
            }
            try {
              await updateAsync(
                new TestViewerContext(companionProvider).getQueryContextForDatabaseAdapterFlavor(
                  'postgres',
                ),
                idField,
                id,
                { slug: 'fresh' },
              );
              expect(await loadBySlugAsync(companionProvider, NodeEntity)).not.toBeNull();
              expect(
                await loadByCompositeAsync(companionProvider, NodeEntity, nodeA),
              ).not.toBeNull();
              clearStarted.resolve();
              if (failure === 'sibling during clear') {
                await clearReleased.promise;
              }
              const result = await updateAsync(queryContext, idField, id, object, columnsToReturn);
              events.push('clearCompleted');
              return result;
            } finally {
              clearStarted.resolve();
              clearFinished.resolve();
            }
          });
      }

      // Reject the reload of C after the nullification of its reference
      const siblingFailure = createDeferred();
      const { privacyPolicy } = companionProvider.getCompanionForEntity(NodeEntity);
      const authorizeReadAsync = privacyPolicy.authorizeReadAsync.bind(privacyPolicy);
      jest
        .spyOn(privacyPolicy, 'authorizeReadAsync')
        .mockImplementation(async (vc, qc, evaluationContext, entity, metricsAdapter) => {
          if (
            failure.startsWith('sibling') &&
            entity.getID() === nodeC.getID() &&
            entity.getField('set_null_id') === null
          ) {
            try {
              await (failure === 'sibling after clear'
                ? clearFinished.promise
                : clearStarted.promise);
            } finally {
              siblingFailure.resolve();
            }
            throw failureError;
          }
          return await authorizeReadAsync(vc, qc, evaluationContext, entity, metricsAdapter);
        });

      return {
        companionProvider,
        NodeEntity,
        nodeA,
        nodeB,
        events,
        releaseClear: clearReleased.resolve,
        siblingFailure: siblingFailure.promise,
      };
    }

    function loadBySlugAsync(
      companionProvider: ReturnType<typeof createUnitTestEntityCompanionProvider>,
      NodeEntity: TestEntityClass<NodeFields>,
    ): Promise<Entity<NodeFields, 'id', TestViewerContext> | null> {
      return NodeEntity.loader(new TestViewerContext(companionProvider)).loadByFieldEqualingAsync(
        'slug',
        'fresh',
      );
    }

    function loadByCompositeAsync(
      companionProvider: ReturnType<typeof createUnitTestEntityCompanionProvider>,
      NodeEntity: TestEntityClass<NodeFields>,
      nodeA: Entity<NodeFields, 'id', TestViewerContext>,
    ): Promise<Entity<NodeFields, 'id', TestViewerContext> | null> {
      return NodeEntity.loader(
        new TestViewerContext(companionProvider),
      ).loadByCompositeFieldEqualingAsync(['set_null_id', 'slug'], {
        set_null_id: nodeA.getID(),
        slug: 'fresh',
      });
    }

    test('invalidates the row by the values that the clear returned, once, when the deletion succeeds', async () => {
      const { companionProvider, NodeEntity, nodeA, nodeB } = await setUpAsync('none');
      const postCommitSpy = jest.spyOn(
        EntityInvalidationUtils.prototype,
        'invalidateFieldsPostCommitAsync',
      );
      try {
        await NodeEntity.deleter(nodeB).deleteAsync();

        expect(await loadBySlugAsync(companionProvider, NodeEntity)).toBeNull();
        expect(await loadByCompositeAsync(companionProvider, NodeEntity, nodeA)).toBeNull();
        const invalidatedIDs = postCommitSpy.mock.calls.map(([, fields]) => fields?.['id']);
        expect(invalidatedIDs.filter((id) => id === nodeB.getID())).toHaveLength(1);
      } finally {
        postCommitSpy.mockRestore();
      }
    });

    test.each<Failure>(['trigger', 'sibling after clear', 'sibling during clear'])(
      'invalidates the cleared row when the transaction commits after a caught failure (%s)',
      async (failure) => {
        const {
          companionProvider,
          NodeEntity,
          nodeA,
          nodeB,
          events,
          releaseClear,
          siblingFailure,
        } = await setUpAsync(failure);

        await new TestViewerContext(
          companionProvider,
        ).runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
          const deletion = NodeEntity.deleter(nodeB, queryContext)
            .deleteAsync()
            .then(
              () => 'resolved',
              (e: unknown) => e,
            );
          if (failure === 'sibling during clear') {
            let isDeletionSettled = false;
            void deletion.then(() => {
              isDeletionSettled = true;
              events.push('deletionSettled');
            });
            try {
              // The deletion waits for the clear that is still writing before it rejects
              const winner = await Promise.race([
                siblingFailure.then(() => 'siblingFailed'),
                deletion.then(() => 'deletionSettled'),
              ]);
              expect(winner).toBe('siblingFailed');
              await setImmediate();
              expect(isDeletionSettled).toBe(false);
            } finally {
              releaseClear();
              await Promise.allSettled([deletion]);
            }
            expect(events).toEqual(['clearCompleted', 'deletionSettled']);
          }
          expect(await deletion).toBe(failureError);
        });

        const viewerContext = new TestViewerContext(companionProvider);
        const survivingB = await NodeEntity.loader(viewerContext).loadByIDAsync(nodeB.getID());
        expect(survivingB.getField('set_null_id')).toBeNull();
        expect(
          (await loadBySlugAsync(companionProvider, NodeEntity))?.getField('set_null_id'),
        ).toBeNull();
        expect(await loadByCompositeAsync(companionProvider, NodeEntity, nodeA)).toBeNull();
      },
    );

    test('evicts known keys inside the transaction and at commit when decoding returned values throws during a pre-deletion clear', async () => {
      const { companionProvider, NodeEntity, nodeA, nodeB } = await setUpAsync('none', {
        simulateConcurrentWriter: false,
      });

      // Prime the shared cache before the failing clear so post-commit eviction is tested too
      const sharedLoaderBefore = NodeEntity.loader(new TestViewerContext(companionProvider));
      expect((await sharedLoaderBefore.loadByIDAsync(nodeB.getID())).getField('set_null_id')).toBe(
        nodeA.getID(),
      );
      expect(
        await sharedLoaderBefore.loadByCompositeFieldEqualingAsync(['set_null_id', 'slug'], {
          set_null_id: nodeA.getID(),
          slug: 'b-old',
        }),
      ).not.toBeNull();

      const readError = new Error('clear read failed');
      const { databaseAdapter } =
        companionProvider.getCompanionForEntity(NodeEntity).tableDataCoordinator;
      const originalUpdateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
      const fieldTransformerMap = databaseAdapter['fieldTransformerMap'] as Map<
        string,
        FieldTransformer<any>
      >;
      jest
        .spyOn(databaseAdapter, 'updateAsync')
        .mockImplementation(async (queryContext, idField, id, object, columnsToReturn) => {
          if (id !== nodeB.getID()) {
            return await originalUpdateAsync(queryContext, idField, id, object, columnsToReturn);
          }
          fieldTransformerMap.set(StringField.name, {
            read: (value) => {
              if (value === 'b-old') {
                throw readError;
              }
              return value;
            },
          });
          try {
            return await originalUpdateAsync(queryContext, idField, id, object, columnsToReturn);
          } finally {
            fieldTransformerMap.delete(StringField.name);
          }
        });

      await new TestViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const txLoader = NodeEntity.loader(
            new TestViewerContext(companionProvider),
            queryContext,
          );
          expect((await txLoader.loadByIDAsync(nodeB.getID())).getField('set_null_id')).toBe(
            nodeA.getID(),
          );
          expect(
            await txLoader.loadByCompositeFieldEqualingAsync(['set_null_id', 'slug'], {
              set_null_id: nodeA.getID(),
              slug: 'b-old',
            }),
          ).not.toBeNull();

          await expect(NodeEntity.deleter(nodeB, queryContext).deleteAsync()).rejects.toBe(
            readError,
          );

          expect((await txLoader.loadByIDAsync(nodeB.getID())).getField('set_null_id')).toBeNull();
          expect(
            await txLoader.loadByCompositeFieldEqualingAsync(['set_null_id', 'slug'], {
              set_null_id: nodeA.getID(),
              slug: 'b-old',
            }),
          ).toBeNull();
        },
      );

      expect(
        (
          await NodeEntity.loader(new TestViewerContext(companionProvider)).loadByIDAsync(
            nodeB.getID(),
          )
        ).getField('set_null_id'),
      ).toBeNull();
      expect(
        await NodeEntity.loader(
          new TestViewerContext(companionProvider),
        ).loadByCompositeFieldEqualingAsync(['set_null_id', 'slug'], {
          set_null_id: nodeA.getID(),
          slug: 'b-old',
        }),
      ).toBeNull();
    });

    test('waits for a started sibling delete to record returned keys when another sibling fails', async () => {
      const siblingError = new Error('sibling delete failed');
      const childBSqlDone = createDeferred();
      const childBReleased = createDeferred();
      const childCFailed = createDeferred();

      const NodeEntity: TestEntityClass<NodeFields> = defineTestEntityClass<NodeFields>(
        'CascadeSiblingNodeEntity',
        () => nodeConfig,
        {
          mutationTriggers: {
            beforeDelete: [
              createTestMutationTrigger(async (_viewerContext, _queryContext, entity) => {
                if (entity.getField('slug') === 'c') {
                  try {
                    await childBSqlDone.promise;
                  } finally {
                    childCFailed.resolve();
                  }
                  throw siblingError;
                }
              }),
            ],
          },
        },
      );
      const nodeConfig = new EntityConfiguration<NodeFields, 'id'>({
        idField: 'id',
        tableName: 'cascade_sibling_nodes',
        schema: {
          id: new StringField({ columnName: 'id', cache: true }),
          slug: new StringField({ columnName: 'slug', cache: true }),
          cascade_id: createTestEdgeField(
            'cascade_id',
            NodeEntity,
            EntityEdgeDeletionBehavior.CASCADE_DELETE,
          ),
          set_null_id: new StringField({ columnName: 'set_null_id' }),
        },
        inboundEdges: [NodeEntity],
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const companionProvider = createUnitTestEntityCompanionProvider();
      const createNodeAsync = (
        fields: Partial<NodeFields>,
      ): Promise<Entity<NodeFields, 'id', TestViewerContext>> => {
        const creator = NodeEntity.creator(new TestViewerContext(companionProvider));
        for (const [fieldName, value] of Object.entries(fields)) {
          creator.setField(fieldName as keyof NodeFields, value);
        }
        return creator.createAsync();
      };
      const parentA = await createNodeAsync({
        slug: 'a',
        cascade_id: null,
        set_null_id: null,
      });
      const childB = await createNodeAsync({
        slug: 'b-old',
        cascade_id: parentA.getID(),
        set_null_id: null,
      });
      await createNodeAsync({
        slug: 'c',
        cascade_id: parentA.getID(),
        set_null_id: null,
      });

      // Prime child B's shared ID cache before the deletion starts
      expect(
        await NodeEntity.loader(new TestViewerContext(companionProvider)).loadByIDNullableAsync(
          childB.getID(),
        ),
      ).not.toBeNull();

      const { databaseAdapter } =
        companionProvider.getCompanionForEntity(NodeEntity).tableDataCoordinator;
      const originalDeleteAsync = databaseAdapter.deleteAsync.bind(databaseAdapter);
      const originalUpdateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
      const events: string[] = [];
      jest
        .spyOn(databaseAdapter, 'deleteAsync')
        .mockImplementation(async (queryContext, idField, id, columnsToReturn) => {
          if (id !== childB.getID()) {
            return await originalDeleteAsync(queryContext, idField, id, columnsToReturn);
          }
          let deletedFields: Readonly<Partial<NodeFields>>;
          try {
            // Another writer updates child B after planning; a reader caches the new slug
            await originalUpdateAsync(
              new TestViewerContext(companionProvider).getQueryContextForDatabaseAdapterFlavor(
                'postgres',
              ),
              idField,
              id,
              { slug: 'fresh' },
            );
            expect(
              await NodeEntity.loader(
                new TestViewerContext(companionProvider),
              ).loadByFieldEqualingAsync('slug', 'fresh'),
            ).not.toBeNull();
            deletedFields = await originalDeleteAsync(queryContext, idField, id, columnsToReturn);
          } finally {
            childBSqlDone.resolve();
          }
          await childBReleased.promise;
          events.push('childBReturned');
          return deletedFields;
        });

      await new TestViewerContext(companionProvider).runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const deletion = NodeEntity.deleter(parentA, queryContext)
            .deleteAsync()
            .then(
              () => 'resolved',
              (e: unknown) => e,
            );
          let isDeletionSettled = false;
          void deletion.then(() => {
            isDeletionSettled = true;
            events.push('deletionSettled');
          });
          try {
            await Promise.race([childCFailed.promise, deletion]);
            await setImmediate();
            expect(isDeletionSettled).toBe(false);
          } finally {
            childBReleased.resolve();
            await Promise.allSettled([deletion]);
          }
          expect(events).toEqual(['childBReturned', 'deletionSettled']);
          expect(await deletion).toBe(siblingError);
        },
      );

      // Parent survives, and child B's ID and concurrently written slug are both invalidated
      const freshLoader = NodeEntity.loader(new TestViewerContext(companionProvider));
      expect(await freshLoader.loadByIDNullableAsync(parentA.getID())).not.toBeNull();
      expect(await freshLoader.loadByIDNullableAsync(childB.getID())).toBeNull();
      expect(await freshLoader.loadByFieldEqualingAsync('slug', 'fresh')).toBeNull();
    });
  });

  test('update still invalidates reloaded keys at commit if immediate transactional cleanup throws', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const staleEntity = await TestEntity.creator(viewerContext)
      .setField('testIndexedField', 'index-1')
      .setField('stringField', 'string-1')
      .createAsync();
    // Simulate a database trigger writing testIndexedField = 'index-2' during the update so
    // post-reload invalidation is what discovers 'index-2'
    const databaseAdapter =
      companionProvider.getCompanionForEntity(TestEntity).tableDataCoordinator.databaseAdapter;
    const originalUpdateAsync = databaseAdapter.updateAsync.bind(databaseAdapter);
    jest
      .spyOn(databaseAdapter, 'updateAsync')
      .mockImplementationOnce(async (qc, idField, id, obj, cols) => {
        return await originalUpdateAsync(
          qc,
          idField,
          id,
          { ...obj, testIndexedField: 'index-2' },
          cols,
        );
      });

    // Warm the shared cache with a negative entry for the trigger-written key
    expect(
      await TestEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'testIndexedField',
        'index-2',
      ),
    ).toBeNull();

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
});
