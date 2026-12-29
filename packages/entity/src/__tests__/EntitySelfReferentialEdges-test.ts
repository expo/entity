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
    cacheSetNullField?: boolean;
  }

  /**
   * Create an entity class whose table holds the specified rows, enforces foreign keys, and deletes
   * rows that reference a deleted row through cache_only_cascade_id.
   */
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  const makeNodes = async (initialRows: readonly NodeRow[], options: NodeOptions = {}) => {
    const {
      slowID,
      undeletableIDs = [],
      nonUpdatableIDs = [],
      cacheSetNullField = false,
    } = options;
    const triggeredIDs: string[] = [];
    const updateTriggeredIDs: string[] = [];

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

    class BeforeUpdateTrigger extends EntityMutationTrigger<
      NodeFields,
      'id',
      TestViewerContext,
      NodeEntity
    > {
      async executeAsync(
        _viewerContext: TestViewerContext,
        _queryContext: EntityTransactionalQueryContext,
        entity: NodeEntity,
      ): Promise<void> {
        updateTriggeredIDs.push(entity.getID());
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
          mutationTriggers: {
            beforeUpdate: [new BeforeUpdateTrigger()],
            beforeDelete: [new BeforeDeleteTrigger()],
          },
        };
      }
    }

    const makeEdgeField = (
      columnName: string,
      edgeDeletionBehavior: EntityEdgeDeletionBehavior,
      association: Partial<EntityAssociationDefinition<any, any, any, any, any, any>> = {},
      cache = false,
    ): StringField<false> =>
      new StringField({
        columnName,
        cache,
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
        set_null_id: makeEdgeField(
          'set_null_id',
          EntityEdgeDeletionBehavior.SET_NULL,
          {},
          cacheSetNullField,
        ),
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
      updateTriggeredIDs,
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

  it('authorizes every SET_NULL update before it runs triggers or writes anything', async () => {
    const { NodeEntity, org, rows, triggeredIDs, updateTriggeredIDs, updateSpy } = await makeNodes(
      [
        { id: 'org' },
        { id: 'updatable', set_null_id: 'org' },
        { id: 'non_updatable', set_null_id: 'org' },
      ],
      { slowID: 'non_updatable', nonUpdatableIDs: ['non_updatable'] },
    );

    await expect(NodeEntity.deleter(org).deleteAsync()).rejects.toThrow(EntityNotAuthorizedError);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(updateTriggeredIDs).toEqual([]);
    expect(triggeredIDs).toEqual([]);
    expect(rows).toHaveLength(3);
  });

  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  const setupSlimDelete = async (options?: NodeOptions & { rows?: readonly NodeRow[] }) => {
    const defaultRows: readonly NodeRow[] = [
      { id: 'org', slug: 'org-slug' },
      { id: 'child', cascade_slug: 'org-slug' },
    ];
    const { nodeEntityConfiguration, viewerContext, rows, updateSpy, updateTriggeredIDs } =
      await makeNodes(options?.rows ?? defaultRows, options);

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
    return { SlimNodeEntity, slimOrg, rows, updateSpy, updateTriggeredIDs };
  };

  it('cascades through an associatedEntityLookupByField that the deleting class does not select', async () => {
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

  it('skips update rules and triggers for rows deleted through another class sharing a configuration', async () => {
    const selfSetNull = await setupSlimDelete({
      rows: [{ id: 'org', set_null_id: 'org' }],
      nonUpdatableIDs: ['org'],
    });
    await expect(
      canViewerDeleteAsync(selfSetNull.SlimNodeEntity, selfSetNull.slimOrg),
    ).resolves.toBe(true);
    await selfSetNull.SlimNodeEntity.deleter(selfSetNull.slimOrg).deleteAsync();
    expect(selfSetNull.rows).toEqual([]);
    expect(selfSetNull.updateSpy).not.toHaveBeenCalled();
    expect(selfSetNull.updateTriggeredIDs).toEqual([]);

    const crossClassSetNull = await setupSlimDelete({
      rows: [
        { id: 'org', set_null_id: 'child' },
        { id: 'child', cascade_id: 'org' },
      ],
      nonUpdatableIDs: ['org'],
    });
    await expect(
      canViewerDeleteAsync(crossClassSetNull.SlimNodeEntity, crossClassSetNull.slimOrg),
    ).resolves.toBe(true);
    await crossClassSetNull.SlimNodeEntity.deleter(crossClassSetNull.slimOrg).deleteAsync();
    expect(crossClassSetNull.rows).toEqual([]);
    expect(crossClassSetNull.updateTriggeredIDs).toEqual([]);
  });

  class AllowAllTestPrivacyPolicy extends EntityPrivacyPolicy<
    any,
    'id',
    TestViewerContext,
    any,
    any
  > {
    protected override readonly readRules = [
      new AlwaysAllowPrivacyPolicyRule<any, 'id', TestViewerContext, any, any>(),
    ];
    protected override readonly deleteRules = [
      new AlwaysAllowPrivacyPolicyRule<any, 'id', TestViewerContext, any, any>(),
    ];
  }

  it('recognizes deleted rows when separate configurations share a table', async () => {
    interface SharedTableFields {
      id: string;
      cascade_id: string | null;
      set_null_id: string | null;
    }

    const updateTriggeredIDs: string[] = [];

    class ParentRowEntity extends Entity<SharedTableFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SharedTableFields,
        'id',
        TestViewerContext,
        ParentRowEntity,
        AllowAllTestPrivacyPolicy
      > {
        return {
          entityClass: ParentRowEntity,
          entityConfiguration: parentConfig,
          privacyPolicyClass: AllowAllTestPrivacyPolicy,
        };
      }
    }

    class UnrelatedSameTableEntity extends Entity<SharedTableFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SharedTableFields,
        'id',
        TestViewerContext,
        UnrelatedSameTableEntity,
        AllowAllTestPrivacyPolicy
      > {
        return {
          entityClass: UnrelatedSameTableEntity,
          entityConfiguration: configA,
          privacyPolicyClass: AllowAllTestPrivacyPolicy,
        };
      }
    }

    class ChildPrivacyPolicy extends EntityPrivacyPolicy<
      SharedTableFields,
      'id',
      TestViewerContext,
      ChildRowEntity
    > {
      protected override readonly readRules = [
        new AlwaysAllowPrivacyPolicyRule<
          SharedTableFields,
          'id',
          TestViewerContext,
          ChildRowEntity
        >(),
      ];
      // Deny updates to prove the cascade recognizes deleted rows under configB
      protected override readonly updateRules = [];
      protected override readonly deleteRules = [
        new AlwaysAllowPrivacyPolicyRule<
          SharedTableFields,
          'id',
          TestViewerContext,
          ChildRowEntity
        >(),
      ];
    }

    class ChildBeforeUpdateTrigger extends EntityMutationTrigger<
      SharedTableFields,
      'id',
      TestViewerContext,
      ChildRowEntity
    > {
      async executeAsync(
        _vc: TestViewerContext,
        _qc: EntityTransactionalQueryContext,
        entity: ChildRowEntity,
      ): Promise<void> {
        updateTriggeredIDs.push(entity.getID());
      }
    }

    class ChildRowEntity extends Entity<SharedTableFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SharedTableFields,
        'id',
        TestViewerContext,
        ChildRowEntity,
        ChildPrivacyPolicy
      > {
        return {
          entityClass: ChildRowEntity,
          entityConfiguration: configB,
          privacyPolicyClass: ChildPrivacyPolicy,
          mutationTriggers: { beforeUpdate: [new ChildBeforeUpdateTrigger()] },
        };
      }
    }

    const parentConfig = new EntityConfiguration<SharedTableFields, 'id'>({
      idField: 'id',
      tableName: 'parents_distinct_cfg',
      inboundEdges: [ChildRowEntity],
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        cascade_id: new StringField({ columnName: 'cascade_id' }),
        set_null_id: new StringField({ columnName: 'set_null_id' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const configA = new EntityConfiguration<SharedTableFields, 'id'>({
      idField: 'id',
      tableName: 'shared_children_table',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        cascade_id: new StringField({ columnName: 'cascade_id' }),
        set_null_id: new StringField({ columnName: 'set_null_id' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const configB = new EntityConfiguration<SharedTableFields, 'id'>({
      idField: 'id',
      tableName: 'shared_children_table',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        cascade_id: new StringField({
          columnName: 'cascade_id',
          association: {
            associatedEntityClass: ParentRowEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
        set_null_id: new StringField({
          columnName: 'set_null_id',
          association: {
            associatedEntityClass: ParentRowEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const companionProvider = createUnitTestEntityCompanionProvider();
    // Prime the table coordinator with configA before ChildRowEntity (configB) uses the table
    companionProvider.getCompanionForEntity(UnrelatedSameTableEntity);
    const parentAdapter = companionProvider.getCompanionForEntity(ParentRowEntity)
      .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<SharedTableFields, 'id'>;
    const childAdapter = companionProvider.getCompanionForEntity(ChildRowEntity)
      .tableDataCoordinator.databaseAdapter as StubDatabaseAdapter<SharedTableFields, 'id'>;
    parentAdapter
      .getObjectCollectionForTable('parents_distinct_cfg')
      .push({ id: 'parent', cascade_id: null, set_null_id: null });
    const childRows = childAdapter.getObjectCollectionForTable('shared_children_table');
    childRows.push({ id: 'child', cascade_id: 'parent', set_null_id: 'parent' });

    const viewerContext = new TestViewerContext(companionProvider);
    const parent = await ParentRowEntity.loader(viewerContext).loadByIDAsync('parent');
    await expect(canViewerDeleteAsync(ParentRowEntity, parent)).resolves.toBe(true);
    await ParentRowEntity.deleter(parent).deleteAsync();
    expect(childRows).toEqual([]);
    expect(updateTriggeredIDs).toEqual([]);
  });

  it('clears a SET_NULL column when the referencing row is deleted through another class without an ordering wait', async () => {
    interface RootFields {
      id: string;
    }
    interface BranchFields {
      id: string;
      root_id: string;
    }
    interface LeafFields {
      id: string;
      y_id: string | null;
      x_id: string | null;
    }

    class RootEntity extends Entity<RootFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        RootFields,
        'id',
        TestViewerContext,
        RootEntity,
        AllowAllTestPrivacyPolicy
      > {
        return {
          entityClass: RootEntity,
          entityConfiguration: rootConfig,
          privacyPolicyClass: AllowAllTestPrivacyPolicy,
        };
      }
    }

    class YEntity extends Entity<BranchFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        BranchFields,
        'id',
        TestViewerContext,
        YEntity,
        AllowAllTestPrivacyPolicy
      > {
        return {
          entityClass: YEntity,
          entityConfiguration: yConfig,
          privacyPolicyClass: AllowAllTestPrivacyPolicy,
        };
      }
    }

    class XEntity extends Entity<BranchFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        BranchFields,
        'id',
        TestViewerContext,
        XEntity,
        AllowAllTestPrivacyPolicy
      > {
        return {
          entityClass: XEntity,
          entityConfiguration: xConfig,
          privacyPolicyClass: AllowAllTestPrivacyPolicy,
        };
      }
    }

    class SlowBeforeDeleteTrigger extends EntityMutationTrigger<
      LeafFields,
      'id',
      TestViewerContext,
      SlimLeafEntity,
      'id'
    > {
      async executeAsync(): Promise<void> {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }

    class SlimLeafEntity extends Entity<LeafFields, 'id', TestViewerContext, 'id'> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        LeafFields,
        'id',
        TestViewerContext,
        SlimLeafEntity,
        AllowAllTestPrivacyPolicy,
        'id'
      > {
        return {
          entityClass: SlimLeafEntity,
          entityConfiguration: leafConfig,
          privacyPolicyClass: AllowAllTestPrivacyPolicy,
          entitySelectedFields: ['id'],
          mutationTriggers: { beforeDelete: [new SlowBeforeDeleteTrigger()] },
        };
      }
    }

    class LeafEntity extends Entity<LeafFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        LeafFields,
        'id',
        TestViewerContext,
        LeafEntity,
        AllowAllTestPrivacyPolicy
      > {
        return {
          entityClass: LeafEntity,
          entityConfiguration: leafConfig,
          privacyPolicyClass: AllowAllTestPrivacyPolicy,
        };
      }
    }

    const rootConfig = new EntityConfiguration<RootFields, 'id'>({
      idField: 'id',
      tableName: 'roots',
      inboundEdges: [YEntity, XEntity],
      schema: { id: new StringField({ columnName: 'id', cache: true }) },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const yConfig = new EntityConfiguration<BranchFields, 'id'>({
      idField: 'id',
      tableName: 'ys',
      inboundEdges: [SlimLeafEntity],
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        root_id: new StringField({
          columnName: 'root_id',
          association: {
            associatedEntityClass: RootEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const xConfig = new EntityConfiguration<BranchFields, 'id'>({
      idField: 'id',
      tableName: 'xs',
      inboundEdges: [LeafEntity],
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        root_id: new StringField({
          columnName: 'root_id',
          association: {
            associatedEntityClass: RootEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const leafConfig = new EntityConfiguration<LeafFields, 'id'>({
      idField: 'id',
      tableName: 'leaves',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        y_id: new StringField({
          columnName: 'y_id',
          association: {
            associatedEntityClass: YEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
        x_id: new StringField({
          columnName: 'x_id',
          association: {
            associatedEntityClass: XEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const companionProvider = createUnitTestEntityCompanionProvider();
    const rootAdapter = companionProvider.getCompanionForEntity(RootEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<RootFields, 'id'>;
    const yAdapter = companionProvider.getCompanionForEntity(YEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<BranchFields, 'id'>;
    const xAdapter = companionProvider.getCompanionForEntity(XEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<BranchFields, 'id'>;
    const leafAdapter = companionProvider.getCompanionForEntity(LeafEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<LeafFields, 'id'>;

    rootAdapter.getObjectCollectionForTable('roots').push({ id: 'root' });
    yAdapter.getObjectCollectionForTable('ys').push({ id: 'y', root_id: 'root' });
    xAdapter.getObjectCollectionForTable('xs').push({ id: 'x', root_id: 'root' });
    const leafRows = leafAdapter.getObjectCollectionForTable('leaves');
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
    const root = await RootEntity.loader(viewerContext).loadByIDAsync('root');
    await RootEntity.deleter(root).deleteAsync();
    expect(leafRows).toEqual([]);
  });

  it('clears transactional DataLoaders for deleted SET_NULL_INVALIDATE_CACHE_ONLY references before afterDelete triggers', async () => {
    interface ItemFields {
      id: string;
      cascade_id: string | null;
      cache_only_set_null_id: string | null;
    }

    const loadedInAfterDelete: string[][] = [];

    class AfterDeleteTrigger extends EntityMutationTrigger<
      ItemFields,
      'id',
      TestViewerContext,
      ItemEntity
    > {
      async executeAsync(
        viewerContext: TestViewerContext,
        queryContext: EntityTransactionalQueryContext,
        deleted: ItemEntity,
      ): Promise<void> {
        if (deleted.getID() === 'project') {
          const referencing = await ItemEntity.loader(
            viewerContext,
            queryContext,
          ).loadManyByFieldEqualingAsync('cache_only_set_null_id', 'project');
          loadedInAfterDelete.push(referencing.map((node) => node.getID()));
        }
      }
    }

    class ItemEntity extends Entity<ItemFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ItemFields,
        'id',
        TestViewerContext,
        ItemEntity,
        AllowAllTestPrivacyPolicy
      > {
        return {
          entityClass: ItemEntity,
          entityConfiguration: itemConfig,
          privacyPolicyClass: AllowAllTestPrivacyPolicy,
          mutationTriggers: { afterDelete: [new AfterDeleteTrigger()] },
        };
      }
    }

    const itemConfig = new EntityConfiguration<ItemFields, 'id'>({
      idField: 'id',
      tableName: 'cache_only_set_null_items',
      inboundEdges: [ItemEntity],
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        cascade_id: new StringField({
          columnName: 'cascade_id',
          association: {
            associatedEntityClass: ItemEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
        cache_only_set_null_id: new StringField({
          columnName: 'cache_only_set_null_id',
          association: {
            associatedEntityClass: ItemEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const companionProvider = createUnitTestEntityCompanionProvider();
    const databaseAdapter = companionProvider.getCompanionForEntity(ItemEntity).tableDataCoordinator
      .databaseAdapter as StubDatabaseAdapter<ItemFields, 'id'>;
    const rows = databaseAdapter.getObjectCollectionForTable('cache_only_set_null_items');
    rows.push(
      { id: 'org', cascade_id: null, cache_only_set_null_id: 'project' },
      { id: 'project', cascade_id: 'org', cache_only_set_null_id: null },
    );

    // Simulate the database nulling cache_only_set_null_id when project is deleted
    const deleteAsync = databaseAdapter.deleteAsync.bind(databaseAdapter);
    jest.spyOn(databaseAdapter, 'deleteAsync').mockImplementation(async (qc, idField, id) => {
      await deleteAsync(qc, idField, id);
      for (const row of rows) {
        if (row['cache_only_set_null_id'] === id) {
          row['cache_only_set_null_id'] = null;
        }
      }
    });

    const viewerContext = new TestViewerContext(companionProvider);
    const org = await ItemEntity.loader(viewerContext).loadByIDAsync('org');
    await ItemEntity.deleter(org).deleteAsync();
    expect(rows).toEqual([]);
    expect(loadedInAfterDelete).toEqual([[]]);
  });

  it('invalidates current SET_NULL cache entries when deleting a stale entity object', async () => {
    // 1. Cross-row stale entity: org.set_null_id is cleared before project is deleted
    const { NodeEntity, org, viewerContext, rows } = await makeNodes(
      [{ id: 'org' }, { id: 'project', cascade_id: 'org' }],
      { cacheSetNullField: true },
    );
    await NodeEntity.updater(org).setField('set_null_id', 'project').updateAsync();
    // Cache the updated set_null_id value in the shared cache
    const cachedByProject = await NodeEntity.loader(viewerContext).loadManyByFieldEqualingAsync(
      'set_null_id',
      'project',
    );
    expect(cachedByProject.map((n) => n.getID())).toEqual(['org']);

    // Delete using the stale `org` loaded when set_null_id was null (BeforeDeleteTrigger on
    // `project` also asserts loadManyByFieldEqualingAsync('set_null_id', 'project') is empty)
    await NodeEntity.deleter(org).deleteAsync();
    expect(rows).toEqual([]);
    const afterDelete = await NodeEntity.loader(viewerContext).loadManyByFieldEqualingAsync(
      'set_null_id',
      'project',
    );
    expect(afterDelete).toEqual([]);

    // 2. Self-referential stale entity (clear is skipped, but fresh planning copy still invalidates)
    const selfCase = await makeNodes([{ id: 'org' }], { cacheSetNullField: true });
    await selfCase.NodeEntity.updater(selfCase.org).setField('set_null_id', 'org').updateAsync();
    const cachedSelf = await selfCase.NodeEntity.loader(
      selfCase.viewerContext,
    ).loadManyByFieldEqualingAsync('set_null_id', 'org');
    expect(cachedSelf.map((n) => n.getID())).toEqual(['org']);

    await selfCase.NodeEntity.deleter(selfCase.org).deleteAsync();
    expect(selfCase.rows).toEqual([]);
    const afterSelfDelete = await selfCase.NodeEntity.loader(
      selfCase.viewerContext,
    ).loadManyByFieldEqualingAsync('set_null_id', 'org');
    expect(afterSelfDelete).toEqual([]);
  });
});
