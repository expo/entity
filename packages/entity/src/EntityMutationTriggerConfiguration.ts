import type { EntityTriggerMutationInfo } from './EntityMutationInfo.ts';
import type { EntityTransactionalQueryContext } from './EntityQueryContext.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';

/**
 * Interface to define trigger behavior for entities.
 */
export interface EntityMutationTriggerConfiguration<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TSelectedFields extends keyof TFields = keyof TFields,
> {
  /**
   * Trigger set that runs within the transaction but before the entity is created in the database.
   */
  readonly beforeCreate?: readonly EntityMutationTrigger<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[];
  /**
   * Trigger set that runs within the transaction but after the entity is created in the database and cache is invalidated.
   */
  readonly afterCreate?: readonly EntityMutationTrigger<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[];

  /**
   * Trigger set that runs within the transaction but before the entity is updated in the database.
   */
  readonly beforeUpdate?: readonly EntityMutationTrigger<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[];
  /**
   * Trigger set that runs within the transaction but after the entity is updated in the database and cache is invalidated.
   */
  readonly afterUpdate?: readonly EntityMutationTrigger<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[];

  /**
   * Trigger set that runs within the transaction but before the entity is deleted from the database.
   */
  readonly beforeDelete?: readonly EntityMutationTrigger<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[];
  /**
   * Trigger set that runs within the transaction but after the entity is deleted from the database and cache is invalidated.
   */
  readonly afterDelete?: readonly EntityMutationTrigger<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[];

  /**
   * Trigger set that runs within the transaction but before the entity is created, updated, or deleted.
   */
  readonly beforeAll?: readonly EntityMutationTrigger<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[];
  /**
   * Trigger set that runs within the transaction but after the entity is created in, updated in, or deleted from
   * the database and the cache is invalidated.
   */
  readonly afterAll?: readonly EntityMutationTrigger<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[];

  /**
   * Trigger set that runs after committing the mutation transaction. If the call to the mutation is wrapped in a transaction, these
   * run after the wrapping transaction commits. They still run if outermost post-commit cache invalidation fails, in which case
   * cache reads inside the trigger may observe stale entries.
   */
  readonly afterCommit?: readonly EntityNonTransactionalMutationTrigger<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[];
}

/**
 * A transactional trigger is a way to specify entity mutation operation side-effects that run within the
 * same transaction as the mutation itself.
 */
export abstract class EntityMutationTrigger<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TSelectedFields extends keyof TFields = keyof TFields,
> {
  abstract executeAsync(
    viewerContext: TViewerContext,
    queryContext: EntityTransactionalQueryContext,
    entity: TEntity,
    mutationInfo: EntityTriggerMutationInfo<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
  ): Promise<void>;
}

/**
 * A non-transactional trigger is like a EntityMutationTrigger but used for afterCommit triggers
 * since they run after the transaction is committed.
 */
export abstract class EntityNonTransactionalMutationTrigger<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TSelectedFields extends keyof TFields = keyof TFields,
> {
  abstract executeAsync(
    viewerContext: TViewerContext,
    entity: TEntity,
    mutationInfo: EntityTriggerMutationInfo<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
  ): Promise<void>;
}
