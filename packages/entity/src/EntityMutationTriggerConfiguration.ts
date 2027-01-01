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
   * Trigger set that runs within the transaction after the entity is updated in the database and
   * local caches are invalidated. For `SET_NULL_INVALIDATE_CACHE_ONLY` edges, the database
   * nullifies the column when the referenced parent row is physically deleted, so `afterUpdate`
   * runs before that parent delete and may still see the prior foreign-key value.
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
   * Trigger set that runs within the transaction after the entity is deleted from the database and
   * local caches are invalidated. Along an acyclic `CASCADE_DELETE_INVALIDATE_CACHE_ONLY` chain,
   * logical descendants (including intermediate logical parents) run their `afterDelete` triggers
   * before the ancestor issuing the physical delete executes the database foreign-key cascade; that
   * ancestor and any outer `CASCADE_DELETE` ancestors above it observe the cascade's effects in
   * their `afterDelete` triggers. In a cycle of cascading edges, an ancestor's physical delete can
   * run before a descendant finishes.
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
   * Trigger set that runs within the transaction after the entity is created in, updated in, or
   * deleted from the database and local caches are invalidated. For
   * `SET_NULL_INVALIDATE_CACHE_ONLY` updates and `CASCADE_DELETE_INVALIDATE_CACHE_ONLY` chains,
   * `afterAll` follows the same timing with respect to database foreign-key actions as
   * `afterUpdate` and `afterDelete`.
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
