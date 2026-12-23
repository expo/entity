import { describe, expect, it, jest } from '@jest/globals';
import assert from 'assert';
import invariant from 'invariant';
import { setImmediate } from 'node:timers/promises';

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
import { StubQueryContextProvider } from '../utils/__testfixtures__/StubQueryContextProvider.ts';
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

    it('tracks nested transactions until they end', async () => {
      await new StubQueryContextProvider().runInTransactionAsync(async (queryContext) => {
        const firstNestedTransaction = queryContext.runInNestedTransactionAsync(async () => {});
        await queryContext.runInNestedTransactionAsync(async (secondQueryContext) => {
          expect(queryContext.childQueryContexts).toHaveLength(2);
          await firstNestedTransaction;
          expect(queryContext.childQueryContexts).toHaveLength(1);
          expect(queryContext.childQueryContexts[0]).toBe(secondQueryContext);
        });

        await expect(
          queryContext.runInNestedTransactionAsync(async () => {
            throw new Error('rolled back');
          }),
        ).rejects.toThrow('rolled back');
        expect(queryContext.childQueryContexts).toHaveLength(0);
      });
    });

    it('runs pre-commit callbacks by order, including those scheduled by a pre-commit callback', async () => {
      const calls: string[] = [];

      await new StubQueryContextProvider().runInTransactionAsync(async (queryContext) => {
        const schedule = (name: string, order: number): void => {
          queryContext.appendPreCommitCallback(async () => {
            calls.push(name);
          }, order);
        };

        schedule('order 3', 3);
        schedule('order 2', 2);
        queryContext.appendPreCommitCallback(async () => {
          calls.push('order 1');
          schedule('order 2, scheduled later', 2);
          schedule('order 0, scheduled later', 0);
        }, 1);
      });

      expect(calls).toEqual([
        'order 1',
        'order 0, scheduled later',
        'order 2',
        'order 2, scheduled later',
        'order 3',
      ]);
    });

    it('settles every post-commit callback before rejecting with the first error', async () => {
      const firstError = new Error('invalidation failed');
      const settled: string[] = [];

      await expect(
        new StubQueryContextProvider().runInTransactionAsync(async (queryContext) => {
          queryContext.appendPostCommitInvalidationCallback(() => {
            throw firstError;
          });
          queryContext.appendPostCommitInvalidationCallback(async () => {
            await setImmediate();
            settled.push('invalidation');
          });
          queryContext.appendPostCommitCallback(async () => {
            throw new Error('post-commit callback failed');
          });
          queryContext.appendPostCommitCallback(async () => {
            await setImmediate();
            settled.push('post-commit');
          });
        }),
      ).rejects.toBe(firstError);

      expect(settled).toEqual(['invalidation', 'post-commit']);
    });

    it('runs callbacks scheduled by a post-commit callback, invalidation first', async () => {
      const calls: string[] = [];

      await new StubQueryContextProvider().runInTransactionAsync(async (queryContext) => {
        queryContext.appendPostCommitCallback(async () => {
          calls.push('post-commit');
          queryContext.appendPostCommitCallback(async () => {
            calls.push('scheduled post-commit');
          });
          queryContext.appendPostCommitInvalidationCallback(async () => {
            calls.push('scheduled invalidation');
          });
        });
      });

      expect(calls).toEqual(['post-commit', 'scheduled invalidation', 'scheduled post-commit']);
    });

    it('transfers nested callbacks to the parent transaction when a nested invalidation fails', async () => {
      const calls: string[] = [];

      await new StubQueryContextProvider().runInTransactionAsync(async (queryContext) => {
        await expect(
          queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
            innerQueryContext.appendPostCommitCallback(async () => {
              calls.push('post-commit');
            });
            innerQueryContext.appendPostCommitInvalidationCallback(async () => {
              calls.push('invalidation');
              if (calls.length === 1) {
                innerQueryContext.appendPostCommitCallback(async () => {
                  calls.push('post-commit scheduled by invalidation');
                });
                throw new Error('invalidation failed');
              }
            });
          }),
        ).rejects.toThrow('invalidation failed');
        expect(calls).toEqual(['invalidation']);
      });

      expect(calls).toEqual([
        'invalidation',
        'invalidation',
        'post-commit',
        'post-commit scheduled by invalidation',
      ]);
    });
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
