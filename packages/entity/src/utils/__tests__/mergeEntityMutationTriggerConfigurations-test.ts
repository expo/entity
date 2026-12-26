import { describe, expect, it } from '@jest/globals';

import type { EntityMutationTriggerConfiguration } from '../../EntityMutationTriggerConfiguration.ts';
import type { ViewerContext } from '../../ViewerContext.ts';
import type {
  TestEntityWithMutationTriggers,
  TestMTFields,
} from '../__testfixtures__/TestEntityWithMutationTriggers.ts';
import {
  NonTransactionalTestMutationTrigger,
  TestMutationTrigger,
} from '../__testfixtures__/TestEntityWithMutationTriggers.ts';
import { mergeEntityMutationTriggerConfigurations } from '../mergeEntityMutationTriggerConfigurations.ts';

type TestTriggerConfiguration = EntityMutationTriggerConfiguration<
  TestMTFields,
  'id',
  ViewerContext,
  TestEntityWithMutationTriggers
>;

describe(mergeEntityMutationTriggerConfigurations, () => {
  it('merges every trigger type in configuration order and omits types without triggers', () => {
    const first: Required<TestTriggerConfiguration> = {
      beforeCreate: [new TestMutationTrigger('beforeCreate')],
      afterCreate: [new TestMutationTrigger('afterCreate')],
      beforeUpdate: [new TestMutationTrigger('beforeUpdate')],
      afterUpdate: [new TestMutationTrigger('afterUpdate')],
      beforeDelete: [new TestMutationTrigger('beforeDelete')],
      afterDelete: [new TestMutationTrigger('afterDelete')],
      beforeAll: [new TestMutationTrigger('beforeAll')],
      afterAll: [new TestMutationTrigger('afterAll')],
      afterCommit: [new NonTransactionalTestMutationTrigger('afterCommit')],
    };
    const second: TestTriggerConfiguration = {
      beforeAll: [],
      afterAll: [new TestMutationTrigger('second afterAll')],
    };

    expect(mergeEntityMutationTriggerConfigurations(first, second)).toStrictEqual({
      ...first,
      afterAll: [...first.afterAll, ...second.afterAll!],
    });
    expect(first.afterAll).toHaveLength(1);

    expect(mergeEntityMutationTriggerConfigurations({ beforeAll: [] }, {})).toStrictEqual({});
  });
});
