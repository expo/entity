import { describe, expect, it, test } from '@jest/globals';

import type {
  EntityCacheableFieldKey,
  EntityCompositeFieldDefinition,
} from '../EntityConfiguration.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { RESERVED_ENTITY_COUNT_QUERY_ALIAS } from '../EntityDatabaseAdapter.ts';
import {
  BooleanField,
  BufferField,
  DateField,
  IntField,
  JSONObjectField,
  StringArrayField,
  StringField,
  UUIDField,
} from '../EntityFields.ts';
import { CompositeFieldHolder } from '../internal/CompositeFieldHolder.ts';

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

    describe('cached composite fields', () => {
      type TestFields = {
        id: string & { readonly __brand: 'ID' };
        nullableNumber: number | null;
        optionalBoolean?: boolean;
        bigint: bigint;
        any: any;
        date: Date;
        nullableBuffer: Buffer | null;
        readonlyStringArray: readonly string[];
        stringOrObject: string | object;
        unknown: unknown;
      };

      const createConfiguration = (
        compositeFieldDefinition: EntityCompositeFieldDefinition<TestFields>,
      ): EntityConfiguration<TestFields, 'id'> =>
        new EntityConfiguration<TestFields, 'id'>({
          idField: 'id',
          tableName: 'blah_table',
          schema: {
            id: new UUIDField({ columnName: 'id', cache: true }),
            nullableNumber: new IntField({ columnName: 'nullable_number' }),
            optionalBoolean: new BooleanField({ columnName: 'optional_boolean' }),
            bigint: new IntField({ columnName: 'bigint' }),
            any: new StringField({ columnName: 'any' }),
            date: new DateField({ columnName: 'date' }),
            nullableBuffer: new BufferField({ columnName: 'nullable_buffer' }),
            readonlyStringArray: new StringArrayField({ columnName: 'readonly_string_array' }),
            stringOrObject: new JSONObjectField({ columnName: 'string_or_object' }),
            unknown: new JSONObjectField({ columnName: 'unknown' }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
          compositeFieldDefinitions: [compositeFieldDefinition],
        });

      it('allows fields with primitive types', () => {
        // Type checking fails if a key is missing or if a field with a non-primitive type is a key
        const cacheableFields: Record<EntityCacheableFieldKey<TestFields>, true> = {
          id: true,
          nullableNumber: true,
          optionalBoolean: true,
          bigint: true,
          any: true,
        };
        const compositeField = Object.keys(
          cacheableFields,
        ) as EntityCacheableFieldKey<TestFields>[];

        const { compositeFieldInfo } = createConfiguration({ compositeField, cache: true });
        expect(compositeFieldInfo.canCacheCompositeField(compositeField)).toBe(true);
      });

      it('disallows fields with non-primitive types', () => {
        expect(() =>
          // @ts-expect-error date cannot be part of a cached composite field
          createConfiguration({ compositeField: ['id', 'date'], cache: true }),
        ).toThrow(
          'Composite field (id,date) cannot be cached because the values of field "date" of type DateField do not form unique cache keys. Set `cache: false` on this composite field definition.',
        );

        const { compositeFieldInfo } = createConfiguration({
          compositeField: ['id', 'date'],
          cache: false,
        });
        expect(compositeFieldInfo.canCacheCompositeField(['id', 'date'])).toBe(false);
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
  });
});
