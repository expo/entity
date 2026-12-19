import { describe, expect, it } from '@jest/globals';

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

  it('preserves Date and Buffer types across serialize/deserialize', () => {
    type RichFields = {
      id: string;
      at: Date;
      token: Buffer;
    };

    const ts = new Date('2025-01-01T00:00:00.000Z');
    const buf = Buffer.from([1, 2, 3]);
    const original = new CompositeFieldValueHolder<RichFields, readonly ['at', 'token']>({
      at: ts,
      token: buf,
    });
    const roundTripped = CompositeFieldValueHolder.deserialize<
      RichFields,
      readonly ['at', 'token']
    >(original.serialize());

    expect(roundTripped.compositeFieldValue.at).toBeInstanceOf(Date);
    expect((roundTripped.compositeFieldValue.at as Date).getTime()).toBe(ts.getTime());
    expect(Buffer.isBuffer(roundTripped.compositeFieldValue.token)).toBe(true);
    expect((roundTripped.compositeFieldValue.token as Buffer).equals(buf)).toBe(true);
    expect(roundTripped.serialize()).toBe(original.serialize());
  });
});
