import {
  createWithUniqueConstraintRecoveryAsync,
  EntityDatabaseAdapterUniqueConstraintError,
  EntityNotFoundError,
  TransactionIsolationLevel,
  ViewerContext,
} from '@expo/entity';
import nullthrows from '@expo/nullthrows';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { Knex } from 'knex';
import knex from 'knex';

import { PostgresUniqueTestEntity } from '../__testfixtures__/PostgresUniqueTestEntity.ts';
import { createKnexIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createKnexIntegrationTestEntityCompanionProvider.ts';

describe(createWithUniqueConstraintRecoveryAsync, () => {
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

  describe.each([true, false])('is parallel creations %p', (parallel) => {
    it('recovers when the same entity is created twice outside of transaction', async () => {
      const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));

      const args = {
        name: 'unique',
      };

      let createdEntities: [PostgresUniqueTestEntity, PostgresUniqueTestEntity];
      if (parallel) {
        createdEntities = await Promise.all([
          createWithUniqueConstraintRecoveryAsync(
            vc1,
            PostgresUniqueTestEntity,
            PostgresUniqueTestEntity.getByNameAsync,
            args,
            PostgresUniqueTestEntity.createWithNameAsync,
            args,
          ),
          createWithUniqueConstraintRecoveryAsync(
            vc1,
            PostgresUniqueTestEntity,
            PostgresUniqueTestEntity.getByNameAsync,
            args,
            PostgresUniqueTestEntity.createWithNameAsync,
            args,
          ),
        ]);
      } else {
        createdEntities = [
          await createWithUniqueConstraintRecoveryAsync(
            vc1,
            PostgresUniqueTestEntity,
            PostgresUniqueTestEntity.getByNameAsync,
            args,
            PostgresUniqueTestEntity.createWithNameAsync,
            args,
          ),
          await createWithUniqueConstraintRecoveryAsync(
            vc1,
            PostgresUniqueTestEntity,
            PostgresUniqueTestEntity.getByNameAsync,
            args,
            PostgresUniqueTestEntity.createWithNameAsync,
            args,
          ),
        ];
      }

      expect(createdEntities[0].getID()).toEqual(createdEntities[1].getID());
    });

    it('recovers when the same entity is created twice within same transaction', async () => {
      const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));

      const args = {
        name: 'unique',
      };

      const createdEntities = await vc1.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          if (parallel) {
            return await Promise.all([
              createWithUniqueConstraintRecoveryAsync(
                vc1,
                PostgresUniqueTestEntity,
                PostgresUniqueTestEntity.getByNameAsync,
                args,
                PostgresUniqueTestEntity.createWithNameAsync,
                args,
                queryContext,
              ),
              createWithUniqueConstraintRecoveryAsync(
                vc1,
                PostgresUniqueTestEntity,
                PostgresUniqueTestEntity.getByNameAsync,
                args,
                PostgresUniqueTestEntity.createWithNameAsync,
                args,
                queryContext,
              ),
            ]);
          } else {
            return [
              await createWithUniqueConstraintRecoveryAsync(
                vc1,
                PostgresUniqueTestEntity,
                PostgresUniqueTestEntity.getByNameAsync,
                args,
                PostgresUniqueTestEntity.createWithNameAsync,
                args,
                queryContext,
              ),
              await createWithUniqueConstraintRecoveryAsync(
                vc1,
                PostgresUniqueTestEntity,
                PostgresUniqueTestEntity.getByNameAsync,
                args,
                PostgresUniqueTestEntity.createWithNameAsync,
                args,
                queryContext,
              ),
            ];
          }
        },
      );

      expect(nullthrows(createdEntities[0]).getID()).toEqual(
        nullthrows(createdEntities[1]).getID(),
      );
    });

    it('recovers when the same entity is created twice within two transactions', async () => {
      const vc1 = new ViewerContext(createKnexIntegrationTestEntityCompanionProvider(knexInstance));

      const args = {
        name: 'unique',
      };

      let createdEntities: [PostgresUniqueTestEntity, PostgresUniqueTestEntity];
      if (parallel) {
        createdEntities = await Promise.all([
          vc1.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
            return await createWithUniqueConstraintRecoveryAsync(
              vc1,
              PostgresUniqueTestEntity,
              PostgresUniqueTestEntity.getByNameAsync,
              args,
              PostgresUniqueTestEntity.createWithNameAsync,
              args,
              queryContext,
            );
          }),
          vc1.runInTransactionForDatabaseAdapterFlavorAsync('postgres', async (queryContext) => {
            return await createWithUniqueConstraintRecoveryAsync(
              vc1,
              PostgresUniqueTestEntity,
              PostgresUniqueTestEntity.getByNameAsync,
              args,
              PostgresUniqueTestEntity.createWithNameAsync,
              args,
              queryContext,
            );
          }),
        ]);
      } else {
        createdEntities = [
          await vc1.runInTransactionForDatabaseAdapterFlavorAsync(
            'postgres',
            async (queryContext) => {
              return await createWithUniqueConstraintRecoveryAsync(
                vc1,
                PostgresUniqueTestEntity,
                PostgresUniqueTestEntity.getByNameAsync,
                args,
                PostgresUniqueTestEntity.createWithNameAsync,
                args,
                queryContext,
              );
            },
          ),
          await vc1.runInTransactionForDatabaseAdapterFlavorAsync(
            'postgres',
            async (queryContext) => {
              return await createWithUniqueConstraintRecoveryAsync(
                vc1,
                PostgresUniqueTestEntity,
                PostgresUniqueTestEntity.getByNameAsync,
                args,
                PostgresUniqueTestEntity.createWithNameAsync,
                args,
                queryContext,
              );
            },
          ),
        ];
      }

      expect(nullthrows(createdEntities[0]).getID()).toEqual(
        nullthrows(createdEntities[1]).getID(),
      );
    });
  });

  it('recovers while a sibling nested transaction fails', async () => {
    const viewerContext = new ViewerContext(
      createKnexIntegrationTestEntityCompanionProvider(knexInstance),
    );
    const args = { name: 'unique' };
    const existingEntity = await PostgresUniqueTestEntity.createWithNameAsync(viewerContext, args);

    const recoveredEntities = await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        const createWithRecoveryAsync = async (): Promise<PostgresUniqueTestEntity> =>
          await createWithUniqueConstraintRecoveryAsync(
            viewerContext,
            PostgresUniqueTestEntity,
            async (vc, getArgs: { name: string }, nestedQueryContext) => {
              // Query twice to widen the window for a failing sibling on an unprotected path
              await PostgresUniqueTestEntity.getByNameAsync(
                vc,
                { name: 'other' },
                nestedQueryContext,
              );
              return await PostgresUniqueTestEntity.getByNameAsync(vc, getArgs, nestedQueryContext);
            },
            args,
            PostgresUniqueTestEntity.createWithNameAsync,
            args,
            queryContext,
          );
        return await Promise.all([createWithRecoveryAsync(), createWithRecoveryAsync()]);
      },
    );

    expect(recoveredEntities.map((entity) => entity.getID())).toEqual([
      existingEntity.getID(),
      existingEntity.getID(),
    ]);
  });

  it('rolls back writes made by getAsync when recovery returns null and the caller catches the error', async () => {
    const viewerContext = new ViewerContext(
      createKnexIntegrationTestEntityCompanionProvider(knexInstance),
    );
    const args = { name: 'unique' };
    await PostgresUniqueTestEntity.createWithNameAsync(viewerContext, args);

    let thrownError: unknown;
    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        try {
          await createWithUniqueConstraintRecoveryAsync(
            viewerContext,
            PostgresUniqueTestEntity,
            async (vc, _getArgs: { name: string }, nestedQueryContext) => {
              await PostgresUniqueTestEntity.createWithNameAsync(
                vc,
                { name: 'side-effect' },
                nestedQueryContext,
              );
              return null;
            },
            args,
            PostgresUniqueTestEntity.createWithNameAsync,
            args,
            queryContext,
          );
        } catch (e) {
          thrownError = e;
        }
      },
    );

    expect(thrownError).toBeInstanceOf(EntityNotFoundError);
    expect((thrownError as Error).cause).toBeInstanceOf(EntityDatabaseAdapterUniqueConstraintError);
    expect(
      await PostgresUniqueTestEntity.getByNameAsync(viewerContext, { name: 'side-effect' }),
    ).toBeNull();
  });

  it('throws EntityNotFoundError with snapshot guidance when REPEATABLE READ cannot see a concurrent insert', async () => {
    const viewerContext = new ViewerContext(
      createKnexIntegrationTestEntityCompanionProvider(knexInstance),
    );
    const concurrentViewerContext = new ViewerContext(
      createKnexIntegrationTestEntityCompanionProvider(knexInstance),
    );
    const args = { name: 'unique' };

    let thrownError: unknown;
    await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
      'postgres',
      async (queryContext) => {
        // Take the REPEATABLE READ snapshot before the concurrent insert commits
        expect(
          await PostgresUniqueTestEntity.getByNameAsync(viewerContext, args, queryContext),
        ).toBeNull();
        await PostgresUniqueTestEntity.createWithNameAsync(concurrentViewerContext, args);

        try {
          await createWithUniqueConstraintRecoveryAsync(
            viewerContext,
            PostgresUniqueTestEntity,
            PostgresUniqueTestEntity.getByNameAsync,
            args,
            PostgresUniqueTestEntity.createWithNameAsync,
            args,
            queryContext,
          );
        } catch (e) {
          thrownError = e;
        }
      },
      { isolationLevel: TransactionIsolationLevel.REPEATABLE_READ },
    );

    expect(thrownError).toBeInstanceOf(EntityNotFoundError);
    const notFoundError = thrownError as EntityNotFoundError<any, any, any, any, any, any>;
    expect(notFoundError.cause).toBeInstanceOf(EntityDatabaseAdapterUniqueConstraintError);
    expect(notFoundError.message).toContain('REPEATABLE READ or SERIALIZABLE');
  });

  it('drains parallel branches cleanly with Promise.allSettled when one recovers and a sibling fails', async () => {
    const viewerContext = new ViewerContext(
      createKnexIntegrationTestEntityCompanionProvider(knexInstance),
    );
    const args = { name: 'unique' };
    const existingEntity = await PostgresUniqueTestEntity.createWithNameAsync(viewerContext, args);

    await expect(
      viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const results = await Promise.allSettled([
            createWithUniqueConstraintRecoveryAsync(
              viewerContext,
              PostgresUniqueTestEntity,
              PostgresUniqueTestEntity.getByNameAsync,
              args,
              PostgresUniqueTestEntity.createWithNameAsync,
              args,
              queryContext,
            ),
            queryContext.runInNestedTransactionAsync(async () => {
              throw new Error('sibling failed');
            }),
          ]);
          expect(results[0]).toMatchObject({
            status: 'fulfilled',
            value: expect.objectContaining({}),
          });
          expect(
            (results[0] as PromiseFulfilledResult<PostgresUniqueTestEntity>).value.getID(),
          ).toBe(existingEntity.getID());
          expect(results[1]).toMatchObject({
            status: 'rejected',
            reason: new Error('sibling failed'),
          });
          throw (results[1] as PromiseRejectedResult).reason;
        },
      ),
    ).rejects.toThrow('sibling failed');
  });
});
