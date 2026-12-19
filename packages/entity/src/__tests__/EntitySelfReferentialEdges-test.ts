import { describe, expect, it, jest } from '@jest/globals';

import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import type { EntityAssociationDefinition } from '../EntityFieldDefinition.ts';
import {
  EntityEdgeDeletionAuthorizationInferenceBehavior,
  EntityEdgeDeletionBehavior,
} from '../EntityFieldDefinition.ts';
import { StringField, UUIDField } from '../EntityFields.ts';
import { EntityMutationTrigger } from '../EntityMutationTriggerConfiguration.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityQueryContext, EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import { EntityNotAuthorizedError } from '../errors/EntityNotAuthorizedError.ts';
import { CacheStatus } from '../internal/ReadThroughEntityCache.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from '../internal/SingleFieldHolder.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { PrivacyPolicyRule, RuleEvaluationResult } from '../rules/PrivacyPolicyRule.ts';
import { canViewerDeleteAsync } from '../utils/EntityPrivacyUtils.ts';
import type { InMemoryFullCacheStubCacheAdapter } from '../utils/__testfixtures__/StubCacheAdapter.ts';
import type { StubDatabaseAdapter } from '../utils/__testfixtures__/StubDatabaseAdapter.ts';
import { TestViewerContext } from '../utils/__testfixtures__/TestViewerContext.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';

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
    slug: string | null;
    cascade_id: string | null;
    other_cascade_id: string | null;
    cascade_slug: string | null;
    cache_only_cascade_id: string | null;
    set_null_id: string | null;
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
  }

  /**
   * Create an entity class whose table holds the specified rows, enforces foreign keys, and deletes
   * rows that reference a deleted row through cache_only_cascade_id.
   */
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  const makeNodes = async (initialRows: readonly NodeRow[], options: NodeOptions = {}) => {
    const { slowID, undeletableIDs = [], nonUpdatableIDs = [] } = options;
    const triggeredIDs: string[] = [];

    const waitIfSlowAsync = async (id: string): Promise<void> => {
      if (id === slowID) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    class DenyIDsRule extends PrivacyPolicyRule<NodeFields, 'id', TestViewerContext, NodeEntity> {
      constructor(private readonly deniedIDs: readonly string[]) {
        super();
      }

      async evaluateAsync(
        _viewerContext: TestViewerContext,
        _queryContext: EntityQueryContext,
        _evaluationContext: unknown,
        entity: NodeEntity,
      ): Promise<RuleEvaluationResult> {
        await waitIfSlowAsync(entity.getID());
        return this.deniedIDs.includes(entity.getID())
          ? RuleEvaluationResult.DENY
          : RuleEvaluationResult.ALLOW;
      }
    }

    class NodePrivacyPolicy extends EntityPrivacyPolicy<
      NodeFields,
      'id',
      TestViewerContext,
      NodeEntity
    > {
      protected override readonly readRules = [
        new AlwaysAllowPrivacyPolicyRule<NodeFields, 'id', TestViewerContext, NodeEntity>(),
      ];
      protected override readonly updateRules = [new DenyIDsRule(nonUpdatableIDs)];
      protected override readonly deleteRules = [new DenyIDsRule(undeletableIDs)];
    }

    class BeforeDeleteTrigger extends EntityMutationTrigger<
      NodeFields,
      'id',
      TestViewerContext,
      NodeEntity
    > {
      async executeAsync(
        viewerContext: TestViewerContext,
        queryContext: EntityTransactionalQueryContext,
        entity: NodeEntity,
      ): Promise<void> {
        triggeredIDs.push(entity.getID());
        const referencingNodes = await NodeEntity.loader(
          viewerContext,
          queryContext,
        ).loadManyByFieldEqualingAsync('set_null_id', entity.getID());
        const referencingIDs = referencingNodes.map((node) => node.getID());
        expect(referencingIDs.filter((id) => id !== entity.getID())).toEqual([]);
        await waitIfSlowAsync(entity.getID());
      }
    }

    class NodeEntity extends Entity<NodeFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        NodeFields,
        'id',
        TestViewerContext,
        NodeEntity,
        NodePrivacyPolicy
      > {
        return {
          entityClass: NodeEntity,
          entityConfiguration: nodeEntityConfiguration,
          privacyPolicyClass: NodePrivacyPolicy,
          mutationTriggers: { beforeDelete: [new BeforeDeleteTrigger()] },
        };
      }
    }

    const makeEdgeField = (
      columnName: string,
      edgeDeletionBehavior: EntityEdgeDeletionBehavior,
      association: Partial<EntityAssociationDefinition<any, any, any, any, any, any>> = {},
    ): StringField<false> =>
      new StringField({
        columnName,
        association: { associatedEntityClass: NodeEntity, edgeDeletionBehavior, ...association },
      });

    const nodeEntityConfiguration = new EntityConfiguration<NodeFields, 'id'>({
      idField: 'id',
      tableName: 'nodes',
      inboundEdges: [NodeEntity],
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        slug: new StringField({ columnName: 'slug' }),
        cascade_id: makeEdgeField('cascade_id', EntityEdgeDeletionBehavior.CASCADE_DELETE),
        other_cascade_id: makeEdgeField(
          'other_cascade_id',
          EntityEdgeDeletionBehavior.CASCADE_DELETE,
        ),
        cascade_slug: makeEdgeField('cascade_slug', EntityEdgeDeletionBehavior.CASCADE_DELETE, {
          associatedEntityLookupByField: 'slug',
        }),
        cache_only_cascade_id: makeEdgeField(
          'cache_only_cascade_id',
          EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
        ),
        set_null_id: makeEdgeField('set_null_id', EntityEdgeDeletionBehavior.SET_NULL),
        sampled_set_null_id: makeEdgeField(
          'sampled_set_null_id',
          EntityEdgeDeletionBehavior.SET_NULL,
          {
            edgeDeletionAuthorizationInferenceBehavior:
              EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL,
          },
        ),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const companionProvider = createUnitTestEntityCompanionProvider();
    const databaseAdapter = companionProvider.getCompanionForEntity(NodeEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<NodeFields, 'id'>;
    const rows = databaseAdapter.getObjectCollectionForTable('nodes');
    rows.push(...initialRows.map((row) => ({ slug: `${row.id}-slug`, ...row })));

    const deleteRowAsync = databaseAdapter.deleteAsync.bind(databaseAdapter);
    jest
      .spyOn(databaseAdapter, 'deleteAsync')
      .mockImplementation(async (queryContext, idField, id) => {
        await deleteRowAsync(queryContext, idField, id);
        for (const row of rows.filter((row) => row['cache_only_cascade_id'] === id)) {
          await deleteRowAsync(queryContext, idField, row['id']);
        }
        for (const row of rows) {
          const violatedField = foreignKeyFields.find((field) => row[field] === id);
          if (violatedField) {
            throw new Error(`${row['id']}.${violatedField} references deleted row ${id}`);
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
      updateSpy,
    };
  };

  it.each<{ description: string; rows: readonly NodeRow[] }>([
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
    },
    {
      description: 'entities in a cycle that one edge leaves to the database to delete',
      rows: [
        { id: 'org' },
        { id: 'project', cascade_id: 'org', other_cascade_id: 'build' },
        { id: 'build', cascade_id: 'org', cache_only_cascade_id: 'project' },
      ],
    },
    {
      description: 'an entity whose associatedEntityLookupByField value is null',
      rows: [{ id: 'org', slug: null }],
    },
  ])('deletes $description', async ({ rows: orderedRows }) => {
    const ids = orderedRows.map((row) => row.id);
    for (const initialRows of [orderedRows, orderedRows.toReversed()]) {
      for (const slowID of ids) {
        const { NodeEntity, org, rows, triggeredIDs } = await makeNodes(initialRows, {
          slowID,
          nonUpdatableIDs: ids,
        });

        await expect(canViewerDeleteAsync(NodeEntity, org)).resolves.toBe(true);
        await NodeEntity.deleter(org).deleteAsync();

        expect(rows).toEqual([]);
        expect(triggeredIDs.toSorted()).toEqual(ids.toSorted());
      }
    }
  });

  it.each(['set_null_id', 'sampled_set_null_id'] as const)(
    'requires permission to update entities that it does not delete through %s',
    async (fieldName) => {
      const { NodeEntity, org } = await makeNodes(
        [
          { id: 'org' },
          { id: 'deleted', cascade_id: 'org', [fieldName]: 'org' },
          { id: 'updated', [fieldName]: 'org' },
        ],
        { nonUpdatableIDs: ['deleted', 'updated'] },
      );

      await expect(canViewerDeleteAsync(NodeEntity, org)).resolves.toBe(false);
      await expect(NodeEntity.deleter(org).deleteAsync()).rejects.toThrow(EntityNotAuthorizedError);
    },
  );

  it('does not update entities that it can delete before the entities that they reference', async () => {
    const orderedRows = [
      { id: 'org' },
      { id: 'user', cascade_id: 'org' },
      { id: 'project', cascade_id: 'org' },
      { id: 'build', cascade_id: 'project', set_null_id: 'user' },
    ];
    for (const initialRows of [orderedRows, orderedRows.toReversed()]) {
      const { NodeEntity, org, updateSpy } = await makeNodes(initialRows);
      await NodeEntity.deleter(org).deleteAsync();
      expect(updateSpy).not.toHaveBeenCalled();
    }
  });

  it('runs triggers for entities before the entities that they cascade from', async () => {
    const orderedRows = [
      { id: 'org' },
      { id: 'user', cascade_id: 'org' },
      { id: 'project', cascade_id: 'org', set_null_id: 'build' },
      { id: 'build', cache_only_cascade_id: 'project', set_null_id: 'user' },
    ];
    for (const initialRows of [orderedRows, orderedRows.toReversed()]) {
      const { NodeEntity, org, triggeredIDs } = await makeNodes(initialRows, { slowID: 'build' });
      await NodeEntity.deleter(org).deleteAsync();
      expect(triggeredIDs.filter((id) => id !== 'user')).toEqual(['build', 'project', 'org']);
    }
  });

  it('authorizes every deletion before it writes anything', async () => {
    const { NodeEntity, org, rows, triggeredIDs } = await makeNodes(
      [
        { id: 'org' },
        { id: 'deletable', cascade_id: 'org' },
        { id: 'undeletable', cascade_id: 'org' },
      ],
      { slowID: 'undeletable', undeletableIDs: ['undeletable'] },
    );

    await expect(NodeEntity.deleter(org).deleteAsync()).rejects.toThrow(EntityNotAuthorizedError);
    expect(rows).toHaveLength(3);
    expect(triggeredIDs).toEqual([]);
  });

  it('cascades through an associatedEntityLookupByField that the deleting class does not select', async () => {
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
    const setupSlimDelete = async (options?: NodeOptions) => {
      const { nodeEntityConfiguration, viewerContext, rows } = await makeNodes(
        [
          { id: 'org', slug: 'org-slug' },
          { id: 'child', cascade_slug: 'org-slug' },
        ],
        options,
      );

      class SlimNodePrivacyPolicy extends EntityPrivacyPolicy<
        NodeFields,
        'id',
        TestViewerContext,
        SlimNodeEntity,
        'id'
      > {
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<
            NodeFields,
            'id',
            TestViewerContext,
            SlimNodeEntity,
            'id'
          >(),
        ];
        protected override readonly deleteRules = [
          new AlwaysAllowPrivacyPolicyRule<
            NodeFields,
            'id',
            TestViewerContext,
            SlimNodeEntity,
            'id'
          >(),
        ];
      }

      class SlimNodeEntity extends Entity<NodeFields, 'id', TestViewerContext, 'id'> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          NodeFields,
          'id',
          TestViewerContext,
          SlimNodeEntity,
          SlimNodePrivacyPolicy,
          'id'
        > {
          return {
            entityClass: SlimNodeEntity,
            entityConfiguration: nodeEntityConfiguration,
            privacyPolicyClass: SlimNodePrivacyPolicy,
            entitySelectedFields: ['id'],
          };
        }
      }

      const slimOrg = await SlimNodeEntity.loader(viewerContext).loadByIDAsync('org');
      return { SlimNodeEntity, slimOrg, rows };
    };

    const allowed = await setupSlimDelete();
    await expect(canViewerDeleteAsync(allowed.SlimNodeEntity, allowed.slimOrg)).resolves.toBe(true);
    await allowed.SlimNodeEntity.deleter(allowed.slimOrg).deleteAsync();
    expect(allowed.rows).toEqual([]);

    const denied = await setupSlimDelete({ undeletableIDs: ['child'] });
    await expect(canViewerDeleteAsync(denied.SlimNodeEntity, denied.slimOrg)).resolves.toBe(false);
    await expect(denied.SlimNodeEntity.deleter(denied.slimOrg).deleteAsync()).rejects.toThrow(
      EntityNotAuthorizedError,
    );
    expect(denied.rows).toHaveLength(2);
  });
});
