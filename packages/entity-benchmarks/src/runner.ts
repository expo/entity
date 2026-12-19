import { do_not_optimize, measure } from 'mitata';

import type { ScenarioCounters, ScenarioRunResult, TimingStats } from './counters.ts';
import type { BenchmarkScenario } from './scenarios.ts';

export interface RunOptions {
  readonly countsOnly?: boolean;
  readonly filter?: RegExp | undefined;
  readonly minCpuTimeMs?: number;
}

function captureCountsOnceAsync(scenario: BenchmarkScenario<any, any>): Promise<ScenarioCounters> {
  return (async () => {
    const harness = scenario.createHarness();
    await scenario.seed(harness);

    const prepared = scenario.prepare(harness);
    harness.redisClient.resetCounts();
    harness.dbProvider.recorder.resetCounts();
    harness.metricsAdapter.resetCounts();

    harness.redisClient.setRecording(true);
    harness.dbProvider.recorder.setRecording(true);
    harness.metricsAdapter.setRecording(true);
    try {
      const result = await scenario.run(prepared, harness);
      scenario.verify(result, prepared);
    } finally {
      harness.redisClient.setRecording(false);
      harness.dbProvider.recorder.setRecording(false);
      harness.metricsAdapter.setRecording(false);
    }

    return {
      redis: harness.redisClient.getCounts(),
      postgres: harness.dbProvider.recorder.getCounts(),
      metrics: harness.metricsAdapter.getCounts(),
    };
  })();
}

/**
 * Pass 1: run the scenario twice in fresh harnesses and assert exact counter determinism.
 */
export async function measureScenarioCountsAsync(
  scenario: BenchmarkScenario<any, any>,
): Promise<ScenarioCounters> {
  const first = await captureCountsOnceAsync(scenario);
  const second = await captureCountsOnceAsync(scenario);
  if (JSON.stringify(first) !== JSON.stringify(second)) {
    throw new Error(
      `Non-deterministic I/O counts for scenario "${scenario.name}":\n  first:  ${JSON.stringify(first)}\n  second: ${JSON.stringify(second)}`,
    );
  }
  return first;
}

/**
 * Pass 2: measure steady-state median local JS time using mitata with counter recording disabled.
 */
export async function measureScenarioTimingAsync(
  scenario: BenchmarkScenario<any, any>,
  minCpuTimeMs: number,
): Promise<TimingStats> {
  const harness = scenario.createHarness();
  await scenario.seed(harness);
  harness.redisClient.setRecording(false);
  harness.dbProvider.recorder.setRecording(false);
  harness.metricsAdapter.setRecording(false);

  const minCpuTimeNs = minCpuTimeMs * 1e6;

  const stats = await measure(
    function* () {
      yield {
        0() {
          return scenario.prepare(harness);
        },
        async bench(prepared: any) {
          do_not_optimize(await scenario.run(prepared, harness));
        },
      } as any;
    },
    scenario.stateful
      ? {
          min_cpu_time: minCpuTimeNs,
          min_samples: 30,
          batch_threshold: 0,
        }
      : {
          min_cpu_time: minCpuTimeNs,
          min_samples: 30,
        },
  );

  return {
    medianNs: stats.p50,
    p25Ns: stats.p25,
    p75Ns: stats.p75,
    p99Ns: stats.p99,
    samples: stats.samples.length,
  };
}

export async function runBenchmarkSuiteAsync(
  scenarios: readonly BenchmarkScenario<any, any>[],
  options: RunOptions = {},
): Promise<ScenarioRunResult[]> {
  const filtered = options.filter
    ? scenarios.filter((s) => options.filter!.test(s.name) || options.filter!.test(s.id))
    : scenarios;

  const minCpuTimeMs = options.minCpuTimeMs ?? 250;
  const results: ScenarioRunResult[] = [];

  for (const scenario of filtered) {
    const counters = await measureScenarioCountsAsync(scenario);
    const timing = options.countsOnly
      ? null
      : await measureScenarioTimingAsync(scenario, minCpuTimeMs);

    results.push({
      id: scenario.id,
      name: scenario.name,
      counters,
      timing,
    });
  }

  return results;
}
