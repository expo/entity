import { describeFieldTestCase } from '@expo/entity-testing-utils';
import { expect, test } from '@jest/globals';

import { BigIntField, JSONArrayField, MaybeJSONArrayField } from '../EntityFields.ts';

describeFieldTestCase(
  new JSONArrayField({ columnName: 'wat' }),
  [[[1, 2]], [['hello']]],
  [1, 'hello'],
);
describeFieldTestCase(
  new MaybeJSONArrayField({ columnName: 'wat' }),
  [1, 'hello', [['hello']]],
  [],
);
describeFieldTestCase(
  new BigIntField({ columnName: 'wat' }),
  ['123457682149816498126412896', '123', '-1', '-124147812641876482716841'],
  [1, false, -1, 1e6, {}],
);

test.each([
  // @ts-expect-error cache cannot be true
  [JSONArrayField, () => new JSONArrayField({ columnName: 'wat', cache: true })],
  // @ts-expect-error cache cannot be true
  [MaybeJSONArrayField, () => new MaybeJSONArrayField({ columnName: 'wat', cache: true })],
])('disallows caching %p', (fieldClass, createCachedField) => {
  expect(createCachedField).toThrow(
    `${fieldClass.name} for column "wat" cannot be cached because its values do not form unique cache keys. Set \`cache: false\` in its options.`,
  );
});
