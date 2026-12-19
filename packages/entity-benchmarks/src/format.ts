import type {
  PostgresCounts,
  RedisCounts,
  ScenarioCounters,
  ScenarioRunResult,
  SqlVerbCounts,
} from './counters.ts';
import {
  getTotalPostgresQueries,
  getTotalRedisTrips,
  medianNumber,
  sumNumbers,
} from './counters.ts';

export function formatDurationUs(ns: number): string {
  const us = ns / 1000;
  if (us < 1) {
    return us.toFixed(3);
  }
  if (us < 10) {
    return us.toFixed(2);
  }
  if (us < 100) {
    return us.toFixed(2);
  }
  return us.toFixed(1);
}

/**
 * Format Redis batch sizes as `trips×keys`, grouping uneven batches by size (`3×1 + 1×2`).
 * Optional `negCount` annotates cached absences read by MGET or written by SET.
 */
export function formatRedisAction(batchSizes: readonly number[], negCount: number = 0): string {
  if (batchSizes.length === 0) {
    return '—';
  }

  const sizeCounts = new Map<number, number>();
  for (const size of batchSizes) {
    sizeCounts.set(size, (sizeCounts.get(size) ?? 0) + 1);
  }

  const totalKeys = sumNumbers(batchSizes);
  let base: string;
  if (sizeCounts.size <= 2) {
    base = Array.from(sizeCounts.entries())
      .sort(([sizeA], [sizeB]) => sizeA - sizeB)
      .map(([size, trips]) => `${trips}×${size}`)
      .join(' + ');
  } else {
    base = `${batchSizes.length} trips (${totalKeys} keys)`;
  }

  if (negCount <= 0) {
    return base;
  }
  if (negCount === totalKeys) {
    return `${base} neg`;
  }
  return `${base} (${negCount} neg)`;
}

function formatSqlVerb(verb: string, stats: SqlVerbCounts): string | null {
  if (stats.queries === 0) {
    return null;
  }
  if (stats.emptyQueries > 0 && stats.rows > 0) {
    return `${stats.queries} ${verb} (${stats.rows}, ${stats.emptyQueries} empty)`;
  }
  return `${stats.queries} ${verb} (${stats.rows})`;
}

export function formatPostgresSummary(pg: PostgresCounts): string {
  const parts = [
    formatSqlVerb('SELECT', pg.select),
    formatSqlVerb('INSERT', pg.insert),
    formatSqlVerb('UPDATE', pg.update),
    formatSqlVerb('DELETE', pg.delete),
  ].filter((part): part is string => part !== null);

  return parts.length > 0 ? parts.join(', ') : '—';
}

function padRight(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

function padLeft(text: string, width: number): string {
  return text.length >= width ? text : ' '.repeat(width - text.length) + text;
}

function centerHeader(label: string, width: number): string {
  const padded = ` ${label} `;
  if (padded.length >= width) {
    return label.slice(0, width);
  }
  const remaining = width - padded.length;
  const left = Math.floor(remaining / 2);
  const right = remaining - left;
  return '─'.repeat(left) + padded + '─'.repeat(right);
}

export function renderSingleRunTable(
  results: readonly ScenarioRunResult[],
  options: { verbose?: boolean } = {},
): string {
  const rows = results.map((r) => ({
    scenario: r.name,
    jsUs: r.timing ? formatDurationUs(r.timing.medianNs) : '—',
    trips: String(getTotalRedisTrips(r.counters.redis)),
    mget: formatRedisAction(r.counters.redis.mgetBatchSizes, r.counters.redis.mgetNegHits),
    set: formatRedisAction(r.counters.redis.setBatchSizes, r.counters.redis.setNegKeys),
    del: formatRedisAction(r.counters.redis.delBatchSizes),
    queries: String(getTotalPostgresQueries(r.counters.postgres)),
    sql: formatPostgresSummary(r.counters.postgres),
    raw: r,
  }));

  const wScenario = Math.max('Scenario'.length, ...rows.map((r) => r.scenario.length));
  const wJs = Math.max('JS µs'.length, ...rows.map((r) => r.jsUs.length));
  const wTrips = Math.max('Trips'.length, ...rows.map((r) => r.trips.length));
  const wMget = Math.max('MGET'.length, ...rows.map((r) => r.mget.length));
  const wSet = Math.max('SET'.length, ...rows.map((r) => r.set.length));
  const wDel = Math.max('DEL'.length, ...rows.map((r) => r.del.length));
  const wQueries = Math.max('Queries'.length, ...rows.map((r) => r.queries.length));
  const wSql = Math.max('Count VERB (total rows)'.length, ...rows.map((r) => r.sql.length));

  const redisGroupWidth = wTrips + 2 + wMget + 2 + wSet + 2 + wDel;
  const pgGroupWidth = wQueries + 2 + wSql;
  const prefixWidth = wScenario + 2 + wJs + 2;

  const lines: string[] = [
    'Per operation · median local JS with in-memory stubs · no network',
    'neg = cached absence read by MGET or written by SET    — = no action',
    '',
    ' '.repeat(prefixWidth) +
      centerHeader('Redis (trips × keys/trip)', redisGroupWidth) +
      '  ' +
      centerHeader('Postgres', pgGroupWidth),
    [
      padRight('Scenario', wScenario),
      padLeft('JS µs', wJs),
      padLeft('Trips', wTrips),
      padLeft('MGET', wMget),
      padLeft('SET', wSet),
      padLeft('DEL', wDel),
      padLeft('Queries', wQueries),
      padRight('Count VERB (total rows)', wSql),
    ].join('  '),
    [
      '─'.repeat(wScenario),
      '─'.repeat(wJs),
      '─'.repeat(wTrips),
      '─'.repeat(wMget),
      '─'.repeat(wSet),
      '─'.repeat(wDel),
      '─'.repeat(wQueries),
      '─'.repeat(wSql),
    ].join('  '),
  ];

  for (const row of rows) {
    lines.push(
      [
        padRight(row.scenario, wScenario),
        padLeft(row.jsUs, wJs),
        padLeft(row.trips, wTrips),
        padLeft(row.mget, wMget),
        padLeft(row.set, wSet),
        padLeft(row.del, wDel),
        padLeft(row.queries, wQueries),
        row.sql,
      ]
        .join('  ')
        .trimEnd(),
    );
  }

  if (options.verbose) {
    lines.push('', 'Verbose details:');
    for (const r of results) {
      const redis = r.counters.redis;
      const metrics = r.counters.metrics;
      const mgetMed = medianNumber(redis.mgetBatchSizes);
      const setMed = medianNumber(redis.setBatchSizes);
      const delMed = medianNumber(redis.delBatchSizes);
      const totalKeys =
        sumNumbers(redis.mgetBatchSizes) +
        sumNumbers(redis.setBatchSizes) +
        sumNumbers(redis.delBatchSizes);
      const timingDetail = r.timing
        ? `p25=${formatDurationUs(r.timing.p25Ns)}µs p50=${formatDurationUs(r.timing.medianNs)}µs p75=${formatDurationUs(r.timing.p75Ns)}µs p99=${formatDurationUs(r.timing.p99Ns)}µs (n=${r.timing.samples})`
        : 'untimed';
      lines.push(
        `  ${r.name}:`,
        `    timing: ${timingDetail}`,
        `    redis:  keys=${totalKeys} mget[hits=${redis.mgetHits}, neg=${redis.mgetNegHits}, miss=${redis.mgetMisses}, med=${mgetMed ?? '—'}] set[pos=${redis.setPositiveKeys}, neg=${redis.setNegKeys}, med=${setMed ?? '—'}] del[med=${delMed ?? '—'}]`,
        `    entity: dataloader=${metrics.dataLoaderLoads} cache=${metrics.cacheLoads} db=${metrics.databaseLoads} auth=${metrics.authorizations}`,
      );
    }
  }

  return lines.join('\n');
}

function sameNumberArray(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function formatBatchDistributionRaw(batchSizes: readonly number[]): string {
  if (batchSizes.length === 0) {
    return '—';
  }
  const counts = new Map<number, number>();
  for (const s of batchSizes) {
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort(([a], [b]) => a - b)
    .map(([size, trips]) => `${trips}×${size}`)
    .join(' + ');
}

export function diffRedisCounts(base: RedisCounts, head: RedisCounts): string[] {
  const changes: string[] = [];

  const baseTrips = getTotalRedisTrips(base);
  const headTrips = getTotalRedisTrips(head);
  if (baseTrips !== headTrips) {
    changes.push(`Trips ${baseTrips} → ${headTrips}`);
  }

  const mgetChanged =
    !sameNumberArray(base.mgetBatchSizes, head.mgetBatchSizes) ||
    base.mgetNegHits !== head.mgetNegHits ||
    base.mgetHits !== head.mgetHits ||
    base.mgetMisses !== head.mgetMisses;
  if (mgetChanged) {
    const b = formatRedisAction(base.mgetBatchSizes, base.mgetNegHits);
    const h = formatRedisAction(head.mgetBatchSizes, head.mgetNegHits);
    if (b !== h) {
      changes.push(`MGET ${b} → ${h}`);
    } else if (!sameNumberArray(base.mgetBatchSizes, head.mgetBatchSizes)) {
      changes.push(
        `MGET ${formatBatchDistributionRaw(base.mgetBatchSizes)} → ${formatBatchDistributionRaw(head.mgetBatchSizes)}`,
      );
    } else {
      changes.push(
        `MGET hits/neg/miss ${base.mgetHits}/${base.mgetNegHits}/${base.mgetMisses} → ${head.mgetHits}/${head.mgetNegHits}/${head.mgetMisses}`,
      );
    }
  }

  const setChanged =
    !sameNumberArray(base.setBatchSizes, head.setBatchSizes) ||
    base.setNegKeys !== head.setNegKeys ||
    base.setPositiveKeys !== head.setPositiveKeys;
  if (setChanged) {
    const b = formatRedisAction(base.setBatchSizes, base.setNegKeys);
    const h = formatRedisAction(head.setBatchSizes, head.setNegKeys);
    if (b !== h) {
      changes.push(`SET ${b} → ${h}`);
    } else {
      changes.push(
        `SET ${formatBatchDistributionRaw(base.setBatchSizes)} → ${formatBatchDistributionRaw(head.setBatchSizes)}`,
      );
    }
  }

  if (!sameNumberArray(base.delBatchSizes, head.delBatchSizes)) {
    const b = formatRedisAction(base.delBatchSizes);
    const h = formatRedisAction(head.delBatchSizes);
    if (b !== h) {
      changes.push(`DEL ${b} → ${h}`);
    } else {
      changes.push(
        `DEL ${formatBatchDistributionRaw(base.delBatchSizes)} → ${formatBatchDistributionRaw(head.delBatchSizes)}`,
      );
    }
  }

  return changes;
}

export function diffPostgresCounts(base: PostgresCounts, head: PostgresCounts): string[] {
  const changes: string[] = [];

  const baseQueries = getTotalPostgresQueries(base);
  const headQueries = getTotalPostgresQueries(head);
  if (baseQueries !== headQueries) {
    changes.push(`Queries ${baseQueries} → ${headQueries}`);
  }

  const verbs: readonly (readonly [string, keyof PostgresCounts, string])[] = [
    ['SELECT', 'select', 'Selected'],
    ['INSERT', 'insert', 'Inserted'],
    ['UPDATE', 'update', 'Updated'],
    ['DELETE', 'delete', 'Deleted'],
  ];

  for (const [verb, key, rowsLabel] of verbs) {
    const b = base[key];
    const h = head[key];
    if (b.queries !== h.queries) {
      changes.push(`${verb}s ${b.queries} → ${h.queries}`);
    }
    if (b.rows !== h.rows) {
      changes.push(`${rowsLabel} ${b.rows} → ${h.rows}`);
    }
    if (b.emptyQueries !== h.emptyQueries) {
      changes.push(`Empty ${verb}s ${b.emptyQueries} → ${h.emptyQueries}`);
    }
  }

  return changes;
}

export interface PairedComparisonEntry {
  readonly id: string;
  readonly name: string;
  readonly status: 'matched' | 'new' | 'removed';
  readonly baseCounters: ScenarioCounters | null;
  readonly headCounters: ScenarioCounters | null;
  readonly baseMedianNs: number | null;
  readonly headMedianNs: number | null;
  readonly pairedPercentDeltas: readonly number[];
}

export function classifySlowdownMarker(
  pairedPercentDeltas: readonly number[],
  thresholdPct: number = 5,
): '!' | '?' | '' {
  const n = pairedPercentDeltas.length;
  if (n < 3) {
    return '';
  }
  const slowCount = pairedPercentDeltas.filter((pct) => pct >= thresholdPct).length;
  // Repeatable slowdown: at most 1 exception (e.g. 8–9 of 9, 4–5 of 5).
  if (slowCount >= n - 1) {
    return '!';
  }
  // Uncertain: at least 2 pairs crossed the threshold.
  if (slowCount >= 2) {
    return '?';
  }
  return '';
}

function formatPercentDelta(pct: number, marker: '!' | '?' | ''): string {
  const sign = pct > 0 ? '+' : '';
  const base = `${sign}${pct.toFixed(1)}%`;
  return marker ? `${base} ${marker}` : `${base}  `;
}

export function renderCompareTable(
  entries: readonly PairedComparisonEntry[],
  options: {
    baseLabel: string;
    headLabel: string;
    pairs: number;
    thresholdPct?: number;
    verbose?: boolean;
  },
): string {
  const thresholdPct = options.thresholdPct ?? 5;
  const repeatableMin = Math.max(2, options.pairs - 1);

  type DisplayRow = {
    scenario: string;
    baseUs: string;
    headUs: string;
    delta: string;
    redisLines: string[];
    pgLines: string[];
    raw: PairedComparisonEntry;
  };

  const rows: DisplayRow[] = entries.map((e) => {
    if (e.status === 'new') {
      return {
        scenario: e.name,
        baseUs: '—',
        headUs: e.headMedianNs !== null ? formatDurationUs(e.headMedianNs) : '—',
        delta: 'new',
        redisLines: ['new'],
        pgLines: ['new'],
        raw: e,
      };
    }
    if (e.status === 'removed') {
      return {
        scenario: e.name,
        baseUs: e.baseMedianNs !== null ? formatDurationUs(e.baseMedianNs) : '—',
        headUs: '—',
        delta: 'removed',
        redisLines: ['removed'],
        pgLines: ['removed'],
        raw: e,
      };
    }

    const baseUs = e.baseMedianNs !== null ? formatDurationUs(e.baseMedianNs) : '—';
    const headUs = e.headMedianNs !== null ? formatDurationUs(e.headMedianNs) : '—';
    const medPct = medianNumber(e.pairedPercentDeltas);
    const marker = classifySlowdownMarker(e.pairedPercentDeltas, thresholdPct);
    const delta = medPct !== null ? formatPercentDelta(medPct, marker) : '—';

    const redisChanges =
      e.baseCounters && e.headCounters
        ? diffRedisCounts(e.baseCounters.redis, e.headCounters.redis)
        : ['incomparable'];
    const pgChanges =
      e.baseCounters && e.headCounters
        ? diffPostgresCounts(e.baseCounters.postgres, e.headCounters.postgres)
        : ['incomparable'];

    return {
      scenario: e.name,
      baseUs,
      headUs,
      delta,
      redisLines: redisChanges.length > 0 ? redisChanges : ['='],
      pgLines: pgChanges.length > 0 ? pgChanges : ['='],
      raw: e,
    };
  });

  const wScenario = Math.max('Scenario'.length, ...rows.map((r) => r.scenario.length));
  const wBase = Math.max(options.baseLabel.length, ...rows.map((r) => r.baseUs.length));
  const wHead = Math.max(options.headLabel.length, ...rows.map((r) => r.headUs.length));
  const wDelta = Math.max('Paired Δ'.length, ...rows.map((r) => r.delta.length));
  const wRedis = Math.max(
    'Redis changes'.length,
    ...rows.flatMap((r) => r.redisLines.map((l) => l.length)),
  );
  const wPg = Math.max(
    'Postgres changes'.length,
    ...rows.flatMap((r) => r.pgLines.map((l) => l.length)),
  );

  const jsGroupWidth = wBase + 2 + wHead + 2 + wDelta;

  const thresholdLine =
    options.pairs >= 4
      ? `Slowdown ≥${thresholdPct}% in ${repeatableMin}–${options.pairs} pairs (!) or 2–${repeatableMin - 1} pairs (?) out of ${options.pairs}`
      : options.pairs === 3
        ? `Slowdown ≥${thresholdPct}% in 2–3 pairs (!) out of 3`
        : `Single-pair run (${options.pairs} pair) · timing markers require ≥3 pairs`;

  const headerLines = [
    `${options.baseLabel} → ${options.headLabel} · per operation · median local JS with in-memory stubs · no network`,
    thresholdLine,
    '= unchanged I/O    — no action    Redis batches = trips × keys/trip',
    '',
    ' '.repeat(wScenario + 2) + centerHeader('Local JS (µs)', jsGroupWidth),
    [
      padRight('Scenario', wScenario),
      padLeft(options.baseLabel, wBase),
      padLeft(options.headLabel, wHead),
      padLeft('Paired Δ', wDelta),
      padRight('Redis changes', wRedis),
      padRight('Postgres changes', wPg),
    ].join('  '),
    [
      '─'.repeat(wScenario),
      '─'.repeat(wBase),
      '─'.repeat(wHead),
      '─'.repeat(wDelta),
      '─'.repeat(wRedis),
      '─'.repeat(wPg),
    ].join('  '),
  ];

  const lines = [...headerLines];
  for (const row of rows) {
    const lineCount = Math.max(row.redisLines.length, row.pgLines.length);
    for (let i = 0; i < lineCount; i++) {
      lines.push(
        [
          padRight(i === 0 ? row.scenario : '', wScenario),
          padLeft(i === 0 ? row.baseUs : '', wBase),
          padLeft(i === 0 ? row.headUs : '', wHead),
          padLeft(i === 0 ? row.delta : '', wDelta),
          padRight(row.redisLines[i] ?? '', wRedis),
          row.pgLines[i] ?? '',
        ]
          .join('  ')
          .trimEnd(),
      );
    }
  }

  if (options.verbose) {
    lines.push('', 'Per-pair Δ JS (%):');
    for (const e of entries) {
      if (e.pairedPercentDeltas.length > 0) {
        const formatted = e.pairedPercentDeltas
          .map((d) => `${d > 0 ? '+' : ''}${d.toFixed(1)}%`)
          .join(', ');
        lines.push(`  ${e.name}: [${formatted}]`);
      }
    }
  }

  return lines.join('\n');
}
