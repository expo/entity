import { describe, expect, it } from '@jest/globals';

import type { EntityConfiguration } from '../../EntityConfiguration.ts';
import { EntityEdgeDeletionBehavior } from '../../EntityFieldDefinition.ts';
import { DateField, StringField } from '../../EntityFields.ts';
import { EntityNotAuthorizedError } from '../../errors/EntityNotAuthorizedError.ts';
import { canViewerDeleteAsync } from '../../utils/EntityPrivacyUtils.ts';
import { SimpleTestEntity } from '../../utils/__testfixtures__/SimpleTestEntity.ts';
import type { StubDatabaseAdapter } from '../../utils/__testfixtures__/StubDatabaseAdapter.ts';
import { TestViewerContext } from '../../utils/__testfixtures__/TestViewerContext.ts';
import { createUnitTestEntityCompanionProvider } from '../../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';
import {
  AllowAllTestPrivacyPolicy,
  DenyIDsTestPrivacyPolicyRule,
  createTestEdgeField,
  createTestEntityConfiguration,
  defineTestEntityClass,
} from '../../utils/__testfixtures__/defineTestEntityClass.ts';
import { getInboundEdges } from '../EntityEdgeUtils.ts';

interface NodeFields {
  id: string;
  slug: string | null;
  parent_id: string | null;
  parent_slug: string | null;
  other_id: string | null;
}

type NodeRow = Pick<NodeFields, 'id'> & Partial<NodeFields>;

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function createFixture(initialRows: readonly NodeRow[], undeletableIDs: readonly string[] = []) {
  class NodePrivacyPolicy extends AllowAllTestPrivacyPolicy {
    protected override readonly deleteRules = [new DenyIDsTestPrivacyPolicyRule(undeletableIDs)];
  }

  const NodeEntity = defineTestEntityClass<NodeFields>('NodeEntity', () => nodeConfiguration, {
    privacyPolicyClass: NodePrivacyPolicy,
  });
  const SlimNodeEntity = defineTestEntityClass<NodeFields, 'id'>(
    'SlimNodeEntity',
    () => nodeConfiguration,
    { entitySelectedFields: ['id'] },
  );

  const cascade = (
    col: string,
    target: typeof NodeEntity | typeof SimpleTestEntity,
    lookupBy?: string,
  ): StringField<false> =>
    createTestEdgeField(col, target, EntityEdgeDeletionBehavior.CASCADE_DELETE, {
      association: lookupBy ? { associatedEntityLookupByField: lookupBy } : {},
    });

  const nodeConfiguration: EntityConfiguration<NodeFields, 'id'> =
    createTestEntityConfiguration<NodeFields>(
      'nodes',
      {
        slug: new StringField({ columnName: 'slug' }),
        parent_id: cascade('parent_id', NodeEntity),
        parent_slug: cascade('parent_slug', NodeEntity, 'slug'),
        other_id: cascade('other_id', SimpleTestEntity),
      },
      [NodeEntity],
    );

  const companionProvider = createUnitTestEntityCompanionProvider();
  const databaseAdapter = companionProvider.getCompanionForEntity(NodeEntity).tableDataCoordinator
    .databaseAdapter as StubDatabaseAdapter<NodeFields, 'id'>;
  const rows = databaseAdapter.getObjectCollectionForTable('nodes');
  rows.push(...initialRows.map((row) => ({ ...row })));

  return {
    companionProvider,
    viewerContext: new TestViewerContext(companionProvider),
    NodeEntity,
    SlimNodeEntity,
    nodeConfiguration,
    rows,
  };
}

describe(getInboundEdges, () => {
  it('resolves ID and unselected lookup edges while skipping other configs, empty inboundEdges, and null lookup values', async () => {
    const { companionProvider, viewerContext, NodeEntity, SlimNodeEntity, nodeConfiguration } =
      createFixture([
        { id: 'with-slug', slug: 'org-slug' },
        { id: 'null-slug', slug: null },
        { id: 'undef-slug', slug: undefined as unknown as null },
      ]);

    const slimWithSlug = await SlimNodeEntity.loader(viewerContext).loadByIDAsync('with-slug');
    expect(
      getInboundEdges(companionProvider, SlimNodeEntity, slimWithSlug).map((e) => [
        e.entityClass,
        e.entityConfiguration,
        e.fieldName,
        e.fieldValue,
      ]),
    ).toEqual([
      [NodeEntity, nodeConfiguration, 'parent_id', 'with-slug'],
      [NodeEntity, nodeConfiguration, 'parent_slug', 'org-slug'],
    ]);

    for (const id of ['null-slug', 'undef-slug']) {
      const entity = await NodeEntity.loader(viewerContext).loadByIDAsync(id);
      expect(
        getInboundEdges(companionProvider, NodeEntity, entity).map((edge) => edge.fieldName),
      ).toEqual(['parent_id']);
    }

    const simple = await SimpleTestEntity.creator(viewerContext).createAsync();
    expect(getInboundEdges(companionProvider, SimpleTestEntity, simple)).toEqual([]);
  });

  it.each([
    { undeletableIDs: [] as readonly string[], allowed: true, remainingRows: 0 },
    { undeletableIDs: ['child'] as readonly string[], allowed: false, remainingRows: 2 },
  ])(
    'cascades through an unselected associatedEntityLookupByField (allowed=$allowed)',
    async ({ undeletableIDs, allowed, remainingRows }) => {
      const { viewerContext, SlimNodeEntity, rows } = createFixture(
        [
          { id: 'org', slug: 'org-slug' },
          { id: 'child', parent_slug: 'org-slug' },
        ],
        undeletableIDs,
      );
      const slimOrg = await SlimNodeEntity.loader(viewerContext).loadByIDAsync('org');
      await expect(canViewerDeleteAsync(SlimNodeEntity, slimOrg)).resolves.toBe(allowed);
      if (allowed) {
        await SlimNodeEntity.deleter(slimOrg).deleteAsync();
      } else {
        await expect(SlimNodeEntity.deleter(slimOrg).deleteAsync()).rejects.toThrow(
          EntityNotAuthorizedError,
        );
      }
      expect(rows).toHaveLength(remainingRows);
    },
  );

  it('skips cascading through an associatedEntityLookupByField whose value is null', async () => {
    const { viewerContext, NodeEntity, rows } = createFixture([
      { id: 'org', slug: null },
      { id: 'unrelated', parent_slug: null },
    ]);
    const org = await NodeEntity.loader(viewerContext).loadByIDAsync('org');
    await expect(canViewerDeleteAsync(NodeEntity, org)).resolves.toBe(true);
    await NodeEntity.deleter(org).deleteAsync();
    expect(rows.map((row) => row['id'])).toEqual(['unrelated']);
  });

  it('rejects associations targeting a mutable, unknown, empty-string, or non-string associatedEntityLookupByField on the parent', async () => {
    type ParentFields = { id: string; slug: string; createdAt: Date };
    type ChildFields = { id: string; parentRef: string | null };

    for (const [lookupBy, expectedError] of [
      [
        'createdAt',
        'cannot use mutable field "createdAt" (DateField) for association lookup field',
      ],
      ['missing', 'association lookup field references unknown field "missing"'],
      ['', 'association lookup field references unknown field ""'],
      [
        1 as unknown as string,
        'association lookup field must be a string field name, received number (1)',
      ],
    ] as const) {
      const ParentEntity = defineTestEntityClass<ParentFields>('ParentEntity', () => parentConfig);
      const ChildEntity = defineTestEntityClass<ChildFields>('ChildEntity', () => childConfig);
      const parentConfig: EntityConfiguration<ParentFields, 'id'> =
        createTestEntityConfiguration<ParentFields>(
          'mutable_target_parents',
          {
            slug: new StringField({ columnName: 'slug' }),
            createdAt: new DateField({ columnName: 'created_at' }),
          },
          [ChildEntity],
        );
      const childConfig: EntityConfiguration<ChildFields, 'id'> =
        createTestEntityConfiguration<ChildFields>('mutable_target_children', {
          parentRef: createTestEdgeField(
            'parent_ref',
            ParentEntity,
            EntityEdgeDeletionBehavior.CASCADE_DELETE,
            { association: { associatedEntityLookupByField: lookupBy } },
          ),
        });

      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new TestViewerContext(companionProvider);
      const parent = await ParentEntity.creator(viewerContext)
        .setField('slug', 'distinct-slug')
        .setField('createdAt', new Date('2026-01-01T00:00:00.000Z'))
        .createAsync();

      expect(() => getInboundEdges(companionProvider, ParentEntity, parent)).toThrow(expectedError);
    }

    // Valid non-ID immutable lookup field whose value differs from the ID succeeds and uses the
    // lookup field value rather than the ID
    const ValidParent = defineTestEntityClass<ParentFields>('ValidParent', () => validParentConfig);
    const ValidChild = defineTestEntityClass<ChildFields>('ValidChild', () => validChildConfig);
    const validParentConfig: EntityConfiguration<ParentFields, 'id'> =
      createTestEntityConfiguration<ParentFields>(
        'valid_target_parents',
        {
          slug: new StringField({ columnName: 'slug' }),
          createdAt: new DateField({ columnName: 'created_at' }),
        },
        [ValidChild],
      );
    const validChildConfig: EntityConfiguration<ChildFields, 'id'> =
      createTestEntityConfiguration<ChildFields>('valid_target_children', {
        parentRef: createTestEdgeField(
          'parent_ref',
          ValidParent,
          EntityEdgeDeletionBehavior.CASCADE_DELETE,
          { association: { associatedEntityLookupByField: 'slug' } },
        ),
      });
    const validProvider = createUnitTestEntityCompanionProvider();
    const validVC = new TestViewerContext(validProvider);
    const validParent = await ValidParent.creator(validVC)
      .setField('id', 'parent-id')
      .setField('slug', 'parent-slug-distinct-from-id')
      .setField('createdAt', new Date('2026-01-01T00:00:00.000Z'))
      .createAsync();
    expect(
      getInboundEdges(validProvider, ValidParent, validParent).map((e) => [
        e.fieldName,
        e.fieldValue,
      ]),
    ).toEqual([['parentRef', 'parent-slug-distinct-from-id']]);
  });
});
