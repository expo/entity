import { describe, expect, it, test } from '@jest/globals';

import { EntityConfiguration } from '../EntityConfiguration.ts';
import { RESERVED_ENTITY_COUNT_QUERY_ALIAS } from '../EntityDatabaseAdapter.ts';
import { EntityEdgeDeletionBehavior, EntityFieldDefinition } from '../EntityFieldDefinition.ts';
import {
  BufferField,
  DateField,
  JSONObjectField,
  StringArrayField,
  StringField,
  UUIDField,
} from '../EntityFields.ts';
import { CompositeFieldHolder } from '../internal/CompositeFieldHolder.ts';
import { TestEntity } from '../utils/__testfixtures__/TestEntity.ts';

describe(EntityConfiguration, () => {
  describe('when valid', () => {
    type BlahT = {
      id: string;
      cacheable: string;
      uniqueButNotCacheable: string;
    };

    type Blah2T = {
      id: string;
    };

    const blahEntityConfiguration = new EntityConfiguration<BlahT, 'id'>({
      idField: 'id',
      tableName: 'blah_table',
      schema: {
        id: new UUIDField({
          columnName: 'id',
          cache: false,
        }),
        cacheable: new StringField({
          columnName: 'cacheable',
          cache: true,
        }),
        uniqueButNotCacheable: new StringField({
          columnName: 'unique_but_not_cacheable',
        }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
      compositeFieldDefinitions: [
        { compositeField: ['id', 'cacheable'], cache: true },
        { compositeField: ['id', 'uniqueButNotCacheable'], cache: false },
      ],
    });

    it('returns correct fields', () => {
      expect(blahEntityConfiguration.idField).toEqual('id');
      expect(blahEntityConfiguration.tableName).toEqual('blah_table');
      expect(blahEntityConfiguration.databaseAdapterFlavor).toEqual('postgres');
      expect(blahEntityConfiguration.cacheAdapterFlavor).toEqual('redis');
      expect(blahEntityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders()).toEqual([
        new CompositeFieldHolder<BlahT, 'id'>(['id', 'cacheable']),
        new CompositeFieldHolder<BlahT, 'id'>(['id', 'uniqueButNotCacheable']),
      ]);
    });

    it('filters cacheable fields', () => {
      expect(blahEntityConfiguration.cacheableKeys).toEqual(new Set(['cacheable']));
    });

    it('correctly returns cacheable composite fields', () => {
      expect(
        blahEntityConfiguration.compositeFieldInfo.canCacheCompositeField(['id', 'cacheable']),
      ).toBe(true);
      expect(
        blahEntityConfiguration.compositeFieldInfo.canCacheCompositeField([
          'id',
          'uniqueButNotCacheable',
        ]),
      ).toBe(false);

      expect(() =>
        blahEntityConfiguration.compositeFieldInfo.canCacheCompositeField(['id']),
      ).toThrow('Composite field (id) not found in entity configuration');
    });

    it('validates composite fields', () => {
      expect(
        () =>
          new EntityConfiguration<BlahT, 'id'>({
            idField: 'id',
            tableName: 'blah_table',
            schema: {
              id: new UUIDField({
                columnName: 'id',
                cache: false,
              }),
              cacheable: new StringField({
                columnName: 'cacheable',
                cache: true,
              }),
              uniqueButNotCacheable: new StringField({
                columnName: 'unique_but_not_cacheable',
              }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
            compositeFieldDefinitions: [{ compositeField: ['id', 'id'], cache: true }],
          }),
      ).toThrow('Composite field must have unique sub-fields');

      expect(
        () =>
          new EntityConfiguration<BlahT, 'id'>({
            idField: 'id',
            tableName: 'blah_table',
            schema: {
              id: new UUIDField({
                columnName: 'id',
                cache: false,
              }),
              cacheable: new StringField({
                columnName: 'cacheable',
                cache: true,
              }),
              uniqueButNotCacheable: new StringField({
                columnName: 'unique_but_not_cacheable',
              }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
            compositeFieldDefinitions: [{ compositeField: ['id'], cache: true }],
          }),
      ).toThrow('Composite field must have at least two sub-fields');
    });

    it('accepts readonly arrays for inboundEdges and compositeFieldDefinitions', () => {
      const inboundEdges = [TestEntity] as const;
      const compositeFieldDefinitions = [
        { compositeField: ['id', 'cacheable'] as const, cache: true },
      ] as const;
      const configuration = new EntityConfiguration<BlahT, 'id'>({
        idField: 'id',
        tableName: 'blah_table',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: false }),
          cacheable: new StringField({ columnName: 'cacheable', cache: true }),
          uniqueButNotCacheable: new StringField({
            columnName: 'unique_but_not_cacheable',
          }),
        },
        inboundEdges,
        compositeFieldDefinitions,
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      expect(configuration.inboundEdges).toEqual([TestEntity]);
      expect(
        configuration.compositeFieldInfo.canCacheCompositeField(['id', 'cacheable'] as const),
      ).toBe(true);
      const holders = configuration.compositeFieldInfo.getAllCompositeFieldHolders();
      expect(configuration.compositeFieldInfo.getAllCompositeFieldHolders()).toBe(holders);
      expect(Object.isFrozen(holders)).toBe(true);
      const schemaKeys = configuration.schemaKeys;
      expect(configuration.schemaKeys).toBe(schemaKeys);
      expect(schemaKeys).toEqual(['id', 'cacheable', 'uniqueButNotCacheable']);
    });

    describe('cache key version', () => {
      it('defaults to 0', () => {
        const entityConfiguration = new EntityConfiguration<Blah2T, 'id'>({
          idField: 'id',
          tableName: 'blah',
          schema: {
            id: new UUIDField({
              columnName: 'id',
              cache: false,
            }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });
        expect(entityConfiguration.cacheKeyVersion).toEqual(0);
      });

      it('sets to custom version', () => {
        const entityConfiguration = new EntityConfiguration<Blah2T, 'id'>({
          idField: 'id',
          tableName: 'blah',
          schema: {
            id: new UUIDField({
              columnName: 'id',
              cache: false,
            }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
          cacheKeyVersion: 100,
        });
        expect(entityConfiguration.cacheKeyVersion).toEqual(100);
      });
    });
  });

  describe('validation', () => {
    describe('disallows keys of JS Object prototype for safety', () => {
      test.each([
        'constructor',
        '__defineGetter__',
        '__defineSetter__',
        'hasOwnProperty',
        '__lookupGetter__',
        '__lookupSetter__',
        'isPrototypeOf',
        'propertyIsEnumerable',
        'toString',
        'valueOf',
        '__proto__',
        'toLocaleString',
      ])('disallows %p as field key', (keyName) => {
        expect(
          () =>
            new EntityConfiguration<{ id: string }, 'id'>({
              idField: 'id',
              tableName: 'blah_table',
              schema: {
                id: new UUIDField({
                  columnName: 'id',
                  cache: false,
                }),
                [keyName]: new StringField({
                  columnName: 'any',
                }),
              },
              databaseAdapterFlavor: 'postgres',
              cacheAdapterFlavor: 'redis',
            }),
        ).toThrow(
          `Entity field name not allowed to prevent conflicts with standard Object prototype fields: ${keyName}`,
        );
      });
    });

    it('disallows RESERVED_ENTITY_COUNT_QUERY_ALIAS as a column name', () => {
      expect(
        () =>
          new EntityConfiguration<{ id: string; count: string }, 'id'>({
            idField: 'id',
            tableName: 'blah_table',
            schema: {
              id: new UUIDField({
                columnName: 'id',
                cache: false,
              }),
              count: new StringField({
                columnName: RESERVED_ENTITY_COUNT_QUERY_ALIAS,
              }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
      ).toThrow(
        `Entity field "count" has disallowed column name "${RESERVED_ENTITY_COUNT_QUERY_ALIAS}" which is reserved for count queries. Choose a different column name.`,
      );
    });

    it('disallows two fields with the same column name', () => {
      expect(
        () =>
          new EntityConfiguration<{ id: string; name: string }, 'id'>({
            idField: 'id',
            tableName: 'blah_table',
            schema: {
              id: new UUIDField({
                columnName: 'id',
                cache: false,
              }),
              name: new StringField({
                columnName: 'id',
              }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
      ).toThrow(
        'Entity fields "id" and "name" have the same column name "id", but a column can load into only one field. Choose a different column name for one of them.',
      );
    });

    it('disallows duplicate and unknown composite field definitions', () => {
      expect(
        () =>
          new EntityConfiguration<{ id: string; a: string; b: string }, 'id'>({
            idField: 'id',
            tableName: 'blah_table',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              a: new StringField({ columnName: 'a' }),
              b: new StringField({ columnName: 'b' }),
            },
            compositeFieldDefinitions: [
              { compositeField: ['a', 'b'], cache: true },
              { compositeField: ['b', 'a'], cache: false },
            ],
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
      ).toThrow('Duplicate composite field definition (b, a) in entity configuration');

      expect(
        () =>
          new EntityConfiguration<{ id: string; a: string }, 'id'>({
            idField: 'id',
            tableName: 'blah_table',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              a: new StringField({ columnName: 'a' }),
            },
            compositeFieldDefinitions: [{ compositeField: ['a', 'missing' as any], cache: false }],
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
      ).toThrow('composite field [a, missing] references unknown field "missing"');
    });

    it('disallows non-string or missing idField, symbol schema keys, and non-string composite members', () => {
      expect(
        () =>
          new EntityConfiguration<{ 1: Date }, 1>({
            idField: 1,
            tableName: 'numeric_id_table',
            schema: {
              1: new DateField<true>({ columnName: 'id', cache: false }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
      ).toThrow('idField must be a string field name, received number (1)');

      expect(
        () =>
          new EntityConfiguration<{ id: string }, 'id'>({
            idField: 'missing' as any,
            tableName: 'missing_id_table',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
      ).toThrow('idField references unknown field "missing"');

      const sym = Symbol('secret');
      expect(
        () =>
          new EntityConfiguration<{ id: string }, 'id'>({
            idField: 'id',
            tableName: 'symbol_schema_table',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              [sym]: new StringField({ columnName: 'sym' }),
            } as any,
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
      ).toThrow('schema contains symbol field key "Symbol(secret)"');

      expect(
        () =>
          new EntityConfiguration<{ id: string; a: string }, 'id'>({
            idField: 'id',
            tableName: 'numeric_comp_table',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              a: new StringField({ columnName: 'a' }),
            },
            compositeFieldDefinitions: [{ compositeField: ['id', 1 as any], cache: false }],
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
      ).toThrow('composite field [id, 1] must be a string field name, received number (1)');
    });

    it('disallows mutable fields as idField, cached keys, and associations while allowing uncached usage', () => {
      class CustomDateField extends DateField<false> {}
      class CustomMutableField extends EntityFieldDefinition<{ mutable: true }, boolean> {
        override readonly isMutableValue = true;
        protected validateInputValueInternal(value: { mutable: true }): boolean {
          return typeof value === 'object' && value !== null;
        }
      }

      for (const [label, createField] of [
        ['DateField', (opts: any): any => new DateField(opts)],
        ['BufferField', (opts: any): any => new BufferField(opts)],
        ['JSONObjectField', (opts: any): any => new JSONObjectField(opts)],
        ['StringArrayField', (opts: any): any => new StringArrayField(opts)],
        ['CustomDateField', (opts: any): any => new CustomDateField(opts)],
        ['CustomMutableField', (opts: any): any => new CustomMutableField(opts)],
      ] as const) {
        expect(
          () =>
            new EntityConfiguration<{ id: any }, 'id'>({
              idField: 'id',
              tableName: 'mutable_id_table',
              schema: {
                id: createField({ columnName: 'id', cache: false }),
              },
              databaseAdapterFlavor: 'postgres',
              cacheAdapterFlavor: 'redis',
            }),
        ).toThrow(`cannot use mutable field "id" (${label}) for idField`);

        expect(
          () =>
            new EntityConfiguration<{ id: string; value: any }, 'id'>({
              idField: 'id',
              tableName: 'mutable_cache_table',
              schema: {
                id: new UUIDField({ columnName: 'id', cache: true }),
                value: createField({ columnName: 'value', cache: true }),
              },
              databaseAdapterFlavor: 'postgres',
              cacheAdapterFlavor: 'redis',
            }),
        ).toThrow(`cannot cache mutable field "value" (${label})`);

        expect(
          () =>
            new EntityConfiguration<{ id: string; value: any }, 'id'>({
              idField: 'id',
              tableName: 'mutable_composite_table',
              schema: {
                id: new UUIDField({ columnName: 'id', cache: true }),
                value: createField({ columnName: 'value' }),
              },
              compositeFieldDefinitions: [{ compositeField: ['id', 'value'], cache: true }],
              databaseAdapterFlavor: 'postgres',
              cacheAdapterFlavor: 'redis',
            }),
        ).toThrow(`cannot use mutable field "value" (${label}) for composite field [id, value]`);

        expect(
          () =>
            new EntityConfiguration<{ id: string; ref: any }, 'id'>({
              idField: 'id',
              tableName: 'mutable_assoc_table',
              schema: {
                id: new UUIDField({ columnName: 'id', cache: true }),
                ref: createField({
                  columnName: 'ref',
                  association: {
                    associatedEntityClass: TestEntity,
                    edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
                  },
                }),
              },
              databaseAdapterFlavor: 'postgres',
              cacheAdapterFlavor: 'redis',
            }),
        ).toThrow(`cannot define an association on mutable field "ref" (${label})`);
      }

      // Regular uncached mutable fields and uncached composite fields (such as equality lookups
      // on (accountId, billingPeriodStart)) stay allowed
      expect(
        () =>
          new EntityConfiguration<
            { id: string; when: Date; token: Buffer; tags: string[]; meta: object },
            'id'
          >({
            idField: 'id',
            tableName: 'uncached_mutable_table',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              when: new DateField({ columnName: 'when' }),
              token: new BufferField({ columnName: 'token' }),
              tags: new StringArrayField({ columnName: 'tags' }),
              meta: new JSONObjectField({ columnName: 'meta' }),
            },
            compositeFieldDefinitions: [{ compositeField: ['id', 'when'], cache: false }],
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
      ).not.toThrow();
    });
  });
});
