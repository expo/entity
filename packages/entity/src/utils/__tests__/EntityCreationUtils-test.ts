import { describe, expect, it, jest } from '@jest/globals';

import { EntityCompanionProvider } from '../../EntityCompanionProvider.ts';
import type { EntityTransactionalQueryContext } from '../../EntityQueryContext.ts';
import type { IEntityCacheAdapterProvider } from '../../IEntityCacheAdapterProvider.ts';
import { ViewerContext } from '../../ViewerContext.ts';
import { EntityDatabaseAdapterUniqueConstraintError } from '../../errors/EntityDatabaseAdapterError.ts';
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

    it('throws an EntityNotFoundError when database adapter throws EntityDatabaseAdapterUniqueConstraintError and getFn returns null', async () => {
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
          throw new EntityDatabaseAdapterUniqueConstraintError('wat');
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
        ).rejects.toThrow(EntityNotFoundError);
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
        ).rejects.toThrow(EntityNotFoundError);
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

  it('gets the entity and invalidates cached misses outside of a transaction', async () => {
    const { viewerContext, concurrentViewerContext } = createViewerContexts();

    const entity = await createOrGetExistingAsync(
      viewerContext,
      SimpleTestEntity,
      getAsync,
      {},
      createAfterConcurrentRequestAsync,
      concurrentViewerContext,
    );

    expect(entity.getID()).toBe(id);
    expect((await getAsync(viewerContext, {}))?.getID()).toBe(id);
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
});
