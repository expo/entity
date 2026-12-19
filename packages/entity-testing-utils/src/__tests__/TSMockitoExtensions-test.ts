import { SingleFieldHolder, SingleFieldValueHolder, SingleFieldValueHolderMap } from '@expo/entity';
import { describe, expect, it } from '@jest/globals';

import {
  deepEqualEntityAware,
  DeepEqualEntityAwareMatcher,
  isEqualWithEntityAware,
} from '../TSMockitoExtensions.ts';

describe(deepEqualEntityAware, () => {
  it('should return a DeepEqualEntityAwareMatcher', () => {
    const actual = deepEqualEntityAware('foo');
    expect(actual).toBeInstanceOf(DeepEqualEntityAwareMatcher);
    expect(actual.toString()).toBe('deepEqualEntityAware(foo)');

    const actual2 = deepEqualEntityAware(['bar']);
    expect(actual2.toString()).toBe('deepEqualEntityAware([bar])');
  });
});

describe(isEqualWithEntityAware, () => {
  it('works for basic cases', () => {
    expect(isEqualWithEntityAware('foo', 'foo')).toBe(true);
    expect(isEqualWithEntityAware('foo', 'bar')).toBe(false);

    const obj1 = { foo: 'bar' };
    const obj2 = { foo: 'bar' };
    expect(isEqualWithEntityAware(obj1, obj2)).toBe(true);
  });

  it('works for nested matchers', () => {
    const obj1 = { foo: deepEqualEntityAware('bar') };
    const obj2 = { foo: 'bar' };
    expect(isEqualWithEntityAware(obj1, obj2)).toBe(true);
  });

  it('works for SingleFieldHolder', () => {
    const singleFieldHolder1 = new SingleFieldHolder('foo');
    const singleFieldHolder2 = new SingleFieldHolder('foo');
    const singleFieldHolder3 = new SingleFieldHolder('bar');
    expect(isEqualWithEntityAware(singleFieldHolder1, singleFieldHolder2)).toBe(true);
    expect(isEqualWithEntityAware(singleFieldHolder1, singleFieldHolder3)).toBe(false);
  });

  it('works for SingleFieldValueHolder', () => {
    const singleFieldValueHolder1 = new SingleFieldValueHolder('foo');
    const singleFieldValueHolder2 = new SingleFieldValueHolder('foo');
    const singleFieldValueHolder3 = new SingleFieldValueHolder('bar');
    expect(isEqualWithEntityAware(singleFieldValueHolder1, singleFieldValueHolder2)).toBe(true);
    expect(isEqualWithEntityAware(singleFieldValueHolder1, singleFieldValueHolder3)).toBe(false);

    expect(
      isEqualWithEntityAware(
        new SingleFieldValueHolder(new Date('2025-01-01T00:00:00.000Z')),
        new SingleFieldValueHolder(new Date('2025-01-01T00:00:00.000Z')),
      ),
    ).toBe(true);
    expect(
      isEqualWithEntityAware(
        new SingleFieldValueHolder(Buffer.from('abc')),
        new SingleFieldValueHolder(Buffer.from('abc')),
      ),
    ).toBe(true);
  });

  it('works for SerializableKeyMap', () => {
    const map1 = new SingleFieldValueHolderMap(
      new Map([[new SingleFieldValueHolder('foo'), 'bar']]),
    );
    const map2 = new SingleFieldValueHolderMap(
      new Map([[new SingleFieldValueHolder('foo'), 'bar']]),
    );
    const map3 = new SingleFieldValueHolderMap(
      new Map([[new SingleFieldValueHolder('foo2'), 'bar']]),
    );
    const map4 = new SingleFieldValueHolderMap(
      new Map([
        [new SingleFieldValueHolder('foo'), 'bar'],
        [new SingleFieldValueHolder('extra'), 'bar'],
      ]),
    );
    expect(isEqualWithEntityAware(map1, map2)).toBe(true);
    expect(isEqualWithEntityAware(map1, map3)).toBe(false);
    expect(isEqualWithEntityAware(map1, map4)).toBe(false);
  });
});
