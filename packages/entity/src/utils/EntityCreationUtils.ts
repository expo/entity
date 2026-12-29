import type { IEntityClass } from '../Entity.ts';
import type { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';
import type { ViewerContext } from '../ViewerContext.ts';
import { EntityDatabaseAdapterUniqueConstraintError } from '../errors/EntityDatabaseAdapterError.ts';
import { EntityNotFoundError } from '../errors/EntityNotFoundError.ts';

/**
 * Create an entity if it does not exist, or get the existing entity if it does.
 *
 * The callback, cache, and nested-transaction requirements documented on
 * {@link createWithUniqueConstraintRecoveryAsync} apply here as well. When `queryContext` is
 * passed, the initial lookup runs in a nested transaction and clears any stale miss cached on
 * `queryContext` when it finds an existing entity.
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
    // Run the initial lookup in a nested transaction because `queryContext` may negatively cache
    // misses per transaction (when transactional DataLoader caching is enabled):
    // 1. A nested transaction starts with fresh DataLoaders, so an earlier miss cached on
    //    `queryContext` does not hide an existing row and trigger an unnecessary failing insert.
    // 2. A miss here is not negatively cached on `queryContext` (if `createAsync` later throws a
    //    non-conflict error and the caller catches it, `queryContext` stays clean).
    // 3. The nested transaction queues behind any parallel nested transactions on `queryContext`
    //    instead of running while a sibling's failed write has the transaction aborted.
    const maybeEntity = await queryContext.runInNestedTransactionAsync((nestedQueryContext) =>
      getAsync(viewerContext, getArgs, nestedQueryContext),
    );
    if (maybeEntity) {
      // Clear any earlier miss cached in `queryContext`'s transactional DataLoaders
      viewerContext
        .getViewerScopedEntityCompanionForClass(entityClass)
        .getLoaderFactory()
        .invalidationUtils()
        .invalidateEntityForTransaction(queryContext, maybeEntity);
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
 * On conflict, recovery reads the existing entity from the database despite any miss cached in
 * `entityClass`'s primary caches and then invalidates the returned entity's known keys. Outside of
 * a transaction, recovery opens no additional database transaction and temporarily bypasses primary
 * caches for concurrent loads through `entityClass`'s data manager. Invalidation failures propagate
 * (including after a nested or outer transaction commits), and a delayed negative cache fill from
 * an unrelated concurrent read can still repopulate the shared cache after invalidation.
 *
 * Requirements for callers:
 * - `getAsync` and `createAsync` must forward the `queryContext` they receive to every
 *   transactional read and write, look up the same unique key through the same provider, and only
 *   surface `EntityDatabaseAdapterUniqueConstraintError` for the conflict `getAsync` resolves.
 * - When `queryContext` is passed, do not `await` this call from inside another nested transaction
 *   of `queryContext`, and do not start a nested transaction on `queryContext` itself inside
 *   `getAsync` or `createAsync`. With query context providers that serialize sibling nested
 *   transactions on a parent transaction, both shapes deadlock. Use the callback's `queryContext`
 *   for nested work, and wait for all parallel branches to settle (for example with
 *   `Promise.allSettled`) before leaving the transaction.
 * - Under `REPEATABLE READ` or `SERIALIZABLE` isolation, a concurrent insert committed after the
 *   transaction's snapshot started is not visible to recovery; if `getAsync` returns `null`, this
 *   throws `EntityNotFoundError` (lookup errors propagate unchanged).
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
  let conflictError: EntityDatabaseAdapterUniqueConstraintError;
  if (!queryContext) {
    try {
      return await createAsync(viewerContext, createArgs);
    } catch (e) {
      if (!(e instanceof EntityDatabaseAdapterUniqueConstraintError)) {
        throw e;
      }
      conflictError = e;
    }
  } else {
    let isNestedCreateComplete = false;
    try {
      return await queryContext.runInNestedTransactionAsync(async (nestedQueryContext) => {
        const entity = await createAsync(viewerContext, createArgs, nestedQueryContext);
        isNestedCreateComplete = true;
        return entity;
      });
    } catch (e) {
      // Propagate non-conflict errors and post-create failures (such as pre-commit, nested
      // transaction commit, or post-commit invalidation errors)
      if (isNestedCreateComplete || !(e instanceof EntityDatabaseAdapterUniqueConstraintError)) {
        throw e;
      }
      conflictError = e;
    }
  }

  const { entityCompanion } = viewerContext.getViewerScopedEntityCompanionForClass(entityClass);
  const invalidationUtils = entityCompanion.getLoaderFactory().invalidationUtils();

  const recoverAsync = async (
    recoveryQueryContext?: EntityTransactionalQueryContext,
  ): Promise<TEntity> => {
    const entity = await getAsync(viewerContext, getArgs, recoveryQueryContext);
    if (!entity) {
      const snapshotNote = recoveryQueryContext
        ? ' Under snapshot isolation (such as REPEATABLE READ or SERIALIZABLE), a transaction snapshot can exclude a concurrent insert. If that happened, retry the outer transaction when safe.'
        : '';
      throw new EntityNotFoundError(
        `Could not load ${entityClass.name} after a unique constraint violation. Check that getAsync looks up the conflicting key and that the row still exists and is visible to the viewer.${snapshotNote}`,
        conflictError,
      );
    }

    if (recoveryQueryContext) {
      // Invalidate the entity as a create does, since loads before it existed can have cached misses
      recoveryQueryContext.appendPostCommitInvalidationCallback(async () => {
        await invalidationUtils.invalidateFieldsPostCommitAsync(
          recoveryQueryContext,
          entity.getAllDatabaseFields(),
        );
      });
    }
    return entity;
  };

  if (queryContext) {
    return await queryContext.runInNestedTransactionAsync(recoverAsync);
  }

  const entity = await entityCompanion.tableDataCoordinator.dataManager.runWithoutCacheReadsAsync(
    () => recoverAsync(undefined),
  );
  await invalidationUtils.invalidateEntityAsync(entity);
  return entity;
}
