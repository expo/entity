import type { ScenarioResult } from './runner.ts';

const SLOWDOWN_PERCENT = 5;

export interface ScenarioComparison {
  readonly name: string;
  readonly base: Pick<ScenarioResult, 'redis' | 'postgres'>;
  readonly head: Pick<ScenarioResult, 'redis' | 'postgres'>;
  readonly baseMedianNs: number;
  readonly headMedianNs: number;
  /** How much slower the head was than the base in each pair, as a percentage of the base. */
  readonly slowdownPercents: readonly number[];
}

/**
 * Compares runs that measured the same scenarios in the same order. Each base run is paired with
 * the head run at the same index, which ran right before or after it.
 */
export function compareRuns(
  baseRuns: readonly (readonly ScenarioResult[])[],
  headRuns: readonly (readonly ScenarioResult[])[],
): ScenarioComparison[] {
  return baseRuns[0]!.map((base, scenarioIndex) => {
    const getMedianNs = (run: readonly ScenarioResult[]): number =>
      run[scenarioIndex]!.timing!.medianNs;
    const baseMediansNs = baseRuns.map(getMedianNs);
    const headMediansNs = headRuns.map(getMedianNs);
    const head = headRuns[0]![scenarioIndex]!;
    return {
      name: base.name,
      base: { redis: base.redis, postgres: base.postgres },
      head: { redis: head.redis, postgres: head.postgres },
      baseMedianNs: getMedian(baseMediansNs),
      headMedianNs: getMedian(headMediansNs),
      slowdownPercents: baseMediansNs.map(
        (baseNs, pair) => (headMediansNs[pair]! / baseNs - 1) * 100,
      ),
    };
  });
}

export function renderRunTable(results: readonly ScenarioResult[]): string {
  return `µs: median local time per operation with in-memory Redis and Postgres, so without network or database time
Redis: "MGET 100" is one round trip with 100 keys. Postgres: "SELECT 10" is one query for 10 rows.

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
µs: median local time per operation with in-memory Redis and Postgres, so without network or database time
Δ: median change across pairs. !: at least ${SLOWDOWN_PERCENT}% slower in every pair.

${renderTable(comparisons, [
  { title: 'Scenario', render: ({ name }) => name },
  {
    title: 'Base µs',
    alignRight: true,
    render: ({ baseMedianNs }) => formatMicroseconds(baseMedianNs),
  },
  {
    title: 'Head µs',
    alignRight: true,
    render: ({ headMedianNs }) => formatMicroseconds(headMedianNs),
  },
  {
    title: 'Δ  ',
    alignRight: true,
    render: ({ slowdownPercents }) => formatSlowdown(slowdownPercents),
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
    render: ({ base, head }) =>
      (['redis', 'postgres'] as const)
        .map((service) => [summarizeOperations(base[service]), summarizeOperations(head[service])])
        .filter(([before, after]) => before !== after)
        .map(([before, after]) => `${before} → ${after}`)
        .join('; ') || 'none',
  },
])}`;
}

/** Groups equal operations: `BEGIN, 2× DELETE 1, COMMIT`. */
export function summarizeOperations(operations: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const operation of operations) {
    counts.set(operation, (counts.get(operation) ?? 0) + 1);
  }
  return (
    Array.from(counts, ([operation, count]) =>
      count === 1 ? operation : `${count}× ${operation}`,
    ).join(', ') || '—'
  );
}

function formatChange(before: string, after: string): string {
  return before === after ? before : `${before} → ${after}`;
}

function formatMicroseconds(ns: number): string {
  return (ns / 1000).toFixed(2);
}

function formatSlowdown(slowdownPercents: readonly number[]): string {
  const median = getMedian(slowdownPercents);
  const isRepeatable = slowdownPercents.every((percent) => percent >= SLOWDOWN_PERCENT);
  return `${median > 0 ? '+' : ''}${median.toFixed(1)}%${isRepeatable ? ' !' : '  '}`;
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
