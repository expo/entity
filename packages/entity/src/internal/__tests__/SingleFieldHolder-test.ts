import { describe, expect, it } from '@jest/globals';

import { EntityConfiguration } from '../../EntityConfiguration.ts';
import {
  BufferField,
  DateField,
  IntField,
  JSONObjectField,
  StringField,
} from '../../EntityFields.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from '../SingleFieldHolder.ts';

type TestFields = {
  id: string;
  count: number;
  createdAt: Date;
  token: Buffer;
  metadata: Record<string, unknown>;
};

const configuration = new EntityConfiguration<TestFields, 'id'>({
  idField: 'id',
  tableName: 'single_field_holder_test',
  schema: {
    id: new StringField({ columnName: 'id', cache: true }),
    count: new IntField({ columnName: 'count', cache: true }),
    createdAt: new DateField({ columnName: 'created_at', cache: false }),
    token: new BufferField({ columnName: 'token', cache: false }),
    metadata: new JSONObjectField({ columnName: 'metadata', cache: false }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

function createCacheKeyParts<N extends keyof TestFields>(
  fieldName: N,
  fieldValue: TestFields[N],
): readonly string[] {
  return new SingleFieldHolder<TestFields, 'id', N>(fieldName).createCacheKeyPartsForLoadValue(
    configuration,
    new SingleFieldValueHolder<TestFields, N>(fieldValue),
  );
}

describe(SingleFieldHolder, () => {
  it('uses the plain value of strings and numbers in cache keys', () => {
    expect(createCacheKeyParts('id', 'plain')).toEqual(['id', 'plain']);
    expect(createCacheKeyParts('count', 42)).toEqual(['count', '42']);
  });

  it('gives equal Date and Buffer values the same cache key and different values different ones', () => {
    const date = new Date('2025-01-01T00:00:00.001Z');
    expect(createCacheKeyParts('createdAt', new Date(date))).toEqual(
      createCacheKeyParts('createdAt', date),
    );
    expect(createCacheKeyParts('createdAt', new Date('2025-01-01T00:00:00.002Z'))).not.toEqual(
      createCacheKeyParts('createdAt', date),
    );

    // Neither byte is valid UTF-8, so decoding them as text would make them equal
    expect(createCacheKeyParts('token', Buffer.from([0xfe]))).toEqual(
      createCacheKeyParts('token', Buffer.from([0xfe])),
    );
    expect(createCacheKeyParts('token', Buffer.from([0xfe]))).not.toEqual(
      createCacheKeyParts('token', Buffer.from([0xff])),
    );

    // Non-primitive encodings use 1-byte semantic 3-part keys so they stay disjoint from legacy
    // 2-part v4 keys while leaving all string keys (including strings starting with NUL) unchanged
    expect(createCacheKeyParts('createdAt', new Date(1))).toEqual(['created_at', 'D', '1']);
    expect(createCacheKeyParts('token', Buffer.from('a'))).toEqual(['token', 'B', 'YQ==']);
    expect(createCacheKeyParts('metadata', { b: 2, a: 1 })).toEqual([
      'metadata',
      'J',
      '{"a":1,"b":2}',
    ]);
    expect(createCacheKeyParts('id', '\0B:YQ==')).toEqual(['id', '\0B:YQ==']);
  });
});

describe(SingleFieldValueHolder, () => {
  it.each(['', 'plain', 0, 42, NaN, Infinity, true, false, 1n])(
    'serializes %p to itself',
    (value) => {
      const serialized = new SingleFieldValueHolder<Record<string, any>, string>(value).serialize();
      expect(serialized).toBe(value);
      expect(SingleFieldValueHolder.deserialize(serialized).fieldValue).toBe(value);
    },
  );

  it.each([
    new Date('2025-01-01T00:00:00.123Z'),
    new Date(0),
    new Date(-1),
    new Date(NaN),
    Buffer.alloc(0),
    Buffer.from([0x00, 0xfe, 0xff]),
  ])('serializes %j by value and restores its type', (value) => {
    const copy = value instanceof Date ? new Date(value) : Buffer.from(value);
    const serialized = new SingleFieldValueHolder<Record<string, any>, string>(value).serialize();
    expect(new SingleFieldValueHolder<Record<string, any>, string>(copy).serialize()).toBe(
      serialized,
    );

    const restoredValue = SingleFieldValueHolder.deserialize(serialized).fieldValue;
    expect(restoredValue).toBeInstanceOf(value.constructor);
    expect(restoredValue.valueOf()).toEqual(value.valueOf());
  });

  it('keeps strings that look like serialized values distinct from them', () => {
    for (const lookalike of ['\0', '\0s:plain', '\0D:0', '\0B:AQID']) {
      const serialized = new SingleFieldValueHolder(lookalike).serialize();
      expect(serialized).not.toBe(lookalike);
      expect(SingleFieldValueHolder.deserialize(serialized).fieldValue).toBe(lookalike);
    }

    for (const invalidTag of ['\0x:foo', '\0sX']) {
      expect(() => SingleFieldValueHolder.deserialize(invalidTag as any)).toThrow('tag is unknown');
    }
  });

  it('treats NaN and equal Date or Buffer instances as equal', () => {
    expect(SingleFieldValueHolder.areValuesEqual(NaN, NaN)).toBe(true);
    expect(SingleFieldValueHolder.areValuesEqual(NaN, 0)).toBe(false);
    expect(SingleFieldValueHolder.areValuesEqual(new Date(1), new Date(1))).toBe(true);
    expect(SingleFieldValueHolder.areValuesEqual(new Date(1), new Date(2))).toBe(false);
    expect(SingleFieldValueHolder.areValuesEqual(new Date(NaN), new Date(NaN))).toBe(true);
    expect(SingleFieldValueHolder.areValuesEqual(Buffer.from([1]), Buffer.from([1]))).toBe(true);
    expect(SingleFieldValueHolder.areValuesEqual(Buffer.from([1]), Buffer.from([2]))).toBe(false);
    expect(SingleFieldValueHolder.areValuesEqual({ a: 1 }, { a: 1 })).toBe(false);

    class TaggedBuffer extends Buffer {
      override toString(): string {
        return 'tagged';
      }
    }
    const subclassA = Object.setPrototypeOf(Buffer.from([1]), TaggedBuffer.prototype);
    const subclassB = Object.setPrototypeOf(Buffer.from([2]), TaggedBuffer.prototype);
    expect(SingleFieldValueHolder.areValuesEqual(subclassA, subclassB)).toBe(true);
    expect(SingleFieldValueHolder.areValuesEqual(subclassA, Buffer.from([1]))).toBe(false);

    // Own overrides, subclasses, and forwarding proxies follow serialized key equality
    const plainBuf = Buffer.from([1]);
    const customBuf = Object.assign(Buffer.from([1]), { toString: () => 'Ag==' });
    expect(SingleFieldValueHolder.serializeValue(customBuf)).not.toBe(
      SingleFieldValueHolder.serializeValue(plainBuf),
    );
    expect(SingleFieldValueHolder.areValuesEqual(customBuf, plainBuf)).toBe(false);

    const forwardingProxy = new Proxy(plainBuf, {
      get(target, prop, receiver) {
        if (prop === 'toString') {
          return target.toString.bind(target);
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(SingleFieldValueHolder.serializeValue(forwardingProxy)).toBe(
      SingleFieldValueHolder.serializeValue(plainBuf),
    );
    expect(SingleFieldValueHolder.areValuesEqual(forwardingProxy, plainBuf)).toBe(true);

    const base64SliceBuf = Object.assign(Buffer.from([1]), { base64Slice: () => 'Ag==' });
    expect(SingleFieldValueHolder.areValuesEqual(base64SliceBuf, plainBuf)).toBe(
      SingleFieldValueHolder.serializeValue(base64SliceBuf) ===
        SingleFieldValueHolder.serializeValue(plainBuf),
    );

    const brokenDateProxy = new Proxy(new Date(1), {});
    expect(() => SingleFieldValueHolder.areValuesEqual(brokenDateProxy, brokenDateProxy)).toThrow(
      TypeError,
    );
    expect(() => SingleFieldValueHolder.areValuesEqual(brokenDateProxy, null)).toThrow(TypeError);
  });
});
