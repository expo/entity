import { describe, expect, it, test } from '@jest/globals';
import { v1 as uuidv1, v3 as uuidv3, v4 as uuidv4, v5 as uuidv5, v7 as uuidv7 } from 'uuid';

import {
  EntityFieldDefinition,
  NonCacheableEntityFieldDefinition,
} from '../EntityFieldDefinition.ts';
import {
  BooleanField,
  BufferField,
  DateField,
  EnumField,
  FloatField,
  IntField,
  JSONObjectField,
  StrictEnumField,
  StringArrayField,
  StringField,
  UUIDField,
} from '../EntityFields.ts';
import { describeFieldTestCase } from '../utils/__testfixtures__/describeFieldTestCase.ts';

class TestFieldDefinition extends EntityFieldDefinition<string, false> {
  protected validateInputValueInternal(value: string): boolean {
    return value === 'helloworld';
  }
}

describe(EntityFieldDefinition, () => {
  it('returns correct column name and defaults cache to false', () => {
    const fieldDefinition1 = new TestFieldDefinition({ columnName: 'wat' });
    expect(fieldDefinition1.columnName).toEqual('wat');
    expect(fieldDefinition1.cache).toEqual(false);

    const fieldDefinition2 = new TestFieldDefinition({ columnName: 'wat', cache: true });
    expect(fieldDefinition2.columnName).toEqual('wat');
    expect(fieldDefinition2.cache).toEqual(true);
  });

  test('validator returns true when value is null', () => {
    const fieldDefinition = new TestFieldDefinition({ columnName: 'wat', cache: true });
    expect(fieldDefinition.validateInputValue(null)).toBe(true);
  });

  test('validator returns true when value is undefined', () => {
    const fieldDefinition = new TestFieldDefinition({ columnName: 'wat', cache: true });
    expect(fieldDefinition.validateInputValue(undefined)).toBe(true);
  });

  test('validator returns false when value is invalid', () => {
    const fieldDefinition = new TestFieldDefinition({ columnName: 'wat', cache: true });
    expect(fieldDefinition.validateInputValue('nothelloworld')).toBe(false);
  });

  test('validator returns true when value is valid', () => {
    const fieldDefinition = new TestFieldDefinition({ columnName: 'wat', cache: true });
    expect(fieldDefinition.validateInputValue('helloworld')).toBe(true);
  });
});

describe(NonCacheableEntityFieldDefinition, () => {
  test.each([
    // @ts-expect-error cache cannot be true
    [DateField, () => new DateField({ columnName: 'wat', cache: true })],
    // @ts-expect-error cache cannot be true
    [BufferField, () => new BufferField({ columnName: 'wat', cache: true })],
    // @ts-expect-error cache cannot be true
    [StringArrayField, () => new StringArrayField({ columnName: 'wat', cache: true })],
    // @ts-expect-error cache cannot be true
    [JSONObjectField, () => new JSONObjectField({ columnName: 'wat', cache: true })],
  ])('disallows caching %p', (fieldClass, createCachedField) => {
    expect(createCachedField).toThrow(
      `${fieldClass.name} for column "wat" cannot be cached because its values do not form unique cache keys. Set \`cache: false\` in its options.`,
    );
  });
});

describeFieldTestCase(new StringField({ columnName: 'wat' }), ['hello', ''], [1, true, {}, [[]]]);
describeFieldTestCase(
  new UUIDField({ columnName: 'wat' }),
  [uuidv1(), uuidv3('wat', uuidv3.DNS), uuidv4(), uuidv5('wat', uuidv5.DNS), uuidv7()],
  [uuidv4().replace('-', ''), '', 'hello', uuidv4().toUpperCase()],
);
describeFieldTestCase(new DateField({ columnName: 'wat' }), [new Date()], [Date.now()]);
describeFieldTestCase(new BooleanField({ columnName: 'wat' }), [true, false], [0, 1, '']);
describeFieldTestCase(new IntField({ columnName: 'wat' }), [1], ['1', 0.5, true]);
describeFieldTestCase(new FloatField({ columnName: 'wat' }), [1, 0.5, -0.5], ['1']);
describeFieldTestCase(
  new StringArrayField({ columnName: 'wat' }),
  [[['what']] as any, [[]] as any], // jest test cases need extra wrapping array
  ['hello'],
);
describeFieldTestCase(new JSONObjectField({ columnName: 'wat' }), [{}], [true, 'hello']);
describeFieldTestCase(new EnumField({ columnName: 'wat' }), ['hello', 1], [true]);

enum TestEnum {
  HELLO = 'world',
  WHO = 'wat',
}

enum NumericTestEnum {
  ADMIN,
  USER,
}

describeFieldTestCase(
  new StrictEnumField({ columnName: 'wat', enum: TestEnum }),
  [TestEnum.HELLO, TestEnum.WHO, 'world'],
  ['what', 1, true],
);

describeFieldTestCase(
  new StrictEnumField({ columnName: 'wat', enum: NumericTestEnum }),
  [NumericTestEnum.ADMIN, NumericTestEnum.USER],
  ['ADMIN', 'USER', 2, true],
);

describeFieldTestCase(
  new BufferField({ columnName: 'wat' }),
  [Buffer.from('hello')],
  ['hello', 1, true],
);
