import { expect, it } from '@jest/globals';

import { compareRuns, renderComparisonTable } from '../format.ts';
import type { ScenarioResult } from '../runner.ts';

it('compares paired runs, marking only the slowdowns that repeat in every pair', () => {
  const baseRun = [
    createResult('batched', 1000, ['DEL 1', 'DEL 1'], ['UPDATE 1']),
    createResult('noisy', 1000, [], ['SELECT 1']),
    createResult('slower', 1000, [], ['SELECT 1']),
  ];
  const createHeadRun = (noisyNs: number, slowerNs: number): ScenarioResult[] => [
    createResult('batched', 900, ['DEL 2'], ['UPDATE 1']),
    createResult('noisy', noisyNs, [], ['SELECT 1']),
    createResult('slower', slowerNs, [], ['SELECT 1']),
  ];
  const comparisons = compareRuns(
    [baseRun, baseRun, baseRun],
    [createHeadRun(1500, 1050), createHeadRun(1200, 1100), createHeadRun(1040, 1500)],
  );

  const table = renderComparisonTable(comparisons, { base: 'main', head: 'topic', pairs: 3 });
  expect(table.split('\n').slice(-5)).toEqual([
    'Scenario  Base µs  Head µs       Δ    Trips  Queries  I/O changes',
    '────────  ───────  ───────  ────────  ─────  ───────  ────────────────',
    'batched      1.00     0.90  -10.0%    2 → 1        1  2× DEL 1 → DEL 2',
    'noisy        1.00     1.20  +20.0%        0        1  none',
    'slower       1.00     1.10  +10.0% !      0        1  none',
  ]);
});

function createResult(
  name: string,
  medianNs: number,
  redis: readonly string[],
  postgres: readonly string[],
): ScenarioResult {
  return {
    name,
    redis,
    postgres,
    timing: { medianNs, p25Ns: medianNs, p75Ns: medianNs, samples: 1 },
  };
}
