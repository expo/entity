import { describe, expect, it } from '@jest/globals';
import vm from 'node:vm';

import type { EntityConfiguration } from '../../EntityConfiguration.ts';
import { EntityEdgeDeletionBehavior } from '../../EntityFieldDefinition.ts';
import { StringField } from '../../EntityFields.ts';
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
import { getInboundEdges, serializeEntityIDForCascade } from '../EntityEdgeUtils.ts';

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
});

describe(serializeEntityIDForCascade, () => {
  it('serializes primitives, Dates, Buffers, Uint8Arrays, and pure JSON values without collisions', () => {
    // Plain strings and primitives stay unallocated; NUL-prefixed strings stay disjoint from tags
    expect(serializeEntityIDForCascade('plain')).toBe('plain');
    expect(serializeEntityIDForCascade(42)).toBe(42);
    expect(serializeEntityIDForCascade(42n)).toBe(42n);
    expect(serializeEntityIDForCascade(true)).toBe(true);
    expect(serializeEntityIDForCascade('\0D:0')).toBe('\0s:\0D:0');
    expect(serializeEntityIDForCascade('\0B:gA==')).toBe('\0s:\0B:gA==');
    expect(serializeEntityIDForCascade('\0J:{"a":1}')).toBe('\0s:\0J:{"a":1}');

    // Cross-realm Dates, Buffers, and Uint8Arrays
    const d1 = new Date('2025-01-01T00:00:00.001Z');
    const d1CrossRealm = vm.runInNewContext('new Date("2025-01-01T00:00:00.001Z")');
    const d2 = new Date('2025-01-01T00:00:00.002Z');
    expect(serializeEntityIDForCascade(d1)).toBe(serializeEntityIDForCascade(d1CrossRealm));
    expect(serializeEntityIDForCascade(d1)).not.toBe(serializeEntityIDForCascade(d2));

    expect(serializeEntityIDForCascade(Buffer.from([0x80]))).toBe(
      serializeEntityIDForCascade(Buffer.from([0x80])),
    );
    expect(serializeEntityIDForCascade(Buffer.from([0x80]))).not.toBe(
      serializeEntityIDForCascade(Buffer.from([0x81])),
    );
    expect(serializeEntityIDForCascade(new Uint8Array([0x80]))).toBe(
      serializeEntityIDForCascade(new Uint8Array([0x80])),
    );
    expect(serializeEntityIDForCascade(new Uint8Array([0x80]))).not.toBe(
      serializeEntityIDForCascade(Buffer.from([0x80])),
    );

    // Pure JSON objects (including "__proto__" and literal "toJSON" data keys), null-prototype
    // objects, cross-realm arrays, and shared DAG sub-objects
    expect(serializeEntityIDForCascade({ b: 2, a: 1 })).toBe(
      serializeEntityIDForCascade({ a: 1, b: 2 }),
    );
    expect(serializeEntityIDForCascade({ a: 1 })).not.toBe(serializeEntityIDForCascade({ a: 2 }));
    expect(serializeEntityIDForCascade(Object.assign(Object.create(null), { a: 1 }))).toBe(
      serializeEntityIDForCascade({ a: 1 }),
    );
    const protoAndToJSONKeyObj = JSON.parse('{"__proto__":1,"toJSON":"literal","a":2}');
    expect(serializeEntityIDForCascade(protoAndToJSONKeyObj)).toBe(
      '\0J:{"__proto__":1,"a":2,"toJSON":"literal"}',
    );
    const crossRealmArr = vm.runInNewContext('[1, "two"]');
    expect(serializeEntityIDForCascade(crossRealmArr)).toBe('\0J:[1,"two"]');
    const sharedLeaf = { x: null, ok: true, label: 'v' };
    expect(serializeEntityIDForCascade([sharedLeaf, sharedLeaf])).toBe(
      serializeEntityIDForCascade([
        { label: 'v', ok: true, x: null },
        { ok: true, label: 'v', x: null },
      ]),
    );
  });

  it('rejects custom classes, non-enumerable/accessor/symbol descriptors, array subclasses/extras, and non-JSON values', () => {
    class CustomWrapper {
      constructor(private readonly key: string) {}
      toString(): string {
        return this.key;
      }
      toJSON(): string {
        return 'redacted';
      }
    }
    class OpaqueWrapper {
      readonly #secret: number;
      constructor(secret: number) {
        this.#secret = secret;
      }
      read(): number {
        return this.#secret;
      }
    }
    class SubArray extends Array {}
    const AnonClass = ((): new () => object => class {})();
    const opaque = new OpaqueWrapper(1);
    expect(opaque.read()).toBe(1);

    const cyclicObj: Record<string, unknown> = {};
    cyclicObj['self'] = cyclicObj;
    const sparseArr: unknown[] = [];
    sparseArr[1] = 'x';
    const sparseWithExtra: Record<string, unknown> = [] as unknown as Record<string, unknown>;
    (sparseWithExtra as unknown as unknown[])[1] = 'x';
    sparseWithExtra['extra'] = 1;
    const arrWithExtra = Object.assign([1], { tag: 'x' });
    const arrWithNonEnumElem = Object.defineProperty([1], 0, { value: 1, enumerable: false });
    const arrWithGetterElem = Object.defineProperty([1], 0, {
      get: () => 1,
      enumerable: true,
    });
    const arrWithCustomProto = Object.setPrototypeOf([1], [2]);
    const nullProtoNonJSON = Object.assign(Object.create(null), { a: NaN });
    const nonEnumerableDescriptorID = Object.defineProperties(
      {},
      {
        key: { value: 'a' },
        toString: { value: () => 'a' },
        toPostgres: { value: () => 'a' },
        toJSON: { value: () => 'redacted' },
      },
    );
    const getterRecord = {
      get a(): number {
        return 1;
      },
    };
    const symbolRecord = { [Symbol('tag')]: 'a' };

    for (const [unsupported, expectedType] of [
      [new CustomWrapper('a'), 'CustomWrapper'],
      [opaque, 'OpaqueWrapper'],
      [new AnonClass(), '[object Object]'],
      [SubArray.from([1, 2]), 'SubArray'],
      [arrWithCustomProto, 'Array'],
      [arrWithExtra, 'Array'],
      [sparseWithExtra, 'Array'],
      [arrWithNonEnumElem, 'Array'],
      [arrWithGetterElem, 'Array'],
      [nullProtoNonJSON, '[object Object]'],
      [nonEnumerableDescriptorID, 'Object'],
      [getterRecord, 'Object'],
      [symbolRecord, 'Object'],
      [{ a: 1, toJSON: () => 'redacted' }, 'Object'],
      [{ a: NaN }, 'Object'],
      [{ a: Infinity }, 'Object'],
      [{ a: undefined }, 'Object'],
      [[NaN], 'Array'],
      [sparseArr, 'Array'],
      [cyclicObj, 'Object'],
    ] as const) {
      expect(() => serializeEntityIDForCascade(unsupported)).toThrow(
        `Unsupported entity ID value of type ${expectedType} during cascade deletion`,
      );
    }
  });
});
