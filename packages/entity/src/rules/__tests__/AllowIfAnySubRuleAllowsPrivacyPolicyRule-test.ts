import { describe, expect, it } from '@jest/globals';
import { anything, instance, mock } from 'ts-mockito';

import type { EntityPrivacyPolicyRuleEvaluationContext } from '../../EntityPrivacyPolicy.ts';
import { EntityQueryContext } from '../../EntityQueryContext.ts';
import { ViewerContext } from '../../ViewerContext.ts';
import { describePrivacyPolicyRule } from '../../utils/__testfixtures__/PrivacyPolicyRuleTestUtils.ts';
import { AllowIfAnySubRuleAllowsPrivacyPolicyRule } from '../AllowIfAnySubRuleAllowsPrivacyPolicyRule.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../AlwaysAllowPrivacyPolicyRule.ts';
import { AlwaysDenyPrivacyPolicyRule } from '../AlwaysDenyPrivacyPolicyRule.ts';
import { AlwaysSkipPrivacyPolicyRule } from '../AlwaysSkipPrivacyPolicyRule.ts';
import type { RuleEvaluationOutcome } from '../PrivacyPolicyRule.ts';
import { PrivacyPolicyRule, skipWithReasons } from '../PrivacyPolicyRule.ts';

class SkipWithReasonRule extends PrivacyPolicyRule<any, any, any, any, any> {
  constructor(private readonly reason: string) {
    super();
  }

  async evaluateAsync(): Promise<RuleEvaluationOutcome> {
    return skipWithReasons(this.reason);
  }
}

describePrivacyPolicyRule(
  new AllowIfAnySubRuleAllowsPrivacyPolicyRule([
    new AlwaysAllowPrivacyPolicyRule(),
    new AlwaysSkipPrivacyPolicyRule(),
  ]),
  {
    allowCases: [
      {
        viewerContext: instance(mock(ViewerContext)),
        queryContext: instance(mock(EntityQueryContext)),
        evaluationContext:
          instance(mock<EntityPrivacyPolicyRuleEvaluationContext<any, any, any, any, any>>()),
        entity: anything(),
      },
    ],
  },
);

describePrivacyPolicyRule(
  new AllowIfAnySubRuleAllowsPrivacyPolicyRule([
    new AlwaysAllowPrivacyPolicyRule(),
    new AlwaysDenyPrivacyPolicyRule(),
  ]),
  {
    allowCases: [
      {
        viewerContext: instance(mock(ViewerContext)),
        queryContext: instance(mock(EntityQueryContext)),
        evaluationContext:
          instance(mock<EntityPrivacyPolicyRuleEvaluationContext<any, any, any, any, any>>()),
        entity: anything(),
      },
    ],
  },
);

describePrivacyPolicyRule(
  new AllowIfAnySubRuleAllowsPrivacyPolicyRule([
    new AlwaysSkipPrivacyPolicyRule(),
    new AlwaysSkipPrivacyPolicyRule(),
  ]),
  {
    skipCases: [
      {
        viewerContext: instance(mock(ViewerContext)),
        queryContext: instance(mock(EntityQueryContext)),
        evaluationContext:
          instance(mock<EntityPrivacyPolicyRuleEvaluationContext<any, any, any, any, any>>()),
        entity: anything(),
      },
    ],
  },
);

describePrivacyPolicyRule(
  new AllowIfAnySubRuleAllowsPrivacyPolicyRule([
    new SkipWithReasonRule('NOT_OWNER'),
    new AlwaysSkipPrivacyPolicyRule(),
    new SkipWithReasonRule('NOT_MEMBER'),
  ]),
  {
    skipCases: [
      {
        viewerContext: instance(mock(ViewerContext)),
        queryContext: instance(mock(EntityQueryContext)),
        evaluationContext:
          instance(mock<EntityPrivacyPolicyRuleEvaluationContext<any, any, any, any, any>>()),
        entity: anything(),
        expectedReasons: ['NOT_OWNER', 'NOT_MEMBER'],
      },
    ],
  },
);

describe('AllowIfAnySubRuleAllowsPrivacyPolicyRule', () => {
  it('drains in-flight sibling sub-rules before propagating a rejection', async () => {
    const failure = new Error('sub-rule failed');
    let siblingSettled = false;
    let releaseSibling!: () => void;
    const siblingGate = new Promise<void>((resolve) => {
      releaseSibling = resolve;
    });
    let markFailureStarted!: () => void;
    const failureStarted = new Promise<void>((resolve) => {
      markFailureStarted = resolve;
    });

    class FailingRule extends PrivacyPolicyRule<any, any, any, any, any> {
      async evaluateAsync(): Promise<RuleEvaluationOutcome> {
        markFailureStarted();
        throw failure;
      }
    }
    class GatedRule extends PrivacyPolicyRule<any, any, any, any, any> {
      async evaluateAsync(): Promise<RuleEvaluationOutcome> {
        await siblingGate;
        siblingSettled = true;
        return skipWithReasons('GATED');
      }
    }

    const rule = new AllowIfAnySubRuleAllowsPrivacyPolicyRule([new FailingRule(), new GatedRule()]);
    let evaluationSettled = false;
    const evaluationPromise = rule
      .evaluateAsync(
        instance(mock(ViewerContext)),
        instance(mock(EntityQueryContext)),
        instance(mock<EntityPrivacyPolicyRuleEvaluationContext<any, any, any, any, any>>()),
        anything(),
      )
      .finally(() => {
        evaluationSettled = true;
      });
    const evaluationOutcome = evaluationPromise.then(
      () => 'settled',
      () => 'settled',
    );
    try {
      const winner = await Promise.race([failureStarted.then(() => 'failed'), evaluationOutcome]);
      expect(winner).toBe('failed');
      await new Promise((resolve) => setImmediate(resolve));
      expect(evaluationSettled).toBe(false);
      expect(siblingSettled).toBe(false);
    } finally {
      releaseSibling();
      await Promise.allSettled([evaluationPromise]);
    }
    await expect(evaluationPromise).rejects.toBe(failure);
    expect(siblingSettled).toBe(true);
  });
});
