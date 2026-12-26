import { do_not_optimize, measure } from 'mitata';
import assert from 'node:assert/strict';

import type { Harness } from './harness.ts';
import { createHarness } from './harness.ts';

export interface ScenarioSteps<TInput, TResult> {
  /**
   * Restores what `run` changes in Redis or Postgres. A scenario that changes neither leaves this
   * out, which lets its runs be timed in batches.
   */
  readonly restoreState?: () => void;
  /** Creates the input of one run, outside the measured time. */
  readonly createInput: () => TInput;
  /** The measured operation. */
  readonly run: (input: TInput) => TResult | Promise<TResult>;
  /** Throws if `run` did not do what the scenario is meant to measure. */
  readonly verify: (result: TResult) => void;
}

export interface Scenario {
  readonly name: string;
  readonly setUpAsync: (harness: Harness) => Promise<ScenarioSteps<any, any>>;
}

export interface Timing {
  readonly medianNs: number;
  readonly p25Ns: number;
  readonly p75Ns: number;
  readonly samples: number;
}

export interface ScenarioResult {
  readonly name: string;
  readonly redis: readonly string[];
  readonly postgres: readonly string[];
  readonly timing: Timing | null;
}

const MIN_TIMED_RUNS = 512;
const BATCH_SIZE = 64;

/**
 * Records a scenario's I/O and, unless `timeMs` is null, times it for at least that long.
 */
export async function measureScenarioAsync(
  { name, setUpAsync }: Scenario,
  timeMs: number | null,
): Promise<ScenarioResult> {
  const harness = createHarness();
  const steps = await setUpAsync(harness);
  const io = await recordIOAsync(harness, steps);
  const timing = timeMs === null ? null : await timeAsync(steps, timeMs);

  // Record again to check that no run so far, timed or not, left behind anything that changes the I/O
  assert.deepEqual(
    await recordIOAsync(harness, steps),
    io,
    `The I/O of "${name}" differs between runs. Restore everything that \`run\` changes in \`restoreState\`, and remove randomness from the scenario.`,
  );
  return { name, ...io, timing };
}

function prepareInput<TInput>(steps: ScenarioSteps<TInput, unknown>): TInput {
  steps.restoreState?.();
  return steps.createInput();
}

async function recordIOAsync(
  { redis, database }: Harness,
  steps: ScenarioSteps<any, any>,
): Promise<Pick<ScenarioResult, 'redis' | 'postgres'>> {
  const input = prepareInput(steps);
  redis.log.start();
  database.log.start();
  let result: unknown;
  let io: Pick<ScenarioResult, 'redis' | 'postgres'>;
  try {
    result = await steps.run(input);
  } finally {
    io = { redis: redis.log.stop(), postgres: database.log.stop() };
  }
  steps.verify(result);
  return io;
}

async function timeAsync(steps: ScenarioSteps<any, any>, timeMs: number): Promise<Timing> {
  // By default mitata batches runs if the first, cold ones are fast enough, so the same code could
  // be timed in batches in one process and run by run in the next. Fix the choice per scenario.
  const samplingOptions = steps.restoreState
    ? { batch_threshold: 0, min_samples: MIN_TIMED_RUNS }
    : {
        warmup_threshold: Infinity,
        batch_threshold: Infinity,
        batch_samples: BATCH_SIZE,
        min_samples: MIN_TIMED_RUNS / BATCH_SIZE,
      };

  const stats = await measure(
    function* () {
      // mitata's types omit this form, which computes the argument of `bench` before each sample
      yield {
        0: () => prepareInput(steps),
        async bench(input: unknown) {
          do_not_optimize(await steps.run(input));
        },
      } as any;
    },
    { min_cpu_time: timeMs * 1e6, ...samplingOptions },
  );

  return {
    medianNs: stats.p50,
    p25Ns: stats.p25,
    p75Ns: stats.p75,
    samples: stats.samples.length,
  };
}
