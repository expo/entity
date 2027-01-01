import { describe, expect, it, jest } from '@jest/globals';

import type { AnyEntityClass } from '../Entity.ts';
import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import {
  EntityEdgeDeletionAuthorizationInferenceBehavior,
  EntityEdgeDeletionBehavior,
} from '../EntityFieldDefinition.ts';
import { StringField, UUIDField } from '../EntityFields.ts';
import { EntityMutationTrigger } from '../EntityMutationTriggerConfiguration.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import { EntityNotAuthorizedError } from '../errors/EntityNotAuthorizedError.ts';
import { CacheStatus } from '../internal/ReadThroughEntityCache.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from '../internal/SingleFieldHolder.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { canViewerDeleteAsync } from '../utils/EntityPrivacyUtils.ts';
import type { InMemoryFullCacheStubCacheAdapter } from '../utils/__testfixtures__/StubCacheAdapter.ts';
import type { StubDatabaseAdapter } from '../utils/__testfixtures__/StubDatabaseAdapter.ts';
import { TestViewerContext } from '../utils/__testfixtures__/TestViewerContext.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';
import {
  AllowAllTestPrivacyPolicy,
  DenyIDsTestPrivacyPolicyRule,
  createTestEdgeField,
  createTestEntityConfiguration,
  createTestMutationTrigger,
  defineTestEntityClass,
} from '../utils/__testfixtures__/defineTestEntityClass.ts';

interface CategoryFields {
  id: string;
  parent_category_id: string | null;
}

class CategoryPrivacyPolicy extends EntityPrivacyPolicy<
  CategoryFields,
  'id',
  TestViewerContext,
  any,
  any
> {
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<CategoryFields, 'id', TestViewerContext, any, any>(),
  ];
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<CategoryFields, 'id', TestViewerContext, any, any>(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<CategoryFields, 'id', TestViewerContext, any, any>(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<CategoryFields, 'id', TestViewerContext, any, any>(),
  ];
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const makeEntityClass = (edgeDeletionBehavior: EntityEdgeDeletionBehavior) => {
  class CategoryEntity extends Entity<CategoryFields, 'id', TestViewerContext> {
    static defineCompanionDefinition(): EntityCompanionDefinition<
      CategoryFields,
      'id',
      TestViewerContext,
      CategoryEntity,
      CategoryPrivacyPolicy
    > {
      return {
        entityClass: CategoryEntity,
        entityConfiguration: categoryEntityConfiguration,
        privacyPolicyClass: CategoryPrivacyPolicy,
      };
    }
  }

  const categoryEntityConfiguration = new EntityConfiguration<CategoryFields, 'id'>({
    idField: 'id',
    tableName: 'categories',
    inboundEdges: [CategoryEntity],
    schema: {
      id: new UUIDField({
        columnName: 'id',
        cache: true,
      }),
      parent_category_id: new UUIDField({
        columnName: 'parent_category_id',
        cache: true,
        association: {
          associatedEntityClass: CategoryEntity,
          edgeDeletionBehavior,
        },
      }),
    },
    databaseAdapterFlavor: 'postgres',
    cacheAdapterFlavor: 'redis',
  });

  return {
    CategoryEntity,
  };
};

describe('EntityEdgeDeletionBehavior.CASCADE_DELETE', () => {
  it('deletes', async () => {
    const { CategoryEntity } = makeEntityClass(EntityEdgeDeletionBehavior.CASCADE_DELETE);
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);

    const parentCategory = await CategoryEntity.creator(viewerContext).createAsync();
    const subCategory = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', parentCategory.getID())
      .createAsync();
    const subSubCategory = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', subCategory.getID())
      .createAsync();

    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(parentCategory.getID()),
    ).resolves.not.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(subCategory.getID()),
    ).resolves.not.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(subSubCategory.getID()),
    ).resolves.not.toBeNull();

    await CategoryEntity.deleter(parentCategory).deleteAsync();

    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(parentCategory.getID()),
    ).resolves.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(subCategory.getID()),
    ).resolves.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(subSubCategory.getID()),
    ).resolves.toBeNull();
  });

  it('handles cycles', async () => {
    const { CategoryEntity } = makeEntityClass(EntityEdgeDeletionBehavior.CASCADE_DELETE);

    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);

    const categoryA = await CategoryEntity.creator(viewerContext).createAsync();
    const categoryB = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', categoryA.getID())
      .createAsync();
    await CategoryEntity.updater(categoryA)
      .setField('parent_category_id', categoryB.getID())
      .updateAsync();

    await CategoryEntity.deleter(categoryA).deleteAsync();

    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(categoryA.getID()),
    ).resolves.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(categoryB.getID()),
    ).resolves.toBeNull();
  });

  it('fires delete-side-effects exactly once per entity in a cycle', async () => {
    const afterDeleteCallsById: string[] = [];

    class CountingTrigger extends EntityMutationTrigger<
      CategoryFields,
      'id',
      TestViewerContext,
      any
    > {
      async executeAsync(
        _vc: TestViewerContext,
        _qc: any,
        entity: { getID(): string },
      ): Promise<void> {
        afterDeleteCallsById.push(entity.getID());
      }
    }

    class TriggeredCategoryEntity extends Entity<CategoryFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        CategoryFields,
        'id',
        TestViewerContext,
        TriggeredCategoryEntity,
        CategoryPrivacyPolicy
      > {
        return {
          entityClass: TriggeredCategoryEntity,
          entityConfiguration: configuration,
          privacyPolicyClass: CategoryPrivacyPolicy,
          mutationTriggers: {
            afterDelete: [new CountingTrigger()],
          },
        };
      }
    }

    const configuration = new EntityConfiguration<CategoryFields, 'id'>({
      idField: 'id',
      tableName: 'categories',
      inboundEdges: [TriggeredCategoryEntity],
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        parent_category_id: new UUIDField({
          columnName: 'parent_category_id',
          cache: true,
          association: {
            associatedEntityClass: TriggeredCategoryEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);

    const initialA = await TriggeredCategoryEntity.creator(viewerContext).createAsync();
    const categoryB = await TriggeredCategoryEntity.creator(viewerContext)
      .setField('parent_category_id', initialA.getID())
      .createAsync();
    const categoryA = await TriggeredCategoryEntity.updater(initialA)
      .setField('parent_category_id', categoryB.getID())
      .updateAsync();

    await TriggeredCategoryEntity.deleter(categoryA).deleteAsync();

    expect(afterDeleteCallsById.filter((id) => id === categoryA.getID())).toHaveLength(1);
    expect(afterDeleteCallsById.filter((id) => id === categoryB.getID())).toHaveLength(1);
  });

  it('handles cycles in canViewerDeleteAsync preflight', async () => {
    const { CategoryEntity } = makeEntityClass(EntityEdgeDeletionBehavior.CASCADE_DELETE);

    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);

    const categoryA = await CategoryEntity.creator(viewerContext).createAsync();
    const categoryB = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', categoryA.getID())
      .createAsync();
    await CategoryEntity.updater(categoryA)
      .setField('parent_category_id', categoryB.getID())
      .updateAsync();

    await expect(canViewerDeleteAsync(CategoryEntity, categoryA)).resolves.toBe(true);
  });
});

describe('EntityEdgeDeletionBehavior.SET_NULL', () => {
  it('sets null', async () => {
    const { CategoryEntity } = makeEntityClass(EntityEdgeDeletionBehavior.SET_NULL);

    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);

    const parentCategory = await CategoryEntity.creator(viewerContext).createAsync();
    const subCategory = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', parentCategory.getID())
      .createAsync();
    const subSubCategory = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', subCategory.getID())
      .createAsync();

    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(parentCategory.getID()),
    ).resolves.not.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(subCategory.getID()),
    ).resolves.not.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(subSubCategory.getID()),
    ).resolves.not.toBeNull();

    await CategoryEntity.deleter(parentCategory).deleteAsync();

    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(parentCategory.getID()),
    ).resolves.toBeNull();

    const loadedSubCategory = await CategoryEntity.loader(viewerContext).loadByIDAsync(
      subCategory.getID(),
    );
    expect(loadedSubCategory.getField('parent_category_id')).toBeNull();

    const loadedSubSubCategory = await CategoryEntity.loader(viewerContext).loadByIDAsync(
      subSubCategory.getID(),
    );
    expect(loadedSubSubCategory.getField('parent_category_id')).not.toBeNull();
  });

  it('handles cycles', async () => {
    const { CategoryEntity } = makeEntityClass(EntityEdgeDeletionBehavior.SET_NULL);

    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);

    const categoryA = await CategoryEntity.creator(viewerContext).createAsync();
    const categoryB = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', categoryA.getID())
      .createAsync();
    await CategoryEntity.updater(categoryA)
      .setField('parent_category_id', categoryB.getID())
      .updateAsync();

    await CategoryEntity.deleter(categoryA).deleteAsync();

    const loadedCategoryB = await CategoryEntity.loader(viewerContext).loadByIDAsync(
      categoryB.getID(),
    );
    expect(loadedCategoryB.getField('parent_category_id')).toBeNull();
  });
});

describe('EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE', () => {
  it('invalidates the cache', async () => {
    const { CategoryEntity } = makeEntityClass(
      EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
    );

    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);

    const parentCategory = await CategoryEntity.creator(viewerContext).createAsync();
    const subCategory = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', parentCategory.getID())
      .createAsync();
    const subSubCategory = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', subCategory.getID())
      .createAsync();

    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(parentCategory.getID()),
    ).resolves.not.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'parent_category_id',
        parentCategory.getID(),
      ),
    ).resolves.not.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'parent_category_id',
        subCategory.getID(),
      ),
    ).resolves.not.toBeNull();

    const categoryCacheAdapter = viewerContext.getViewerScopedEntityCompanionForClass(
      CategoryEntity,
    )['entityCompanion']['tableDataCoordinator'][
      'cacheAdapter'
    ] as InMemoryFullCacheStubCacheAdapter<CategoryFields, 'id'>;
    const subCategoryCachedBefore = await categoryCacheAdapter.loadManyAsync(
      new SingleFieldHolder<CategoryFields, 'id', 'parent_category_id'>('parent_category_id'),
      [new SingleFieldValueHolder(parentCategory.getID())],
    );
    expect(
      subCategoryCachedBefore.get(new SingleFieldValueHolder(parentCategory.getID()))?.status,
    ).toEqual(CacheStatus.HIT);

    const subSubCategoryCachedBefore = await categoryCacheAdapter.loadManyAsync(
      new SingleFieldHolder<CategoryFields, 'id', 'parent_category_id'>('parent_category_id'),
      [new SingleFieldValueHolder(subCategory.getID())],
    );
    expect(
      subSubCategoryCachedBefore.get(new SingleFieldValueHolder(subCategory.getID()))?.status,
    ).toEqual(CacheStatus.HIT);

    await CategoryEntity.deleter(parentCategory).deleteAsync();

    const subCategoryCachedAfter = await categoryCacheAdapter.loadManyAsync(
      new SingleFieldHolder<CategoryFields, 'id', 'parent_category_id'>('parent_category_id'),
      [new SingleFieldValueHolder(parentCategory.getID())],
    );
    expect(
      subCategoryCachedAfter.get(new SingleFieldValueHolder(parentCategory.getID()))?.status,
    ).toEqual(CacheStatus.MISS);

    const subSubCategoryCachedAfter = await categoryCacheAdapter.loadManyAsync(
      new SingleFieldHolder<CategoryFields, 'id', 'parent_category_id'>('parent_category_id'),
      [new SingleFieldValueHolder(subCategory.getID())],
    );
    expect(
      subSubCategoryCachedAfter.get(new SingleFieldValueHolder(subCategory.getID()))?.status,
    ).toEqual(CacheStatus.MISS);

    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(parentCategory.getID()),
    ).resolves.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(subCategory.getID()),
    ).resolves.not.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByIDNullableAsync(subSubCategory.getID()),
    ).resolves.not.toBeNull();
  });

  it('handles cycles', async () => {
    const { CategoryEntity } = makeEntityClass(
      EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
    );

    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);

    const initialCategoryA = await CategoryEntity.creator(viewerContext).createAsync();
    const categoryB = await CategoryEntity.creator(viewerContext)
      .setField('parent_category_id', initialCategoryA.getID())
      .createAsync();
    const categoryA = await CategoryEntity.updater(initialCategoryA)
      .setField('parent_category_id', categoryB.getID())
      .updateAsync();

    await expect(
      CategoryEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'parent_category_id',
        categoryA.getID(),
      ),
    ).resolves.not.toBeNull();
    await expect(
      CategoryEntity.loader(viewerContext).loadByFieldEqualingAsync(
        'parent_category_id',
        categoryB.getID(),
      ),
    ).resolves.not.toBeNull();

    const categoryCacheAdapter = viewerContext.getViewerScopedEntityCompanionForClass(
      CategoryEntity,
    )['entityCompanion']['tableDataCoordinator'][
      'cacheAdapter'
    ] as InMemoryFullCacheStubCacheAdapter<CategoryFields, 'id'>;
    const categoriesCachedBefore = await categoryCacheAdapter.loadManyAsync(
      new SingleFieldHolder<CategoryFields, 'id', 'parent_category_id'>('parent_category_id'),
      [
        new SingleFieldValueHolder(categoryA.getID()),
        new SingleFieldValueHolder(categoryB.getID()),
      ],
    );
    expect(
      categoriesCachedBefore.get(new SingleFieldValueHolder(categoryA.getID()))?.status,
    ).toEqual(CacheStatus.HIT);
    expect(
      categoriesCachedBefore.get(new SingleFieldValueHolder(categoryB.getID()))?.status,
    ).toEqual(CacheStatus.HIT);

    await CategoryEntity.deleter(categoryA).deleteAsync();

    const categoriesCachedAfter = await categoryCacheAdapter.loadManyAsync(
      new SingleFieldHolder<CategoryFields, 'id', 'parent_category_id'>('parent_category_id'),
      [
        new SingleFieldValueHolder(categoryA.getID()),
        new SingleFieldValueHolder(categoryB.getID()),
      ],
    );
    expect(
      categoriesCachedAfter.get(new SingleFieldValueHolder(categoryA.getID()))?.status,
    ).toEqual(CacheStatus.MISS);
    expect(
      categoriesCachedAfter.get(new SingleFieldValueHolder(categoryB.getID()))?.status,
    ).toEqual(CacheStatus.MISS);
  });
});

describe('cascades through several edges', () => {
  interface NodeFields {
    id: string;
    slug?: string | null;
    cascade_id: string | null;
    other_cascade_id: string | null;
    cache_only_cascade_id: string | null;
    set_null_id: string | null;
    cache_only_set_null_id: string | null;
    sampled_set_null_id: string | null;
  }
  type NodeRow = Pick<NodeFields, 'id'> & Partial<NodeFields>;

  const foreignKeyFields = [
    'cascade_id',
    'other_cascade_id',
    'cache_only_cascade_id',
    'set_null_id',
    'sampled_set_null_id',
  ] as const;

  interface NodeOptions {
    /**
     * Node whose authorization and triggers finish after all other work that can proceed.
     */
    slowID?: string;
    undeletableIDs?: readonly string[];
    nonUpdatableIDs?: readonly string[];
    cacheCascadeField?: boolean;
    cacheSetNullField?: boolean;
    primeTableWithOtherConfiguration?: boolean;
    createExtraInboundEdge?: (nodeEntityClass: AnyEntityClass) => AnyEntityClass;
    onBeforeUpdate?: (
      viewerContext: TestViewerContext,
      queryContext: EntityTransactionalQueryContext,
      entity: Entity<NodeFields, 'id', TestViewerContext>,
    ) => Promise<void>;
    onAfterUpdate?: (
      viewerContext: TestViewerContext,
      queryContext: EntityTransactionalQueryContext,
      entity: Entity<NodeFields, 'id', TestViewerContext>,
    ) => Promise<void>;
    onBeforeDelete?: (
      viewerContext: TestViewerContext,
      queryContext: EntityTransactionalQueryContext,
      entity: Entity<NodeFields, 'id', TestViewerContext>,
    ) => Promise<void>;
    onAfterDelete?: (
      viewerContext: TestViewerContext,
      queryContext: EntityTransactionalQueryContext,
      entity: Entity<NodeFields, 'id', TestViewerContext>,
    ) => Promise<void>;
  }

  /**
   * Create an entity class whose table holds the specified rows, enforces foreign keys, and
   * simulates database cascades for cache-only edges.
   */
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  const makeNodes = async (initialRows: readonly NodeRow[], options: NodeOptions = {}) => {
    const {
      slowID,
      undeletableIDs = [],
      nonUpdatableIDs = [],
      cacheCascadeField = false,
      cacheSetNullField = false,
      primeTableWithOtherConfiguration = false,
      createExtraInboundEdge,
      onBeforeUpdate,
      onAfterUpdate,
      onBeforeDelete,
      onAfterDelete,
    } = options;
    const triggeredIDs: string[] = [];
    const updateTriggeredIDs: string[] = [];

    const waitIfSlowAsync = async (id: string): Promise<void> => {
      if (id === slowID) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    class NodePrivacyPolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly updateRules = [
        new DenyIDsTestPrivacyPolicyRule(nonUpdatableIDs, waitIfSlowAsync),
      ];
      protected override readonly deleteRules = [
        new DenyIDsTestPrivacyPolicyRule(undeletableIDs, waitIfSlowAsync),
      ];
    }

    const NodeEntity = defineTestEntityClass<NodeFields>(
      'NodeEntity',
      () => nodeEntityConfiguration,
      {
        privacyPolicyClass: NodePrivacyPolicy,
        mutationTriggers: {
          beforeUpdate: [
            createTestMutationTrigger(async (viewerContext, queryContext, entity) => {
              updateTriggeredIDs.push(entity.getID());
              if (onBeforeUpdate) {
                await onBeforeUpdate(viewerContext, queryContext, entity);
              }
            }),
          ],
          ...(onAfterUpdate ? { afterUpdate: [createTestMutationTrigger(onAfterUpdate)] } : {}),
          beforeDelete: [
            createTestMutationTrigger(async (viewerContext, queryContext, entity) => {
              triggeredIDs.push(entity.getID());
              const referencingNodes = await NodeEntity.loader(
                viewerContext,
                queryContext,
              ).loadManyByFieldEqualingAsync('set_null_id', entity.getID());
              expect(
                referencingNodes.map((node) => node.getID()).filter((id) => id !== entity.getID()),
              ).toEqual([]);
              if (onBeforeDelete) {
                await onBeforeDelete(viewerContext, queryContext, entity);
              }
              await waitIfSlowAsync(entity.getID());
            }),
          ],
          ...(onAfterDelete ? { afterDelete: [createTestMutationTrigger(onAfterDelete)] } : {}),
        },
      },
    );

    const edge = (
      col: string,
      beh: EntityEdgeDeletionBehavior,
      opts?: Parameters<typeof createTestEdgeField>[3],
    ): ReturnType<typeof createTestEdgeField> => createTestEdgeField(col, NodeEntity, beh, opts);

    const nodeEntityConfiguration: EntityConfiguration<NodeFields, 'id'> =
      createTestEntityConfiguration<NodeFields>(
        'nodes',
        {
          slug: new StringField({ columnName: 'slug', cache: true }),
          cascade_id: edge('cascade_id', EntityEdgeDeletionBehavior.CASCADE_DELETE, {
            cache: cacheCascadeField,
          }),
          other_cascade_id: edge('other_cascade_id', EntityEdgeDeletionBehavior.CASCADE_DELETE),
          cache_only_cascade_id: edge(
            'cache_only_cascade_id',
            EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
          ),
          set_null_id: edge('set_null_id', EntityEdgeDeletionBehavior.SET_NULL, {
            cache: cacheSetNullField,
          }),
          cache_only_set_null_id: edge(
            'cache_only_set_null_id',
            EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY,
          ),
          sampled_set_null_id: edge('sampled_set_null_id', EntityEdgeDeletionBehavior.SET_NULL, {
            association: {
              edgeDeletionAuthorizationInferenceBehavior:
                EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL,
            },
          }),
        },
        [NodeEntity, ...(createExtraInboundEdge ? [createExtraInboundEdge(NodeEntity)] : [])],
      );

    const companionProvider = createUnitTestEntityCompanionProvider();
    if (primeTableWithOtherConfiguration) {
      // Prime the table coordinator with a distinct configuration before NodeEntity uses the table
      const plainSchema = Object.fromEntries(
        Array.from(nodeEntityConfiguration.schema.keys())
          .filter((key) => key !== 'id')
          .map((key) => [key, new StringField({ columnName: key })]),
      );
      const otherConfig = createTestEntityConfiguration<NodeFields>('nodes', plainSchema as any);
      const OtherNodeEntity = defineTestEntityClass<NodeFields>(
        'OtherNodeEntity',
        () => otherConfig,
      );
      companionProvider.getCompanionForEntity(OtherNodeEntity);
    }
    const databaseAdapter = companionProvider.getCompanionForEntity(NodeEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<NodeFields, 'id'>;
    const rows = databaseAdapter.getObjectCollectionForTable('nodes');
    rows.push(...initialRows.map((row) => ({ ...row })));

    const deleteRowAsync = databaseAdapter.deleteAsync.bind(databaseAdapter);
    const deleteSpy = jest
      .spyOn(databaseAdapter, 'deleteAsync')
      .mockImplementation(async (queryContext, idField, id, columnsToReturn) => {
        const deletedIDs = [id];
        let primaryDeletedFields: Readonly<Partial<NodeFields>> = {};
        for (let index = 0; index < deletedIDs.length; index++) {
          const deletedID = deletedIDs[index]!;
          const deletedFields = await deleteRowAsync(
            queryContext,
            idField,
            deletedID,
            index === 0 ? columnsToReturn : undefined,
          );
          if (index === 0) {
            primaryDeletedFields = deletedFields;
          }
          for (const row of rows.filter((row) => row['cache_only_cascade_id'] === deletedID)) {
            deletedIDs.push(row['id']);
          }
        }
        const deletedIDSet = new Set(deletedIDs);
        for (const row of rows) {
          if (deletedIDSet.has(row['cache_only_set_null_id'] as string)) {
            row['cache_only_set_null_id'] = null;
          }
          const violatedField = foreignKeyFields.find((field) =>
            deletedIDSet.has(row[field] as string),
          );
          if (violatedField) {
            throw new Error(
              `${row['id']}.${violatedField} references deleted row ${row[violatedField]}`,
            );
          }
        }
        return primaryDeletedFields;
      });

    const updateSpy = jest.spyOn(databaseAdapter, 'updateAsync');
    const viewerContext = new TestViewerContext(companionProvider);
    const org = await NodeEntity.loader(viewerContext).loadByIDAsync('org');
    return {
      NodeEntity,
      nodeEntityConfiguration,
      viewerContext,
      databaseAdapter,
      org,
      rows,
      triggeredIDs,
      updateTriggeredIDs,
      updateSpy,
      deleteSpy,
    };
  };

  it.each<{ description: string; rows: readonly NodeRow[]; clearsColumn?: boolean }>([
    {
      description: 'an entity that several deleted entities reference',
      rows: [
        { id: 'org' },
        { id: 'build', cascade_id: 'org', other_cascade_id: 'project' },
        { id: 'project', cascade_id: 'org' },
      ],
    },
    {
      description: 'an entity that references its parent through CASCADE_DELETE and SET_NULL',
      rows: [{ id: 'org' }, { id: 'project', cascade_id: 'org', set_null_id: 'org' }],
    },
    {
      description: 'an entity that references a deleted entity in another branch through SET_NULL',
      rows: [
        { id: 'org' },
        { id: 'user', cascade_id: 'org' },
        { id: 'project', cascade_id: 'org' },
        { id: 'build', cascade_id: 'project', set_null_id: 'user' },
      ],
    },
    {
      description: 'entities that reference each other through CASCADE_DELETE and SET_NULL',
      rows: [
        { id: 'org' },
        { id: 'project', cascade_id: 'org', set_null_id: 'build' },
        { id: 'build', cascade_id: 'org', other_cascade_id: 'project' },
      ],
      clearsColumn: true,
    },
    {
      description: 'an entity that references itself through SET_NULL',
      rows: [{ id: 'org', set_null_id: 'org' }],
    },
    {
      description: 'an entity that only some edges leave to the database to delete',
      rows: [
        { id: 'org' },
        { id: 'build', cache_only_cascade_id: 'org', cascade_id: 'project' },
        { id: 'project', cascade_id: 'org' },
      ],
    },
    {
      description: 'an entity left to the database to delete that has a SET_NULL edge',
      rows: [
        { id: 'org' },
        { id: 'project', cascade_id: 'org' },
        { id: 'user', cascade_id: 'org' },
        { id: 'build', cache_only_cascade_id: 'project', set_null_id: 'user' },
      ],
      clearsColumn: true,
    },
    {
      description: 'entities in a cycle that one edge leaves to the database to delete',
      rows: [
        { id: 'org' },
        { id: 'project', cascade_id: 'org', other_cascade_id: 'build' },
        { id: 'build', cascade_id: 'org', cache_only_cascade_id: 'project' },
      ],
    },
  ])(
    'deletes $description without running update rules or triggers on deleted rows',
    async ({ rows: orderedRows, clearsColumn = false }) => {
      const ids = orderedRows.map((row) => row.id);
      for (const initialRows of [orderedRows, orderedRows.toReversed()]) {
        for (const slowID of ids) {
          const { NodeEntity, org, rows, triggeredIDs, updateTriggeredIDs, updateSpy } =
            await makeNodes(initialRows, {
              slowID,
              nonUpdatableIDs: ids,
            });

          await expect(canViewerDeleteAsync(NodeEntity, org)).resolves.toBe(true);
          await NodeEntity.deleter(org).deleteAsync();

          expect(rows).toEqual([]);
          expect(triggeredIDs.toSorted()).toEqual(ids.toSorted());
          expect(updateTriggeredIDs).toEqual([]);
          if (clearsColumn) {
            expect(updateSpy).toHaveBeenCalled();
          } else {
            expect(updateSpy).not.toHaveBeenCalled();
          }
        }
      }
    },
  );

  it('deletes the root of a cascade cycle after the entities that cascade from it', async () => {
    const mutual = await makeNodes([
      { id: 'org', cascade_id: 'build' },
      { id: 'project', cache_only_cascade_id: 'org' },
      { id: 'build', cache_only_cascade_id: 'project' },
    ]);
    await mutual.NodeEntity.deleter(mutual.org).deleteAsync();
    expect(mutual.triggeredIDs).toEqual(['build', 'project', 'org']);

    // The database cascades from org to project, which build still references until it is deleted
    const withChild = await makeNodes(
      [
        { id: 'org', cache_only_cascade_id: 'project' },
        { id: 'project', cache_only_cascade_id: 'org' },
        { id: 'build', cascade_id: 'project' },
      ],
      { slowID: 'build' },
    );
    await withChild.NodeEntity.deleter(withChild.org).deleteAsync();
    expect(withChild.rows).toEqual([]);
    expect(withChild.triggeredIDs).toEqual(['build', 'project', 'org']);
  });

  it('runs triggers for entities before the entities that they cascade from', async () => {
    const orderedRows = [
      { id: 'org' },
      { id: 'project', cascade_id: 'org', set_null_id: 'build' },
      { id: 'build', cascade_id: 'org', cache_only_cascade_id: 'project' },
    ];
    for (const initialRows of [orderedRows, orderedRows.toReversed()]) {
      const { NodeEntity, org, triggeredIDs } = await makeNodes(initialRows, { slowID: 'build' });
      await NodeEntity.deleter(org).deleteAsync();
      expect(triggeredIDs).toEqual(['build', 'project', 'org']);
    }
  });

  it.each<{ description: string; rows: readonly NodeRow[]; options: NodeOptions }>([
    {
      description: 'an undeletable cascaded entity',
      rows: [
        { id: 'org' },
        { id: 'deletable', cascade_id: 'org' },
        { id: 'undeletable', cascade_id: 'org' },
      ],
      options: { slowID: 'undeletable', undeletableIDs: ['undeletable'] },
    },
    ...(['set_null_id', 'sampled_set_null_id'] as const).map((field) => ({
      description: `a non-updatable surviving ${field} entity`,
      rows: [
        { id: 'org' },
        { id: 'deleted', cascade_id: 'org', [field]: 'org' },
        { id: 'non_updatable', [field]: 'org' },
        { id: 'updatable', [field]: 'org' },
      ],
      options: { slowID: 'non_updatable', nonUpdatableIDs: ['deleted', 'non_updatable'] },
    })),
  ])(
    'authorizes every deletion and surviving SET_NULL update before running triggers or writing ($description)',
    async ({ rows: initialRows, options }) => {
      const { NodeEntity, org, rows, triggeredIDs, updateTriggeredIDs, updateSpy } =
        await makeNodes(initialRows, options);

      await expect(canViewerDeleteAsync(NodeEntity, org)).resolves.toBe(false);
      await expect(NodeEntity.deleter(org).deleteAsync()).rejects.toThrow(EntityNotAuthorizedError);
      expect(rows).toHaveLength(initialRows.length);
      expect(triggeredIDs).toEqual([]);
      expect(updateTriggeredIDs).toEqual([]);
      expect(updateSpy).not.toHaveBeenCalled();
    },
  );

  it('invalidates current reference cache entries when deleting a stale entity object', async () => {
    for (const [initialRows, fieldName, targetID] of [
      [[{ id: 'org' }, { id: 'project', cascade_id: 'org' }], 'set_null_id', 'project'] as const,
      [[{ id: 'org' }], 'set_null_id', 'org'] as const,
      [[{ id: 'org' }], 'cascade_id', 'org'] as const,
    ]) {
      const { NodeEntity, org, viewerContext, rows } = await makeNodes(initialRows, {
        cacheCascadeField: fieldName === 'cascade_id',
        cacheSetNullField: fieldName === 'set_null_id',
      });
      await NodeEntity.updater(org).setField(fieldName, targetID).updateAsync();
      const cached = await NodeEntity.loader(viewerContext).loadManyByFieldEqualingAsync(
        fieldName,
        targetID,
      );
      expect(cached.map((node) => node.getID())).toEqual(['org']);

      // Delete using the stale `org` loaded when the cached reference field was null
      await NodeEntity.deleter(org).deleteAsync();
      expect(rows).toEqual([]);
      await expect(
        NodeEntity.loader(viewerContext).loadManyByFieldEqualingAsync(fieldName, targetID),
      ).resolves.toEqual([]);
    }
  });

  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  const setupSlimDelete = async (rows: readonly NodeRow[], options?: NodeOptions) => {
    const result = await makeNodes(rows, options);
    const SlimNodeEntity = defineTestEntityClass<NodeFields, 'id'>(
      'SlimNodeEntity',
      () => result.nodeEntityConfiguration,
      { entitySelectedFields: ['id'] },
    );
    const slimOrg = await SlimNodeEntity.loader(result.viewerContext).loadByIDAsync('org');
    return { ...result, SlimNodeEntity, slimOrg };
  };

  it('skips update rules and triggers for rows deleted through another class sharing a configuration', async () => {
    const selfSetNull = await setupSlimDelete([{ id: 'org', set_null_id: 'org' }], {
      nonUpdatableIDs: ['org'],
    });
    await expect(
      canViewerDeleteAsync(selfSetNull.SlimNodeEntity, selfSetNull.slimOrg),
    ).resolves.toBe(true);
    await selfSetNull.SlimNodeEntity.deleter(selfSetNull.slimOrg).deleteAsync();
    expect(selfSetNull.rows).toEqual([]);
    expect(selfSetNull.updateSpy).not.toHaveBeenCalled();
    expect(selfSetNull.updateTriggeredIDs).toEqual([]);

    const crossClassSetNull = await setupSlimDelete(
      [
        { id: 'org', set_null_id: 'child' },
        { id: 'child', cascade_id: 'org' },
      ],
      { nonUpdatableIDs: ['org'] },
    );
    await expect(
      canViewerDeleteAsync(crossClassSetNull.SlimNodeEntity, crossClassSetNull.slimOrg),
    ).resolves.toBe(true);
    await crossClassSetNull.SlimNodeEntity.deleter(crossClassSetNull.slimOrg).deleteAsync();
    expect(crossClassSetNull.rows).toEqual([]);
    expect(crossClassSetNull.updateTriggeredIDs).toEqual([]);
  });

  it('recognizes deleted rows when separate configurations share a table', async () => {
    const { NodeEntity, org, rows, updateTriggeredIDs } = await makeNodes(
      [{ id: 'org' }, { id: 'child', cascade_id: 'org', set_null_id: 'org' }],
      { nonUpdatableIDs: ['child'], primeTableWithOtherConfiguration: true },
    );
    await expect(canViewerDeleteAsync(NodeEntity, org)).resolves.toBe(true);
    await NodeEntity.deleter(org).deleteAsync();
    expect(rows).toEqual([]);
    expect(updateTriggeredIDs).toEqual([]);
  });

  it('tells apart rows of different configurations with the same ID', async () => {
    interface ParentFields {
      id: string;
    }
    interface ChildFields {
      id: string;
      parent_id: string | null;
    }
    class NoUpdatesPrivacyPolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly updateRules = [new DenyIDsTestPrivacyPolicyRule(['1'])];
    }
    const ParentEntity = defineTestEntityClass<ParentFields>('ParentEntity', () => parentConfig);
    const ChildEntity = defineTestEntityClass<ChildFields>('ChildEntity', () => childConfig, {
      privacyPolicyClass: NoUpdatesPrivacyPolicy,
    });
    const parentConfig: EntityConfiguration<ParentFields, 'id'> =
      createTestEntityConfiguration<ParentFields>('parents', {}, [ChildEntity]);
    const childConfig: EntityConfiguration<ChildFields, 'id'> =
      createTestEntityConfiguration<ChildFields>('children', {
        parent_id: createTestEdgeField(
          'parent_id',
          ParentEntity,
          EntityEdgeDeletionBehavior.SET_NULL,
        ),
      });
    const viewerContext = new TestViewerContext(createUnitTestEntityCompanionProvider());
    const parent = await ParentEntity.creator(viewerContext).setField('id', '1').createAsync();
    await ChildEntity.creator(viewerContext)
      .setField('id', '1')
      .setField('parent_id', '1')
      .createAsync();
    await expect(canViewerDeleteAsync(ParentEntity, parent)).resolves.toBe(false);
    await expect(ParentEntity.deleter(parent).deleteAsync()).rejects.toThrow(
      EntityNotAuthorizedError,
    );
  });

  it('clears a SET_NULL column when the referencing row is deleted through another class without an ordering wait', async () => {
    interface BranchFields {
      id: string;
      parent_id: string | null;
    }
    interface LeafFields {
      id: string;
      y_id: string | null;
      x_id: string | null;
    }
    class NoUpdatesPrivacyPolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly updateRules = [new DenyIDsTestPrivacyPolicyRule(['b'])];
    }

    const XEntity = defineTestEntityClass<BranchFields>('XEntity', () => xConfig);
    const YEntity = defineTestEntityClass<BranchFields>('YEntity', () => yConfig);
    const SlimLeafEntity = defineTestEntityClass<LeafFields, 'id'>(
      'SlimLeafEntity',
      () => leafConfig,
      {
        entitySelectedFields: ['id'],
        mutationTriggers: {
          beforeDelete: [
            createTestMutationTrigger(async () => {
              await new Promise((resolve) => setImmediate(resolve));
            }),
          ],
        },
      },
    );
    const LeafEntity = defineTestEntityClass<LeafFields>('LeafEntity', () => leafConfig, {
      privacyPolicyClass: NoUpdatesPrivacyPolicy,
    });

    const cascadeTo = (
      col: string,
      target: typeof XEntity,
    ): ReturnType<typeof createTestEdgeField> =>
      createTestEdgeField(col, target, EntityEdgeDeletionBehavior.CASCADE_DELETE);

    const xConfig: EntityConfiguration<BranchFields, 'id'> =
      createTestEntityConfiguration<BranchFields>(
        'xs',
        { parent_id: cascadeTo('parent_id', XEntity) },
        [YEntity, XEntity, LeafEntity],
      );
    const yConfig: EntityConfiguration<BranchFields, 'id'> =
      createTestEntityConfiguration<BranchFields>(
        'ys',
        { parent_id: cascadeTo('parent_id', XEntity) },
        [SlimLeafEntity],
      );
    const leafConfig: EntityConfiguration<LeafFields, 'id'> =
      createTestEntityConfiguration<LeafFields>('leaves', {
        y_id: cascadeTo('y_id', YEntity),
        x_id: createTestEdgeField('x_id', XEntity, EntityEdgeDeletionBehavior.SET_NULL),
      });

    const companionProvider = createUnitTestEntityCompanionProvider();
    const xAdapter = companionProvider.getCompanionForEntity(XEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<BranchFields, 'id'>;
    const yAdapter = companionProvider.getCompanionForEntity(YEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<BranchFields, 'id'>;
    const leafRows = (
      companionProvider.getCompanionForEntity(LeafEntity).tableDataCoordinator
        .databaseAdapter as StubDatabaseAdapter<LeafFields, 'id'>
    ).getObjectCollectionForTable('leaves');
    xAdapter
      .getObjectCollectionForTable('xs')
      .push({ id: 'root', parent_id: null }, { id: 'x', parent_id: 'root' });
    yAdapter.getObjectCollectionForTable('ys').push({ id: 'y', parent_id: 'root' });
    leafRows.push({ id: 'b', y_id: 'y', x_id: 'x' });

    // Enforce foreign key on x_id when x is deleted while SlimLeafEntity[b] is still in its trigger
    const deleteXAsync = xAdapter.deleteAsync.bind(xAdapter);
    jest
      .spyOn(xAdapter, 'deleteAsync')
      .mockImplementation(async (qc, idField, id, columnsToReturn) => {
        const deletedFields = await deleteXAsync(qc, idField, id, columnsToReturn);
        if (leafRows.some((row) => row['x_id'] === id)) {
          throw new Error(`leaf.x_id still references deleted row ${id}`);
        }
        return deletedFields;
      });

    const viewerContext = new TestViewerContext(companionProvider);
    const root = await XEntity.loader(viewerContext).loadByIDAsync('root');
    await XEntity.deleter(root).deleteAsync();
    expect(leafRows).toEqual([]);
  });

  it('clears transactional DataLoaders for deleted SET_NULL_INVALIDATE_CACHE_ONLY references before afterDelete triggers', async () => {
    const loadedInAfterDelete: string[][] = [];
    const { NodeEntity, org, rows } = await makeNodes(
      [
        { id: 'org', cache_only_set_null_id: 'project' },
        { id: 'project', cascade_id: 'org' },
      ],
      {
        onAfterDelete: async (viewerContext, queryContext, deleted) => {
          if (deleted.getID() === 'project') {
            const referencing = await NodeEntity.loader(
              viewerContext,
              queryContext,
            ).loadManyByFieldEqualingAsync('cache_only_set_null_id', 'project');
            loadedInAfterDelete.push(referencing.map((node) => node.getID()));
          }
        },
      },
    );

    await NodeEntity.deleter(org).deleteAsync();
    expect(rows).toEqual([]);
    expect(loadedInAfterDelete).toEqual([[]]);
  });

  const createDeferred = (): { promise: Promise<void>; resolve: () => void } => {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  };

  it('invalidates deleted-row SET_NULL clears when a later step fails or clear update writes before throwing', async () => {
    const cycleRows: readonly NodeRow[] = [
      { id: 'org' },
      { id: 'project', cascade_id: 'org', set_null_id: 'build' },
      { id: 'build', cascade_id: 'org', other_cascade_id: 'project' },
    ];

    // 1. Pre-deletion clear succeeds, then a later node's beforeDelete throws
    const triggerError = new Error('beforeDelete failed after SET_NULL clear');
    const clearThenFail = await makeNodes(cycleRows, {
      cacheSetNullField: true,
      onBeforeDelete: async (_vc, _qc, entity) => {
        if (entity.getID() === 'build') {
          throw triggerError;
        }
      },
    });
    const clearThenFailLoader = clearThenFail.NodeEntity.loader(clearThenFail.viewerContext);
    expect((await clearThenFailLoader.loadByIDAsync('project')).getField('set_null_id')).toBe(
      'build',
    );
    expect(
      (await clearThenFailLoader.loadManyByFieldEqualingAsync('set_null_id', 'build')).map((n) =>
        n.getID(),
      ),
    ).toEqual(['project']);
    await clearThenFail.viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        await expect(
          clearThenFail.NodeEntity.deleter(clearThenFail.org, queryContext).deleteAsync(),
        ).rejects.toBe(triggerError);
      },
    );
    expect((await clearThenFailLoader.loadByIDAsync('project')).getField('set_null_id')).toBeNull();
    expect(await clearThenFailLoader.loadManyByFieldEqualingAsync('set_null_id', 'build')).toEqual(
      [],
    );

    // 2. Pre-deletion clear writes before throwing
    const clearWriteError = new Error('clear update failed after write');
    const clearWriteFail = await makeNodes(cycleRows, { cacheSetNullField: true });
    expect(
      (
        await clearWriteFail.NodeEntity.loader(clearWriteFail.viewerContext).loadByIDAsync(
          'project',
        )
      ).getField('set_null_id'),
    ).toBe('build');
    clearWriteFail.updateSpy.mockRestore();
    const origUpdate = clearWriteFail.databaseAdapter.updateAsync.bind(
      clearWriteFail.databaseAdapter,
    );
    jest
      .spyOn(clearWriteFail.databaseAdapter, 'updateAsync')
      .mockImplementationOnce(async (qc, f, id, obj) => {
        await origUpdate(qc, f, id, obj);
        throw clearWriteError;
      });
    await clearWriteFail.viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const loader = clearWriteFail.NodeEntity.loader(clearWriteFail.viewerContext, queryContext);
        expect((await loader.loadByIDAsync('project')).getField('set_null_id')).toBe('build');
        await expect(
          clearWriteFail.NodeEntity.deleter(clearWriteFail.org, queryContext).deleteAsync(),
        ).rejects.toBe(clearWriteError);
        expect((await loader.loadByIDAsync('project')).getField('set_null_id')).toBeNull();
      },
    );
    expect(
      (
        await clearWriteFail.NodeEntity.loader(clearWriteFail.viewerContext).loadByIDAsync(
          'project',
        )
      ).getField('set_null_id'),
    ).toBeNull();
  });

  it('clears transactional DataLoaders and shared caches at the physical delete boundary for SET_NULL_INVALIDATE_CACHE_ONLY', async () => {
    // 1. Deleted referencing row reloaded in project.beforeDelete: project's physical delete clears
    // the transaction tree so project.afterDelete, catch-before-commit, and post-commit see null
    const orgError = new Error('org beforeDelete failed');
    let orgFieldInProjectAfterDelete: string | null | undefined;
    const deletedRefCase = await makeNodes(
      [
        { id: 'org', cache_only_set_null_id: 'project' },
        { id: 'project', cascade_id: 'org' },
      ],
      {
        onBeforeDelete: async (viewerContext, queryContext, entity) => {
          if (entity.getID() === 'project') {
            expect(
              (
                await deletedRefCase.NodeEntity.loader(viewerContext, queryContext).loadByIDAsync(
                  'org',
                )
              ).getField('cache_only_set_null_id'),
            ).toBe('project');
          }
          if (entity.getID() === 'org') {
            throw orgError;
          }
        },
        onAfterDelete: async (viewerContext, queryContext, entity) => {
          if (entity.getID() === 'project') {
            orgFieldInProjectAfterDelete = (
              await deletedRefCase.NodeEntity.loader(viewerContext, queryContext).loadByIDAsync(
                'org',
              )
            ).getField('cache_only_set_null_id');
          }
        },
      },
    );
    expect(
      (
        await deletedRefCase.NodeEntity.loader(deletedRefCase.viewerContext).loadByIDAsync('org')
      ).getField('cache_only_set_null_id'),
    ).toBe('project');
    await deletedRefCase.viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        await expect(
          deletedRefCase.NodeEntity.deleter(deletedRefCase.org, queryContext).deleteAsync(),
        ).rejects.toBe(orgError);
        expect(
          (
            await deletedRefCase.NodeEntity.loader(
              deletedRefCase.viewerContext,
              queryContext,
            ).loadByIDAsync('org')
          ).getField('cache_only_set_null_id'),
        ).toBeNull();
      },
    );
    expect(orgFieldInProjectAfterDelete).toBeNull();
    expect(
      (
        await deletedRefCase.NodeEntity.loader(deletedRefCase.viewerContext).loadByIDAsync('org')
      ).getField('cache_only_set_null_id'),
    ).toBeNull();

    // 2. Surviving row with mixed SET_NULL and SET_NULL_INVALIDATE_CACHE_ONLY edges whose slug
    // changes concurrently (tested for both normal delete and throw-after-delete)
    for (const throwAfterDelete of [false, true]) {
      const dbSetNullReloadDone = createDeferred();
      let slugFieldInAfterDelete: string | null | undefined;
      let idFieldInAfterDelete: string | null | undefined;
      const postDeleteError = new Error('delete threw after physical delete');

      interface OtherChildFields {
        id: string;
        other_set_null_id: string | null;
      }
      let OtherChildEntity!: ReturnType<typeof defineTestEntityClass<OtherChildFields>>;
      const mixedCase = await makeNodes(
        [
          { id: 'org' },
          {
            id: 'survivor',
            slug: 'old',
            set_null_id: 'org',
            cache_only_set_null_id: 'org',
          },
        ],
        {
          createExtraInboundEdge: (nodeEntityClass) => {
            const otherChildConfig: EntityConfiguration<OtherChildFields, 'id'> =
              createTestEntityConfiguration<OtherChildFields>('other_children', {
                other_set_null_id: createTestEdgeField(
                  'other_set_null_id',
                  nodeEntityClass,
                  EntityEdgeDeletionBehavior.SET_NULL,
                ),
              });
            OtherChildEntity = defineTestEntityClass<OtherChildFields>(
              'OtherChildEntity',
              () => otherChildConfig,
            );
            return OtherChildEntity;
          },
          onBeforeUpdate: async (_vc, _qc, entity) => {
            if (entity.getID() === 'survivor' && entity.getField('set_null_id') === null) {
              await dbSetNullReloadDone.promise;
              mixedCase.rows.find((row) => row['id'] === 'survivor')!['slug'] = 'new';
            }
          },
          onAfterUpdate: async (_vc, _qc, entity) => {
            if (entity.getID() === 'survivor' && entity.getField('set_null_id') === 'org') {
              dbSetNullReloadDone.resolve();
            }
          },
          onBeforeDelete: async (viewerContext, queryContext, entity) => {
            if (entity.getID() === 'org') {
              const loaded = await mixedCase.NodeEntity.loader(
                viewerContext,
                queryContext,
              ).loadByFieldEqualingAsync('slug', 'new');
              expect(loaded?.getID()).toBe('survivor');
              expect(loaded?.getField('cache_only_set_null_id')).toBe('org');
              expect(
                (
                  await OtherChildEntity.loader(viewerContext, queryContext).loadByIDAsync(
                    'survivor',
                  )
                ).getField('other_set_null_id'),
              ).toBeNull();
            }
          },
          onAfterDelete: async (viewerContext, queryContext, entity) => {
            if (entity.getID() === 'org') {
              const loader = mixedCase.NodeEntity.loader(viewerContext, queryContext);
              idFieldInAfterDelete = (await loader.loadByIDAsync('survivor')).getField(
                'cache_only_set_null_id',
              );
              slugFieldInAfterDelete = (
                await loader.loadByFieldEqualingAsync('slug', 'new')
              )?.getField('cache_only_set_null_id');
            }
          },
        },
      );
      const otherChildCompanion =
        mixedCase.viewerContext.entityCompanionProvider.getCompanionForEntity(OtherChildEntity);
      const otherChildRows = (
        otherChildCompanion.tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<
          OtherChildFields,
          'id'
        >
      ).getObjectCollectionForTable('other_children');
      otherChildRows.push({ id: 'survivor', other_set_null_id: 'org' });

      if (throwAfterDelete) {
        const origDelete = mixedCase.deleteSpy.getMockImplementation()!;
        mixedCase.deleteSpy.mockImplementation(async (qc, f, id, columnsToReturn) => {
          const deletedFields = await origDelete(qc, f, id, columnsToReturn);
          if (id === 'org') {
            throw postDeleteError;
          }
          return deletedFields;
        });
      }

      await mixedCase.viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const deletePromise = mixedCase.NodeEntity.deleter(
            mixedCase.org,
            queryContext,
          ).deleteAsync();
          if (throwAfterDelete) {
            await expect(deletePromise).rejects.toBe(postDeleteError);
          } else {
            await deletePromise;
          }
          const loader = mixedCase.NodeEntity.loader(mixedCase.viewerContext, queryContext);
          expect((await loader.loadByIDAsync('survivor')).getField('cache_only_set_null_id')).toBe(
            null,
          );
          expect(
            (await loader.loadByFieldEqualingAsync('slug', 'new'))?.getField(
              'cache_only_set_null_id',
            ),
          ).toBeNull();
          expect(
            (
              await OtherChildEntity.loader(mixedCase.viewerContext, queryContext).loadByIDAsync(
                'survivor',
              )
            ).getField('other_set_null_id'),
          ).toBeNull();
        },
      );

      if (!throwAfterDelete) {
        expect(idFieldInAfterDelete).toBeNull();
        expect(slugFieldInAfterDelete).toBeNull();
      }
      expect(
        (
          await mixedCase.NodeEntity.loader(mixedCase.viewerContext).loadByFieldEqualingAsync(
            'slug',
            'new',
          )
        )?.getField('cache_only_set_null_id'),
      ).toBeNull();
    }
  });

  it('invalidates transitive database-cascaded cycles, write-then-throw deletes, and recreated children across transaction contexts', async () => {
    // 1. Transitive artifact holds its beforeDelete until project's physical delete, then throws
    const artifactGate = createDeferred();
    const artifactTriggerError = new Error('artifact beforeDelete failed after transitive cascade');
    const transitiveCase = await makeNodes(
      [
        { id: 'org' },
        { id: 'project', cascade_id: 'org', other_cascade_id: 'build' },
        { id: 'build', cascade_id: 'org', cache_only_cascade_id: 'project' },
        { id: 'artifact', cache_only_cascade_id: 'build' },
      ],
      {
        onBeforeDelete: async (_vc, _qc, entity) => {
          if (entity.getID() === 'artifact') {
            await artifactGate.promise;
            throw artifactTriggerError;
          }
        },
        onAfterDelete: async (_vc, _qc, entity) => {
          if (entity.getID() === 'project') {
            artifactGate.resolve();
          }
        },
      },
    );
    const outerTransitiveLoader = transitiveCase.NodeEntity.loader(transitiveCase.viewerContext);
    expect(await outerTransitiveLoader.loadByIDNullableAsync('artifact')).not.toBeNull();
    expect(await outerTransitiveLoader.loadByIDNullableAsync('build')).not.toBeNull();
    try {
      await transitiveCase.viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (outerQueryContext) => {
          const outerTxLoader = transitiveCase.NodeEntity.loader(
            transitiveCase.viewerContext,
            outerQueryContext,
          );
          expect(await outerTxLoader.loadByIDNullableAsync('artifact')).not.toBeNull();
          await outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
            const innerTxLoader = transitiveCase.NodeEntity.loader(
              transitiveCase.viewerContext,
              innerQueryContext,
            );
            expect(await innerTxLoader.loadByIDNullableAsync('build')).not.toBeNull();
            await expect(
              transitiveCase.NodeEntity.deleter(
                transitiveCase.org,
                innerQueryContext,
              ).deleteAsync(),
            ).rejects.toBe(artifactTriggerError);
            expect(await innerTxLoader.loadByIDNullableAsync('artifact')).toBeNull();
            expect(await innerTxLoader.loadByIDNullableAsync('build')).toBeNull();
          });
          // Parent context in the transaction tree was also cleared at project's physical delete
          expect(await outerTxLoader.loadByIDNullableAsync('artifact')).toBeNull();
        },
      );
    } finally {
      artifactGate.resolve();
    }
    expect(await outerTransitiveLoader.loadByIDNullableAsync('artifact')).toBeNull();
    expect(await outerTransitiveLoader.loadByIDNullableAsync('build')).toBeNull();

    // 2. project's deleteAsync writes (DB cascades build) then throws
    const projectDeleteError = new Error('project delete threw after DB cascade');
    const cycleDeleteThrow = await makeNodes([
      { id: 'org' },
      { id: 'project', cascade_id: 'org', other_cascade_id: 'build' },
      { id: 'build', cascade_id: 'org', cache_only_cascade_id: 'project' },
    ]);
    const origDeleteImpl = cycleDeleteThrow.deleteSpy.getMockImplementation()!;
    cycleDeleteThrow.deleteSpy.mockImplementation(async (qc, f, id, columnsToReturn) => {
      const deletedFields = await origDeleteImpl(qc, f, id, columnsToReturn);
      if (id === 'project') {
        throw projectDeleteError;
      }
      return deletedFields;
    });
    expect(
      await cycleDeleteThrow.NodeEntity.loader(
        cycleDeleteThrow.viewerContext,
      ).loadByIDNullableAsync('build'),
    ).not.toBeNull();
    await cycleDeleteThrow.viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const loader = cycleDeleteThrow.NodeEntity.loader(
          cycleDeleteThrow.viewerContext,
          queryContext,
        );
        expect(await loader.loadByIDNullableAsync('build')).not.toBeNull();
        await expect(
          cycleDeleteThrow.NodeEntity.deleter(cycleDeleteThrow.org, queryContext).deleteAsync(),
        ).rejects.toBe(projectDeleteError);
        expect(await loader.loadByIDNullableAsync('build')).toBeNull();
      },
    );
    expect(
      await cycleDeleteThrow.NodeEntity.loader(
        cycleDeleteThrow.viewerContext,
      ).loadByIDNullableAsync('build'),
    ).toBeNull();

    // 3. Child explicitly deleted before parent and recreated by parent's beforeDelete with a
    // cache-only cascade edge is cleared again when parent physically deletes it
    let buildInOrgAfterDelete: unknown = 'unset';
    const recreatedCase = await makeNodes(
      [{ id: 'org' }, { id: 'build', cascade_id: 'org', cache_only_cascade_id: 'org' }],
      {
        onBeforeDelete: async (viewerContext, queryContext, entity) => {
          if (entity.getID() === 'org') {
            recreatedCase.rows.push({
              id: 'build',
              cascade_id: null,
              cache_only_cascade_id: 'org',
            });
            expect(
              await recreatedCase.NodeEntity.loader(
                viewerContext,
                queryContext,
              ).loadByIDNullableAsync('build'),
            ).not.toBeNull();
          }
        },
        onAfterDelete: async (viewerContext, queryContext, entity) => {
          if (entity.getID() === 'org') {
            buildInOrgAfterDelete = await recreatedCase.NodeEntity.loader(
              viewerContext,
              queryContext,
            ).loadByIDNullableAsync('build');
          }
        },
      },
    );
    await recreatedCase.viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        await recreatedCase.NodeEntity.deleter(recreatedCase.org, queryContext).deleteAsync();
        expect(
          await recreatedCase.NodeEntity.loader(
            recreatedCase.viewerContext,
            queryContext,
          ).loadByIDNullableAsync('build'),
        ).toBeNull();
      },
    );
    expect(buildInOrgAfterDelete).toBeNull();

    // 4. Stale parent loaded with a null alternate lookup field still clears the live transaction
    // tree on physical delete because the database-managed inbound edge is declared on its schema
    interface AltParentFields {
      id: string;
      slug: string | null;
    }
    interface AltChildFields {
      id: string;
      parentSlug: string;
    }
    let altChildInParentAfterDelete: unknown = 'unset';
    let altParentConfig!: EntityConfiguration<AltParentFields, 'id'>;
    let altChildConfig!: EntityConfiguration<AltChildFields, 'id'>;
    const AltParentEntity = defineTestEntityClass<AltParentFields>(
      'AltParentEntity',
      () => altParentConfig,
      {
        mutationTriggers: {
          afterDelete: [
            createTestMutationTrigger(async (vc, qc) => {
              altChildInParentAfterDelete = await AltChildEntity.loader(
                vc,
                qc,
              ).loadByIDNullableAsync('alt-child');
            }),
          ],
        },
      },
    );
    const AltChildEntity = defineTestEntityClass<AltChildFields>(
      'AltChildEntity',
      () => altChildConfig,
    );
    altParentConfig = createTestEntityConfiguration<AltParentFields>(
      'alt_parents',
      { slug: new StringField({ columnName: 'slug', cache: true }) },
      [AltChildEntity],
    );
    altChildConfig = createTestEntityConfiguration<AltChildFields>('alt_children', {
      parentSlug: createTestEdgeField(
        'parent_slug',
        AltParentEntity,
        EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
        { association: { associatedEntityLookupByField: 'slug' } },
      ),
    });
    const altCompanionProvider = createUnitTestEntityCompanionProvider();
    const altViewerContext = new TestViewerContext(altCompanionProvider);
    const altParentAdapter = altCompanionProvider.getCompanionForEntity(AltParentEntity)
      .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<AltParentFields, 'id'>;
    const altChildAdapter = altCompanionProvider.getCompanionForEntity(AltChildEntity)
      .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<AltChildFields, 'id'>;
    const altParentRows = altParentAdapter.getObjectCollectionForTable('alt_parents');
    const altChildRows = altChildAdapter.getObjectCollectionForTable('alt_children');
    altParentRows.push({ id: 'alt-parent', slug: null });
    const staleNullParent =
      await AltParentEntity.loader(altViewerContext).loadByIDAsync('alt-parent');
    // Simulate concurrent slug update + FK-linked child creation after staleNullParent was loaded
    altParentRows[0]!['slug'] = 'p1';
    altChildRows.push({ id: 'alt-child', parent_slug: 'p1' });
    const origAltDelete = altParentAdapter.deleteAsync.bind(altParentAdapter);
    jest.spyOn(altParentAdapter, 'deleteAsync').mockImplementation(async (qc, f, id) => {
      const parentRow = altParentRows.find((r) => r['id'] === id);
      const res = await origAltDelete(qc, f, id);
      if (parentRow?.['slug']) {
        for (let i = altChildRows.length - 1; i >= 0; i--) {
          if (altChildRows[i]!['parent_slug'] === parentRow['slug']) {
            altChildRows.splice(i, 1);
          }
        }
      }
      return res;
    });
    await altViewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const childLoader = AltChildEntity.loader(altViewerContext, queryContext);
        expect(await childLoader.loadByIDNullableAsync('alt-child')).not.toBeNull();
        await AltParentEntity.deleter(staleNullParent, queryContext).deleteAsync();
        expect(await childLoader.loadByIDNullableAsync('alt-child')).toBeNull();
      },
    );
    expect(altChildInParentAfterDelete).toBeNull();
  });

  it('settles started SET_NULL adapter writes and preserves the first chronological error over a later index-0 error', async () => {
    for (const slowFailsLater of [false, true]) {
      const slowEntered = createDeferred();
      const slowGate = createDeferred();
      const fastFailed = createDeferred();
      let slowWriteCompleted = false;
      const constraintError = new Error('constraint violation on later item');
      const abortedTxError = new Error('current transaction is aborted (25P02)');
      // Put slow_first ahead of fast_second so index-order selection would pick abortedTxError
      const nullifyCase = await makeNodes(
        [
          { id: 'org' },
          { id: 'slow_first', set_null_id: 'org' },
          { id: 'fast_second', set_null_id: 'org' },
        ],
        {
          onBeforeUpdate: async (_vc, _qc, entity) => {
            if (entity.getID() === 'fast_second') {
              await slowEntered.promise;
              fastFailed.resolve();
              throw constraintError;
            }
          },
        },
      );
      nullifyCase.updateSpy.mockRestore();
      const origUpdate = nullifyCase.databaseAdapter.updateAsync.bind(nullifyCase.databaseAdapter);
      jest
        .spyOn(nullifyCase.databaseAdapter, 'updateAsync')
        .mockImplementation(async (qc, f, id, obj) => {
          if (id === 'slow_first') {
            slowEntered.resolve();
            await slowGate.promise;
            if (slowFailsLater) {
              slowWriteCompleted = true;
              throw abortedTxError;
            }
            const res = await origUpdate(qc, f, id, obj);
            slowWriteCompleted = true;
            return res;
          }
          return await origUpdate(qc, f, id, obj);
        });

      let deleteSettled = false;
      const deletePromise = nullifyCase.NodeEntity.deleter(nullifyCase.org)
        .deleteAsync()
        .finally(() => {
          deleteSettled = true;
        });
      const deleteSettledOutcome = deletePromise.then(
        () => 'deleteSettled',
        () => 'deleteSettled',
      );

      try {
        const winner = await Promise.race([
          fastFailed.promise.then(() => 'fastFailed'),
          deleteSettledOutcome,
        ]);
        expect(winner).toBe('fastFailed');
        await new Promise((resolve) => setImmediate(resolve));
        expect(deleteSettled).toBe(false);
        expect(slowWriteCompleted).toBe(false);
      } finally {
        slowGate.resolve();
        await Promise.allSettled([deletePromise]);
      }

      await expect(deletePromise).rejects.toBe(constraintError);
      expect(slowWriteCompleted).toBe(true);
      if (!slowFailsLater) {
        expect(
          nullifyCase.rows.find((row) => row['id'] === 'slow_first')?.['set_null_id'],
        ).toBeNull();
      }
    }
  });

  it('settles started sibling deletions before rejecting without starting unstarted downstream deletions', async () => {
    const leafAEntered = createDeferred();
    const leafBFailed = createDeferred();
    const leafAGate = createDeferred();
    let leafASettled = false;
    const leafBError = new Error('leafB failed');
    const deleteCase = await makeNodes(
      [
        { id: 'org' },
        { id: 'mid_a', cascade_id: 'org' },
        { id: 'leaf_a', cascade_id: 'mid_a' },
        { id: 'leaf_b', cascade_id: 'org' },
      ],
      {
        onBeforeDelete: async (_vc, _qc, entity) => {
          if (entity.getID() === 'leaf_b') {
            await leafAEntered.promise;
            leafBFailed.resolve();
            throw leafBError;
          }
          if (entity.getID() === 'leaf_a') {
            leafAEntered.resolve();
            await leafAGate.promise;
          }
        },
        onAfterDelete: async (_vc, _qc, entity) => {
          if (entity.getID() === 'leaf_a') {
            leafASettled = true;
          }
        },
      },
    );
    let deleteSettled = false;
    const deletePromise = deleteCase.NodeEntity.deleter(deleteCase.org)
      .deleteAsync()
      .finally(() => {
        deleteSettled = true;
      });
    const deleteSettledOutcome = deletePromise.then(
      () => 'deleteSettled',
      () => 'deleteSettled',
    );

    try {
      const winner = await Promise.race([
        leafBFailed.promise.then(() => 'leafBFailed'),
        deleteSettledOutcome,
      ]);
      expect(winner).toBe('leafBFailed');
      await new Promise((resolve) => setImmediate(resolve));
      expect(deleteSettled).toBe(false);
      expect(leafASettled).toBe(false);
    } finally {
      leafAGate.resolve();
      await Promise.allSettled([deletePromise]);
    }

    await expect(deletePromise).rejects.toBe(leafBError);
    expect(leafASettled).toBe(true);
    expect(deleteCase.triggeredIDs).not.toContain('mid_a');
    expect(deleteCase.triggeredIDs).not.toContain('org');
  });

  it('drains in-flight child planning and multi-row read authorization checks on synchronous throws', async () => {
    // 1. Synchronous throw from forDelete (via getViewerContext override) drains sibling child
    // delete authorization even when the sibling later denies deletion
    const child1Entered = createDeferred();
    const child1Gate = createDeferred();
    let child1Finished = false;
    const factoryError = new Error('getViewerContext threw synchronously');
    const denyError = new Error('child1 denied');
    const factoryCase = await makeNodes([
      { id: 'org' },
      { id: 'child1', cascade_id: 'org' },
      { id: 'child2', cascade_id: 'org' },
    ]);
    const factoryCompanion =
      factoryCase.viewerContext.entityCompanionProvider.getCompanionForEntity(
        factoryCase.NodeEntity,
      );
    const origAuthorizeDelete = factoryCompanion.privacyPolicy.authorizeDeleteAsync.bind(
      factoryCompanion.privacyPolicy,
    );
    jest
      .spyOn(factoryCompanion.privacyPolicy, 'authorizeDeleteAsync')
      .mockImplementation(async (vc, qc, evalCtx, entity, metrics) => {
        if (entity.getID() === 'child1') {
          child1Entered.resolve();
          await child1Gate.promise;
          child1Finished = true;
          throw denyError;
        }
        return await origAuthorizeDelete(vc, qc, evalCtx, entity, metrics);
      });
    const origGetViewerContext = factoryCase.NodeEntity.prototype.getViewerContext;
    jest.spyOn(factoryCase.NodeEntity.prototype, 'getViewerContext').mockImplementation(function (
      this: any,
    ) {
      if (this.getID() === 'child2') {
        throw factoryError;
      }
      return origGetViewerContext.call(this);
    });

    let factorySettled = false;
    const factoryPromise = factoryCase.NodeEntity.deleter(factoryCase.org)
      .deleteAsync()
      .finally(() => {
        factorySettled = true;
      });
    const factoryOutcome = factoryPromise.then(
      () => 'settled',
      () => 'settled',
    );
    try {
      const winner = await Promise.race([
        child1Entered.promise.then(() => 'entered'),
        factoryOutcome,
      ]);
      expect(winner).toBe('entered');
      await new Promise((resolve) => setImmediate(resolve));
      expect(factorySettled).toBe(false);
      expect(child1Finished).toBe(false);
    } finally {
      child1Gate.resolve();
      await Promise.allSettled([factoryPromise]);
    }
    await expect(factoryPromise).rejects.toBe(factoryError);
    expect(child1Finished).toBe(true);

    // 2. Synchronous throw from authorizeReadAsync on one row of a multi-row edge load drains
    // sibling rows' read authorization checks before rejecting
    const read1Entered = createDeferred();
    const read1Gate = createDeferred();
    let read1Finished = false;
    const readSyncError = new Error('authorizeReadAsync threw synchronously');
    const readCase = await makeNodes([
      { id: 'org' },
      { id: 'row1', cascade_id: 'org' },
      { id: 'row2', cascade_id: 'org' },
    ]);
    const readCompanion = readCase.viewerContext.entityCompanionProvider.getCompanionForEntity(
      readCase.NodeEntity,
    );
    const origAuthorizeRead = readCompanion.privacyPolicy.authorizeReadAsync.bind(
      readCompanion.privacyPolicy,
    );
    jest
      .spyOn(readCompanion.privacyPolicy, 'authorizeReadAsync')
      .mockImplementation((vc, qc, evalCtx, entity, metrics) => {
        if (entity.getID() === 'row1') {
          return (async () => {
            read1Entered.resolve();
            await read1Gate.promise;
            read1Finished = true;
            return await origAuthorizeRead(vc, qc, evalCtx, entity, metrics);
          })();
        }
        if (entity.getID() === 'row2') {
          throw readSyncError;
        }
        return origAuthorizeRead(vc, qc, evalCtx, entity, metrics);
      });

    let readSettled = false;
    const readPromise = readCase.NodeEntity.deleter(readCase.org)
      .deleteAsync()
      .finally(() => {
        readSettled = true;
      });
    const readOutcome = readPromise.then(
      () => 'settled',
      () => 'settled',
    );
    try {
      const winner = await Promise.race([read1Entered.promise.then(() => 'entered'), readOutcome]);
      expect(winner).toBe('entered');
      await new Promise((resolve) => setImmediate(resolve));
      expect(readSettled).toBe(false);
      expect(read1Finished).toBe(false);
    } finally {
      read1Gate.resolve();
      await Promise.allSettled([readPromise]);
    }
    await expect(readPromise).rejects.toBe(readSyncError);
    expect(read1Finished).toBe(true);
  });
});
