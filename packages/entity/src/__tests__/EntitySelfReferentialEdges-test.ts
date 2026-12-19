import { describe, expect, it } from '@jest/globals';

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
import { CacheStatus } from '../internal/ReadThroughEntityCache.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from '../internal/SingleFieldHolder.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { AlwaysDenyPrivacyPolicyRule } from '../rules/AlwaysDenyPrivacyPolicyRule.ts';
import { canViewerDeleteAsync } from '../utils/EntityPrivacyUtils.ts';
import type { InMemoryFullCacheStubCacheAdapter } from '../utils/__testfixtures__/StubCacheAdapter.ts';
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

describe('cascade deletion edge cases', () => {
  class AllowAllPolicy extends EntityPrivacyPolicy<any, 'id', TestViewerContext, any> {
    protected override readonly readRules = [
      new AlwaysAllowPrivacyPolicyRule<any, any, any, any>(),
    ];
    protected override readonly createRules = [
      new AlwaysAllowPrivacyPolicyRule<any, any, any, any>(),
    ];
    protected override readonly updateRules = [
      new AlwaysAllowPrivacyPolicyRule<any, any, any, any>(),
    ];
    protected override readonly deleteRules = [
      new AlwaysAllowPrivacyPolicyRule<any, any, any, any>(),
    ];
  }

  class DenyUpdatePolicy extends AllowAllPolicy {
    protected override readonly updateRules = [
      new AlwaysDenyPrivacyPolicyRule<any, any, any, any>(),
    ];
  }

  class SlowDeletePolicy extends AllowAllPolicy {
    override async authorizeDeleteAsync(
      ...args: Parameters<AllowAllPolicy['authorizeDeleteAsync']>
    ): Promise<any> {
      await Promise.resolve();
      await Promise.resolve();
      return await super.authorizeDeleteAsync(...args);
    }
  }

  class RecordDeleteTrigger extends EntityMutationTrigger<any, any, TestViewerContext, any> {
    constructor(
      private readonly log: string[],
      private readonly label: string,
    ) {
      super();
    }
    async executeAsync(): Promise<void> {
      this.log.push(this.label);
    }
  }

  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  function defineTestEntity<TFields extends { id: string }>(options: {
    getConfiguration: () => EntityConfiguration<TFields, 'id'>;
    privacyPolicyClass?: new () => AllowAllPolicy;
    afterDelete?: EntityMutationTrigger<any, any, TestViewerContext, any>[];
  }) {
    class TestEntity extends Entity<TFields, 'id', TestViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        TFields,
        'id',
        TestViewerContext,
        TestEntity,
        AllowAllPolicy
      > {
        return {
          entityClass: TestEntity,
          entityConfiguration: options.getConfiguration(),
          privacyPolicyClass: options.privacyPolicyClass ?? AllowAllPolicy,
          ...(options.afterDelete
            ? { mutationTriggers: { afterDelete: options.afterDelete } }
            : {}),
        };
      }
    }
    return TestEntity;
  }

  it('deletes shared child before parent in a diamond CASCADE_DELETE graph', async () => {
    const deleteOrder: string[] = [];
    type AFields = { id: string };
    type BFields = { id: string; a_id: string };
    type CFields = { id: string; a_id: string; b_id: string };

    const EntityA = defineTestEntity<AFields>({
      getConfiguration: () => configA,
      afterDelete: [new RecordDeleteTrigger(deleteOrder, 'A')],
    });
    const EntityB = defineTestEntity<BFields>({
      getConfiguration: () => configB,
      afterDelete: [new RecordDeleteTrigger(deleteOrder, 'B')],
    });
    const EntityC = defineTestEntity<CFields>({
      getConfiguration: () => configC,
      privacyPolicyClass: SlowDeletePolicy,
      afterDelete: [new RecordDeleteTrigger(deleteOrder, 'C')],
    });

    const configA: EntityConfiguration<AFields, 'id'> = new EntityConfiguration<AFields, 'id'>({
      idField: 'id',
      tableName: 'diamond_a',
      inboundEdges: [EntityC, EntityB],
      schema: { id: new UUIDField({ columnName: 'id', cache: true }) },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const configB: EntityConfiguration<BFields, 'id'> = new EntityConfiguration<BFields, 'id'>({
      idField: 'id',
      tableName: 'diamond_b',
      inboundEdges: [EntityC],
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        a_id: new UUIDField({
          columnName: 'a_id',
          association: {
            associatedEntityClass: EntityA,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const configC: EntityConfiguration<CFields, 'id'> = new EntityConfiguration<CFields, 'id'>({
      idField: 'id',
      tableName: 'diamond_c',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        a_id: new UUIDField({
          columnName: 'a_id',
          association: {
            associatedEntityClass: EntityA,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
        b_id: new UUIDField({
          columnName: 'b_id',
          association: {
            associatedEntityClass: EntityB,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const viewerContext = new TestViewerContext(createUnitTestEntityCompanionProvider());
    const a = await EntityA.creator(viewerContext).createAsync();
    const b = await EntityB.creator(viewerContext).setField('a_id', a.getID()).createAsync();
    await EntityC.creator(viewerContext)
      .setField('a_id', a.getID())
      .setField('b_id', b.getID())
      .createAsync();

    await EntityA.deleter(a).deleteAsync();
    expect(deleteOrder).toEqual(['C', 'B', 'A']);
  });

  it('handles diamond-into-mutual-cycle CASCADE_DELETE without deadlocking', async () => {
    type RootFields = { id: string };
    type NodeFields = { id: string; root_id: string; peer_id: string | null };

    const RootEntity = defineTestEntity<RootFields>({
      getConfiguration: () => rootConfig,
    });
    const NodeEntity = defineTestEntity<NodeFields>({
      getConfiguration: () => nodeConfig,
    });

    const rootConfig: EntityConfiguration<RootFields, 'id'> = new EntityConfiguration<
      RootFields,
      'id'
    >({
      idField: 'id',
      tableName: 'cycle_root',
      inboundEdges: [NodeEntity],
      schema: { id: new UUIDField({ columnName: 'id', cache: true }) },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const nodeConfig: EntityConfiguration<NodeFields, 'id'> = new EntityConfiguration<
      NodeFields,
      'id'
    >({
      idField: 'id',
      tableName: 'cycle_node',
      inboundEdges: [NodeEntity],
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        root_id: new UUIDField({
          columnName: 'root_id',
          association: {
            associatedEntityClass: RootEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
        peer_id: new UUIDField({
          columnName: 'peer_id',
          association: {
            associatedEntityClass: NodeEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const viewerContext = new TestViewerContext(createUnitTestEntityCompanionProvider());
    const root = await RootEntity.creator(viewerContext).createAsync();
    const n1 = await NodeEntity.creator(viewerContext)
      .setField('root_id', root.getID())
      .setField('peer_id', null)
      .createAsync();
    const n2 = await NodeEntity.creator(viewerContext)
      .setField('root_id', root.getID())
      .setField('peer_id', n1.getID())
      .createAsync();
    await NodeEntity.updater(n1).setField('peer_id', n2.getID()).updateAsync();

    await RootEntity.deleter(root).deleteAsync();
    expect(await RootEntity.loader(viewerContext).loadByIDNullableAsync(root.getID())).toBeNull();
    expect(await NodeEntity.loader(viewerContext).loadByIDNullableAsync(n1.getID())).toBeNull();
    expect(await NodeEntity.loader(viewerContext).loadByIDNullableAsync(n2.getID())).toBeNull();
  });

  it('deletes cleanly when child has both CASCADE_DELETE and SET_NULL edges to the same parent', async () => {
    type ParentFields = { id: string };
    type ChildFields = {
      id: string;
      owner_id: string;
      secondary_id: string | null;
    };

    const MixedParent = defineTestEntity<ParentFields>({
      getConfiguration: () => parentConfig,
    });
    const MixedChild = defineTestEntity<ChildFields>({
      getConfiguration: () => childConfig,
      privacyPolicyClass: DenyUpdatePolicy,
    });

    const parentConfig: EntityConfiguration<ParentFields, 'id'> = new EntityConfiguration<
      ParentFields,
      'id'
    >({
      idField: 'id',
      tableName: 'mixed_parent',
      inboundEdges: [MixedChild],
      schema: { id: new UUIDField({ columnName: 'id', cache: true }) },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const childConfig: EntityConfiguration<ChildFields, 'id'> = new EntityConfiguration<
      ChildFields,
      'id'
    >({
      idField: 'id',
      tableName: 'mixed_child',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        owner_id: new UUIDField({
          columnName: 'owner_id',
          association: {
            associatedEntityClass: MixedParent,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
        secondary_id: new UUIDField({
          columnName: 'secondary_id',
          association: {
            associatedEntityClass: MixedParent,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const viewerContext = new TestViewerContext(createUnitTestEntityCompanionProvider());
    const parent = await MixedParent.creator(viewerContext).createAsync();
    const child = await MixedChild.creator(viewerContext)
      .setField('owner_id', parent.getID())
      .setField('secondary_id', parent.getID())
      .createAsync();

    await expect(canViewerDeleteAsync(MixedParent, parent)).resolves.toBe(true);
    await MixedParent.deleter(parent).deleteAsync();
    expect(
      await MixedParent.loader(viewerContext).loadByIDNullableAsync(parent.getID()),
    ).toBeNull();
    expect(await MixedChild.loader(viewerContext).loadByIDNullableAsync(child.getID())).toBeNull();
  });

  it('handles deleting a parent whose nullable associatedEntityLookupByField is null', async () => {
    type SlugParentFields = { id: string; slug: string | null };
    type SlugChildFields = { id: string; parent_slug: string | null };

    const SlugParent = defineTestEntity<SlugParentFields>({
      getConfiguration: () => parentConfig,
    });
    const SlugChild = defineTestEntity<SlugChildFields>({
      getConfiguration: () => childConfig,
    });

    const parentConfig: EntityConfiguration<SlugParentFields, 'id'> = new EntityConfiguration<
      SlugParentFields,
      'id'
    >({
      idField: 'id',
      tableName: 'slug_parent',
      inboundEdges: [SlugChild],
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        slug: new StringField({ columnName: 'slug' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const childConfig: EntityConfiguration<SlugChildFields, 'id'> = new EntityConfiguration<
      SlugChildFields,
      'id'
    >({
      idField: 'id',
      tableName: 'slug_child',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        parent_slug: new StringField({
          columnName: 'parent_slug',
          association: {
            associatedEntityClass: SlugParent,
            associatedEntityLookupByField: 'slug',
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const viewerContext = new TestViewerContext(createUnitTestEntityCompanionProvider());
    const parent = await SlugParent.creator(viewerContext).setField('slug', null).createAsync();

    await expect(canViewerDeleteAsync(SlugParent, parent)).resolves.toBe(true);
    await SlugParent.deleter(parent).deleteAsync();
    expect(await SlugParent.loader(viewerContext).loadByIDNullableAsync(parent.getID())).toBeNull();
  });

  it('skips self-referential SET_NULL update on the entity being deleted', async () => {
    type SelfSetNullFields = { id: string; parent_id: string | null };

    const SelfSetNullEntity = defineTestEntity<SelfSetNullFields>({
      getConfiguration: () => selfConfig,
      privacyPolicyClass: DenyUpdatePolicy,
    });

    const selfConfig: EntityConfiguration<SelfSetNullFields, 'id'> = new EntityConfiguration<
      SelfSetNullFields,
      'id'
    >({
      idField: 'id',
      tableName: 'self_set_null_node',
      inboundEdges: [SelfSetNullEntity],
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        parent_id: new UUIDField({
          columnName: 'parent_id',
          association: {
            associatedEntityClass: SelfSetNullEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const viewerContext = new TestViewerContext(createUnitTestEntityCompanionProvider());
    const id = '11111111-1111-4111-8111-111111111111';
    const node = await SelfSetNullEntity.creator(viewerContext)
      .setField('id', id)
      .setField('parent_id', id)
      .createAsync();

    await expect(canViewerDeleteAsync(SelfSetNullEntity, node)).resolves.toBe(true);
    await SelfSetNullEntity.deleter(node).deleteAsync();
    expect(await SelfSetNullEntity.loader(viewerContext).loadByIDNullableAsync(id)).toBeNull();
  });

  it('waits for sibling-branch in-flight deletion before deleting a SET_NULL parent', async () => {
    const dbDeleteOrder: string[] = [];
    type OrgFields = { id: string };
    type ProjectFields = { id: string; org_id: string };
    type UserFields = { id: string; org_id: string };
    type ResourceFields = {
      id: string;
      project_id: string;
      created_by: string | null;
    };

    const OrgEntity = defineTestEntity<OrgFields>({
      getConfiguration: () => orgConfig,
      afterDelete: [new RecordDeleteTrigger(dbDeleteOrder, 'R')],
    });
    const ProjectEntity = defineTestEntity<ProjectFields>({
      getConfiguration: () => projectConfig,
      afterDelete: [new RecordDeleteTrigger(dbDeleteOrder, 'Z')],
    });
    const UserEntity = defineTestEntity<UserFields>({
      getConfiguration: () => userConfig,
      afterDelete: [new RecordDeleteTrigger(dbDeleteOrder, 'X')],
    });
    const ResourceEntity = defineTestEntity<ResourceFields>({
      getConfiguration: () => resourceConfig,
      privacyPolicyClass: SlowDeletePolicy,
      afterDelete: [new RecordDeleteTrigger(dbDeleteOrder, 'Y')],
    });

    const orgConfig: EntityConfiguration<OrgFields, 'id'> = new EntityConfiguration<
      OrgFields,
      'id'
    >({
      idField: 'id',
      tableName: 'mt_org',
      inboundEdges: [ProjectEntity, UserEntity],
      schema: { id: new UUIDField({ columnName: 'id', cache: true }) },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const projectConfig: EntityConfiguration<ProjectFields, 'id'> = new EntityConfiguration<
      ProjectFields,
      'id'
    >({
      idField: 'id',
      tableName: 'mt_project',
      inboundEdges: [ResourceEntity],
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        org_id: new UUIDField({
          columnName: 'org_id',
          association: {
            associatedEntityClass: OrgEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const userConfig: EntityConfiguration<UserFields, 'id'> = new EntityConfiguration<
      UserFields,
      'id'
    >({
      idField: 'id',
      tableName: 'mt_user',
      inboundEdges: [ResourceEntity],
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        org_id: new UUIDField({
          columnName: 'org_id',
          association: {
            associatedEntityClass: OrgEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const resourceConfig: EntityConfiguration<ResourceFields, 'id'> = new EntityConfiguration<
      ResourceFields,
      'id'
    >({
      idField: 'id',
      tableName: 'mt_resource',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        project_id: new UUIDField({
          columnName: 'project_id',
          association: {
            associatedEntityClass: ProjectEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
        created_by: new UUIDField({
          columnName: 'created_by',
          association: {
            associatedEntityClass: UserEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);
    const org = await OrgEntity.creator(viewerContext).createAsync();
    const project = await ProjectEntity.creator(viewerContext)
      .setField('org_id', org.getID())
      .createAsync();
    const user = await UserEntity.creator(viewerContext)
      .setField('org_id', org.getID())
      .createAsync();
    await ResourceEntity.creator(viewerContext)
      .setField('project_id', project.getID())
      .setField('created_by', user.getID())
      .createAsync();

    // Verify no Resource row still references this User when User is deleted from the database.
    let fkViolationObserved = false;
    const userAdapter =
      companionProvider.getCompanionForEntity(UserEntity)['tableDataCoordinator'][
        'databaseAdapter'
      ];
    const resourceAdapter =
      companionProvider.getCompanionForEntity(ResourceEntity)['tableDataCoordinator'][
        'databaseAdapter'
      ];
    const origUserDelete = userAdapter.deleteAsync.bind(userAdapter);
    userAdapter.deleteAsync = async (...args: Parameters<typeof userAdapter.deleteAsync>) => {
      const resourceRows = (resourceAdapter as any)['dataStore']?.get('mt_resource') ?? [];
      if (resourceRows.some((row: any) => row['created_by'] === user.getID())) {
        fkViolationObserved = true;
      }
      return await origUserDelete(...args);
    };

    await OrgEntity.deleter(org).deleteAsync();
    expect(fkViolationObserved).toBe(false);
    expect(dbDeleteOrder.indexOf('Y')).toBeGreaterThanOrEqual(0);
    expect(dbDeleteOrder.indexOf('Y')).toBeLessThan(dbDeleteOrder.indexOf('X'));
    expect(dbDeleteOrder.indexOf('Y')).toBeLessThan(dbDeleteOrder.indexOf('Z'));
  });

  it('forces DB deletion once in a mixed CACHE_ONLY + CASCADE_DELETE diamond', async () => {
    const dbDeletedTables: string[] = [];
    type AFields = { id: string };
    type BFields = { id: string; a_id: string };
    type CFields = { id: string; a_id: string; b_id: string };

    const MixedDiaA = defineTestEntity<AFields>({
      getConfiguration: () => cfgA,
    });
    const MixedDiaB = defineTestEntity<BFields>({
      getConfiguration: () => cfgB,
    });
    const MixedDiaC = defineTestEntity<CFields>({
      getConfiguration: () => cfgC,
    });

    const cfgA: EntityConfiguration<AFields, 'id'> = new EntityConfiguration<AFields, 'id'>({
      idField: 'id',
      tableName: 'mdia_a',
      inboundEdges: [MixedDiaC, MixedDiaB],
      schema: { id: new UUIDField({ columnName: 'id', cache: true }) },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const cfgB: EntityConfiguration<BFields, 'id'> = new EntityConfiguration<BFields, 'id'>({
      idField: 'id',
      tableName: 'mdia_b',
      inboundEdges: [MixedDiaC],
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        a_id: new UUIDField({
          columnName: 'a_id',
          association: {
            associatedEntityClass: MixedDiaA,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const cfgC: EntityConfiguration<CFields, 'id'> = new EntityConfiguration<CFields, 'id'>({
      idField: 'id',
      tableName: 'mdia_c',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        a_id: new UUIDField({
          columnName: 'a_id',
          association: {
            associatedEntityClass: MixedDiaA,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
          },
        }),
        b_id: new UUIDField({
          columnName: 'b_id',
          association: {
            associatedEntityClass: MixedDiaB,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new TestViewerContext(companionProvider);

    for (const cls of [MixedDiaA, MixedDiaB, MixedDiaC] as const) {
      const adapter = companionProvider.getCompanionForEntity(cls as any)['tableDataCoordinator'][
        'databaseAdapter'
      ];
      const origDelete = adapter.deleteAsync.bind(adapter);
      adapter.deleteAsync = async (...args: Parameters<typeof adapter.deleteAsync>) => {
        dbDeletedTables.push(adapter['entityConfiguration'].tableName);
        return await origDelete(...args);
      };
    }

    const a = await MixedDiaA.creator(viewerContext).createAsync();
    const b = await MixedDiaB.creator(viewerContext).setField('a_id', a.getID()).createAsync();
    const c = await MixedDiaC.creator(viewerContext)
      .setField('a_id', a.getID())
      .setField('b_id', b.getID())
      .createAsync();

    await MixedDiaA.deleter(a).deleteAsync();
    expect(dbDeletedTables.filter((t) => t === 'mdia_c')).toHaveLength(1);
    expect(dbDeletedTables.indexOf('mdia_c')).toBeLessThan(dbDeletedTables.indexOf('mdia_b'));
    expect(await MixedDiaC.loader(viewerContext).loadByIDNullableAsync(c.getID())).toBeNull();
  });

  it('keeps canViewerDeleteAsync conservative for ONE_IMPLIES_ALL SET_NULL edges', async () => {
    type PFields = { id: string };
    type CFields = { id: string; owner_id: string; editor_id: string | null };

    const PEntity = defineTestEntity<PFields>({ getConfiguration: () => pCfg });
    const CEntity = defineTestEntity<CFields>({
      getConfiguration: () => cCfg,
      privacyPolicyClass: DenyUpdatePolicy,
    });

    const pCfg: EntityConfiguration<PFields, 'id'> = new EntityConfiguration<PFields, 'id'>({
      idField: 'id',
      tableName: 'oia_p',
      inboundEdges: [CEntity],
      schema: { id: new UUIDField({ columnName: 'id', cache: true }) },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const cCfg: EntityConfiguration<CFields, 'id'> = new EntityConfiguration<CFields, 'id'>({
      idField: 'id',
      tableName: 'oia_c',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        owner_id: new UUIDField({
          columnName: 'owner_id',
          association: {
            associatedEntityClass: PEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
          },
        }),
        editor_id: new UUIDField({
          columnName: 'editor_id',
          association: {
            associatedEntityClass: PEntity,
            edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
            edgeDeletionAuthorizationInferenceBehavior:
              EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL,
          },
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const viewerContext = new TestViewerContext(createUnitTestEntityCompanionProvider());
    const p1 = await PEntity.creator(viewerContext).createAsync();
    const p2 = await PEntity.creator(viewerContext).createAsync();
    // Created first so loadOneByFieldEqualingAsync samples it.
    await CEntity.creator(viewerContext)
      .setField('owner_id', p1.getID())
      .setField('editor_id', p1.getID())
      .createAsync();
    // Survives P1's cascade and still requires SET_NULL update permission.
    await CEntity.creator(viewerContext)
      .setField('owner_id', p2.getID())
      .setField('editor_id', p1.getID())
      .createAsync();

    await expect(canViewerDeleteAsync(PEntity, p1)).resolves.toBe(false);
  });
});
