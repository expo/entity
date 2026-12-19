import { describe, expect, it, jest } from '@jest/globals';

import { EntityCompanionProvider } from '../../EntityCompanionProvider.ts';
import type { EntityTransactionalQueryContext } from '../../EntityQueryContext.ts';
import { ViewerContext } from '../../ViewerContext.ts';
import { EntityDatabaseAdapterUniqueConstraintError } from '../../errors/EntityDatabaseAdapterError.ts';
import { EntityNotFoundError } from '../../errors/EntityNotFoundError.ts';
import { NoOpEntityMetricsAdapter } from '../../metrics/NoOpEntityMetricsAdapter.ts';
import {
  createOrGetExistingAsync,
  createWithUniqueConstraintRecoveryAsync,
} from '../EntityCreationUtils.ts';
import { SimpleTestEntity } from '../__testfixtures__/SimpleTestEntity.ts';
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

    it('clears negative DataLoader cache on unique constraint race recovery', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const concurrentCompanionProvider = new EntityCompanionProvider(
        new NoOpEntityMetricsAdapter(),
        companionProvider['databaseAdapterFlavors'],
        companionProvider['cacheAdapterFlavors'],
      );
      const concurrentViewerContext = new ViewerContext(concurrentCompanionProvider);

      const targetId = '22222222-2222-4222-8222-222222222222';

      const getFn = async (
        vc: ViewerContext,
        _args: TArgs,
        queryContext?: EntityTransactionalQueryContext,
      ): Promise<SimpleTestEntity | null> => {
        return await SimpleTestEntity.loader(vc, queryContext).loadByIDNullableAsync(targetId);
      };

      const createFn = async (): Promise<SimpleTestEntity> => {
        // Simulate another request creating the entity concurrently and causing a unique violation
        await SimpleTestEntity.creator(concurrentViewerContext)
          .setField('id', targetId)
          .createAsync();
        throw new EntityDatabaseAdapterUniqueConstraintError('duplicate key');
      };

      const recovered = inTransaction
        ? await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
            'postgres',
            async (queryContext) =>
              await createOrGetExistingAsync(
                viewerContext,
                SimpleTestEntity,
                getFn,
                {},
                createFn,
                {},
                queryContext,
              ),
          )
        : await createOrGetExistingAsync(viewerContext, SimpleTestEntity, getFn, {}, createFn, {});

      expect(recovered.getID()).toBe(targetId);
    });

    it('recovers even when Redis still holds a NEGATIVE entry from the initial read before concurrent DEL completes', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);

      const targetId = '33333333-3333-4333-8333-333333333333';

      const getFn = async (
        vc: ViewerContext,
        _args: TArgs,
        queryContext?: EntityTransactionalQueryContext,
      ): Promise<SimpleTestEntity | null> => {
        return await SimpleTestEntity.loader(vc, queryContext).loadByIDNullableAsync(targetId);
      };

      const createFn = async (): Promise<SimpleTestEntity> => {
        // Insert directly into the database adapter WITHOUT invalidating the shared cache,
        // simulating a concurrent creator whose COMMIT completed before its post-commit Redis DEL.
        const dbAdapter =
          companionProvider.getCompanionForEntity(SimpleTestEntity)['tableDataCoordinator'][
            'databaseAdapter'
          ];
        await dbAdapter.insertAsync(
          companionProvider
            .getQueryContextProviderForDatabaseAdapterFlavor('postgres')
            .getQueryContext(),
          { id: targetId },
        );
        throw new EntityDatabaseAdapterUniqueConstraintError('duplicate key');
      };

      const recovered = inTransaction
        ? await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
            'postgres',
            async (queryContext) =>
              await createOrGetExistingAsync(
                viewerContext,
                SimpleTestEntity,
                getFn,
                {},
                createFn,
                {},
                queryContext,
              ),
          )
        : await createOrGetExistingAsync(viewerContext, SimpleTestEntity, getFn, {}, createFn, {});

      expect(recovered.getID()).toBe(targetId);
    });
  });
});
