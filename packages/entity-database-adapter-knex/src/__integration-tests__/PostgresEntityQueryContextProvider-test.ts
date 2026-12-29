import { TransactionalDataLoaderMode, ViewerContext } from '@expo/entity';
import nullthrows from '@expo/nullthrows';
import { afterAll, beforeAll, beforeEach, describe, expect, it, test } from '@jest/globals';
import type { Knex } from 'knex';
import knex from 'knex';

import { PostgresEntityQueryContextProvider } from '../PostgresEntityQueryContextProvider.ts';
import { PostgresTestEntity } from '../__testfixtures__/PostgresTestEntity.ts';
import { PostgresUniqueTestEntity } from '../__testfixtures__/PostgresUniqueTestEntity.ts';
import { createKnexIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createKnexIntegrationTestEntityCompanionProvider.ts';

describe(PostgresEntityQueryContextProvider, () => {
  let knexInstance: Knex;

  beforeAll(() => {
    knexInstance = knex({
      client: 'pg',
      connection: {
        user: nullthrows(process.env['PGUSER']),
        password: nullthrows(process.env['PGPASSWORD']),
        host: 'localhost',
        port: parseInt(nullthrows(process.env['PGPORT']), 10),
        database: nullthrows(process.env['PGDATABASE']),
      },
    });
  });

  beforeEach(async () => {
    await PostgresUniqueTestEntity.createOrTruncatePostgresTableAsync(knexInstance);
  });

  afterAll(async () => {
    await PostgresUniqueTestEntity.dropPostgresTableAsync(knexInstance);
    await knexInstance.destroy();
  });

  it('supports nested transactions', async () => {
    const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));

    await PostgresUniqueTestEntity.creator(vc1).setField('name', 'unique').createAsync();

    const id = (
      await PostgresUniqueTestEntity.creator(vc1).setField('name', 'wat').createAsync()
    ).getID();

    await vc1.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
      const entity = await PostgresUniqueTestEntity.loader(vc1, queryContext).loadByIDAsync(id);
      await PostgresUniqueTestEntity.updater(entity, queryContext)
        .setField('name', 'wat2')
        .updateAsync();

      // ensure the outer transaction is not aborted due to postgres error in inner transaction,
      // in this case the error triggered is a unique constraint violation from a conflict with the first entity created above
      try {
        await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
          const entity = await PostgresUniqueTestEntity.loader(
            vc1,
            innerQueryContext,
          ).loadByIDAsync(id);
          await PostgresUniqueTestEntity.updater(entity, innerQueryContext)
            .setField('name', 'unique')
            .updateAsync();
        });
      } catch {}

      const entity2 = await PostgresUniqueTestEntity.loader(vc1, queryContext).loadByIDAsync(id);
      await PostgresUniqueTestEntity.updater(entity2, queryContext)
        .setField('name', 'wat3')
        .updateAsync();
    });

    const entityLoaded = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(id);
    expect(entityLoaded.getField('name')).toEqual('wat3');
  });

  test('dataloader consistency with nested transactions', async () => {
    const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));

    // put it in local dataloader
    const entity = await PostgresUniqueTestEntity.creator(vc1)
      .setField('name', 'who')
      .createAsync();
    const entityLoaded = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(entity.getID());
    expect(entityLoaded.getField('name')).toEqual('who');

    await vc1.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
      const entityLoadedOuter = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(
        entity.getID(),
      );
      expect(entityLoadedOuter.getField('name')).toEqual('who');

      await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
        const entityLoadedInner = await PostgresUniqueTestEntity.loader(
          vc1,
          innerQueryContext,
        ).loadByIDAsync(entity.getID());
        const updatedEntity = await PostgresUniqueTestEntity.updater(
          entityLoadedInner,
          innerQueryContext,
        )
          .setField('name', 'wat')
          .updateAsync();
        expect(updatedEntity.getField('name')).toEqual('wat');
      });

      const entityLoadedAfterNested = await PostgresUniqueTestEntity.loader(
        vc1,
        queryContext,
      ).loadByIDAsync(entity.getID());
      expect(entityLoadedAfterNested.getField('name')).toEqual('wat');
    });

    const entityLoadedAfterTransaction = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(
      entity.getID(),
    );
    expect(entityLoadedAfterTransaction.getField('name')).toEqual('wat');
  });

  test('dataloader consistency with nested transactions that throw', async () => {
    const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));

    // put it in local dataloader
    const entity = await PostgresUniqueTestEntity.creator(vc1)
      .setField('name', 'who')
      .createAsync();
    const entityLoaded = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(entity.getID());
    expect(entityLoaded.getField('name')).toEqual('who');

    await vc1.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
      const entityLoadedOuter = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(
        entity.getID(),
      );
      expect(entityLoadedOuter.getField('name')).toEqual('who');

      try {
        await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
          const entityLoadedInner = await PostgresUniqueTestEntity.loader(
            vc1,
            innerQueryContext,
          ).loadByIDAsync(entity.getID());
          const updatedEntity = await PostgresUniqueTestEntity.updater(
            entityLoadedInner,
            innerQueryContext,
          )
            .setField('name', 'wat')
            .updateAsync();
          expect(updatedEntity.getField('name')).toEqual('wat');
          throw new Error('wat');
        });
      } catch {}

      const entityLoadedAfterNested = await PostgresUniqueTestEntity.loader(
        vc1,
        queryContext,
      ).loadByIDAsync(entity.getID());
      expect(entityLoadedAfterNested.getField('name')).toEqual('who');
    });

    const entityLoadedAfterTransaction = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(
      entity.getID(),
    );
    expect(entityLoadedAfterTransaction.getField('name')).toEqual('who');
  });

  test('dataloader consistency with concurrent loads outside of transaction', async () => {
    const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));

    // put it in local dataloader
    const entity = await PostgresUniqueTestEntity.creator(vc1)
      .setField('name', 'who')
      .createAsync();
    const entityLoaded = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(entity.getID());
    expect(entityLoaded.getField('name')).toEqual('who');

    let openBarrier1: () => void;
    const barrier1 = new Promise<void>((resolve) => {
      openBarrier1 = resolve;
    });

    let openBarrier2: () => void;
    const barrier2 = new Promise<void>((resolve) => {
      openBarrier2 = resolve;
    });

    await Promise.all([
      vc1.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
        const entityLoadedOuter = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(
          entity.getID(),
        );
        expect(entityLoadedOuter.getField('name')).toEqual('who');

        await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
          const entityLoadedInner = await PostgresUniqueTestEntity.loader(
            vc1,
            innerQueryContext,
          ).loadByIDAsync(entity.getID());
          const updatedEntity = await PostgresUniqueTestEntity.updater(
            entityLoadedInner,
            innerQueryContext,
          )
            .setField('name', 'wat')
            .updateAsync();
          expect(updatedEntity.getField('name')).toEqual('wat');
          const entityLoadedAfterUpdate = await PostgresUniqueTestEntity.loader(
            vc1,
            innerQueryContext,
          ).loadByIDAsync(entity.getID());
          expect(entityLoadedAfterUpdate.getField('name')).toEqual('wat');
        });
        openBarrier1();
        await barrier2;
      }),
      (async () => {
        await barrier1;

        const entityLoadedOutsideOfTransactionsBeforeNestedCommit =
          await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(entity.getID());
        expect(entityLoadedOutsideOfTransactionsBeforeNestedCommit.getField('name')).toEqual('who');
        openBarrier2!();
      })(),
    ]);

    const entityLoadedAfterTransaction = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(
      entity.getID(),
    );
    expect(entityLoadedAfterTransaction.getField('name')).toEqual('wat');
  });

  test('consistent behavior with and without transactional dataloader for concurrent loads outside of nested transaction', async () => {
    // Subtransactions are not supported in postgres. See #194 for more info.
    // Instead, savepoints and rollbacks are used to simulate subtransactions, which results in non-isolated read semantics.
    //
    // This test tests the same behavior exists whether there is a dataloader or not in transactions, thus indicating that
    // the dataloader invalidation is not the issue.

    const runTest = async (
      transactionalDataLoaderMode: TransactionalDataLoaderMode,
    ): Promise<void> => {
      const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));
      await vc1.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (outerQueryContext) => {
          // put it in local dataloader
          const entity = await PostgresUniqueTestEntity.creator(vc1, outerQueryContext)
            .setField('name', 'who')
            .createAsync();
          const entityLoaded = await PostgresUniqueTestEntity.loader(
            vc1,
            outerQueryContext,
          ).loadByIDAsync(entity.getID());
          if (entityLoaded.getField('name') !== 'who') {
            throw new Error('entity loaded wrong value');
          }

          let openBarrier1: () => void;
          const barrier1 = new Promise<void>((resolve) => {
            openBarrier1 = resolve;
          });

          let openBarrier2: () => void;
          const barrier2 = new Promise<void>((resolve) => {
            openBarrier2 = resolve;
          });

          await Promise.all([
            outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
              const entityLoadedInner = await PostgresUniqueTestEntity.loader(
                vc1,
                innerQueryContext,
              ).loadByIDAsync(entity.getID());
              const updatedEntity = await PostgresUniqueTestEntity.updater(
                entityLoadedInner,
                innerQueryContext,
              )
                .setField('name', 'wat')
                .updateAsync();
              if (updatedEntity.getField('name') !== 'wat') {
                throw new Error('entity updated wrong value');
              }

              const entityLoadedAfterUpdate = await PostgresUniqueTestEntity.loader(
                vc1,
                innerQueryContext,
              ).loadByIDAsync(entity.getID());
              if (entityLoadedAfterUpdate.getField('name') !== 'wat') {
                throw new Error('entity loaded wrong value after update');
              }
              openBarrier1();
              await barrier2;
            }),
            (async () => {
              await barrier1;

              // if postgres supported nested transactions, this would read isolated from the nested transaction above
              // but since it doesn't, this will read the updated value.
              const entityLoadedInOuterTransactionBeforeNestedCommit =
                await PostgresUniqueTestEntity.loader(vc1, outerQueryContext).loadByIDAsync(
                  entity.getID(),
                );
              if (entityLoadedInOuterTransactionBeforeNestedCommit.getField('name') !== 'who') {
                throw new Error('outer transaction read wrong value');
              }

              openBarrier2!();
            })(),
          ]);

          const entityLoadedAfterTransaction = await PostgresUniqueTestEntity.loader(
            vc1,
            outerQueryContext,
          ).loadByIDAsync(entity.getID());
          if (entityLoadedAfterTransaction.getField('name') !== 'wat') {
            throw new Error('entity loaded wrong value after transaction');
          }
        },
        { transactionalDataLoaderMode },
      );
    };

    await expect(runTest(TransactionalDataLoaderMode.DISABLED)).rejects.toThrow(
      'outer transaction read wrong value',
    );
    await expect(runTest(TransactionalDataLoaderMode.ENABLED)).rejects.toThrow(
      'outer transaction read wrong value',
    );
    await expect(runTest(TransactionalDataLoaderMode.ENABLED_BATCH_ONLY)).rejects.toThrow(
      'outer transaction read wrong value',
    );
  });

  test('consistent behavior with and without transactional dataloader for concurrent mutations outside of nested transaction that reads', async () => {
    // this test has a similar issue to the one above: absence of real nested transactions in postgres
    // this should have the same behavior no matter if there is a dataloader or not in transactions

    const runTest = async (
      transactionalDataLoaderMode: TransactionalDataLoaderMode,
    ): Promise<void> => {
      const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));
      await vc1.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (outerQueryContext) => {
          // put it in local dataloader
          const entity = await PostgresUniqueTestEntity.creator(vc1, outerQueryContext)
            .setField('name', 'who')
            .createAsync();
          const entityLoaded = await PostgresUniqueTestEntity.loader(
            vc1,
            outerQueryContext,
          ).loadByIDAsync(entity.getID());
          if (entityLoaded.getField('name') !== 'who') {
            throw new Error('entity loaded wrong value');
          }

          let openBarrier1: () => void;
          const barrier1 = new Promise<void>((resolve) => {
            openBarrier1 = resolve;
          });

          let openBarrier2: () => void;
          const barrier2 = new Promise<void>((resolve) => {
            openBarrier2 = resolve;
          });

          await Promise.all([
            (async () => {
              await barrier1;

              const entityLoadedOuterAgain = await PostgresUniqueTestEntity.loader(
                vc1,
                outerQueryContext,
              ).loadByIDAsync(entity.getID());
              const updatedEntity = await PostgresUniqueTestEntity.updater(
                entityLoadedOuterAgain,
                outerQueryContext,
              )
                .setField('name', 'wat')
                .updateAsync();
              if (updatedEntity.getField('name') !== 'wat') {
                throw new Error('entity updated wrong value');
              }

              openBarrier2!();
            })(),

            outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
              const entityLoadedInner = await PostgresUniqueTestEntity.loader(
                vc1,
                innerQueryContext,
              ).loadByIDAsync(entity.getID());
              if (entityLoadedInner.getField('name') !== 'who') {
                throw new Error('entity loaded inner wrong value 1');
              }

              openBarrier1();
              await barrier2;

              const entityLoadedInnerAgain = await PostgresUniqueTestEntity.loader(
                vc1,
                innerQueryContext,
              ).loadByIDAsync(entity.getID());
              if (entityLoadedInnerAgain.getField('name') !== 'who') {
                throw new Error('entity loaded inner wrong value 2');
              }
            }),
          ]);

          const entityLoadedAfterTransaction = await PostgresUniqueTestEntity.loader(
            vc1,
            outerQueryContext,
          ).loadByIDAsync(entity.getID());
          if (entityLoadedAfterTransaction.getField('name') !== 'wat') {
            throw new Error('entity loaded wrong value after transaction');
          }
        },
        { transactionalDataLoaderMode },
      );
    };

    await expect(runTest(TransactionalDataLoaderMode.DISABLED)).rejects.toThrow(
      'entity loaded inner wrong value 2',
    );
    await expect(runTest(TransactionalDataLoaderMode.ENABLED)).rejects.toThrow(
      'entity loaded inner wrong value 2',
    );
    await expect(runTest(TransactionalDataLoaderMode.ENABLED_BATCH_ONLY)).rejects.toThrow(
      'entity loaded inner wrong value 2',
    );
  });

  it('supports multi-nested transactions', async () => {
    const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));

    const id = (
      await PostgresUniqueTestEntity.creator(vc1).setField('name', 'wat').createAsync()
    ).getID();

    await vc1.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
      await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
        await innerQueryContext.runInNestedTransactionAsync(async (innerQueryContex2) => {
          await innerQueryContex2.runInNestedTransactionAsync(async (innerQueryContex3) => {
            const entity = await PostgresUniqueTestEntity.loader(
              vc1,
              innerQueryContex3,
            ).loadByIDAsync(id);
            await PostgresUniqueTestEntity.updater(entity, innerQueryContex3)
              .setField('name', 'wat3')
              .updateAsync();
          });
        });
      });
    });

    const entityLoaded = await PostgresUniqueTestEntity.loader(vc1).loadByIDAsync(id);
    expect(entityLoaded.getField('name')).toEqual('wat3');
  });

  it('does not retain rolled-back values in parent DataLoaders after a nested stale-entity update aborts', async () => {
    await PostgresTestEntity.dropPostgresTableAsync(knexInstance);
    try {
      await PostgresTestEntity.createOrTruncatePostgresTableAsync(knexInstance);

      for (const transactionalDataLoaderMode of [
        TransactionalDataLoaderMode.ENABLED,
        TransactionalDataLoaderMode.ENABLED_BATCH_ONLY,
      ]) {
        for (const writeThroughParent of [false, true]) {
          const vc1 = new ViewerContext(
            createKnexIntegrationTestEntityCompanionProvider(knexInstance),
          );
          const staleEntity = await PostgresTestEntity.creator(vc1)
            .setField('name', 'A')
            .setField('label', 'Old')
            .createAsync();
          await PostgresTestEntity.updater(staleEntity).setField('name', 'B').updateAsync();

          await vc1.runInTransactionForDatabaseAdapterFlavorAsync(
            'postgres',
            async (outerQueryContext) => {
              const beforeSavepoint = await PostgresTestEntity.loader(
                vc1,
                outerQueryContext,
              ).loadManyByFieldEqualingAsync('name', 'B');
              expect(beforeSavepoint.map((e) => e.getField('label'))).toEqual(['Old']);

              await expect(
                outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
                  const writeContext = writeThroughParent ? outerQueryContext : innerQueryContext;
                  await PostgresTestEntity.updater(staleEntity, writeContext)
                    .setField('label', 'New')
                    .updateAsync();
                  // Parent reads while savepoint is open and observes uncommitted 'New' on the shared connection
                  const duringSavepoint = await PostgresTestEntity.loader(
                    vc1,
                    outerQueryContext,
                  ).loadManyByFieldEqualingAsync('name', 'B');
                  expect(duringSavepoint.map((e) => e.getField('label'))).toEqual(['New']);
                  throw new Error('abort savepoint');
                }),
              ).rejects.toThrow('abort savepoint');

              const afterRollback = await PostgresTestEntity.loader(
                vc1,
                outerQueryContext,
              ).loadManyByFieldEqualingAsync('name', 'B');
              const directRow = await outerQueryContext
                .getQueryInterface()('postgres_test_entities')
                .where({ id: staleEntity.getID() })
                .first();
              expect(afterRollback.map((e) => e.getField('label'))).toEqual([directRow.label]);
              expect(directRow.label).toBe('Old');

              // Middle-context write while grandchild is open and grandchild aborts
              await outerQueryContext.runInNestedTransactionAsync(async (middleQueryContext) => {
                const beforeGrandchild = await PostgresTestEntity.loader(
                  vc1,
                  middleQueryContext,
                ).loadManyByFieldEqualingAsync('name', 'B');
                expect(beforeGrandchild.map((e) => e.getField('label'))).toEqual(['Old']);

                await expect(
                  middleQueryContext.runInNestedTransactionAsync(async () => {
                    await PostgresTestEntity.updater(staleEntity, middleQueryContext)
                      .setField('label', 'NewMiddle')
                      .updateAsync();
                    const duringGrandchild = await PostgresTestEntity.loader(
                      vc1,
                      middleQueryContext,
                    ).loadManyByFieldEqualingAsync('name', 'B');
                    expect(duringGrandchild.map((e) => e.getField('label'))).toEqual(['NewMiddle']);
                    throw new Error('abort grandchild');
                  }),
                ).rejects.toThrow('abort grandchild');

                const afterGrandchildRollback = await PostgresTestEntity.loader(
                  vc1,
                  middleQueryContext,
                ).loadManyByFieldEqualingAsync('name', 'B');
                const directAfterGrandchild = await middleQueryContext
                  .getQueryInterface()('postgres_test_entities')
                  .where({ id: staleEntity.getID() })
                  .first();
                expect(afterGrandchildRollback.map((e) => e.getField('label'))).toEqual([
                  directAfterGrandchild.label,
                ]);
                expect(directAfterGrandchild.label).toBe('Old');
              });
            },
            { transactionalDataLoaderMode },
          );

          await PostgresTestEntity.createOrTruncatePostgresTableAsync(knexInstance);
        }
      }
    } finally {
      await PostgresTestEntity.dropPostgresTableAsync(knexInstance);
    }
  });

  it('does not invoke a queued nested transaction scope after the parent transaction has already completed', async () => {
    const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));
    let lateScopeRan = false;
    let queuedNestedPromise: Promise<void> | undefined;

    await expect(
      vc1.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
        const firstFailingBranch = queryContext.runInNestedTransactionAsync(async () => {
          throw new Error('first branch failed');
        });
        queuedNestedPromise = queryContext.runInNestedTransactionAsync(async () => {
          lateScopeRan = true;
        });
        await Promise.all([firstFailingBranch, queuedNestedPromise]);
      }),
    ).rejects.toThrow('first branch failed');

    // Wait for the queued sibling to settle so no rejection escapes after the outer rollback
    await expect(nullthrows(queuedNestedPromise)).rejects.toThrow();
    expect(lateScopeRan).toBe(false);
  });
});
