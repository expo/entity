import { describe, expect, it } from '@jest/globals';

import { EntityConfiguration } from '../../EntityConfiguration.ts';
import {
  BooleanField,
  BufferField,
  DateField,
  IntField,
  JSONObjectField,
  StringArrayField,
  StringField,
} from '../../EntityFields.ts';
import { CompositeFieldHolder, CompositeFieldValueHolder } from '../CompositeFieldHolder.ts';

type TestFields = {
  id: string;
  field1: string;
  field2: string;
};

describe(CompositeFieldHolder, () => {
  it('is order-agnostic for serialization', () => {
    const compositeFieldHolder = new CompositeFieldHolder<TestFields, 'id'>(['field1', 'field2']);
    const compositeFieldHolder2 = new CompositeFieldHolder<TestFields, 'id'>(['field2', 'field1']);

    expect(compositeFieldHolder.serialize()).toEqual(compositeFieldHolder2.serialize());
  });

  it('returns null when any composite member is missing or nullish on partial field objects', () => {
    const compositeFieldHolder = new CompositeFieldHolder<TestFields, 'id'>(['field1', 'field2']);

    expect(
      compositeFieldHolder.extractCompositeFieldValueHolderFromObjectFields({} as TestFields),
    ).toBeNull();
    expect(
      compositeFieldHolder.extractCompositeFieldValueHolderFromObjectFields({
        field1: 'value',
      } as TestFields),
    ).toBeNull();
    expect(
      compositeFieldHolder.extractCompositeFieldValueHolderFromObjectFields({
        field1: 'value',
        field2: null,
      } as unknown as TestFields),
    ).toBeNull();
  });

  it('gives different Date and Buffer values different cache keys', () => {
    type CacheKeyTestFields = { id: string; createdAt: Date; token: Buffer };
    const configuration = new EntityConfiguration<CacheKeyTestFields, 'id'>({
      idField: 'id',
      tableName: 'composite_field_holder_test',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        createdAt: new DateField({ columnName: 'created_at' }),
        token: new BufferField({ columnName: 'token' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
      compositeFieldDefinitions: [{ compositeField: ['createdAt', 'token'], cache: true }],
    });
    const compositeFieldHolder = new CompositeFieldHolder<CacheKeyTestFields, 'id'>([
      'createdAt',
      'token',
    ]);
    const createCacheKeyParts = (createdAt: string, tokenByte: number): readonly string[] =>
      compositeFieldHolder.createCacheKeyPartsForLoadValue(
        configuration,
        compositeFieldHolder.getLoadValueForObject({
          id: '1',
          createdAt: new Date(createdAt),
          token: Buffer.from([tokenByte]),
        })!,
      );

    const cacheKeyParts = createCacheKeyParts('2025-01-01T00:00:00.001Z', 0xfe);
    expect(createCacheKeyParts('2025-01-01T00:00:00.001Z', 0xfe)).toEqual(cacheKeyParts);
    expect(createCacheKeyParts('2025-01-01T00:00:00.002Z', 0xfe)).not.toEqual(cacheKeyParts);
    expect(createCacheKeyParts('2025-01-01T00:00:00.001Z', 0xff)).not.toEqual(cacheKeyParts);
  });

  it('gives equal nested JSON and array values canonical keys and different values different ones', () => {
    type JSONCompositeFields = {
      id: string;
      metadata: Record<string, unknown>;
      tags: string[];
    };
    const configuration = new EntityConfiguration<JSONCompositeFields, 'id'>({
      idField: 'id',
      tableName: 'composite_json_test',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        metadata: new JSONObjectField({ columnName: 'metadata' }),
        tags: new StringArrayField({ columnName: 'tags' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
      compositeFieldDefinitions: [{ compositeField: ['metadata', 'tags'], cache: true }],
    });
    const holder = new CompositeFieldHolder<JSONCompositeFields, 'id'>(['metadata', 'tags']);
    const first = holder.getLoadValueForObject({
      id: '1',
      metadata: { b: [{ y: 1, x: 0 }], a: new Date(0) },
      tags: ['a', 'b'],
    })!;
    const reordered = holder.getLoadValueForObject({
      id: '1',
      metadata: { a: new Date(0), b: [{ x: 0, y: 1 }] },
      tags: ['a', 'b'],
    })!;
    const differentObject = holder.getLoadValueForObject({
      id: '1',
      metadata: { a: new Date(0), b: [{ x: 0, y: 2 }] },
      tags: ['a', 'b'],
    })!;
    const differentTags = holder.getLoadValueForObject({
      id: '1',
      metadata: { a: new Date(0), b: [{ x: 0, y: 1 }] },
      tags: ['a,b'],
    })!;

    expect(first.serialize()).toBe(reordered.serialize());
    expect(first.serialize()).not.toBe(differentObject.serialize());
    expect(holder.createCacheKeyPartsForLoadValue(configuration, first)).toEqual(
      holder.createCacheKeyPartsForLoadValue(configuration, reordered),
    );
    expect(holder.createCacheKeyPartsForLoadValue(configuration, first)).not.toEqual(
      holder.createCacheKeyPartsForLoadValue(configuration, differentObject),
    );
    expect(holder.createCacheKeyPartsForLoadValue(configuration, first)).not.toEqual(
      holder.createCacheKeyPartsForLoadValue(configuration, differentTags),
    );
    // Typed composite encodings pack column names and 1-byte tagged values into a single-encoded
    // 3-part key so they cannot collide with legacy even (2k) keys or across multi-char delimiters
    const parts = holder.createCacheKeyPartsForLoadValue(configuration, first);
    expect(parts).toEqual([
      't',
      '["metadata","tags"]',
      '[["J",{"a":"1970-01-01T00:00:00.000Z","b":[{"x":0,"y":1}]}],["J",["a","b"]]]',
    ]);
  });

  it('encodes all primitive and typed member kinds cleanly in typed composite keys', () => {
    type AllKindsFields = {
      id: string;
      createdAt: Date;
      token: Buffer;
      label: string;
      count: number;
      active: boolean;
      big: bigint;
    };
    const configuration = new EntityConfiguration<AllKindsFields, 'id'>({
      idField: 'id',
      tableName: 'all_kinds_comp',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        createdAt: new DateField({ columnName: 'created_at' }),
        token: new BufferField({ columnName: 'token' }),
        label: new StringField({ columnName: 'label' }),
        count: new IntField({ columnName: 'count' }),
        active: new BooleanField({ columnName: 'active' }),
        big: new StringField({ columnName: 'big' }) as any,
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
      compositeFieldDefinitions: [
        { compositeField: ['createdAt', 'token', 'label', 'count', 'active', 'big'], cache: true },
      ],
    });
    const holder = new CompositeFieldHolder<AllKindsFields, 'id'>([
      'createdAt',
      'token',
      'label',
      'count',
      'active',
      'big',
    ]);
    const parts = holder.createCacheKeyPartsForLoadValue(
      configuration,
      holder.getLoadValueForObject({
        id: '1',
        createdAt: new Date(1),
        token: Buffer.from('a'),
        label: 'hi',
        count: 42,
        active: true,
        big: 9n,
      })!,
    );
    expect(parts).toEqual([
      't',
      '["active","big","count","created_at","label","token"]',
      '[["b",true],["i","9"],["n","42"],["D","1"],["s","hi"],["B","YQ=="]]',
    ]);
  });

  it('prevents composite collisions under multi-character delimiters like "00"', () => {
    type DateStringCompositeFields = { id: string; createdAt: Date; label: string };
    const configuration = new EntityConfiguration<DateStringCompositeFields, 'id'>({
      idField: 'id',
      tableName: 'date_str_comp',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        createdAt: new DateField({ columnName: 'created_at' }),
        label: new StringField({ columnName: 'label' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
      compositeFieldDefinitions: [{ compositeField: ['createdAt', 'label'], cache: true }],
    });
    const holder = new CompositeFieldHolder<DateStringCompositeFields, 'id'>([
      'createdAt',
      'label',
    ]);
    const joinWith = (parts: readonly string[], delim: string): string =>
      parts.map((p) => p.replaceAll('\\', '\\\\').replaceAll(delim, `\\${delim}`)).join(delim);
    const keyA = joinWith(
      holder.createCacheKeyPartsForLoadValue(
        configuration,
        holder.getLoadValueForObject({ id: '1', createdAt: new Date(1), label: '0X' })!,
      ),
      '00',
    );
    const keyB = joinWith(
      holder.createCacheKeyPartsForLoadValue(
        configuration,
        holder.getLoadValueForObject({ id: '2', createdAt: new Date(10), label: 'X' })!,
      ),
      '00',
    );
    expect(keyA).not.toBe(keyB);
  });

  it('keeps plain-string composite cache keys unchanged and separates string values from JSON arrays', () => {
    type PlainCompositeFields = { id: string; a: string; b: string };
    const plainConfig = new EntityConfiguration<PlainCompositeFields, 'id'>({
      idField: 'id',
      tableName: 'plain_comp',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        a: new StringField({ columnName: 'a' }),
        b: new StringField({ columnName: 'b' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
      compositeFieldDefinitions: [{ compositeField: ['a', 'b'], cache: true }],
    });
    const plainHolder = new CompositeFieldHolder<PlainCompositeFields, 'id'>(['a', 'b']);
    expect(
      plainHolder.createCacheKeyPartsForLoadValue(
        plainConfig,
        plainHolder.getLoadValueForObject({ id: '1', a: 'x', b: 'y' })!,
      ),
    ).toEqual(['a', 'b', 'x', 'y']);

    type MixedCompositeFields = { id: string; token: Buffer; payload: unknown };
    const mixedConfig = new EntityConfiguration<MixedCompositeFields, 'id'>({
      idField: 'id',
      tableName: 'mixed_comp',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        token: new BufferField({ columnName: 'token' }),
        payload: new JSONObjectField({ columnName: 'payload' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
      compositeFieldDefinitions: [{ compositeField: ['token', 'payload'], cache: true }],
    });
    const mixedHolder = new CompositeFieldHolder<MixedCompositeFields, 'id'>(['token', 'payload']);
    const withString = mixedHolder.createCacheKeyPartsForLoadValue(
      mixedConfig,
      mixedHolder.getLoadValueForObject({ id: '1', token: Buffer.from('a'), payload: '["a"]' })!,
    );
    const withArray = mixedHolder.createCacheKeyPartsForLoadValue(
      mixedConfig,
      mixedHolder.getLoadValueForObject({ id: '1', token: Buffer.from('a'), payload: ['a'] })!,
    );
    expect(withString).not.toEqual(withArray);
  });
});

describe(CompositeFieldValueHolder, () => {
  it('is order-agnostic for serialization', () => {
    const compositeFieldValueHolder = new CompositeFieldValueHolder({
      field1: 'value1',
      field2: 'value2',
    });
    const compositeFieldValueHolder2 = new CompositeFieldValueHolder({
      field2: 'value2',
      field1: 'value1',
    });

    expect(compositeFieldValueHolder.serialize()).toEqual(compositeFieldValueHolder2.serialize());
  });

  it('restores the type and value of each field', () => {
    const compositeFieldValue = {
      name: '\0D:0',
      count: 1,
      isActive: false,
      createdAt: new Date('2025-01-01T00:00:00.123Z'),
      token: Buffer.from([0x00, 0xfe, 0xff]),
    };
    const serialized = new CompositeFieldValueHolder(compositeFieldValue).serialize();
    expect(CompositeFieldValueHolder.deserialize(serialized).compositeFieldValue).toEqual(
      compositeFieldValue,
    );
  });
});
