import { describe, expect, it } from '@jest/globals';

import { EntityConfiguration } from '../../EntityConfiguration.ts';
import {
  BufferField,
  DateField,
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
      name: '\0d:0',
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
