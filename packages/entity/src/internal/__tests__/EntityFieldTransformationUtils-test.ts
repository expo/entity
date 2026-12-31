import { describe, expect, it } from '@jest/globals';

import { EntityConfiguration } from '../../EntityConfiguration.ts';
import { StringField, UUIDField } from '../../EntityFields.ts';
import {
  getDatabaseFieldForEntityField,
  isSchemaOnlyFieldsObject,
  transformCacheObjectToFields,
  transformDatabaseObjectToFields,
  transformFieldsToCacheObject,
  transformFieldsToDatabaseObject,
  transformPartialDatabaseObjectToFields,
} from '../EntityFieldTransformationUtils.ts';

type BlahT = {
  id: string;
  cacheable: string;
  uniqueButNotCacheable: string;
  transformRead: string;
  transformWrite: string;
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
    transformRead: new StringField({
      columnName: 'transform_read',
    }),
    transformWrite: new StringField({
      columnName: 'transform_write',
    }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

describe(isSchemaOnlyFieldsObject, () => {
  it('accepts only objects read from a database or cache without fields that the schema lacks', () => {
    const databaseFields = transformDatabaseObjectToFields(blahEntityConfiguration, new Map(), {
      id: 'blah',
      who: 'why',
    });
    const cacheFields = transformCacheObjectToFields(blahEntityConfiguration, new Map(), {
      id: 'blah',
    });
    const cacheFieldsWithUnknownField = transformCacheObjectToFields(
      blahEntityConfiguration,
      new Map(),
      { id: 'blah', unknownField: 'who' },
    );

    expect(isSchemaOnlyFieldsObject(blahEntityConfiguration, databaseFields)).toBe(true);
    expect(isSchemaOnlyFieldsObject(blahEntityConfiguration, cacheFields)).toBe(true);
    expect(isSchemaOnlyFieldsObject(blahEntityConfiguration, cacheFieldsWithUnknownField)).toBe(
      false,
    );
    expect(isSchemaOnlyFieldsObject(blahEntityConfiguration, { ...databaseFields })).toBe(false);
  });
});

describe(getDatabaseFieldForEntityField, () => {
  it('returns correct mapping', () => {
    expect(getDatabaseFieldForEntityField(blahEntityConfiguration, 'cacheable')).toEqual(
      'cacheable',
    );
    expect(
      getDatabaseFieldForEntityField(blahEntityConfiguration, 'uniqueButNotCacheable'),
    ).toEqual('unique_but_not_cacheable');
  });
});

describe(transformDatabaseObjectToFields, () => {
  it('leaves out unknown fields but keeps null and undefined values', () => {
    expect(
      transformDatabaseObjectToFields(blahEntityConfiguration, new Map(), {
        id: 'blah',
        unique_but_not_cacheable: 'wat',
        cacheable: null,
        transform_read: undefined,
        who: 'why',
      }),
    ).toStrictEqual({
      id: 'blah',
      uniqueButNotCacheable: 'wat',
      cacheable: null,
      transformRead: undefined,
    });
  });

  it('does field read transformation', () => {
    const fieldTransformMap = new Map([
      [
        StringField.name,
        {
          read: (val: any) => `${val}-read-transformed`,
        },
      ],
    ]);

    expect(
      transformDatabaseObjectToFields(blahEntityConfiguration, fieldTransformMap, {
        transform_read: 'wat',
      }),
    ).toEqual({
      transformRead: 'wat-read-transformed',
    });
  });
});

describe(transformPartialDatabaseObjectToFields, () => {
  it('transforms own enumerable and non-enumerable known columns, skips unknown and inherited ones, and does not mark the result as a full row', () => {
    const fieldTransformMap = new Map([
      [
        StringField.name,
        {
          read: (val: any) => `${val}-read`,
        },
      ],
    ]);
    const databaseObject = Object.assign(Object.create({ id: 'inherited' }), {
      transform_read: 'wat',
      unknown_col: 'ignored',
    });
    Object.defineProperty(databaseObject, 'transform_write', {
      value: 'hidden',
      enumerable: false,
    });

    const transformed = transformPartialDatabaseObjectToFields(
      blahEntityConfiguration,
      fieldTransformMap,
      databaseObject,
    );
    expect(transformed).toStrictEqual({
      transformRead: 'wat-read',
      transformWrite: 'hidden-read',
    });
    expect(isSchemaOnlyFieldsObject(blahEntityConfiguration, transformed as BlahT)).toBe(false);
  });
});

describe(transformFieldsToDatabaseObject, () => {
  it('transforms fields', () => {
    expect(
      transformFieldsToDatabaseObject(blahEntityConfiguration, new Map(), {
        id: 'blah',
        cacheable: 'wat',
        uniqueButNotCacheable: 'wat',
      }),
    ).toEqual({
      id: 'blah',
      cacheable: 'wat',
      unique_but_not_cacheable: 'wat',
    });
  });

  it('does field write transformation', () => {
    const fieldTransformMap = new Map([
      [
        StringField.name,
        {
          write: (val: string) => `${val}-write-transformed`,
        },
      ],
    ]);

    expect(
      transformFieldsToDatabaseObject(blahEntityConfiguration, fieldTransformMap, {
        transformWrite: 'wat',
      }),
    ).toEqual({
      transform_write: 'wat-write-transformed',
    });
  });

  it('throws for fields that the schema lacks', () => {
    expect(() =>
      transformFieldsToDatabaseObject(blahEntityConfiguration, new Map(), {
        unknownField: 'who',
      } as any),
    ).toThrow('must be database key for field: unknownField');
  });
});

describe(transformCacheObjectToFields, () => {
  it('does field read transformation, keeping unknown fields for cache version inconsistencies', () => {
    const fieldTransformMap = new Map([
      [
        StringField.name,
        {
          read: (val: any) => `${val}-read-transformed-cache`,
        },
      ],
    ]);

    expect(
      transformCacheObjectToFields(blahEntityConfiguration, fieldTransformMap, {
        id: 'hello',
        transformRead: 'wat',
        unknownField: 'who',
      }),
    ).toEqual({
      id: 'hello',
      transformRead: 'wat-read-transformed-cache',
      unknownField: 'who',
    });
  });
});

describe(transformFieldsToCacheObject, () => {
  it('does field write transformation, keeping unknown fields at runtime for cache version inconsistencies', () => {
    const fieldTransformMap = new Map([
      [
        StringField.name,
        {
          write: (val: string) => `${val}-write-transformed-cache`,
        },
      ],
    ]);

    expect(
      transformFieldsToCacheObject(blahEntityConfiguration, fieldTransformMap, {
        id: 'hello',
        transformWrite: 'wat',
        unknownField: 'who',
      } as any),
    ).toEqual({
      id: 'hello',
      transformWrite: 'wat-write-transformed-cache',
      unknownField: 'who',
    });
  });
});
