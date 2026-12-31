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
 * Wait for every started promise to settle and rethrow the first rejection in array order. The
 * error is not wrapped in an `AggregateError` so callers can check its class.
 *
 * @internal
 */
export async function settleInInputOrderAsync(
  promises: readonly PromiseLike<unknown>[],
): Promise<void> {
  const results = await Promise.allSettled(promises);
  const firstRejection = results.find((result) => result.status === 'rejected');
  if (firstRejection) {
    throw firstRejection.reason;
  }
}

/**
 * Start every callback (converting synchronous throws into rejections), wait for all of them to
 * settle, and rethrow the first rejection in registration (array) order. The error is not wrapped
 * in an `AggregateError` so callers can check its class.
 *
 * @internal
 */
export async function runAllCallbacksAsync(
  callbacks: readonly (() => Promise<unknown>)[],
): Promise<void> {
  await settleInInputOrderAsync(
    callbacks.map(async (callback) => {
      await callback();
    }),
  );
}

/**
 * Alias for `runAllCallbacksAsync`.
 *
 * @internal
 */
export const settleAllThenRethrowFirstAsync = runAllCallbacksAsync;

/**
 * Resolve all started promises like `Promise.all`, or on rejection drain every remaining started
 * promise with `Promise.allSettled` before rethrowing the first rejection observed in time.
 * Normalizes each input once via `Promise.resolve` so lazy thenables (such as Knex query builders)
 * are never executed twice.
 *
 * @internal
 */
export async function allOrDrainOnRejectionAsync<T>(
  promises: readonly PromiseLike<T>[],
): Promise<T[]> {
  const normalized = promises.map((promise) => Promise.resolve(promise));
  try {
    return await Promise.all(normalized);
  } catch (e) {
    await Promise.allSettled(normalized);
    throw e;
  }
}
