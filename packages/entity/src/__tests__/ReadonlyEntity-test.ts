import { describe, expect, it } from '@jest/globals';
import vm from 'node:vm';
import { instance, mock } from 'ts-mockito';

import { AuthorizationResultBasedEntityAssociationLoader } from '../AuthorizationResultBasedEntityAssociationLoader.ts';
import { AuthorizationResultBasedEntityLoader } from '../AuthorizationResultBasedEntityLoader.ts';
import { EnforcingEntityAssociationLoader } from '../EnforcingEntityAssociationLoader.ts';
import { EnforcingEntityLoader } from '../EnforcingEntityLoader.ts';
import { EntityInvalidationUtils } from '../EntityInvalidationUtils.ts';
import { ReadonlyEntity } from '../ReadonlyEntity.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { SimpleTestEntity } from '../utils/__testfixtures__/SimpleTestEntity.ts';
import { TestEntity } from '../utils/__testfixtures__/TestEntity.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';

describe(ReadonlyEntity, () => {
  describe('getID', () => {
    it('returns correct value', () => {
      const viewerContext = instance(mock(ViewerContext));
      const data = {
        id: 'what',
      };
      const testEntity = new SimpleTestEntity({
        viewerContext,
        id: 'what',
        databaseFields: data,
        selectedFields: data,
      });
      expect(testEntity.getID()).toEqual('what');
    });
  });

  describe('toString', () => {
    it('returns correct value', () => {
      const viewerContext = instance(mock(ViewerContext));
      const data = {
        id: 'what',
      };
      const testEntity = new SimpleTestEntity({
        viewerContext,
        id: 'what',
        databaseFields: data,
        selectedFields: data,
      });
      expect(testEntity.toString()).toEqual('SimpleTestEntity[what]');
    });
  });

  describe('getUniqueIdentifier', () => {
    it('returns a different value for two different entities of the same type', () => {
      const viewerContext = instance(mock(ViewerContext));
      const testEntity = new SimpleTestEntity({
        viewerContext,
        id: '1',
        databaseFields: {
          id: '1',
        },
        selectedFields: {
          id: '1',
        },
      });
      const testEntity2 = new SimpleTestEntity({
        viewerContext,
        id: '2',
        databaseFields: {
          id: '2',
        },
        selectedFields: {
          id: '2',
        },
      });
      expect(testEntity.getUniqueIdentifier()).not.toEqual(testEntity2.getUniqueIdentifier());
    });

    it('returns the same value even if different viewer context', () => {
      const viewerContext = instance(mock(ViewerContext));
      const viewerContext2 = instance(mock(ViewerContext));
      const data = { id: '1' };
      const testEntity = new SimpleTestEntity({
        viewerContext,
        id: '1',
        databaseFields: data,
        selectedFields: data,
      });
      const testEntity2 = new SimpleTestEntity({
        viewerContext: viewerContext2,
        id: '1',
        databaseFields: data,
        selectedFields: data,
      });
      expect(testEntity.getUniqueIdentifier()).toEqual(testEntity2.getUniqueIdentifier());
    });

    it('returns a different value for different entities even if same ID', () => {
      const viewerContext = instance(mock(ViewerContext));
      const data = { id: '1' };
      const testEntity = new SimpleTestEntity({
        viewerContext,
        id: '1',
        databaseFields: data,
        selectedFields: data,
      });
      const data2 = {
        customIdField: '1',
        testIndexedField: '2',
        stringField: '3',
        intField: 4,
        dateField: new Date(),
        nullableField: null,
      };
      const testEntity2 = new TestEntity({
        viewerContext,
        id: '1',
        databaseFields: data2,
        selectedFields: data2,
      });
      expect(testEntity.getUniqueIdentifier()).not.toEqual(testEntity2.getUniqueIdentifier());
    });

    it('distinguishes Buffer, Uint8Array, Date, JSON, literal lookalike strings, and toString overrides', () => {
      const viewerContext = instance(mock(ViewerContext));

      class MixedIDEntity extends ReadonlyEntity<{ id: any }, 'id', ViewerContext> {}
      const makeMixed = (id: any): MixedIDEntity =>
        new MixedIDEntity({
          viewerContext,
          id,
          databaseFields: { id },
          selectedFields: { id },
        });

      // Non-UTF-8 Buffer IDs stay distinct from each other and from lookalike literal strings
      const bufA1 = makeMixed(Buffer.from([0x80]));
      const bufA2 = makeMixed(Buffer.from([0x80]));
      const bufB = makeMixed(Buffer.from([0x81]));
      const bufLookalike = makeMixed('Buffer:gA==');
      expect(bufA1.getUniqueIdentifier()).toBe('MixedIDEntity:Buffer[gA==]');
      expect(bufA1.getUniqueIdentifier()).toBe(bufA2.getUniqueIdentifier());
      expect(bufA1.getUniqueIdentifier()).not.toBe(bufB.getUniqueIdentifier());
      expect(bufA1.getUniqueIdentifier()).not.toBe(bufLookalike.getUniqueIdentifier());
      expect(bufLookalike.getUniqueIdentifier()).toBe('MixedIDEntity[Buffer:gA==]');

      // Uint8Array IDs stay distinct from Buffer IDs, each other, and stringified byte lists
      const bytesA = makeMixed(new Uint8Array([0x80]));
      const bytesB = makeMixed(new Uint8Array([0x81]));
      const bytesStringLookalike = makeMixed('128');
      expect(bytesA.getUniqueIdentifier()).toBe('MixedIDEntity:Uint8Array[gA==]');
      expect(bytesA.getUniqueIdentifier()).not.toBe(bytesB.getUniqueIdentifier());
      expect(bytesA.getUniqueIdentifier()).not.toBe(bufA1.getUniqueIdentifier());
      expect(bytesA.getUniqueIdentifier()).not.toBe(bytesStringLookalike.getUniqueIdentifier());

      // Sub-second, cross-realm, and Invalid Date IDs stay distinct from each other and strings
      const dateA1 = makeMixed(new Date('2025-01-01T00:00:00.001Z'));
      const dateA2 = makeMixed(vm.runInNewContext('new Date("2025-01-01T00:00:00.001Z")'));
      const dateB = makeMixed(new Date('2025-01-01T00:00:00.002Z'));
      const dateEpoch = makeMixed(new Date(0));
      const dateLookalike = makeMixed('Date:0');
      const invalidDate = makeMixed(new Date(NaN));
      expect(dateA1.getUniqueIdentifier()).toBe(
        `MixedIDEntity:Date[${Date.parse('2025-01-01T00:00:00.001Z')}]`,
      );
      expect(dateA1.getUniqueIdentifier()).toBe(dateA2.getUniqueIdentifier());
      expect(dateA1.getUniqueIdentifier()).not.toBe(dateB.getUniqueIdentifier());
      expect(dateEpoch.getUniqueIdentifier()).toBe('MixedIDEntity:Date[0]');
      expect(dateEpoch.getUniqueIdentifier()).not.toBe(dateLookalike.getUniqueIdentifier());
      expect(invalidDate.getUniqueIdentifier()).toBe('MixedIDEntity:Date[NaN]');

      // Plain JSON objects, null-prototype objects, and arrays canonicalize and stay disjoint from strings
      const jsonA1 = makeMixed({ b: 2, a: 1 });
      const jsonA2 = makeMixed({ a: 1, b: 2 });
      const jsonB = makeMixed({ a: 1, b: 3 });
      const nullProto = makeMixed(Object.assign(Object.create(null), { a: 1 }));
      const arr = makeMixed([1, 2]);
      const jsonStringLookalike = makeMixed('{"a":1,"b":2}');
      expect(jsonA1.getUniqueIdentifier()).toBe('MixedIDEntity:JSON[{"a":1,"b":2}]');
      expect(jsonA1.getUniqueIdentifier()).toBe(jsonA2.getUniqueIdentifier());
      expect(jsonA1.getUniqueIdentifier()).not.toBe(jsonB.getUniqueIdentifier());
      expect(nullProto.getUniqueIdentifier()).toBe('MixedIDEntity:JSON[{"a":1}]');
      expect(arr.getUniqueIdentifier()).toBe('MixedIDEntity:JSON[[1,2]]');
      expect(jsonA1.getUniqueIdentifier()).not.toBe(jsonStringLookalike.getUniqueIdentifier());

      // Non-JSON null-prototype objects, custom classes, and symbols fall back cleanly without crashing
      const nullProtoNonJSON = makeMixed(Object.assign(Object.create(null), { a: NaN }));
      expect(nullProtoNonJSON.getUniqueIdentifier()).toBe('MixedIDEntity[[object Object]]');
      const symbolEntity = makeMixed(Symbol('tok'));
      expect(symbolEntity.getUniqueIdentifier()).toBe('MixedIDEntity[Symbol(tok)]');
      class CustomValueID {
        constructor(private readonly raw: string) {}
        toString(): string {
          return this.raw;
        }
      }
      expect(makeMixed(new CustomValueID('k1')).getUniqueIdentifier()).toBe('MixedIDEntity[k1]');

      // Subclasses overriding toString() still get distinct unique identifiers
      class CustomToStringEntity extends ReadonlyEntity<{ id: string }, 'id', ViewerContext> {
        override toString(): string {
          return 'constant-display-name';
        }
      }
      const custom1 = new CustomToStringEntity({
        viewerContext,
        id: '1',
        databaseFields: { id: '1' },
        selectedFields: { id: '1' },
      });
      const custom2 = new CustomToStringEntity({
        viewerContext,
        id: '2',
        databaseFields: { id: '2' },
        selectedFields: { id: '2' },
      });
      expect(custom1.toString()).toBe('constant-display-name');
      expect(custom1.getUniqueIdentifier()).toBe('CustomToStringEntity[1]');
      expect(custom1.getUniqueIdentifier()).not.toBe(custom2.getUniqueIdentifier());
    });
  });

  it('cannot be created without an ID', () => {
    const viewerContext = instance(mock(ViewerContext));
    const dataWithoutID = {};
    expect(() => {
      // eslint-disable-next-line no-new
      new SimpleTestEntity({
        viewerContext,
        id: undefined as any,
        databaseFields: dataWithoutID as any,
        selectedFields: dataWithoutID as any,
      });
    }).toThrow();
  });

  it('returns correct viewerContext from instantiation', () => {
    const viewerContext = instance(mock(ViewerContext));
    const data = {
      id: 'what',
    };
    const testEntity = new SimpleTestEntity({
      viewerContext,
      id: 'what',
      databaseFields: data,
      selectedFields: data,
    });
    expect(testEntity.getViewerContext()).toBe(viewerContext);
  });

  it('returns correct data for field getters', () => {
    const viewerContext = instance(mock(ViewerContext));
    const data = {
      id: 'what',
    };
    const testEntity = new SimpleTestEntity({
      viewerContext,
      id: 'what',
      databaseFields: data,
      selectedFields: data,
    });
    expect(testEntity.getField('id')).toEqual('what');
    expect(testEntity.getAllFields()).toEqual(data);
  });

  describe('associationLoader', () => {
    it('returns a new EnforcingEntityAssociationLoader', () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      const data = {
        id: 'what',
      };
      const testEntity = new SimpleTestEntity({
        viewerContext,
        id: 'what',
        databaseFields: data,
        selectedFields: data,
      });
      expect(testEntity.associationLoader()).toBeInstanceOf(EnforcingEntityAssociationLoader);
    });
  });

  describe('associationLoaderWithAuthorizationResults', () => {
    it('returns a new AuthorizationResultBasedEntityAssociationLoader', () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      const data = {
        id: 'what',
      };
      const testEntity = new SimpleTestEntity({
        viewerContext,
        id: 'what',
        databaseFields: data,
        selectedFields: data,
      });
      expect(testEntity.associationLoaderWithAuthorizationResults()).toBeInstanceOf(
        AuthorizationResultBasedEntityAssociationLoader,
      );
    });
  });

  describe('loader', () => {
    it('creates a new EnforcingEntityLoader', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      expect(SimpleTestEntity.loader(viewerContext)).toBeInstanceOf(EnforcingEntityLoader);
    });
  });

  describe('loaderWithAuthorizationResults', () => {
    it('creates a new AuthorizationResultBasedEntityLoader', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      expect(SimpleTestEntity.loaderWithAuthorizationResults(viewerContext)).toBeInstanceOf(
        AuthorizationResultBasedEntityLoader,
      );
    });
  });

  describe('invalidationUtils', () => {
    it('creates a new EntityInvalidationUtils', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      expect(SimpleTestEntity.invalidationUtils(viewerContext)).toBeInstanceOf(
        EntityInvalidationUtils,
      );
    });
  });
});
