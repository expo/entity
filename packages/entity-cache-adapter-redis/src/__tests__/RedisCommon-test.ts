import { BufferField, FloatField } from '@expo/entity';
import { describe, expect, it } from '@jest/globals';

import { redisTransformerMap } from '../RedisCommon.ts';

function roundTripThroughJSON(fieldClassName: string, value: unknown): unknown {
  const transformer = redisTransformerMap.get(fieldClassName)!;
  return transformer.read(JSON.parse(JSON.stringify(transformer.write(value))));
}

describe('redisTransformerMap', () => {
  it.each([Buffer.alloc(0), Buffer.from([0x00, 0xff]), null])(
    'preserves BufferField value %j',
    (value) => {
      expect(roundTripThroughJSON(BufferField.name, value)).toStrictEqual(value);
    },
  );

  // Postgres `numeric` columns load as strings by default, including special values
  it.each([NaN, Infinity, -Infinity, -0, 0, 1.5, '1.5', 'NaN', 'Infinity', '-Infinity', null])(
    'preserves FloatField value %p',
    (value) => {
      expect(roundTripThroughJSON(FloatField.name, value)).toBe(value);
    },
  );
});
