import { describe, expect, it, jest } from '@jest/globals';
import assert from 'assert';
import invariant from 'invariant';

import { EntityCompanionProvider } from '../EntityCompanionProvider.ts';
import type { TransactionConfig } from '../EntityQueryContext.ts';
import {
  EntityQueryContext,
  TransactionalDataLoaderMode,
  TransactionIsolationLevel,
} from '../EntityQueryContext.ts';
import { EntityQueryContextProvider } from '../EntityQueryContextProvider.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import { InMemoryFullCacheStubCacheAdapterProvider } from '../utils/__testfixtures__/StubCacheAdapter.ts';
import { StubDatabaseAdapterProvider } from '../utils/__testfixtures__/StubDatabaseAdapterProvider.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';

describe(EntityQueryContext, () => {
  describe('callbacks', () => {
    it('calls all callbacks, and calls invalidation first', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const preCommitFirstCallback = jest.fn(async (): Promise<void> => {});
      const preCommitSecondCallback = jest.fn(async (): Promise<void> => {});
      const postCommitInvalidationCallback = jest.fn(async (): Promise<void> => {
        invariant(
          preCommitFirstCallback.mock.calls.length === 1,
          'preCommit should be called before postCommitInvalidation',
        );
        invariant(
          preCommitSecondCallback.mock.calls.length === 1,
          'preCommit should be called before postCommitInvalidation',
        );
      });
      const postCommitCallback = jest.fn(async (): Promise<void> => {
        invariant(
          preCommitFirstCallback.mock.calls.length === 1,
          'preCommit should be called before postCommit',
        );
        invariant(
          preCommitSecondCallback.mock.calls.length === 1,
          'preCommit should be called before postCommit',
        );
        invariant(
          postCommitInvalidationCallback.mock.calls.length === 1,
          'postCommitInvalidation should be called before postCommit',
        );
      });

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          queryContext.appendPostCommitCallback(postCommitCallback);
          queryContext.appendPostCommitInvalidationCallback(postCommitInvalidationCallback);
          queryContext.appendPreCommitCallback(preCommitSecondCallback, 2);
          queryContext.appendPreCommitCallback(preCommitFirstCallback, 1);
        },
      );

      expect(preCommitFirstCallback).toHaveBeenCalledTimes(1);
      expect(preCommitSecondCallback).toHaveBeenCalledTimes(1);
      expect(postCommitCallback).toHaveBeenCalledTimes(1);
      expect(postCommitInvalidationCallback).toHaveBeenCalledTimes(1);
    });

    it('prevents transaction from finishing when precommit throws (post commit callbacks are not called)', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const preCommitCallback = jest.fn(async (): Promise<void> => {
        throw new Error('wat');
      });
      const postCommitInvalidationCallback = jest.fn(async (): Promise<void> => {});
      const postCommitCallback = jest.fn(async (): Promise<void> => {});

      await expect(
        viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            queryContext.appendPostCommitCallback(postCommitCallback);
            queryContext.appendPostCommitInvalidationCallback(postCommitInvalidationCallback);
            queryContext.appendPreCommitCallback(preCommitCallback, 0);
          },
        ),
      ).rejects.toThrow('wat');

      expect(preCommitCallback).toHaveBeenCalledTimes(1);
      expect(postCommitCallback).toHaveBeenCalledTimes(0);
      expect(postCommitInvalidationCallback).toHaveBeenCalledTimes(0);
    });

    it('calls callbacks correctly for nested transactions', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const preCommitCallback = jest.fn(async (): Promise<void> => {});
      const preCommitNestedCallback = jest.fn(async (): Promise<void> => {});
      const preCommitNestedCallbackThrow = jest.fn(async (): Promise<void> => {
        throw new Error('wat');
      });
      const postCommitInvalidationCallback = jest.fn(async (): Promise<void> => {});
      const postCommitNestedInvalidationCallback = jest.fn(async (): Promise<void> => {});
      const postCommitCallback = jest.fn(async (): Promise<void> => {});
      const postCommitNestedCallback = jest.fn(async (): Promise<void> => {});

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          queryContext.appendPostCommitCallback(postCommitCallback);
          queryContext.appendPostCommitInvalidationCallback(postCommitInvalidationCallback);
          queryContext.appendPreCommitCallback(preCommitCallback, 0);

          await Promise.all([
            queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
              innerQueryContext.appendPostCommitCallback(postCommitNestedCallback);
              innerQueryContext.appendPostCommitInvalidationCallback(
                postCommitNestedInvalidationCallback,
              );
              innerQueryContext.appendPreCommitCallback(preCommitNestedCallback, 0);
            }),
            (async () => {
              try {
                await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
                  // these two shouldn't be called due to throwing pre-commit callback
                  innerQueryContext.appendPostCommitCallback(postCommitNestedCallback);
                  innerQueryContext.appendPostCommitInvalidationCallback(
                    postCommitNestedInvalidationCallback,
                  );
                  innerQueryContext.appendPreCommitCallback(preCommitNestedCallbackThrow, 0);
                });
              } catch {}
            })(),
          ]);
        },
      );

      expect(preCommitCallback).toHaveBeenCalledTimes(1);
      expect(preCommitNestedCallback).toHaveBeenCalledTimes(1);
      expect(preCommitNestedCallbackThrow).toHaveBeenCalledTimes(1);
      expect(postCommitCallback).toHaveBeenCalledTimes(1);
      expect(postCommitInvalidationCallback).toHaveBeenCalledTimes(1);
      expect(postCommitNestedInvalidationCallback).toHaveBeenCalledTimes(2);
      expect(postCommitNestedCallback).toHaveBeenCalledTimes(1);
    });

    it('runs regular post-commit callbacks after all invalidations settle, even when an invalidation fails, and selects the first error in registration order', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const slowFirstError = new Error('slow first invalidation failed');
      const fastSecondError = new Error('fast second invalidation failed');
      const events: string[] = [];
      let releaseInv1!: () => void;
      let releaseInv3!: () => void;
      const inv1Started = new Promise<void>((resolve) => {
        releaseInv1 = resolve;
      });
      const inv3Started = new Promise<void>((resolve) => {
        releaseInv3 = resolve;
      });

      const txPromise = viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          queryContext.appendPostCommitInvalidationCallback(async () => {
            await inv1Started;
            events.push('inv1-reject');
            throw slowFirstError;
          });
          queryContext.appendPostCommitInvalidationCallback(async () => {
            events.push('inv2-reject');
            throw fastSecondError;
          });
          queryContext.appendPostCommitInvalidationCallback(async () => {
            await inv3Started;
            events.push('inv3-done');
          });
          queryContext.appendPostCommitCallback(async () => {
            events.push('post1-done');
          });
        },
      );

      // Let inv2 reject immediately while inv1 and inv3 remain pending
      await new Promise((resolve) => setImmediate(resolve));
      expect(events).toEqual(['inv2-reject']);

      releaseInv1();
      await new Promise((resolve) => setImmediate(resolve));
      expect(events).toEqual(['inv2-reject', 'inv1-reject']);

      // Regular post-commit callbacks still have not started while inv3 is pending
      releaseInv3();
      await expect(txPromise).rejects.toBe(slowFirstError);
      expect(events).toEqual(['inv2-reject', 'inv1-reject', 'inv3-done', 'post1-done']);
    });

    it('preserves the invalidation error when both invalidation and post-commit callbacks fail, and settles all sibling callbacks', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const invalidationError = new Error('invalidation failed');
      const postCommitError = new Error('post-commit failed');
      const events: string[] = [];

      await expect(
        viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            queryContext.appendPostCommitInvalidationCallback(() => {
              throw invalidationError;
            });
            queryContext.appendPostCommitCallback(async () => {
              events.push('post1');
              throw postCommitError;
            });
            queryContext.appendPostCommitCallback(async () => {
              await new Promise((resolve) => setImmediate(resolve));
              events.push('post2');
            });
          },
        ),
      ).rejects.toBe(invalidationError);

      expect(events).toEqual(['post1', 'post2']);
    });

    it('settles all regular post-commit callbacks before rejecting when invalidation succeeds', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const postCommitError = new Error('post-commit failed');
      let siblingFinished = false;

      await expect(
        viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            queryContext.appendPostCommitCallback(() => {
              throw postCommitError;
            });
            queryContext.appendPostCommitCallback(async () => {
              await new Promise((resolve) => setImmediate(resolve));
              siblingFinished = true;
            });
          },
        ),
      ).rejects.toBe(postCommitError);

      expect(siblingFinished).toBe(true);
    });

    it('transfers nested callbacks to the parent even when nested invalidation fails', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const nestedError = new Error('transient nested invalidation error');
      let invalidationAttempts = 0;
      const nestedInvalidationCallback = jest.fn(async (): Promise<void> => {
        invalidationAttempts += 1;
        if (invalidationAttempts === 1) {
          throw nestedError;
        }
      });
      const nestedPostCommitCallback = jest.fn(async (): Promise<void> => {});

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (outerQueryContext) => {
          await expect(
            outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
              innerQueryContext.appendPostCommitInvalidationCallback(nestedInvalidationCallback);
              innerQueryContext.appendPostCommitCallback(nestedPostCommitCallback);
            }),
          ).rejects.toBe(nestedError);

          // The savepoint committed, and the parent continues and commits cleanly.
          expect(nestedPostCommitCallback).not.toHaveBeenCalled();
        },
      );

      expect(nestedInvalidationCallback).toHaveBeenCalledTimes(2);
      expect(nestedPostCommitCallback).toHaveBeenCalledTimes(1);
    });

    it('transfers callbacks across multiple nesting levels when an inner invalidation fails', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      let attempts = 0;
      const innerInvalidationCallback = jest.fn(async (): Promise<void> => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('transient inner invalidation error');
        }
      });
      const innerPostCommitCallback = jest.fn(async (): Promise<void> => {});

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (outerQueryContext) => {
          await outerQueryContext.runInNestedTransactionAsync(async (middleQueryContext) => {
            await expect(
              middleQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
                innerQueryContext.appendPostCommitInvalidationCallback(innerInvalidationCallback);
                innerQueryContext.appendPostCommitCallback(innerPostCommitCallback);
              }),
            ).rejects.toThrow('transient inner invalidation error');
          });
        },
      );

      // Attempted on inner (failed), middle (succeeded), and outer (succeeded)
      expect(innerInvalidationCallback).toHaveBeenCalledTimes(3);
      expect(innerPostCommitCallback).toHaveBeenCalledTimes(1);
    });

    it('runs outer and transferred post-commit callbacks even when a transferred nested invalidation fails again on outer commit', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const nestedError = new Error('nested invalidation error');
      const outerError = new Error('outer invalidation error');
      let attempts = 0;
      const nestedInvalidationCallback = jest.fn(async (): Promise<void> => {
        attempts += 1;
        throw attempts === 1 ? nestedError : outerError;
      });
      const nestedPostCommitCallback = jest.fn(async (): Promise<void> => {});
      const outerPostCommitCallback = jest.fn(async (): Promise<void> => {});

      await expect(
        viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (outerQueryContext) => {
            outerQueryContext.appendPostCommitCallback(outerPostCommitCallback);

            await expect(
              outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
                innerQueryContext.appendPostCommitInvalidationCallback(nestedInvalidationCallback);
                innerQueryContext.appendPostCommitCallback(nestedPostCommitCallback);
              }),
            ).rejects.toBe(nestedError);
          },
        ),
      ).rejects.toBe(outerError);

      expect(nestedInvalidationCallback).toHaveBeenCalledTimes(2);
      expect(outerPostCommitCallback).toHaveBeenCalledTimes(1);
      expect(nestedPostCommitCallback).toHaveBeenCalledTimes(1);
    });

    it('drops transferred inner callbacks when a middle nested transaction rolls back', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      let transferredBeforeFirstInvalidation = false;
      const innerPostCommitCallback = jest.fn(async (): Promise<void> => {});
      const outerPostCommitCallback = jest.fn(async (): Promise<void> => {});
      let innerInvalidationCallback!: jest.Mock<() => Promise<void>>;

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (outerQueryContext) => {
          outerQueryContext.appendPostCommitCallback(outerPostCommitCallback);
          await expect(
            outerQueryContext.runInNestedTransactionAsync(async (middleQueryContext) => {
              const appendInvSpy = jest.spyOn(
                middleQueryContext,
                'appendPostCommitInvalidationCallback',
              );
              const appendPostSpy = jest.spyOn(middleQueryContext, 'appendPostCommitCallback');
              innerInvalidationCallback = jest.fn(async (): Promise<void> => {
                transferredBeforeFirstInvalidation =
                  appendInvSpy.mock.calls.some(([cb]) => cb === innerInvalidationCallback) &&
                  appendPostSpy.mock.calls.some(([cb]) => cb === innerPostCommitCallback);
                throw new Error('transient inner invalidation error');
              });

              await expect(
                middleQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
                  innerQueryContext.appendPostCommitInvalidationCallback(innerInvalidationCallback);
                  innerQueryContext.appendPostCommitCallback(innerPostCommitCallback);
                }),
              ).rejects.toThrow('transient inner invalidation error');

              expect(transferredBeforeFirstInvalidation).toBe(true);
              expect(innerInvalidationCallback).toHaveBeenCalledTimes(1);
              expect(innerPostCommitCallback).not.toHaveBeenCalled();
              throw new Error('middle rollback');
            }),
          ).rejects.toThrow('middle rollback');
        },
      );

      expect(outerPostCommitCallback).toHaveBeenCalledTimes(1);
      expect(innerInvalidationCallback).toHaveBeenCalledTimes(1);
      expect(innerPostCommitCallback).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      'preserves callbacks registered during nested invalidation for outer commit (throwsOnFirstAttempt=%s)',
      async (throwsOnFirstAttempt) => {
        const companionProvider = createUnitTestEntityCompanionProvider();
        const viewerContext = new ViewerContext(companionProvider);

        const events: string[] = [];
        const nestedError = new Error('transient nested invalidation error');
        let attempts = 0;

        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (outerQueryContext) => {
            const nestedPromise = outerQueryContext.runInNestedTransactionAsync(
              async (innerQueryContext) => {
                innerQueryContext.appendPostCommitInvalidationCallback(async () => {
                  attempts += 1;
                  events.push(`primary:${attempts}`);
                  if (attempts === 1) {
                    innerQueryContext.appendPostCommitInvalidationCallback(async () => {
                      events.push('followup-inv');
                    });
                    innerQueryContext.appendPostCommitCallback(async () => {
                      events.push('followup-post');
                    });
                    if (throwsOnFirstAttempt) {
                      throw nestedError;
                    }
                  }
                });
              },
            );

            if (throwsOnFirstAttempt) {
              await expect(nestedPromise).rejects.toBe(nestedError);
            } else {
              await nestedPromise;
            }
          },
        );

        expect(events).toEqual(['primary:1', 'primary:2', 'followup-inv', 'followup-post']);
      },
    );
  });

  describe('transaction config', () => {
    it('passes it into the provider', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const queryContextProvider =
        companionProvider.getQueryContextProviderForDatabaseAdapterFlavor('postgres');
      const queryContextProviderSpy = jest.spyOn(queryContextProvider, 'runInTransactionAsync');

      const transactionScopeFn = async (): Promise<any> => {};
      const transactionConfig = { isolationLevel: TransactionIsolationLevel.SERIALIZABLE };

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        transactionScopeFn,
        transactionConfig,
      );

      expect(queryContextProviderSpy).toHaveBeenCalledWith(transactionScopeFn, transactionConfig);
    });

    it('makes the result query context enable/disable transactional dataloaders', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.transactionalDataLoaderMode).toBe(
            TransactionalDataLoaderMode.DISABLED,
          );
        },
        { transactionalDataLoaderMode: TransactionalDataLoaderMode.DISABLED },
      );

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.transactionalDataLoaderMode).toBe(
            TransactionalDataLoaderMode.ENABLED_BATCH_ONLY,
          );
        },
        { transactionalDataLoaderMode: TransactionalDataLoaderMode.ENABLED_BATCH_ONLY },
      );

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.transactionalDataLoaderMode).toBe(
            TransactionalDataLoaderMode.ENABLED,
          );
        },
      );
    });

    it('exposes isolationLevel on the query context', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.isolationLevel).toBe(TransactionIsolationLevel.SERIALIZABLE);
        },
        { isolationLevel: TransactionIsolationLevel.SERIALIZABLE },
      );

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.isolationLevel).toBe(TransactionIsolationLevel.REPEATABLE_READ);
        },
        { isolationLevel: TransactionIsolationLevel.REPEATABLE_READ },
      );

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.isolationLevel).toBeUndefined();
        },
      );
    });

    it('exposes the full resolved transactionConfig on the query context', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.transactionConfig).toEqual({
            isolationLevel: TransactionIsolationLevel.SERIALIZABLE,
            transactionalDataLoaderMode: TransactionalDataLoaderMode.DISABLED,
          });
        },
        {
          isolationLevel: TransactionIsolationLevel.SERIALIZABLE,
          transactionalDataLoaderMode: TransactionalDataLoaderMode.DISABLED,
        },
      );

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.transactionConfig).toEqual({
            transactionalDataLoaderMode: TransactionalDataLoaderMode.ENABLED,
          });
        },
      );
    });

    it('propagates transactionConfig to nested transactions', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
            expect(innerQueryContext.transactionConfig).toEqual(queryContext.transactionConfig);
            expect(innerQueryContext.isolationLevel).toBe(TransactionIsolationLevel.SERIALIZABLE);
            expect(innerQueryContext.transactionalDataLoaderMode).toBe(
              TransactionalDataLoaderMode.DISABLED,
            );
          });
        },
        {
          isolationLevel: TransactionIsolationLevel.SERIALIZABLE,
          transactionalDataLoaderMode: TransactionalDataLoaderMode.DISABLED,
        },
      );
    });
  });

  describe('global defaultTransactionalDataLoaderMode', () => {
    class StubQueryContextProviderWithDisabledTransactionalDataLoaders extends EntityQueryContextProvider {
      protected getQueryInterface(): any {
        return {};
      }

      protected override defaultTransactionalDataLoaderMode(): TransactionalDataLoaderMode {
        return TransactionalDataLoaderMode.DISABLED;
      }

      protected createTransactionRunner<T>(
        _transactionConfig?: TransactionConfig,
      ): (transactionScope: (queryInterface: any) => Promise<T>) => Promise<T> {
        return (transactionScope) => Promise.resolve(transactionScope({}));
      }

      protected createNestedTransactionRunner<T>(
        _outerQueryInterface: any,
      ): (transactionScope: (queryInterface: any) => Promise<T>) => Promise<T> {
        return (transactionScope) => Promise.resolve(transactionScope({}));
      }
    }

    it('respects the global setting but allows overriding by transaction config', async () => {
      const companionProvider = new EntityCompanionProvider(
        new NoOpEntityMetricsAdapter(),
        new Map([
          [
            'postgres',
            {
              adapterProvider: new StubDatabaseAdapterProvider(),
              queryContextProvider:
                new StubQueryContextProviderWithDisabledTransactionalDataLoaders(),
            },
          ],
        ]),
        new Map([
          [
            'redis',
            {
              cacheAdapterProvider: new InMemoryFullCacheStubCacheAdapterProvider(),
            },
          ],
        ]),
      );
      const viewerContext = new ViewerContext(companionProvider);

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.transactionalDataLoaderMode).toBe(
            TransactionalDataLoaderMode.DISABLED,
          );
        },
        { transactionalDataLoaderMode: TransactionalDataLoaderMode.DISABLED },
      );

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.transactionalDataLoaderMode).toBe(
            TransactionalDataLoaderMode.ENABLED_BATCH_ONLY,
          );
        },
        { transactionalDataLoaderMode: TransactionalDataLoaderMode.ENABLED_BATCH_ONLY },
      );

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          assert(queryContext.isInTransaction());
          expect(queryContext.transactionalDataLoaderMode).toBe(
            TransactionalDataLoaderMode.DISABLED,
          );
        },
      );
    });
  });
});
