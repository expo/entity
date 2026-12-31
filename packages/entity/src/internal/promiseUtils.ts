/**
 * Run each async step sequentially, continuing even when an earlier step throws, then rethrow the
 * first error. The error is not wrapped in an `AggregateError` so callers can check its class.
 *
 * Choose this when steps must execute in order (one after another) and later cleanup steps must
 * still run after an earlier failure.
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
 * Wait for every already-started promise to settle and rethrow the first rejection in array order.
 * The error is not wrapped in an `AggregateError` so callers can check its class.
 *
 * Choose this for already-started concurrent promises belonging to an ordered registration list
 * (such as a mutation trigger group), when every started promise must finish before the caller
 * handles a failure and callers expect deterministic registration-order error selection rather
 * than whichever promise rejected fastest.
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
 * Invoke every callback (converting synchronous throws into rejections), wait for all of them to
 * settle, and rethrow the first rejection in registration (array) order. The error is not wrapped
 * in an `AggregateError` so callers can check its class.
 *
 * Choose this over `settleInInputOrderAsync` when callbacks have not been started yet (such as
 * post-commit invalidations, post-commit callbacks, and `afterCommit` triggers) and every callback
 * must still run even if an earlier callback throws synchronously.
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
 * Resolve all started promises like `Promise.all`, or on rejection drain every remaining started
 * promise with `Promise.allSettled` before rethrowing the first rejection observed by the join.
 *
 * Choose this over `Promise.all` for concurrent independent operations (such as validators,
 * composite privacy sub-rules, multi-row read checks, cascade planning, `SET_NULL` writes, and
 * sibling deletions) where you want `Promise.all`'s first-failure semantics without leaving
 * in-flight sibling queries or writes running against the same transaction after a rejection.
 *
 * @internal
 */
export async function allOrDrainOnRejectionAsync<T>(
  promises: readonly PromiseLike<T>[],
): Promise<T[]> {
  if (promises.length === 0) {
    return [];
  }
  if (promises.length === 1) {
    return [await promises[0]!];
  }
  // Only copy and normalize non-Promise thenables (such as Knex query builders) so native Promise
  // inputs avoid allocating a copy array while lazy thenables still execute only once across
  // Promise.all and Promise.allSettled
  let normalized: PromiseLike<T>[] | undefined;
  for (let i = 0; i < promises.length; i++) {
    const promise = promises[i]!;
    if (!(promise instanceof Promise)) {
      normalized ??= promises.slice();
      normalized[i] = Promise.resolve(promise);
    }
  }
  const settledInputs = normalized ?? promises;
  try {
    return await Promise.all(settledInputs);
  } catch (e) {
    await Promise.allSettled(settledInputs);
    throw e;
  }
}
