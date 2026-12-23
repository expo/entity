import type { IEntityClass } from '../Entity.ts';
import type { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';
import type { ViewerContext } from '../ViewerContext.ts';
import { EntityDatabaseAdapterUniqueConstraintError } from '../errors/EntityDatabaseAdapterError.ts';
import { EntityNotFoundError } from '../errors/EntityNotFoundError.ts';

/**
 * Create an entity if it doesn't exist, or get the existing entity if it does.
 *
 * @param getAsync - gets the existing entity, as {@link createWithUniqueConstraintRecoveryAsync} describes
 */
export async function createOrGetExistingAsync<
  TFields extends object,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TGetArgs,
  TCreateArgs,
  TSelectedFields extends keyof TFields = keyof TFields,
>(
  viewerContext: TViewerContext,
  entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >,
  getAsync: (
    viewerContext: TViewerContext,
    getArgs: TGetArgs,
    queryContext?: EntityTransactionalQueryContext,
  ) => Promise<TEntity | null>,
  getArgs: TGetArgs,
  createAsync: (
    viewerContext: TViewerContext,
    createArgs: TCreateArgs,
    queryContext?: EntityTransactionalQueryContext,
  ) => Promise<TEntity>,
  createArgs: TCreateArgs,
  queryContext?: EntityTransactionalQueryContext,
): Promise<TEntity> {
  if (!queryContext) {
    const maybeEntity = await getAsync(viewerContext, getArgs);
    if (maybeEntity) {
      return maybeEntity;
    }
  } else {
    // Get the entity in a nested transaction so that the outer transaction's DataLoaders do not cache
    // misses. `getAsync` can also load entities of other classes, and recovery does not invalidate
    // their misses.
    const maybeEntity = await queryContext.runInNestedTransactionAsync((nestedQueryContext) =>
      getAsync(viewerContext, getArgs, nestedQueryContext),
    );
    if (maybeEntity) {
      return maybeEntity;
    }
  }
  return await createWithUniqueConstraintRecoveryAsync(
    viewerContext,
    entityClass,
    getAsync,
    getArgs,
    createAsync,
    createArgs,
    queryContext,
  );
}

/**
 * Account for concurrent requests that may try to create the same entity.
 * Return the existing entity if we get a Unique Constraint error.
 *
 * @param getAsync - gets the existing entity, using the query context it receives for every load. After a
 *                   unique constraint error, it receives a new transaction even when `queryContext` is omitted.
 */
export async function createWithUniqueConstraintRecoveryAsync<
  TFields extends object,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TGetArgs,
  TCreateArgs,
  TSelectedFields extends keyof TFields = keyof TFields,
>(
  viewerContext: TViewerContext,
  entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >,
  getAsync: (
    viewerContext: TViewerContext,
    getArgs: TGetArgs,
    queryContext?: EntityTransactionalQueryContext,
  ) => Promise<TEntity | null>,
  getArgs: TGetArgs,
  createAsync: (
    viewerContext: TViewerContext,
    createArgs: TCreateArgs,
    queryContext?: EntityTransactionalQueryContext,
  ) => Promise<TEntity>,
  createArgs: TCreateArgs,
  queryContext?: EntityTransactionalQueryContext,
): Promise<TEntity> {
  try {
    if (!queryContext) {
      return await createAsync(viewerContext, createArgs);
    }
    return await queryContext.runInNestedTransactionAsync((nestedQueryContext) =>
      createAsync(viewerContext, createArgs, nestedQueryContext),
    );
  } catch (e) {
    if (e instanceof EntityDatabaseAdapterUniqueConstraintError) {
      const companion = viewerContext.getViewerScopedEntityCompanionForClass(entityClass);
      const getExistingEntityAsync = async (
        recoveryQueryContext: EntityTransactionalQueryContext,
      ): Promise<TEntity> => {
        const entity = await getAsync(viewerContext, getArgs, recoveryQueryContext);
        if (!entity) {
          throw new EntityNotFoundError(
            `Expected entity to exist after unique constraint error: ${entityClass.name}`,
          );
        }

        // Invalidate the entity as a create does, since loads before it existed can have cached misses
        const invalidationUtils = companion.getLoaderFactory().invalidationUtils();
        recoveryQueryContext.appendPostCommitInvalidationCallback(async () => {
          invalidationUtils.invalidateEntityForTransaction(recoveryQueryContext, entity);
          await invalidationUtils.invalidateEntityAsync(entity);
        });
        return entity;
      };

      // Use a new transaction since it starts with no cached misses and does not read the shared cache
      return queryContext
        ? await queryContext.runInNestedTransactionAsync(getExistingEntityAsync)
        : await companion.getQueryContextProvider().runInTransactionAsync(getExistingEntityAsync);
    } else {
      throw e;
    }
  }
}
