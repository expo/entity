import { describe, expect, it, jest } from '@jest/globals';

import { EntityCompanionProvider } from '../../EntityCompanionProvider.ts';
import type { EntityTransactionalQueryContext } from '../../EntityQueryContext.ts';
import type { IEntityCacheAdapterProvider } from '../../IEntityCacheAdapterProvider.ts';
import { ViewerContext } from '../../ViewerContext.ts';
import { EntityDatabaseAdapterUniqueConstraintError } from '../../errors/EntityDatabaseAdapterError.ts';
import { EntityErrorCode, EntityErrorState } from '../../errors/EntityError.ts';
import { EntityNotFoundError } from '../../errors/EntityNotFoundError.ts';
import { NoOpEntityMetricsAdapter } from '../../metrics/NoOpEntityMetricsAdapter.ts';
import {
  createOrGetExistingAsync,
  createWithUniqueConstraintRecoveryAsync,
} from '../EntityCreationUtils.ts';
import { SimpleTestEntity } from '../__testfixtures__/SimpleTestEntity.ts';
import {
  InMemoryFullCacheStubCacheAdapterProvider,
  NoCacheStubCacheAdapterProvider,
} from '../__testfixtures__/StubCacheAdapter.ts';
import { StubDatabaseAdapterProvider } from '../__testfixtures__/StubDatabaseAdapterProvider.ts';
import { StubQueryContextProvider } from '../__testfixtures__/StubQueryContextProvider.ts';
import { createUnitTestEntityCompanionProvider } from '../__testfixtures__/createUnitTestEntityCompanionProvider.ts';

type TArgs = object;

describe.each([true, false])('in transaction %p', (inTransaction) => {
  describe(createOrGetExistingAsync, () => {
    it('does not create when already exists', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const entity = await SimpleTestEntity.creator(viewerContext).createAsync();

      const args: TArgs = {};

      const getFn = jest.fn(
        async (
          _vc: ViewerContext,
          _args: TArgs,
          _queryContext?: EntityTransactionalQueryContext,
        ) => {
          return entity;
        },
      );

      const createFn = jest.fn(
        async (vc: ViewerContext, _args: TArgs, queryContext?: EntityTransactionalQueryContext) => {
          return await SimpleTestEntity.creator(vc, queryContext).createAsync();
        },
      );

      if (inTransaction) {
        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            await createOrGetExistingAsync(
              viewerContext,
              SimpleTestEntity,
              getFn,
              args,
              createFn,
              args,
              queryContext,
            );
          },
        );
      } else {
        await createOrGetExistingAsync(
          viewerContext,
          SimpleTestEntity,
          getFn,
          args,
          createFn,
          args,
        );
      }

      expect(getFn).toHaveBeenCalledTimes(1);
      expect(createFn).toHaveBeenCalledTimes(0);
    });

    it('creates when not found', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const args: TArgs = {};

      const getFn = jest.fn(
        async (
          _vc: ViewerContext,
          _args: TArgs,
          _queryContext?: EntityTransactionalQueryContext,
        ) => {
          return null;
        },
      );

      const createFn = jest.fn(
        async (vc: ViewerContext, _args: TArgs, queryContext?: EntityTransactionalQueryContext) => {
          return await SimpleTestEntity.creator(vc, queryContext).createAsync();
        },
      );

      if (inTransaction) {
        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            await createOrGetExistingAsync(
              viewerContext,
              SimpleTestEntity,
              getFn,
              args,
              createFn,
              args,
              queryContext,
            );
          },
        );
      } else {
        await createOrGetExistingAsync(
          viewerContext,
          SimpleTestEntity,
          getFn,
          args,
          createFn,
          args,
        );
      }

      expect(getFn).toHaveBeenCalledTimes(1);
      expect(createFn).toHaveBeenCalledTimes(1);
    });
  });

  describe(createWithUniqueConstraintRecoveryAsync, () => {
    it('does not call get when creation succeeds', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const args: TArgs = {};

      const getFn = jest.fn(
        async (
          _vc: ViewerContext,
          _args: TArgs,
          _queryContext?: EntityTransactionalQueryContext,
        ) => {
          return null;
        },
      );

      const createFn = jest.fn(
        async (vc: ViewerContext, _args: TArgs, queryContext?: EntityTransactionalQueryContext) => {
          return await SimpleTestEntity.creator(vc, queryContext).createAsync();
        },
      );

      if (inTransaction) {
        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            await createWithUniqueConstraintRecoveryAsync(
              viewerContext,
              SimpleTestEntity,
              getFn,
              args,
              createFn,
              args,
              queryContext,
            );
          },
        );
      } else {
        await createWithUniqueConstraintRecoveryAsync(
          viewerContext,
          SimpleTestEntity,
          getFn,
          args,
          createFn,
          args,
        );
      }

      expect(getFn).toHaveBeenCalledTimes(0);
      expect(createFn).toHaveBeenCalledTimes(1);
    });

    if (inTransaction) {
      it('does not trigger recovery when post-commit invalidation throws EntityDatabaseAdapterUniqueConstraintError', async () => {
        const companionProvider = createUnitTestEntityCompanionProvider();
        const viewerContext = new ViewerContext(companionProvider);
        const events: string[] = [];
        const getFn = jest.fn(async () => null);
        const invalidationError = new EntityDatabaseAdapterUniqueConstraintError(
          'transient invalidation failure',
        );
        let failedOnce = false;

        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (outerQueryContext) => {
            await expect(
              createWithUniqueConstraintRecoveryAsync(
                viewerContext,
                SimpleTestEntity,
                getFn,
                {},
                async (vc, _args, nestedCreateContext) => {
                  nestedCreateContext!.appendPostCommitInvalidationCallback(async () => {
                    events.push('I');
                    if (!failedOnce) {
                      failedOnce = true;
                      throw invalidationError;
                    }
                  });
                  nestedCreateContext!.appendPostCommitCallback(async () => {
                    events.push('C');
                  });
                  return await SimpleTestEntity.creator(vc, nestedCreateContext).createAsync();
                },
                {},
                outerQueryContext,
              ),
            ).rejects.toBe(invalidationError);
          },
        );

        expect(getFn).not.toHaveBeenCalled();
        expect(events).toEqual(['I', 'I', 'C']);

        // Aborting the outer transaction suppresses post-commit callback C
        const abortProvider = createUnitTestEntityCompanionProvider();
        const abortViewerContext = new ViewerContext(abortProvider);
        const abortEvents: string[] = [];
        await expect(
          abortViewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
            'postgres',
            async (outerQueryContext) => {
              await createWithUniqueConstraintRecoveryAsync(
                abortViewerContext,
                SimpleTestEntity,
                async () => null,
                {},
                async (vc, _args, nestedCreateContext) => {
                  nestedCreateContext!.appendPostCommitInvalidationCallback(async () => {
                    abortEvents.push('I');
                  });
                  nestedCreateContext!.appendPostCommitCallback(async () => {
                    abortEvents.push('C');
                  });
                  return await SimpleTestEntity.creator(vc, nestedCreateContext).createAsync();
                },
                {},
                outerQueryContext,
              );
              throw new Error('abort outer');
            },
          ),
        ).rejects.toThrow('abort outer');
        expect(abortEvents).toEqual(['I']);
      });
    }

    it('calls get when database adapter throws EntityDatabaseAdapterUniqueConstraintError', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const entity = await SimpleTestEntity.creator(viewerContext).createAsync();

      const args: TArgs = {};

      const getFn = jest.fn(
        async (
          _vc: ViewerContext,
          _args: TArgs,
          _queryContext?: EntityTransactionalQueryContext,
        ) => {
          return entity;
        },
      );

      const createFn = jest.fn(
        async (
          _vc: ViewerContext,
          _args: TArgs,
          _queryContext?: EntityTransactionalQueryContext,
        ) => {
          throw new EntityDatabaseAdapterUniqueConstraintError('wat');
        },
      );

      if (inTransaction) {
        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            await createWithUniqueConstraintRecoveryAsync(
              viewerContext,
              SimpleTestEntity,
              getFn,
              args,
              createFn,
              args,
              queryContext,
            );
          },
        );
      } else {
        await createWithUniqueConstraintRecoveryAsync(
          viewerContext,
          SimpleTestEntity,
          getFn,
          args,
          createFn,
          args,
        );
      }

      expect(getFn).toHaveBeenCalledTimes(1);
      expect(createFn).toHaveBeenCalledTimes(1);
    });

    it('throws an EntityNotFoundError with cause when database adapter throws EntityDatabaseAdapterUniqueConstraintError and getFn returns null', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const args: TArgs = {};
      const uniqueError = new EntityDatabaseAdapterUniqueConstraintError('wat');
      const leakedPostCommit = jest.fn(async () => {});

      const getFn = jest.fn(
        async (
          _vc: ViewerContext,
          _args: TArgs,
          queryContext?: EntityTransactionalQueryContext,
        ) => {
          queryContext?.appendPostCommitCallback(leakedPostCommit);
          return null;
        },
      );

      const createFn = jest.fn(
        async (
          _vc: ViewerContext,
          _args: TArgs,
          _queryContext?: EntityTransactionalQueryContext,
        ) => {
          throw uniqueError;
        },
      );

      let thrownError: unknown;
      if (inTransaction) {
        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            try {
              await createWithUniqueConstraintRecoveryAsync(
                viewerContext,
                SimpleTestEntity,
                getFn,
                args,
                createFn,
                args,
                queryContext,
              );
            } catch (e) {
              thrownError = e;
            }
          },
        );
      } else {
        try {
          await createWithUniqueConstraintRecoveryAsync(
            viewerContext,
            SimpleTestEntity,
            getFn,
            args,
            createFn,
            args,
          );
        } catch (e) {
          thrownError = e;
        }
      }

      expect(thrownError).toBeInstanceOf(EntityNotFoundError);
      const notFoundError = thrownError as EntityNotFoundError<any, any, any, any, any, any>;
      expect(notFoundError.cause).toBe(uniqueError);
      expect(notFoundError.code).toBe(EntityErrorCode.ERR_ENTITY_NOT_FOUND);
      expect(notFoundError.state).toBe(EntityErrorState.PERMANENT);
      if (inTransaction) {
        expect(notFoundError.message).toContain('REPEATABLE READ or SERIALIZABLE');
        // Rolling back the failed recovery nested transaction drops callbacks registered by getFn
        expect(leakedPostCommit).not.toHaveBeenCalled();
      } else {
        expect(notFoundError.message).not.toContain('REPEATABLE READ or SERIALIZABLE');
      }

      expect(getFn).toHaveBeenCalledTimes(1);
      expect(createFn).toHaveBeenCalledTimes(1);
    });

    it('rethrows whatever error is thrown from database adapter  if not EntityDatabaseAdapterUniqueConstraintError', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const args: TArgs = {};

      const getFn = jest.fn(
        async (
          _vc: ViewerContext,
          _args: TArgs,
          _queryContext?: EntityTransactionalQueryContext,
        ) => {
          return null;
        },
      );

      const createFn = jest.fn(
        async (
          _vc: ViewerContext,
          _args: TArgs,
          _queryContext?: EntityTransactionalQueryContext,
        ) => {
          throw new Error('wat');
        },
      );

      if (inTransaction) {
        await expect(
          viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
            'postgres',
            async (queryContext) => {
              return await createWithUniqueConstraintRecoveryAsync(
                viewerContext,
                SimpleTestEntity,
                getFn,
                args,
                createFn,
                args,
                queryContext,
              );
            },
          ),
        ).rejects.toThrow('wat');
      } else {
        await expect(
          createWithUniqueConstraintRecoveryAsync(
            viewerContext,
            SimpleTestEntity,
            getFn,
            args,
            createFn,
            args,
          ),
        ).rejects.toThrow('wat');
      }

      expect(getFn).toHaveBeenCalledTimes(0);
      expect(createFn).toHaveBeenCalledTimes(1);
    });
  });
});

describe('when a concurrent request creates the entity first', () => {
  const id = '22222222-2222-4222-8222-222222222222';

  const createViewerContexts = (): {
    viewerContext: ViewerContext;
    concurrentViewerContext: ViewerContext;
  } => {
    const databaseAdapterFlavor = {
      adapterProvider: new StubDatabaseAdapterProvider(),
      queryContextProvider: new StubQueryContextProvider(),
    };
    const createViewerContext = (
      cacheAdapterProvider: IEntityCacheAdapterProvider,
    ): ViewerContext =>
      new ViewerContext(
        new EntityCompanionProvider(
          new NoOpEntityMetricsAdapter(),
          new Map([['postgres', databaseAdapterFlavor]]),
          new Map([['redis', { cacheAdapterProvider }]]),
        ),
      );
    return {
      viewerContext: createViewerContext(new InMemoryFullCacheStubCacheAdapterProvider()),
      // Does not share the cache so that only recovery can invalidate the misses in it
      concurrentViewerContext: createViewerContext(new NoCacheStubCacheAdapterProvider()),
    };
  };

  const getAsync = async (
    viewerContext: ViewerContext,
    _args: TArgs,
    queryContext?: EntityTransactionalQueryContext,
  ): Promise<SimpleTestEntity | null> =>
    await SimpleTestEntity.loader(viewerContext, queryContext).loadByIDNullableAsync(id);

  const createAfterConcurrentRequestAsync = async (
    _viewerContext: ViewerContext,
    concurrentViewerContext: ViewerContext,
  ): Promise<SimpleTestEntity> => {
    await SimpleTestEntity.creator(concurrentViewerContext).setField('id', id).createAsync();
    throw new EntityDatabaseAdapterUniqueConstraintError('wat');
  };

  it('gets the entity and invalidates cached misses outside of a transaction without opening a new transaction', async () => {
    const { viewerContext, concurrentViewerContext } = createViewerContexts();
    const otherEntity = await SimpleTestEntity.creator(viewerContext).createAsync();
    // Warm an unrelated entity in the request DataLoader to verify recovery leaves it cached
    expect(
      (await SimpleTestEntity.loader(viewerContext).loadByIDAsync(otherEntity.getID())).getID(),
    ).toBe(otherEntity.getID());

    const queryContextProvider =
      viewerContext.entityCompanionProvider.getQueryContextProviderForDatabaseAdapterFlavor(
        'postgres',
      );
    const coordinator =
      viewerContext.entityCompanionProvider.getCompanionForEntity(
        SimpleTestEntity,
      ).tableDataCoordinator;
    const runInTransactionSpy = jest.spyOn(queryContextProvider, 'runInTransactionAsync');
    const cacheLoadSpy = jest.spyOn(coordinator.cacheAdapter, 'loadManyAsync');
    const getSpy = jest.fn(getAsync);

    const entity = await createOrGetExistingAsync(
      viewerContext,
      SimpleTestEntity,
      getSpy,
      {},
      async (vc, concurrentVc) => {
        try {
          return await createAfterConcurrentRequestAsync(vc, concurrentVc);
        } catch (e) {
          // Clear the winning concurrent creator's transaction so only recovery is measured
          runInTransactionSpy.mockClear();
          throw e;
        }
      },
      concurrentViewerContext,
    );

    expect(entity.getID()).toBe(id);
    expect(runInTransactionSpy).not.toHaveBeenCalled();
    expect(getSpy).toHaveBeenNthCalledWith(2, viewerContext, {}, undefined);
    expect((await getAsync(viewerContext, {}))?.getID()).toBe(id);

    // Unrelated cached entity remains served from DataLoader with no cache read
    const cacheLoadsBefore = cacheLoadSpy.mock.calls.length;
    expect(
      (await SimpleTestEntity.loader(viewerContext).loadByIDAsync(otherEntity.getID())).getID(),
    ).toBe(otherEntity.getID());
    expect(cacheLoadSpy).toHaveBeenCalledTimes(cacheLoadsBefore);
  });

  it('clears a pre-warmed transactional miss when createOrGetExistingAsync hits on its initial nested lookup', async () => {
    const { viewerContext, concurrentViewerContext } = createViewerContexts();
    const coordinator =
      viewerContext.entityCompanionProvider.getCompanionForEntity(
        SimpleTestEntity,
      ).tableDataCoordinator;
    const cacheInvalidateSpy = jest.spyOn(coordinator.cacheAdapter, 'invalidateKeyValuePairsAsync');
    const createFn = jest.fn(createAfterConcurrentRequestAsync);

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        expect(await getAsync(viewerContext, {}, queryContext)).toBeNull();

        await SimpleTestEntity.creator(concurrentViewerContext).setField('id', id).createAsync();

        const entity = await createOrGetExistingAsync(
          viewerContext,
          SimpleTestEntity,
          getAsync,
          {},
          createFn,
          concurrentViewerContext,
          queryContext,
        );

        expect(entity.getID()).toBe(id);
        expect(createFn).not.toHaveBeenCalled();
        expect(cacheInvalidateSpy).not.toHaveBeenCalled();
        expect((await getAsync(viewerContext, {}, queryContext))?.getID()).toBe(id);
      },
    );
  });

  it('gets the entity and invalidates misses cached before and within nested transactions', async () => {
    const { viewerContext, concurrentViewerContext } = createViewerContexts();
    expect(await getAsync(viewerContext, {})).toBeNull();

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (outerQueryContext) => {
        expect(await getAsync(viewerContext, {}, outerQueryContext)).toBeNull();

        await outerQueryContext.runInNestedTransactionAsync(async (queryContext) => {
          expect(await getAsync(viewerContext, {}, queryContext)).toBeNull();

          const entity = await createWithUniqueConstraintRecoveryAsync(
            viewerContext,
            SimpleTestEntity,
            getAsync,
            {},
            createAfterConcurrentRequestAsync,
            concurrentViewerContext,
            queryContext,
          );

          expect(entity.getID()).toBe(id);
          expect((await getAsync(viewerContext, {}, queryContext))?.getID()).toBe(id);
          expect((await getAsync(viewerContext, {}, outerQueryContext))?.getID()).toBe(id);
        });
      },
    );

    expect((await getAsync(viewerContext, {}))?.getID()).toBe(id);
  });

  it('still runs recovery invalidation when a peer invalidation callback registered by getAsync fails', async () => {
    const { viewerContext, concurrentViewerContext } = createViewerContexts();
    expect(await getAsync(viewerContext, {})).toBeNull();
    const peerError = new Error('peer invalidation failed');

    await expect(
      viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (outerQueryContext) => {
          await createWithUniqueConstraintRecoveryAsync(
            viewerContext,
            SimpleTestEntity,
            async (vc, args, recoveryQueryContext) => {
              recoveryQueryContext?.appendPostCommitInvalidationCallback(async () => {
                throw peerError;
              });
              return await getAsync(vc, args, recoveryQueryContext);
            },
            {},
            createAfterConcurrentRequestAsync,
            concurrentViewerContext,
            outerQueryContext,
          );
        },
      ),
    ).rejects.toBe(peerError);

    // Recovery invalidation ran alongside the failing peer callback, so the shared miss is gone
    expect((await getAsync(viewerContext, {}))?.getID()).toBe(id);
  });

  it('clears transactional DataLoaders, preserves the cache error, and retries invalidation on outer commit', async () => {
    const { viewerContext, concurrentViewerContext } = createViewerContexts();
    // Warm a non-transactional miss so the post-commit read proves the outer transaction retried invalidation
    expect(await getAsync(viewerContext, {})).toBeNull();

    const coordinator =
      viewerContext.entityCompanionProvider.getCompanionForEntity(
        SimpleTestEntity,
      ).tableDataCoordinator;
    const cacheError = new Error('cache invalidation failed');
    const cleanupError = new Error('transactional cleanup failed');
    jest
      .spyOn(coordinator.cacheAdapter, 'invalidateKeyValuePairsAsync')
      .mockRejectedValueOnce(cacheError);
    const originalInvalidateTx = coordinator.dataManager.invalidateKeyValuePairsForTransaction.bind(
      coordinator.dataManager,
    );
    jest
      .spyOn(coordinator.dataManager, 'invalidateKeyValuePairsForTransaction')
      .mockImplementationOnce((queryContext, fieldNameToValues) => {
        originalInvalidateTx(queryContext, fieldNameToValues);
        throw cleanupError;
      });

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (outerQueryContext) => {
        expect(await getAsync(viewerContext, {}, outerQueryContext)).toBeNull();

        await expect(
          createWithUniqueConstraintRecoveryAsync(
            viewerContext,
            SimpleTestEntity,
            getAsync,
            {},
            createAfterConcurrentRequestAsync,
            concurrentViewerContext,
            outerQueryContext,
          ),
        ).rejects.toBe(cacheError);

        expect((await getAsync(viewerContext, {}, outerQueryContext))?.getID()).toBe(id);
      },
    );

    expect((await getAsync(viewerContext, {}))?.getID()).toBe(id);
  });

  it('propagates a transactional cleanup error when cache invalidation succeeds', async () => {
    const { viewerContext, concurrentViewerContext } = createViewerContexts();
    const coordinator =
      viewerContext.entityCompanionProvider.getCompanionForEntity(
        SimpleTestEntity,
      ).tableDataCoordinator;
    const cleanupError = new Error('transactional cleanup failed');
    jest
      .spyOn(coordinator.dataManager, 'invalidateKeyValuePairsForTransaction')
      .mockImplementationOnce(() => {
        throw cleanupError;
      });

    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (outerQueryContext) => {
        expect(await getAsync(viewerContext, {}, outerQueryContext)).toBeNull();

        await expect(
          createWithUniqueConstraintRecoveryAsync(
            viewerContext,
            SimpleTestEntity,
            getAsync,
            {},
            createAfterConcurrentRequestAsync,
            concurrentViewerContext,
            outerQueryContext,
          ),
        ).rejects.toBe(cleanupError);
      },
    );
  });
});
