/**
 * Wait for every promise to settle, then rethrow the first rejection in array order. The error is
 * not wrapped in an `AggregateError` so that callers can check its class, such as
 * `EntityCacheAdapterTransientError`.
 *
 * @internal
 */
export async function settleAllOrRethrowFirstAsync(
  promises: readonly Promise<unknown>[],
): Promise<void> {
  const firstRejection = (await Promise.allSettled(promises)).find(
    (result) => result.status === 'rejected',
  );
  if (firstRejection) {
    throw firstRejection.reason;
  }
}
