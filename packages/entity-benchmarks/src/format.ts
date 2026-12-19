import { isDeepStrictEqual } from 'node:util';

import type { RecordedOperation } from './harness.ts';
import type { ScenarioResult } from './runner.ts';

const SLOWDOWN_PERCENT = 5;

export interface ComparisonPair {
  readonly base: readonly ScenarioResult[];
  readonly head: readonly ScenarioResult[];
}

export interface ScenarioComparison {
  readonly name: string;
  readonly base: Pick<ScenarioResult, 'operations' | 'redis' | 'postgres'>;
  readonly head: Pick<ScenarioResult, 'operations' | 'redis' | 'postgres'>;
  readonly baseMedianNs: number | null;
  readonly headMedianNs: number | null;
  /** How much slower the head was than the base in each pair, as a percentage of the base. */
  readonly slowdownPercents: readonly number[] | null;
}

/**
 * Compares adjacent base and head runs. Verifies that every pair ran the same scenarios in the
 * same order and that each side produced identical cross-service I/O across every pair.
 */
export function compareRuns(pairs: readonly ComparisonPair[]): ScenarioComparison[] {
  if (pairs.length === 0) {
    throw new Error('Expected at least one comparison pair.');
  }
  const firstPair = pairs[0]!;
  validatePairAlignment(pairs);

  return firstPair.base.map((firstBase, scenarioIndex) => {
    const firstHead = firstPair.head[scenarioIndex]!;
    const baseMediansNs: number[] = [];
    const headMediansNs: number[] = [];
    let hasAllBaseTimings = true;
    let hasAllHeadTimings = true;

    for (let pairIndex = 0; pairIndex < pairs.length; pairIndex++) {
      const pair = pairs[pairIndex]!;
      const base = pair.base[scenarioIndex]!;
      const head = pair.head[scenarioIndex]!;
      assertConsistentIO(firstBase, base, 'base', pairIndex);
      assertConsistentIO(firstHead, head, 'head', pairIndex);

      if (base.timing) {
        baseMediansNs.push(base.timing.medianNs);
      } else {
        hasAllBaseTimings = false;
      }
      if (head.timing) {
        headMediansNs.push(head.timing.medianNs);
      } else {
        hasAllHeadTimings = false;
      }
    }

    return {
      name: firstBase.name,
      base: {
        operations: firstBase.operations,
        redis: firstBase.redis,
        postgres: firstBase.postgres,
      },
      head: {
        operations: firstHead.operations,
        redis: firstHead.redis,
        postgres: firstHead.postgres,
      },
      baseMedianNs: hasAllBaseTimings ? getMedian(baseMediansNs) : null,
      headMedianNs: hasAllHeadTimings ? getMedian(headMediansNs) : null,
      slowdownPercents:
        hasAllBaseTimings && hasAllHeadTimings
          ? baseMediansNs.map((baseNs, pairIndex) => (headMediansNs[pairIndex]! / baseNs - 1) * 100)
          : null,
    };
  });
}

function validatePairAlignment(pairs: readonly ComparisonPair[]): void {
  const expectedNames = pairs[0]!.base.map(({ name }) => name);
  for (let pairIndex = 0; pairIndex < pairs.length; pairIndex++) {
    const pair = pairs[pairIndex]!;
    for (const side of ['base', 'head'] as const) {
      const actualNames = pair[side].map(({ name }) => name);
      if (!isDeepStrictEqual(actualNames, expectedNames)) {
        throw new Error(
          `Scenario list mismatch in pair ${pairIndex + 1} (${side}): expected ${JSON.stringify(expectedNames)}, got ${JSON.stringify(actualNames)}.`,
        );
      }
    }
  }
}

function assertConsistentIO(
  expected: ScenarioResult,
  actual: ScenarioResult,
  side: 'base' | 'head',
  pairIndex: number,
): void {
  if (!isDeepStrictEqual(actual.operations, expected.operations)) {
    throw new Error(
      `Inconsistent I/O sequence for "${expected.name}" on ${side} in pair ${pairIndex + 1}: expected ${JSON.stringify(expected.operations)}, got ${JSON.stringify(actual.operations)}.`,
    );
  }
  for (const service of ['redis', 'postgres'] as const) {
    if (!isDeepStrictEqual(actual[service], expected[service])) {
      throw new Error(
        `Inconsistent ${service} I/O for "${expected.name}" on ${side} in pair ${pairIndex + 1}: expected ${JSON.stringify(expected[service])}, got ${JSON.stringify(actual[service])}.`,
      );
    }
  }
}

export function renderRunTable(results: readonly ScenarioResult[]): string {
  return `µs: median local elapsed time per operation (batch average median for read-only scenarios; — when omitted)
Redis: GenericRedisCacher commands ("MGET 100" = 100 keys). Postgres: simulated adapter calls ("SELECT 50 (25)" = 50 keys, 25 rows; Knex bypassed).

${renderTable(results, [
  { title: 'Scenario', render: ({ name }) => name },
  {
    title: 'µs',
    alignRight: true,
    render: ({ timing }) => (timing ? formatMicroseconds(timing.medianNs) : '—'),
  },
  { title: 'Trips', alignRight: true, render: ({ redis }) => String(redis.length) },
  { title: 'Redis', render: ({ redis }) => summarizeOperations(redis) },
  { title: 'Queries', alignRight: true, render: ({ postgres }) => String(postgres.length) },
  { title: 'Postgres', render: ({ postgres }) => summarizeOperations(postgres) },
])}`;
}

export function renderComparisonTable(
  comparisons: readonly ScenarioComparison[],
  { base, head, pairs }: { base: string; head: string; pairs: number },
): string {
  return `Base: ${base}. Head: ${head}. Pairs of runs: ${pairs}.
µs: median local elapsed time per operation (batch average median for read-only scenarios; — when omitted)
Δ: median change across pairs (slow pairs / total). !: at least ${SLOWDOWN_PERCENT}% slower in every pair.

${renderTable(comparisons, [
  { title: 'Scenario', render: ({ name }) => name },
  {
    title: 'Base µs',
    alignRight: true,
    render: ({ baseMedianNs }) => (baseMedianNs !== null ? formatMicroseconds(baseMedianNs) : '—'),
  },
  {
    title: 'Head µs',
    alignRight: true,
    render: ({ headMedianNs }) => (headMedianNs !== null ? formatMicroseconds(headMedianNs) : '—'),
  },
  {
    title: 'Δ  ',
    alignRight: true,
    render: ({ slowdownPercents }) =>
      slowdownPercents !== null ? formatSlowdown(slowdownPercents) : '—  ',
  },
  {
    title: 'Trips',
    alignRight: true,
    render: ({ base, head }) => formatChange(String(base.redis.length), String(head.redis.length)),
  },
  {
    title: 'Queries',
    alignRight: true,
    render: ({ base, head }) =>
      formatChange(String(base.postgres.length), String(head.postgres.length)),
  },
  {
    title: 'I/O changes',
    render: ({ base, head }) => formatIOChanges(base, head),
  },
])}`;
}

function formatIOChanges(
  base: Pick<ScenarioResult, 'operations' | 'redis' | 'postgres'>,
  head: Pick<ScenarioResult, 'operations' | 'redis' | 'postgres'>,
): string {
  const perServiceChanges = (['redis', 'postgres'] as const)
    .map((service) => [summarizeOperations(base[service]), summarizeOperations(head[service])])
    .filter(([before, after]) => before !== after)
    .map(([before, after]) => `${before} → ${after}`);
  if (perServiceChanges.length > 0) {
    return perServiceChanges.join('; ');
  }
  if (!isDeepStrictEqual(base.operations, head.operations)) {
    return `order: ${summarizeCrossServiceOperations(base.operations)} → ${summarizeCrossServiceOperations(head.operations)}`;
  }
  return 'none';
}

function summarizeCrossServiceOperations(operations: readonly RecordedOperation[]): string {
  return summarizeOperations(operations.map(({ service, operation }) => `${service}:${operation}`));
}

/** Collapses consecutive equal operations while preserving execution order. */
export function summarizeOperations(operations: readonly string[]): string {
  const runs: string[] = [];
  for (let i = 0; i < operations.length;) {
    const operation = operations[i]!;
    let count = 1;
    while (operations[i + count] === operation) {
      count++;
    }
    runs.push(count === 1 ? operation : `${count}× ${operation}`);
    i += count;
  }
  return runs.join(', ') || '—';
}

function formatChange(before: string, after: string): string {
  return before === after ? before : `${before} → ${after}`;
}

function formatMicroseconds(ns: number): string {
  return (ns / 1000).toFixed(2);
}

function formatSlowdown(slowdownPercents: readonly number[]): string {
  const median = getMedian(slowdownPercents);
  const slowerPairs = slowdownPercents.filter((percent) => percent >= SLOWDOWN_PERCENT).length;
  const isRepeatable = slowerPairs === slowdownPercents.length;
  return `${median > 0 ? '+' : ''}${median.toFixed(1)}% (${slowerPairs}/${slowdownPercents.length})${isRepeatable ? ' !' : '  '}`;
}

function getMedian(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

interface Column<TRow> {
  readonly title: string;
  readonly alignRight?: boolean;
  readonly render: (row: TRow) => string;
}

function renderTable<TRow>(rows: readonly TRow[], columns: readonly Column<TRow>[]): string {
  const renderedColumns = columns.map(({ title, alignRight, render }) => {
    const cells = [title, ...rows.map(render)];
    const width = Math.max(...cells.map((cell) => cell.length));
    const [header, ...body] = cells.map((cell) =>
      alignRight ? cell.padStart(width) : cell.padEnd(width),
    );
    return [header, '─'.repeat(width), ...body];
  });
  return renderedColumns[0]!
    .map((_, line) =>
      renderedColumns
        .map((column) => column[line])
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}
