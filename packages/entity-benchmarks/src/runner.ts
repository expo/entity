import { do_not_optimize, measure } from 'mitata';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import type { Harness, HarnessState, RecordedOperation, ReplyMode } from './harness.ts';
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
  /** Ordered cross-service I/O trace recorded under turn-separated replies. */
  readonly operations: readonly RecordedOperation[];
  readonly redis: readonly string[];
  readonly postgres: readonly string[];
  readonly timing: Timing | null;
}

const MIN_TIMED_RUNS = 512;
const BATCH_SIZE = 64;

/**
 * Records a scenario's ordered cross-service I/O with turn-separated replies and, unless `timeMs`
 * is null or immediate replies change the recorded operation sequence, times it for at least
 * `timeMs` milliseconds.
 */
export async function measureScenarioAsync(
  { name, setUpAsync }: Scenario,
  timeMs: number | null,
): Promise<ScenarioResult> {
  const harness = createHarness();
  const steps = await setUpAsync(harness);
  const initialState = harness.snapshotState();
  const operations = await recordIOAsync(harness, steps, 'async', initialState, name);

  let timing: Timing | null = null;
  if (timeMs !== null) {
    // Only time a scenario when immediate replies execute the exact same cross-service I/O
    // sequence as turn-separated replies; otherwise timing would measure a different workload.
    const immediateOperations = await recordIOAsync(
      harness,
      steps,
      'immediate',
      initialState,
      name,
    );
    if (isDeepStrictEqual(immediateOperations, operations)) {
      timing = await timeAsync(steps, timeMs);
    }
  }

  // Record again to check that no run so far, timed or not, left behind state or changed the I/O
  assert.deepEqual(
    await recordIOAsync(harness, steps, 'async', initialState, name),
    operations,
    `The I/O of "${name}" differs between runs. Restore everything that \`run\` changes in \`restoreState\`, and remove randomness from the scenario.`,
  );

  const redis: string[] = [];
  const postgres: string[] = [];
  for (const entry of operations) {
    if (entry.service === 'redis') {
      redis.push(entry.operation);
    } else {
      postgres.push(entry.operation);
    }
  }
  return { name, operations, redis, postgres, timing };
}

function prepareInput<TInput>(steps: ScenarioSteps<TInput, unknown>): TInput {
  steps.restoreState?.();
  return steps.createInput();
}

async function recordIOAsync(
  harness: Harness,
  steps: ScenarioSteps<any, any>,
  replyMode: ReplyMode,
  initialState: HarnessState,
  name: string,
): Promise<readonly RecordedOperation[]> {
  const input = prepareInput(steps);
  assert.deepEqual(
    harness.snapshotState(),
    initialState,
    `The state of "${name}" was not restored before running. Restore everything that \`run\` changes in \`restoreState\`.`,
  );
  const { result, operations } = await harness.recordAsync(replyMode, () => steps.run(input));
  steps.verify(result);
  return operations;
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

  // Disable mitata's 1 GiB Uint8Array GC fallback when Node is run without --expose-gc (e.g. Jest)
  const gc = typeof globalThis.gc === 'function' ? globalThis.gc : false;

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
    { min_cpu_time: timeMs * 1e6, gc, ...samplingOptions },
  );

  return {
    medianNs: stats.p50,
    p25Ns: stats.p25,
    p75Ns: stats.p75,
    samples: stats.samples.length,
  };
}
