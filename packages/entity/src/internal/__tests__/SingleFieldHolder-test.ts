import { describe, expect, it } from '@jest/globals';

import { SingleFieldValueHolder } from '../SingleFieldHolder.ts';

type TestFields = {
  id: string;
  str: string;
  at: Date;
  buf: Buffer;
  num: number;
};

describe(SingleFieldValueHolder, () => {
  it('round-trips strings, Dates, Buffers, and primitives without collisions', () => {
    const ts = new Date('2025-01-01T00:00:00.000Z');
    const buf = Buffer.from([1, 2, 3]);

    const dateHolder = new SingleFieldValueHolder<TestFields, 'at'>(ts);
    const bufHolder = new SingleFieldValueHolder<TestFields, 'buf'>(buf);
    const plainString = new SingleFieldValueHolder<TestFields, 'str'>('plain-id');
    const emptyString = new SingleFieldValueHolder<TestFields, 'str'>('');
    const numHolder = new SingleFieldValueHolder<TestFields, 'num'>(42);

    // Ordinary strings pass through untouched without allocating a prefix.
    expect(plainString.serialize()).toBe('plain-id');
    expect(emptyString.serialize()).toBe('');
    expect(numHolder.serialize()).toBe(42);

    // Distinct equal Date and Buffer instances serialize identically and preserve types.
    expect(dateHolder.serialize()).toBe(
      new SingleFieldValueHolder<TestFields, 'at'>(new Date(ts.getTime())).serialize(),
    );
    expect(bufHolder.serialize()).toBe(
      new SingleFieldValueHolder<TestFields, 'buf'>(Buffer.from([1, 2, 3])).serialize(),
    );

    const roundTrippedDate = SingleFieldValueHolder.deserialize<TestFields, 'at'>(
      dateHolder.serialize(),
    );
    expect(roundTrippedDate.fieldValue).toBeInstanceOf(Date);
    expect(roundTrippedDate.fieldValue.getTime()).toBe(ts.getTime());

    const roundTrippedBuf = SingleFieldValueHolder.deserialize<TestFields, 'buf'>(
      bufHolder.serialize(),
    );
    expect(Buffer.isBuffer(roundTrippedBuf.fieldValue)).toBe(true);
    expect(roundTrippedBuf.fieldValue.equals(buf)).toBe(true);

    // Strings starting with NUL never collide with Date/Buffer sentinels and round-trip losslessly.
    for (const tricky of ['\0', `\0d:${ts.getTime()}`, `\0b:${buf.toString('base64')}`, '\0s:x']) {
      const holder = new SingleFieldValueHolder<TestFields, 'str'>(tricky);
      expect(holder.serialize()).not.toBe(dateHolder.serialize());
      expect(holder.serialize()).not.toBe(bufHolder.serialize());
      expect(
        SingleFieldValueHolder.deserialize<TestFields, 'str'>(holder.serialize()).fieldValue,
      ).toBe(tricky);
    }
  });
});
