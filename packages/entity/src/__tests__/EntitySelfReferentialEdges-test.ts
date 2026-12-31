import { describe, expect, it, jest } from '@jest/globals';
import vm from 'node:vm';

import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import {
  EntityEdgeDeletionAuthorizationInferenceBehavior,
  EntityEdgeDeletionBehavior,
  EntityFieldDefinition,
} from '../EntityFieldDefinition.ts';
import {
  BufferField,
  DateField,
  JSONObjectField,
  StringField,
  UUIDField,
} from '../EntityFields.ts';
import { EntityMutationTrigger } from '../EntityMutationTriggerConfiguration.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import { EntityNotAuthorizedError } from '../errors/EntityNotAuthorizedError.ts';
import { CacheStatus } from '../internal/ReadThroughEntityCache.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from '../internal/SingleFieldHolder.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { AlwaysDenyPrivacyPolicyRule } from '../rules/AlwaysDenyPrivacyPolicyRule.ts';
import { PrivacyPolicyRule, RuleEvaluationResult } from '../rules/PrivacyPolicyRule.ts';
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
            createTestMutationTrigger(async (_vc, _qc, entity) => {
              updateTriggeredIDs.push(entity.getID());
            }),
          ],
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
        [NodeEntity],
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
    jest
      .spyOn(databaseAdapter, 'deleteAsync')
      .mockImplementation(async (queryContext, idField, id) => {
        const deletedIDs = [id];
        for (let index = 0; index < deletedIDs.length; index++) {
          const deletedID = deletedIDs[index]!;
          await deleteRowAsync(queryContext, idField, deletedID);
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
      });

    const updateSpy = jest.spyOn(databaseAdapter, 'updateAsync');
    const viewerContext = new TestViewerContext(companionProvider);
    const org = await NodeEntity.loader(viewerContext).loadByIDAsync('org');
    return {
      NodeEntity,
      nodeEntityConfiguration,
      viewerContext,
      org,
      rows,
      triggeredIDs,
      updateTriggeredIDs,
      updateSpy,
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
    jest.spyOn(xAdapter, 'deleteAsync').mockImplementation(async (qc, idField, id) => {
      await deleteXAsync(qc, idField, id);
      if (leafRows.some((row) => row['x_id'] === id)) {
        throw new Error(`leaf.x_id still references deleted row ${id}`);
      }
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

  it('distinguishes non-UTF-8 Buffer IDs during cascade deletion, mutual SET_NULL cycle clearing, and preflight', async () => {
    interface BinaryNodeFields {
      id: Buffer;
      parent_id: Buffer | null;
      peer_id: Buffer | null;
    }
    const bufRoot = Buffer.from([0x7f]);
    const bufA = Buffer.from([0x80]);
    const bufB = Buffer.from([0x81]);
    let denyBinaryID: Buffer | null = bufB;
    const deletedBinaryIDs: Buffer[] = [];
    let updateTriggerCalls = 0;

    class BinaryDenyRule extends PrivacyPolicyRule<
      BinaryNodeFields,
      'id',
      TestViewerContext,
      BinaryNodeEntity
    > {
      async evaluateAsync(
        _vc: TestViewerContext,
        _qc: any,
        _ctx: any,
        entity: BinaryNodeEntity,
      ): Promise<RuleEvaluationResult> {
        return denyBinaryID && entity.getID().equals(denyBinaryID)
          ? RuleEvaluationResult.DENY
          : RuleEvaluationResult.ALLOW;
      }
    }
    class BinaryPolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly updateRules = [
        new AlwaysDenyPrivacyPolicyRule<
          BinaryNodeFields,
          'id',
          TestViewerContext,
          BinaryNodeEntity
        >(),
      ];
      protected override readonly deleteRules = [new BinaryDenyRule()];
    }
    class BinaryNodeEntity extends Entity<BinaryNodeFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        BinaryNodeFields,
        'id',
        TestViewerContext,
        BinaryNodeEntity,
        BinaryPolicy
      > {
        return {
          entityClass: BinaryNodeEntity,
          entityConfiguration: binaryConfig,
          privacyPolicyClass: BinaryPolicy,
          mutationTriggers: {
            beforeUpdate: [
              createTestMutationTrigger(async () => {
                updateTriggerCalls++;
              }),
            ],
            afterDelete: [
              createTestMutationTrigger(async (_vc, _qc, entity) => {
                deletedBinaryIDs.push(entity.getID());
              }),
            ],
          },
        };
      }
    }
    const binaryConfig: EntityConfiguration<BinaryNodeFields, 'id'> = new EntityConfiguration<
      BinaryNodeFields,
      'id'
    >({
      idField: 'id',
      tableName: 'binary_nodes',
      inboundEdges: [BinaryNodeEntity],
      schema: {
        id: new BufferField({ columnName: 'id', cache: true }),
        parent_id: new BufferField({
          columnName: 'parent_id',
          association: {
            associatedEntityClass: BinaryNodeEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
        peer_id: new BufferField({
          columnName: 'peer_id',
          association: {
            associatedEntityClass: BinaryNodeEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const binaryProvider = createUnitTestEntityCompanionProvider();
    const binaryAdapter = binaryProvider.getCompanionForEntity(BinaryNodeEntity)
      .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<BinaryNodeFields, 'id'>;
    const binaryRows = binaryAdapter.getObjectCollectionForTable('binary_nodes');
    // bufA and bufB both decode to U+FFFD as UTF-8 and mutually reference each other via SET_NULL
    binaryRows.push(
      { id: Buffer.from(bufRoot), parent_id: null, peer_id: null },
      { id: Buffer.from(bufA), parent_id: Buffer.from(bufRoot), peer_id: Buffer.from(bufB) },
      { id: Buffer.from(bufB), parent_id: Buffer.from(bufRoot), peer_id: Buffer.from(bufA) },
    );

    const deleteBinaryAsync = binaryAdapter.deleteAsync.bind(binaryAdapter);
    jest.spyOn(binaryAdapter, 'deleteAsync').mockImplementation(async (qc, idField, id) => {
      await deleteBinaryAsync(qc, idField, id);
      for (const row of binaryRows) {
        if (
          (row['parent_id'] && SingleFieldValueHolder.areValuesEqual(row['parent_id'], id)) ||
          (row['peer_id'] && SingleFieldValueHolder.areValuesEqual(row['peer_id'], id))
        ) {
          throw new Error(`binary_nodes FK violated after deleting ${id.toString('hex')}`);
        }
      }
    });
    const updateBinarySpy = jest.spyOn(binaryAdapter, 'updateAsync');

    const binaryVC = new TestViewerContext(binaryProvider);
    const rootBinary = await BinaryNodeEntity.loader(binaryVC).loadByIDAsync(bufRoot);

    // Denying bufB must not be bypassed by bufA having the same UTF-8 stringification
    await expect(canViewerDeleteAsync(BinaryNodeEntity, rootBinary)).resolves.toBe(false);
    await expect(BinaryNodeEntity.deleter(rootBinary).deleteAsync()).rejects.toThrow(
      EntityNotAuthorizedError,
    );
    expect(binaryRows).toHaveLength(3);
    expect(updateBinarySpy).not.toHaveBeenCalled();

    denyBinaryID = null;
    await expect(canViewerDeleteAsync(BinaryNodeEntity, rootBinary)).resolves.toBe(true);
    await BinaryNodeEntity.deleter(rootBinary).deleteAsync();
    expect(binaryRows).toEqual([]);
    expect(deletedBinaryIDs.map((id) => id.toString('hex')).toSorted()).toEqual(['7f', '80', '81']);
    // Exactly one peer column is cleared to break the mutual SET_NULL cycle without running update triggers
    expect(updateBinarySpy).toHaveBeenCalledTimes(1);
    expect(updateTriggerCalls).toBe(0);
  });

  it('distinguishes sub-second and cross-realm Date IDs during cascade deletion and preflight', async () => {
    interface DateNodeFields {
      id: Date;
      parent_id: Date | null;
    }
    const dateRoot = new Date('2025-01-01T00:00:00.000Z');
    const dateA = new Date('2025-01-01T00:00:00.001Z');
    const dateB = new Date('2025-01-01T00:00:00.002Z');
    let denyDateMs: number | null = dateB.getTime();
    const deletedDateMs: number[] = [];

    class DateDenyRule extends PrivacyPolicyRule<
      DateNodeFields,
      'id',
      TestViewerContext,
      DateNodeEntity
    > {
      async evaluateAsync(
        _vc: TestViewerContext,
        _qc: any,
        _ctx: any,
        entity: DateNodeEntity,
      ): Promise<RuleEvaluationResult> {
        return denyDateMs !== null && Date.prototype.getTime.call(entity.getID()) === denyDateMs
          ? RuleEvaluationResult.DENY
          : RuleEvaluationResult.ALLOW;
      }
    }
    class DatePolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly deleteRules = [new DateDenyRule()];
    }
    class DateNodeEntity extends Entity<DateNodeFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        DateNodeFields,
        'id',
        TestViewerContext,
        DateNodeEntity,
        DatePolicy
      > {
        return {
          entityClass: DateNodeEntity,
          entityConfiguration: dateConfig,
          privacyPolicyClass: DatePolicy,
          mutationTriggers: {
            afterDelete: [
              createTestMutationTrigger(async (_vc, _qc, entity) => {
                deletedDateMs.push(Date.prototype.getTime.call(entity.getID()));
              }),
            ],
          },
        };
      }
    }
    const dateConfig: EntityConfiguration<DateNodeFields, 'id'> = new EntityConfiguration<
      DateNodeFields,
      'id'
    >({
      idField: 'id',
      tableName: 'date_nodes',
      inboundEdges: [DateNodeEntity],
      schema: {
        id: new DateField({ columnName: 'id', cache: true }),
        parent_id: new DateField({
          columnName: 'parent_id',
          association: {
            associatedEntityClass: DateNodeEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const dateProvider = createUnitTestEntityCompanionProvider();
    const dateRows = (
      dateProvider.getCompanionForEntity(DateNodeEntity).tableDataCoordinator
        .databaseAdapter as StubDatabaseAdapter<DateNodeFields, 'id'>
    ).getObjectCollectionForTable('date_nodes');
    dateRows.push(
      { id: new Date(dateRoot), parent_id: null },
      { id: new Date(dateA), parent_id: new Date(dateRoot) },
      { id: new Date(dateB), parent_id: new Date(dateRoot) },
    );
    const dateVC = new TestViewerContext(dateProvider);
    const rootDateEntity = await DateNodeEntity.loader(dateVC).loadByIDAsync(dateRoot);

    await expect(canViewerDeleteAsync(DateNodeEntity, rootDateEntity)).resolves.toBe(false);
    await expect(DateNodeEntity.deleter(rootDateEntity).deleteAsync()).rejects.toThrow(
      EntityNotAuthorizedError,
    );
    expect(dateRows).toHaveLength(3);

    denyDateMs = null;
    await expect(canViewerDeleteAsync(DateNodeEntity, rootDateEntity)).resolves.toBe(true);
    await DateNodeEntity.deleter(rootDateEntity).deleteAsync();
    expect(dateRows).toEqual([]);
    expect(deletedDateMs.toSorted((a, b) => a - b)).toEqual([
      dateRoot.getTime(),
      dateA.getTime(),
      dateB.getTime(),
    ]);

    // Cross-realm Date IDs read via a scalar lookup field deduplicate across reads
    interface CrossRealmDateFields {
      id: Date;
      slug: string;
      parent_slug: string | null;
    }
    let crossRealmAuthCount = 0;
    class CrossRealmDateRule extends PrivacyPolicyRule<
      CrossRealmDateFields,
      'id',
      TestViewerContext,
      CrossRealmDateEntity
    > {
      async evaluateAsync(): Promise<RuleEvaluationResult> {
        if (++crossRealmAuthCount > 1) {
          throw new Error('duplicate delete authorization for cross-realm Date ID');
        }
        return RuleEvaluationResult.ALLOW;
      }
    }
    class CrossRealmDatePolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly deleteRules = [new CrossRealmDateRule()];
    }
    class CrossRealmDateEntity extends Entity<CrossRealmDateFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        CrossRealmDateFields,
        'id',
        TestViewerContext,
        CrossRealmDateEntity,
        CrossRealmDatePolicy
      > {
        return {
          entityClass: CrossRealmDateEntity,
          entityConfiguration: crossRealmDateConfig,
          privacyPolicyClass: CrossRealmDatePolicy,
        };
      }
    }
    const crossRealmDateConfig: EntityConfiguration<CrossRealmDateFields, 'id'> =
      new EntityConfiguration<CrossRealmDateFields, 'id'>({
        idField: 'id',
        tableName: 'cross_realm_date_nodes',
        inboundEdges: [CrossRealmDateEntity],
        schema: {
          id: new DateField({ columnName: 'id', cache: false }),
          slug: new StringField({ columnName: 'slug', cache: true }),
          parent_slug: new StringField({
            columnName: 'parent_slug',
            association: {
              associatedEntityClass: CrossRealmDateEntity,
              associatedEntityLookupByField: 'slug',
              edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
              edgeDeletionAuthorizationInferenceBehavior:
                EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL,
            },
          }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
    const crossRealmProvider = createUnitTestEntityCompanionProvider();
    const crossRealmAdapter = crossRealmProvider.getCompanionForEntity(CrossRealmDateEntity)
      .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<CrossRealmDateFields, 'id'>;
    crossRealmAdapter
      .getObjectCollectionForTable('cross_realm_date_nodes')
      .push({ id: new Date(dateA), slug: 'self', parent_slug: 'self' });
    const origCrossRealmFetch =
      crossRealmAdapter['fetchManyWhereInternalAsync'].bind(crossRealmAdapter);
    jest
      .spyOn(crossRealmAdapter as any, 'fetchManyWhereInternalAsync')
      .mockImplementation(async (...args: any[]) => {
        const fetched = await (origCrossRealmFetch as (...a: any[]) => Promise<any[]>)(...args);
        return fetched.map((row) => ({
          ...row,
          id: vm.runInNewContext(`new Date(${Date.prototype.getTime.call(row.id)})`),
        }));
      });
    const crossRealmVC = new TestViewerContext(crossRealmProvider);
    const selfCrossRealm = await CrossRealmDateEntity.loader(crossRealmVC).loadByFieldEqualingAsync(
      'slug',
      'self',
    );
    await expect(canViewerDeleteAsync(CrossRealmDateEntity, selfCrossRealm!)).resolves.toBe(true);
    expect(crossRealmAuthCount).toBe(1);
  });

  it('terminates self-referencing cycles and visits distinct rows when a JSONObjectField ID returns fresh objects per read', async () => {
    interface JSONNodeFields {
      id: { n: number };
      slug: string;
      parent_slug: string | null;
    }
    const authCountsByN = new Map<number, number>();
    const afterDeleteByN: number[] = [];

    class BoundedJSONDeleteRule extends PrivacyPolicyRule<
      JSONNodeFields,
      'id',
      TestViewerContext,
      JSONNodeEntity
    > {
      async evaluateAsync(
        _vc: TestViewerContext,
        _qc: any,
        _ctx: any,
        entity: JSONNodeEntity,
      ): Promise<RuleEvaluationResult> {
        const n = entity.getID().n;
        const count = (authCountsByN.get(n) ?? 0) + 1;
        authCountsByN.set(n, count);
        if (count > 1) {
          throw new Error(`duplicate delete authorization for JSON ID { n: ${n} }`);
        }
        return RuleEvaluationResult.ALLOW;
      }
    }
    class JSONPolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly deleteRules = [new BoundedJSONDeleteRule()];
    }
    class JSONNodeEntity extends Entity<JSONNodeFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        JSONNodeFields,
        'id',
        TestViewerContext,
        JSONNodeEntity,
        JSONPolicy
      > {
        return {
          entityClass: JSONNodeEntity,
          entityConfiguration: jsonConfig,
          privacyPolicyClass: JSONPolicy,
          mutationTriggers: {
            afterDelete: [
              createTestMutationTrigger(async (_vc, _qc, entity) => {
                afterDeleteByN.push((entity.getID() as { n: number }).n);
              }),
            ],
          },
        };
      }
    }
    const jsonConfig: EntityConfiguration<JSONNodeFields, 'id'> = new EntityConfiguration<
      JSONNodeFields,
      'id'
    >({
      idField: 'id',
      tableName: 'json_nodes',
      inboundEdges: [JSONNodeEntity],
      schema: {
        id: new JSONObjectField({ columnName: 'id', cache: false }),
        slug: new StringField({ columnName: 'slug', cache: true }),
        parent_slug: new StringField({
          columnName: 'parent_slug',
          association: {
            associatedEntityClass: JSONNodeEntity,
            associatedEntityLookupByField: 'slug',
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
            edgeDeletionAuthorizationInferenceBehavior:
              EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const jsonProvider = createUnitTestEntityCompanionProvider();
    const jsonAdapter = jsonProvider.getCompanionForEntity(JSONNodeEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<JSONNodeFields, 'id'>;
    const jsonRows = jsonAdapter.getObjectCollectionForTable('json_nodes');
    // Row 1 self-references via parent_slug = 'a'; row 2 is a distinct JSON ID referencing 'a'
    jsonRows.push(
      { id: { n: 1 }, slug: 'a', parent_slug: 'a' },
      { id: { n: 2 }, slug: 'b', parent_slug: 'a' },
    );

    // Clone the JSON ID on every database read to match drivers that parse jsonb anew per query
    const origFetchMany = jsonAdapter['fetchManyWhereInternalAsync'].bind(jsonAdapter);
    jest
      .spyOn(jsonAdapter as any, 'fetchManyWhereInternalAsync')
      .mockImplementation(async (...args: any[]) => {
        const fetched = await (origFetchMany as (...a: any[]) => Promise<any[]>)(...args);
        return fetched.map((row) => ({ ...row, id: { ...row.id } }));
      });
    jest.spyOn(jsonAdapter, 'deleteAsync').mockImplementation(async (_qc, _idField, id) => {
      const idx = jsonRows.findIndex((row) => (row['id'] as { n: number }).n === id.n);
      if (idx >= 0) {
        jsonRows.splice(idx, 1);
      }
    });

    const jsonVC = new TestViewerContext(jsonProvider);
    const rootJSON = await JSONNodeEntity.loader(jsonVC).loadByFieldEqualingAsync('slug', 'a');

    // Preflight with ONE_IMPLIES_ALL fetches row 1 fresh every time and must terminate after 1 visit
    authCountsByN.clear();
    await expect(canViewerDeleteAsync(JSONNodeEntity, rootJSON!)).resolves.toBe(true);
    expect(authCountsByN.get(1)).toBe(1);

    // Cascade delete must authorize and execute row 1 once AND also delete distinct row 2
    authCountsByN.clear();
    await JSONNodeEntity.deleter(rootJSON!).deleteAsync();
    expect(jsonRows).toEqual([]);
    expect(authCountsByN.get(1)).toBe(1);
    expect(authCountsByN.get(2)).toBe(1);
    expect(afterDeleteByN.toSorted((a, b) => a - b)).toEqual([1, 2]);
  });

  it('ignores entity toString() overrides during cascade deletion and preflight', async () => {
    interface CustomToStringFields {
      id: string;
      parent_id: string | null;
    }
    let denyCustomID: string | null = 'child-b';
    class CustomToStringDenyRule extends PrivacyPolicyRule<
      CustomToStringFields,
      'id',
      TestViewerContext,
      CustomToStringEntity
    > {
      async evaluateAsync(
        _vc: TestViewerContext,
        _qc: any,
        _ctx: any,
        entity: CustomToStringEntity,
      ): Promise<RuleEvaluationResult> {
        return entity.getID() === denyCustomID
          ? RuleEvaluationResult.DENY
          : RuleEvaluationResult.ALLOW;
      }
    }
    class CustomToStringPolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly deleteRules = [new CustomToStringDenyRule()];
    }
    class CustomToStringEntity extends Entity<CustomToStringFields, 'id', TestViewerContext> {
      override toString(): string {
        return 'same-string';
      }

      static defineCompanionDefinition(): EntityCompanionDefinition<
        CustomToStringFields,
        'id',
        TestViewerContext,
        CustomToStringEntity,
        CustomToStringPolicy
      > {
        return {
          entityClass: CustomToStringEntity,
          entityConfiguration: customToStringConfig,
          privacyPolicyClass: CustomToStringPolicy,
        };
      }
    }
    const customToStringConfig: EntityConfiguration<CustomToStringFields, 'id'> =
      createTestEntityConfiguration<CustomToStringFields>(
        'custom_to_string_nodes',
        {
          parent_id: createTestEdgeField(
            'parent_id',
            CustomToStringEntity,
            EntityEdgeDeletionBehavior.CASCADE_DELETE,
          ),
        },
        [CustomToStringEntity],
      );

    const customProvider = createUnitTestEntityCompanionProvider();
    const customRows = (
      customProvider.getCompanionForEntity(CustomToStringEntity).tableDataCoordinator
        .databaseAdapter as StubDatabaseAdapter<CustomToStringFields, 'id'>
    ).getObjectCollectionForTable('custom_to_string_nodes');
    customRows.push(
      { id: 'root', parent_id: null },
      { id: 'child-a', parent_id: 'root' },
      { id: 'child-b', parent_id: 'root' },
    );
    const customVC = new TestViewerContext(customProvider);
    const rootCustom = await CustomToStringEntity.loader(customVC).loadByIDAsync('root');

    await expect(canViewerDeleteAsync(CustomToStringEntity, rootCustom)).resolves.toBe(false);
    await expect(CustomToStringEntity.deleter(rootCustom).deleteAsync()).rejects.toThrow(
      EntityNotAuthorizedError,
    );
    denyCustomID = null;
    await expect(canViewerDeleteAsync(CustomToStringEntity, rootCustom)).resolves.toBe(true);
    await CustomToStringEntity.deleter(rootCustom).deleteAsync();
    expect(customRows).toEqual([]);
  });

  it('distinguishes distinct entity classes sharing constructor.name and ID during cascade deletion and preflight', async () => {
    interface SameNameParentFields {
      id: string;
    }
    interface SameNameChildFields {
      id: string;
      parent_id: string | null;
    }
    let denySameNameChild = true;
    class SameNameChildDenyRule extends PrivacyPolicyRule<
      SameNameChildFields,
      'id',
      TestViewerContext,
      any
    > {
      async evaluateAsync(): Promise<RuleEvaluationResult> {
        return denySameNameChild ? RuleEvaluationResult.DENY : RuleEvaluationResult.ALLOW;
      }
    }
    class SameNameChildPolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly deleteRules = [new SameNameChildDenyRule()];
    }
    const SameNameParent = defineTestEntityClass<SameNameParentFields>(
      'SameNameEntity',
      () => sameNameParentConfig,
    );
    const SameNameChild = defineTestEntityClass<SameNameChildFields>(
      'SameNameEntity',
      () => sameNameChildConfig,
      { privacyPolicyClass: SameNameChildPolicy },
    );
    const sameNameParentConfig: EntityConfiguration<SameNameParentFields, 'id'> =
      createTestEntityConfiguration<SameNameParentFields>('same_name_parents', {}, [SameNameChild]);
    const sameNameChildConfig: EntityConfiguration<SameNameChildFields, 'id'> =
      createTestEntityConfiguration<SameNameChildFields>('same_name_children', {
        parent_id: createTestEdgeField(
          'parent_id',
          SameNameParent,
          EntityEdgeDeletionBehavior.CASCADE_DELETE,
        ),
      });

    const sameNameProvider = createUnitTestEntityCompanionProvider();
    const sameNameVC = new TestViewerContext(sameNameProvider);
    const parentRow = await SameNameParent.creator(sameNameVC).setField('id', '1').createAsync();
    const childRow = await SameNameChild.creator(sameNameVC)
      .setField('id', '1')
      .setField('parent_id', '1')
      .createAsync();
    expect(parentRow.getUniqueIdentifier()).toBe(childRow.getUniqueIdentifier());

    await expect(canViewerDeleteAsync(SameNameParent, parentRow)).resolves.toBe(false);
    await expect(SameNameParent.deleter(parentRow).deleteAsync()).rejects.toThrow(
      EntityNotAuthorizedError,
    );
    denySameNameChild = false;
    await expect(canViewerDeleteAsync(SameNameParent, parentRow)).resolves.toBe(true);
    await SameNameParent.deleter(parentRow).deleteAsync();
    await expect(SameNameParent.loader(sameNameVC).loadByIDNullableAsync('1')).resolves.toBeNull();
    await expect(SameNameChild.loader(sameNameVC).loadByIDNullableAsync('1')).resolves.toBeNull();
  });

  it('rejects unsupported custom object IDs (lossy toJSON or fresh opaque wrappers) before traversal or writes', async () => {
    class RedactedCustomID {
      constructor(public readonly key: string) {}
      toString(): string {
        return this.key;
      }
      toPostgres(): string {
        return this.key;
      }
      toJSON(): string {
        return 'redacted';
      }
    }
    class OpaqueCustomID {
      constructor(public readonly key: string) {}
      toString(): string {
        return this.key;
      }
      toPostgres(): string {
        return this.key;
      }
    }
    class CustomWrapperIDField<
      T,
      TRequireExplicitCache extends boolean,
    > extends EntityFieldDefinition<T, TRequireExplicitCache> {
      protected validateInputValueInternal(value: T): boolean {
        return typeof value === 'object' && value !== null;
      }
    }

    // 1. Lossy toJSON() wrapper on children (both sibling orders) must throw before any writes
    interface ParentFields {
      id: string;
    }
    interface RedactedChildFields {
      id: RedactedCustomID;
      parent_id: string | null;
    }
    class DenyKeyBRule extends PrivacyPolicyRule<
      RedactedChildFields,
      'id',
      TestViewerContext,
      RedactedChildEntity
    > {
      async evaluateAsync(
        _vc: TestViewerContext,
        _qc: any,
        _ctx: any,
        entity: RedactedChildEntity,
      ): Promise<RuleEvaluationResult> {
        return entity.getID().key === 'b' ? RuleEvaluationResult.DENY : RuleEvaluationResult.ALLOW;
      }
    }
    class RedactedChildPolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly deleteRules = [new DenyKeyBRule()];
    }
    const CustomParent = defineTestEntityClass<ParentFields>(
      'CustomIDParentEntity',
      () => customParentConfig,
    );
    class RedactedChildEntity extends Entity<RedactedChildFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        RedactedChildFields,
        'id',
        TestViewerContext,
        RedactedChildEntity,
        RedactedChildPolicy
      > {
        return {
          entityClass: RedactedChildEntity,
          entityConfiguration: redactedChildConfig,
          privacyPolicyClass: RedactedChildPolicy,
        };
      }
    }
    const customParentConfig: EntityConfiguration<ParentFields, 'id'> =
      createTestEntityConfiguration<ParentFields>('custom_id_parents', {}, [RedactedChildEntity]);
    const redactedChildConfig: EntityConfiguration<RedactedChildFields, 'id'> =
      new EntityConfiguration<RedactedChildFields, 'id'>({
        idField: 'id',
        tableName: 'redacted_custom_children',
        schema: {
          id: new CustomWrapperIDField<RedactedCustomID, true>({ columnName: 'id', cache: false }),
          parent_id: new StringField({
            columnName: 'parent_id',
            association: {
              associatedEntityClass: CustomParent,
              edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
              edgeDeletionAuthorizationInferenceBehavior:
                EntityEdgeDeletionAuthorizationInferenceBehavior.NONE,
            },
          }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

    const makeNonEnumerableCustomID = (key: string): RedactedCustomID =>
      Object.defineProperties(
        {},
        {
          key: { value: key },
          toString: { value: () => key },
          toPostgres: { value: () => key },
          toJSON: { value: () => 'redacted' },
        },
      ) as RedactedCustomID;

    for (const [makeChildID, expectedType] of [
      [(key: string) => new RedactedCustomID(key), 'RedactedCustomID'],
      [makeNonEnumerableCustomID, 'Object'],
    ] as const) {
      for (const childKeys of [
        ['a', 'b'],
        ['b', 'a'],
      ] as const) {
        const provider = createUnitTestEntityCompanionProvider();
        const parentAdapter = provider.getCompanionForEntity(CustomParent).tableDataCoordinator
          .databaseAdapter as StubDatabaseAdapter<ParentFields, 'id'>;
        const parentDeleteSpy = jest.spyOn(parentAdapter, 'deleteAsync');
        const childRows = (
          provider.getCompanionForEntity(RedactedChildEntity).tableDataCoordinator
            .databaseAdapter as StubDatabaseAdapter<RedactedChildFields, 'id'>
        ).getObjectCollectionForTable('redacted_custom_children');

        const vc = new TestViewerContext(provider);
        const parent = await CustomParent.creator(vc).setField('id', 'p1').createAsync();
        for (const key of childKeys) {
          childRows.push({ id: makeChildID(key), parent_id: 'p1' });
        }

        await expect(canViewerDeleteAsync(CustomParent, parent)).rejects.toThrow(
          `Unsupported entity ID value of type ${expectedType} during cascade deletion`,
        );
        await expect(CustomParent.deleter(parent).deleteAsync()).rejects.toThrow(
          `Unsupported entity ID value of type ${expectedType} during cascade deletion`,
        );
        expect(parentDeleteSpy).not.toHaveBeenCalled();
      }
    }

    // 2. Fresh opaque wrapper without toJSON() on a self-referencing ONE_IMPLIES_ALL cycle
    // must fail immediately instead of looping infinitely
    interface OpaqueNodeFields {
      id: OpaqueCustomID;
      slug: string;
      parent_slug: string | null;
    }
    let opaqueAuthCalls = 0;
    class BoundedOpaqueRule extends PrivacyPolicyRule<
      OpaqueNodeFields,
      'id',
      TestViewerContext,
      OpaqueNodeEntity
    > {
      async evaluateAsync(): Promise<RuleEvaluationResult> {
        opaqueAuthCalls++;
        throw new Error('unexpected delete authorization for opaque wrapper ID');
      }
    }
    class OpaqueNodePolicy extends AllowAllTestPrivacyPolicy {
      protected override readonly deleteRules = [new BoundedOpaqueRule()];
    }
    class OpaqueNodeEntity extends Entity<OpaqueNodeFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        OpaqueNodeFields,
        'id',
        TestViewerContext,
        OpaqueNodeEntity,
        OpaqueNodePolicy
      > {
        return {
          entityClass: OpaqueNodeEntity,
          entityConfiguration: opaqueNodeConfig,
          privacyPolicyClass: OpaqueNodePolicy,
        };
      }
    }
    const opaqueNodeConfig: EntityConfiguration<OpaqueNodeFields, 'id'> = new EntityConfiguration<
      OpaqueNodeFields,
      'id'
    >({
      idField: 'id',
      tableName: 'opaque_custom_nodes',
      inboundEdges: [OpaqueNodeEntity],
      schema: {
        id: new CustomWrapperIDField<OpaqueCustomID, true>({ columnName: 'id', cache: false }),
        slug: new StringField({ columnName: 'slug', cache: true }),
        parent_slug: new StringField({
          columnName: 'parent_slug',
          association: {
            associatedEntityClass: OpaqueNodeEntity,
            associatedEntityLookupByField: 'slug',
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
            edgeDeletionAuthorizationInferenceBehavior:
              EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const opaqueProvider = createUnitTestEntityCompanionProvider();
    const opaqueAdapter = opaqueProvider.getCompanionForEntity(OpaqueNodeEntity)
      .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<OpaqueNodeFields, 'id'>;
    opaqueAdapter
      .getObjectCollectionForTable('opaque_custom_nodes')
      .push({ id: new OpaqueCustomID('a'), slug: 'a', parent_slug: 'a' });
    const origOpaqueFetch = opaqueAdapter['fetchManyWhereInternalAsync'].bind(opaqueAdapter);
    jest
      .spyOn(opaqueAdapter as any, 'fetchManyWhereInternalAsync')
      .mockImplementation(async (...args: any[]) => {
        const fetched = await (origOpaqueFetch as (...a: any[]) => Promise<any[]>)(...args);
        return fetched.map((row) => ({ ...row, id: new OpaqueCustomID(row.id.key) }));
      });
    const opaqueDeleteSpy = jest.spyOn(opaqueAdapter, 'deleteAsync');

    const opaqueVC = new TestViewerContext(opaqueProvider);
    const opaqueNode = await OpaqueNodeEntity.loader(opaqueVC).loadByFieldEqualingAsync(
      'slug',
      'a',
    );
    await expect(canViewerDeleteAsync(OpaqueNodeEntity, opaqueNode!)).rejects.toThrow(
      'Unsupported entity ID value of type OpaqueCustomID during cascade deletion',
    );
    await expect(OpaqueNodeEntity.deleter(opaqueNode!).deleteAsync()).rejects.toThrow(
      'Unsupported entity ID value of type OpaqueCustomID during cascade deletion',
    );
    expect(opaqueAuthCalls).toBe(0);
    expect(opaqueDeleteSpy).not.toHaveBeenCalled();
  });
});
