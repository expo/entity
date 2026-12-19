import { describe, expect, it } from '@jest/globals';

import {
  createEmptyMetricsCounts,
  createEmptyPostgresCounts,
  createEmptyRedisCounts,
  getTotalPostgresQueries,
  getTotalRedisTrips,
} from '../counters.ts';
import {
  classifySlowdownMarker,
  diffPostgresCounts,
  diffRedisCounts,
  formatPostgresSummary,
  formatRedisAction,
  renderCompareTable,
  renderSingleRunTable,
} from '../format.ts';
import { runBenchmarkSuiteAsync } from '../runner.ts';
import { createBenchmarkScenarios } from '../scenarios.ts';

describe('entity benchmarks', () => {
  it('records exact deterministic Redis and Postgres operation counts for every scenario', async () => {
    const results = await runBenchmarkSuiteAsync(createBenchmarkScenarios(), { countsOnly: true });
    const byId = new Map(results.map((r) => [r.id, r]));

    expect(byId.get('load-by-id-dataloader-hit')?.counters).toMatchObject({
      redis: { mgetTrips: 0, setTrips: 0, delTrips: 0 },
      postgres: {
        select: { queries: 0, rows: 0 },
        insert: { queries: 0, rows: 0 },
        update: { queries: 0, rows: 0 },
        delete: { queries: 0, rows: 0 },
      },
    });

    expect(byId.get('load-by-id-redis-hit')?.counters).toMatchObject({
      redis: { mgetTrips: 1, mgetBatchSizes: [1], mgetHits: 1, setTrips: 0, delTrips: 0 },
      postgres: { select: { queries: 0, rows: 0 } },
    });

    expect(byId.get('load-by-id-redis-neg-hit')?.counters).toMatchObject({
      redis: { mgetTrips: 1, mgetBatchSizes: [1], mgetNegHits: 1, setTrips: 0, delTrips: 0 },
      postgres: { select: { queries: 0, rows: 0 } },
    });

    expect(byId.get('load-by-id-redis-miss')?.counters).toMatchObject({
      redis: {
        mgetTrips: 1,
        mgetBatchSizes: [1],
        mgetMisses: 1,
        setTrips: 1,
        setBatchSizes: [1],
        setPositiveKeys: 1,
        delTrips: 0,
      },
      postgres: { select: { queries: 1, rows: 1, emptyQueries: 0 } },
    });

    expect(byId.get('load-by-id-missing-row')?.counters).toMatchObject({
      redis: {
        mgetTrips: 1,
        mgetBatchSizes: [1],
        mgetMisses: 1,
        setTrips: 1,
        setBatchSizes: [1],
        setNegKeys: 1,
        delTrips: 0,
      },
      postgres: { select: { queries: 1, rows: 0, emptyQueries: 1 } },
    });

    expect(byId.get('load-many-100-half-hit')?.counters).toMatchObject({
      redis: {
        mgetTrips: 1,
        mgetBatchSizes: [100],
        mgetHits: 50,
        mgetMisses: 50,
        setTrips: 1,
        setBatchSizes: [50],
        setPositiveKeys: 50,
        delTrips: 0,
      },
      postgres: { select: { queries: 1, rows: 50, emptyQueries: 0 } },
    });

    const createResult = byId.get('create-two-cached-keys')!;
    expect(getTotalRedisTrips(createResult.counters.redis)).toBe(2);
    expect(createResult.counters.postgres).toMatchObject({
      insert: { queries: 1, rows: 1 },
      select: { queries: 1, rows: 1 },
    });

    const updateResult = byId.get('update-two-cached-keys')!;
    expect(updateResult.counters.postgres).toMatchObject({
      update: { queries: 1, rows: 1 },
      select: { queries: 1, rows: 1 },
    });
    expect(getTotalRedisTrips(updateResult.counters.redis)).toBeGreaterThanOrEqual(2);

    const cascade10 = byId.get('cascade-delete-10-children')!;
    expect(cascade10.counters.postgres.delete).toMatchObject({ queries: 11, rows: 11 });
    expect(getTotalPostgresQueries(cascade10.counters.postgres)).toBeGreaterThanOrEqual(12);

    const table = renderSingleRunTable(results, { verbose: true });
    expect(table).toContain('Redis (trips × keys/trip)');
    expect(table).toContain('Count VERB (total rows)');
    expect(table).toContain('1×100');
    expect(table).toContain('1 SELECT (0)');
  });

  it('formats uneven Redis batches, empty SQL queries, and PR comparison diffs accurately', () => {
    expect(formatRedisAction([])).toBe('—');
    expect(formatRedisAction([1, 1, 1, 2])).toBe('3×1 + 1×2');
    expect(formatRedisAction([1], 1)).toBe('1×1 neg');
    expect(formatRedisAction([100], 10)).toBe('1×100 (10 neg)');

    expect(
      formatPostgresSummary({
        ...createEmptyPostgresCounts(),
        select: { queries: 2, rows: 50, emptyQueries: 1 },
      }),
    ).toBe('2 SELECT (50, 1 empty)');

    // Catch a fill turning into an eviction even when total trips and keys stay identical.
    const redisBase = {
      ...createEmptyRedisCounts(),
      mgetTrips: 1,
      mgetBatchSizes: [1],
      mgetMisses: 1,
      setTrips: 1,
      setBatchSizes: [1],
      setPositiveKeys: 1,
    };
    const redisHead = {
      ...createEmptyRedisCounts(),
      mgetTrips: 1,
      mgetBatchSizes: [1],
      mgetMisses: 1,
      delTrips: 1,
      delBatchSizes: [1],
    };
    expect(diffRedisCounts(redisBase, redisHead)).toEqual(['SET 1×1 → —', 'DEL — → 1×1']);

    // Catch an extra empty SELECT even when row totals stay unchanged.
    const pgBase = {
      ...createEmptyPostgresCounts(),
      select: { queries: 1, rows: 50, emptyQueries: 0 },
    };
    const pgHead = {
      ...createEmptyPostgresCounts(),
      select: { queries: 2, rows: 50, emptyQueries: 1 },
    };
    expect(diffPostgresCounts(pgBase, pgHead)).toEqual([
      'Queries 1 → 2',
      'SELECTs 1 → 2',
      'Empty SELECTs 0 → 1',
    ]);

    expect(classifySlowdownMarker([6, 7, 5, 8, 9], 5)).toBe('!');
    expect(classifySlowdownMarker([6, 7, 1, 1, 1], 5)).toBe('?');
    expect(classifySlowdownMarker([6, 1, 1, 1, 1], 5)).toBe('');

    const compareOutput = renderCompareTable(
      [
        {
          id: 'load-by-id-redis-miss',
          name: 'loadByID (Redis miss)',
          status: 'matched',
          baseCounters: {
            redis: redisBase,
            postgres: pgBase,
            metrics: createEmptyMetricsCounts(),
          },
          headCounters: {
            redis: redisHead,
            postgres: pgHead,
            metrics: createEmptyMetricsCounts(),
          },
          baseMedianNs: 10000,
          headMedianNs: 10800,
          pairedPercentDeltas: [7.5, 8.1, 8.0, 8.2, 7.9],
        },
      ],
      { baseLabel: 'main', headLabel: 'HEAD', pairs: 5 },
    );
    expect(compareOutput).toContain('+8.0% !');
    expect(compareOutput).toContain('SET 1×1 → —');
    expect(compareOutput).toContain('Empty SELECTs 0 → 1');
  });
});
