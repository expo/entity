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

    it('waits for all post-commit invalidations to settle before reporting a failure and skips post-commit callbacks', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      let completedPendingInvalidation = false;
      const postCommitCallback = jest.fn(async (): Promise<void> => {});

      await expect(
        viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            queryContext.appendPostCommitCallback(postCommitCallback);
            queryContext.appendPostCommitInvalidationCallback(async () => {
              await new Promise((resolve) => setImmediate(resolve));
              completedPendingInvalidation = true;
            });
            queryContext.appendPostCommitInvalidationCallback(async () => {
              throw new Error('async invalidation failed');
            });
            queryContext.appendPostCommitInvalidationCallback(() => {
              throw new Error('sync invalidation failed');
            });
          },
        ),
      ).rejects.toThrow('async invalidation failed');

      expect(completedPendingInvalidation).toBe(true);
      expect(postCommitCallback).not.toHaveBeenCalled();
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
