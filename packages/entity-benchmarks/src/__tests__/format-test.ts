import { describe, expect, it } from '@jest/globals';

import { compareRuns, renderComparisonTable, summarizeOperations } from '../format.ts';
import type { RecordedOperation } from '../harness.ts';
import type { ScenarioResult } from '../runner.ts';

describe('format', () => {
  it('compares paired runs, preserving pair ratios, consistency counts, order diffs, and omitted timings', () => {
    const createBaseRun = (pairedNs: number): ScenarioResult[] => [
      createResult('batched', 1000, [
        op('redis', 'DEL 1'),
        op('redis', 'DEL 1'),
        op('postgres', 'UPDATE 1'),
      ]),
      createResult('paired', pairedNs, [op('postgres', 'SELECT 1 (1)')]),
      createResult('slower', 1000, [op('postgres', 'SELECT 1 (1)')]),
      createResult('reordered', 1000, [op('postgres', 'COMMIT'), op('redis', 'DEL 1')]),
      createResult('untimed', 1000, [op('redis', 'DEL 1'), op('postgres', 'BEGIN')]),
    ];
    const createHeadRun = (pairedNs: number, slowerNs: number): ScenarioResult[] => [
      createResult('batched', 900, [op('redis', 'DEL 2'), op('postgres', 'UPDATE 1')]),
      createResult('paired', pairedNs, [op('postgres', 'SELECT 1 (1)')]),
      createResult('slower', slowerNs, [op('postgres', 'SELECT 1 (1)')]),
      createResult('reordered', 1000, [op('redis', 'DEL 1'), op('postgres', 'COMMIT')]),
      createResult('untimed', null, [op('redis', 'DEL 1'), op('postgres', 'BEGIN')]),
    ];
    // For "paired", both sides have standalone median 2000 ns, while paired ratios are +100%, +10%, -50%
    const comparisons = compareRuns([
      { base: createBaseRun(1000), head: createHeadRun(2000, 1050) },
      { base: createBaseRun(3000), head: createHeadRun(3300, 1100) },
      { base: createBaseRun(2000), head: createHeadRun(1000, 1500) },
    ]);

    const table = renderComparisonTable(comparisons, { base: 'main', head: 'topic', pairs: 3 });
    expect(table.split('\n').slice(-7)).toEqual([
      'Scenario   Base µs  Head µs             Δ    Trips  Queries  I/O changes',
      '─────────  ───────  ───────  ──────────────  ─────  ───────  ──────────────────────────────────────────────────────────────────',
      'batched       1.00     0.90  -10.0% (0/3)    2 → 1        1  2× DEL 1 → DEL 2',
      'paired        2.00     2.00  +10.0% (2/3)        0        1  none',
      'slower        1.00     1.10  +10.0% (3/3) !      0        1  none',
      'reordered     1.00     1.00    0.0% (0/3)        1        1  order: postgres:COMMIT, redis:DEL 1 → redis:DEL 1, postgres:COMMIT',
      'untimed       1.00        —             —        1        1  none',
    ]);
  });

  it('rejects comparisons whose cross-service I/O differs across pairs on the same side', () => {
    const baseRun = [
      createResult('update', 1000, [op('postgres', 'COMMIT'), op('redis', 'DEL 1')]),
    ];
    expect(() =>
      compareRuns([
        {
          base: baseRun,
          head: [createResult('update', 1000, [op('postgres', 'COMMIT'), op('redis', 'DEL 1')])],
        },
        {
          base: baseRun,
          head: [createResult('update', 1000, [op('redis', 'DEL 1'), op('postgres', 'COMMIT')])],
        },
      ]),
    ).toThrow('Inconsistent I/O sequence for "update" on head in pair 2');
  });

  it('rejects empty pair lists and misaligned scenario names', () => {
    expect(() => compareRuns([])).toThrow('Expected at least one comparison pair');
    expect(() =>
      compareRuns([
        {
          base: [createResult('a', 1000, [])],
          head: [createResult('b', 1000, [])],
        },
      ]),
    ).toThrow('Scenario list mismatch in pair 1 (head)');
  });

  it('collapses only consecutive equal operations to preserve execution order', () => {
    expect(
      summarizeOperations(['BEGIN', 'DELETE 1', 'DELETE 1', 'UPDATE 1', 'DELETE 1', 'COMMIT']),
    ).toBe('BEGIN, 2× DELETE 1, UPDATE 1, DELETE 1, COMMIT');
    expect(summarizeOperations([])).toBe('—');
  });
});

function op(service: 'redis' | 'postgres', operation: string): RecordedOperation {
  return { service, operation };
}

function createResult(
  name: string,
  medianNs: number | null,
  operations: readonly RecordedOperation[],
): ScenarioResult {
  const redis = operations
    .filter((entry) => entry.service === 'redis')
    .map((entry) => entry.operation);
  const postgres = operations
    .filter((entry) => entry.service === 'postgres')
    .map((entry) => entry.operation);
  return {
    name,
    operations,
    redis,
    postgres,
    timing: medianNs === null ? null : { medianNs, p25Ns: medianNs, p75Ns: medianNs, samples: 1 },
  };
}
