import { describe, expect, it } from '@jest/globals';

import {
  allOrDrainOnRejectionAsync,
  runAllCallbacksAsync,
  settleInInputOrderAsync,
} from '../promiseUtils.ts';

describe('promiseUtils', () => {
  it('settleInInputOrderAsync drains all promises and rethrows the earliest index', async () => {
    const firstError = new Error('index 0');
    const secondError = new Error('index 1');
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let thirdFinished = false;

    const p0 = (async (): Promise<void> => {
      await firstGate;
      throw firstError;
    })();
    const p1 = Promise.reject(secondError);
    const p2 = (async (): Promise<void> => {
      releaseFirst();
      await Promise.resolve();
      thirdFinished = true;
    })();

    await expect(settleInInputOrderAsync([p0, p1, p2])).rejects.toBe(firstError);
    expect(thirdFinished).toBe(true);
  });

  it('runAllCallbacksAsync runs all callbacks after a synchronous throw and preserves registration order', async () => {
    const syncError = new Error('sync');
    const events: string[] = [];

    await expect(
      runAllCallbacksAsync([
        async (): Promise<void> => {
          events.push('first');
          await Promise.resolve();
        },
        (): Promise<void> => {
          events.push('second-sync');
          throw syncError;
        },
        async (): Promise<void> => {
          events.push('third');
          await Promise.resolve();
          throw new Error('third-err');
        },
      ]),
    ).rejects.toBe(syncError);
    expect(events).toEqual(['first', 'second-sync', 'third']);
  });

  it('allOrDrainOnRejectionAsync returns values on success and drains before rethrowing first chronological failure', async () => {
    await expect(allOrDrainOnRejectionAsync([])).resolves.toEqual([]);
    await expect(allOrDrainOnRejectionAsync([Promise.resolve(1)])).resolves.toEqual([1]);
    await expect(
      allOrDrainOnRejectionAsync([Promise.resolve(1), Promise.resolve(2)]),
    ).resolves.toEqual([1, 2]);

    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let slowSettled = false;

    const slow = (async (): Promise<void> => {
      await slowGate;
      slowSettled = true;
      throw new Error('later index-0 error');
    })();
    // eslint-disable-next-line prefer-promise-reject-errors -- verify undefined rejection preservation
    const fastUndefined = Promise.reject(undefined);
    const joinPromise = allOrDrainOnRejectionAsync([slow, fastUndefined]);
    await Promise.resolve();
    expect(slowSettled).toBe(false);
    releaseSlow();

    let caught: unknown = Symbol('unthrown');
    try {
      await joinPromise;
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeUndefined();
    expect(slowSettled).toBe(true);

    // Lazy thenables (such as Knex query builders) must be invoked only once across Promise.all
    // and Promise.allSettled on the rejection path, and the first invocation must settle before
    // allOrDrainOnRejectionAsync rejects
    let invocations = 0;
    let firstInvocationSettled = false;
    let releaseLazy!: () => void;
    const lazyGate = new Promise<void>((resolve) => {
      releaseLazy = resolve;
    });
    const lazyThenable: PromiseLike<void> = {
      // oxlint-disable-next-line unicorn/no-thenable -- test lazy thenables like Knex query builders
      then(onFulfilled, onRejected) {
        invocations += 1;
        if (invocations === 1) {
          return lazyGate
            .then(() => {
              firstInvocationSettled = true;
            })
            .then(onFulfilled, onRejected);
        }
        return Promise.resolve().then(onFulfilled, onRejected);
      },
    };
    let secondInvocations = 0;
    const secondLazyThenable: PromiseLike<void> = {
      // oxlint-disable-next-line unicorn/no-thenable -- test multiple lazy thenables in one join
      then(onFulfilled, onRejected) {
        secondInvocations += 1;
        return Promise.resolve().then(onFulfilled, onRejected);
      },
    };
    const siblingError = new Error('sibling failed');
    const lazyJoin = allOrDrainOnRejectionAsync([
      lazyThenable,
      Promise.reject(siblingError),
      secondLazyThenable,
    ]);
    await Promise.resolve();
    expect(firstInvocationSettled).toBe(false);
    releaseLazy();
    await expect(lazyJoin).rejects.toBe(siblingError);
    expect(invocations).toBe(1);
    expect(secondInvocations).toBe(1);
    expect(firstInvocationSettled).toBe(true);
  });
});
