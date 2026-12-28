/**
 * Run each async step sequentially, continuing even when an earlier step throws, then rethrow the
 * first error. The error is not wrapped in an `AggregateError` so callers can check its class.
 *
 * @internal
 */
export async function runEachThenRethrowFirstAsync(
  steps: readonly (() => Promise<unknown>)[],
): Promise<void> {
  let firstFailure: { error: unknown } | undefined;
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      firstFailure ??= { error: e };
    }
  }
  if (firstFailure) {
    throw firstFailure.error;
  }
}

/**
 * Start every callback (converting synchronous throws into rejections), wait for all of them to
 * settle, and rethrow the first rejection in array order. The error is not wrapped in an
 * `AggregateError` so callers can check its class.
 *
 * @internal
 */
export async function settleAllThenRethrowFirstAsync(
  callbacks: readonly (() => Promise<unknown>)[],
): Promise<void> {
  const results = await Promise.allSettled(
    callbacks.map(async (callback) => {
      await callback();
    }),
  );
  const firstRejection = results.find((result) => result.status === 'rejected');
  if (firstRejection) {
    throw firstRejection.reason;
  }
}
