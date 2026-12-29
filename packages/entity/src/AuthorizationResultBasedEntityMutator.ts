import type { Result } from '@expo/results';
import { asyncResult, enforceAsyncResult, result } from '@expo/results';
import invariant from 'invariant';

import type { Entity, IEntityClass } from './Entity.ts';
import type { EntityCompanionProvider } from './EntityCompanionProvider.ts';
import type { EntityConfiguration } from './EntityConfiguration.ts';
import type { EntityDatabaseAdapter } from './EntityDatabaseAdapter.ts';
import { EntityEdgeDeletionBehavior } from './EntityFieldDefinition.ts';
import type { EntityLoaderFactory } from './EntityLoaderFactory.ts';
import type {
  EntityCascadingDeletionInfo,
  EntityTriggerMutationInfo,
  EntityValidatorMutationInfo,
} from './EntityMutationInfo.ts';
import { EntityMutationType } from './EntityMutationInfo.ts';
import type {
  EntityMutationTrigger,
  EntityMutationTriggerConfiguration,
  EntityNonTransactionalMutationTrigger,
} from './EntityMutationTriggerConfiguration.ts';
import type {
  EntityMutationValidator,
  EntityMutationValidatorConfiguration,
} from './EntityMutationValidatorConfiguration.ts';
import type { EntityPrivacyPolicy } from './EntityPrivacyPolicy.ts';
import type { EntityQueryContext, EntityTransactionalQueryContext } from './EntityQueryContext.ts';
import type { ViewerContext } from './ViewerContext.ts';
import { enforceResultsAsync } from './entityUtils.ts';
import { EntityInvalidFieldValueError } from './errors/EntityInvalidFieldValueError.ts';
import type { InboundEdge } from './internal/EntityEdgeUtils.ts';
import { getInboundEdges } from './internal/EntityEdgeUtils.ts';
import { SingleFieldValueHolder } from './internal/SingleFieldHolder.ts';
import { settleAllThenRethrowFirstAsync } from './internal/promiseUtils.ts';
import { timeAndLogMutationEventAsync } from './metrics/EntityMetricsUtils.ts';
import type { IEntityMetricsAdapter } from './metrics/IEntityMetricsAdapter.ts';
import { EntityMetricsMutationType } from './metrics/IEntityMetricsAdapter.ts';

/**
 * Base class for entity mutators. Mutators are builder-like class instances that are
 * responsible for creating, updating, and deleting entities, and for calling out to
 * the loader at appropriate times to invalidate the cache(s). The loader is responsible
 * for deciding which cache entries to invalidate for the entity being mutated.
 *
 * ## Notes on invalidation
 *
 * The primary goal of invalidation is to ensure that at any point in time, a load
 * for an entity through a cache or layers of caches will return the most up-to-date
 * value for that entity according to the source of truth stored in the database, and thus
 * the read-through cache must be kept consistent (only current values are stored, others are invalidated).
 *
 * This is done by invalidating the cache for the entity being mutated at the end of the transaction
 * in which the mutation is performed. This ensures that the cache is invalidated as close as possible
 * to when the source-of-truth is updated in the database, as to reduce the likelihood of
 * collisions with loads done at the same time on other machines.
 *
 * <blockquote>
 *    The easiest way to demonstrate this reasoning is via some counter-examples.
 *    For sake of demonstration, let's say we did invalidation immediately after the mutation instead of
 *    at the end of the transaction.
 *
 *    Example 1:
 *    - t=0. A transaction is started on machine A and within this transaction a new entity is created.
 *           The cache for the entity is invalidated.
 *    - t=1. Machine B tries to load the same entity outside of a transaction. It does not yet exist
 *           so it negatively caches the entity.
 *    - t=2. Machine A commits the transaction.
 *    - t=3. Machine C tries to load the same entity outside of a transaction. It is negatively cached
 *           so it returns null, even though it exists in the database.
 *
 *    One can see that it's strictly better to invalidate the transaction at t=2 as it would remove the
 *    negative cache entry for the entity, thus leaving the cache consistent with the database.
 *
 *    Example 2:
 *    - t=0. Entity A is created and read into the cache (everthing is consistent at this point in time).
 *    - t=1. Machine A starts a transaction, reads entity A, updates it, and invalidates the cache.
 *    - t=2. Machine B reads entity A outside of a transaction. Since the transaction from the step above
 *           has not yet been committed, the changes within that transaction are not yet visible. It stores
 *           the entity in the cache.
 *    - t=3. Machine A commits the transaction.
 *    - t=4. Machine C reads entity A outside of a transaction. It returns the entity from the cache which
 *           is now inconsistent with the database.
 *
 *    Again, one can see that it's strictly better to invalidate the transaction at t=3 as it would remove the
 *    stale cache entry for the entity, thus leaving the cache consistent with the database.
 *
 *    For deletions, one can imagine a similar series of events occurring.
 * </blockquote>
 *
 * #### Invalidation as it pertains to transactions and nested transactions
 *
 * Invalidation becomes slightly more complex when nested transactions are considered. The general
 * guiding principle here is that over-invalidation is strictly better than under-invalidation
 * as far as consistency goes. This is because the database is the source of truth.
 *
 * For the visible-to-the-outside-world caches (cache adapters), the invalidations are done at the
 * end of the outermost transaction (as discussed above), plus at the end of each nested transaction.
 * While only the outermost transaction is strictly necessary for these cache adapter invalidations,
 * the mental model of doing it at the end of each transaction, nested or otherwise, is easier to reason about.
 *
 * For the dataloader caches (per-transaction local caches), the invalidation is done multiple times
 * (over-invalidation) to better ensure that the caches are always consistent with the database as read within
 * the transaction or nested transaction.
 * 1. Immediately after the mutation is performed (but before the transaction or nested transaction is committed).
 * 2. At the end of the transaction (or nested transaction) itself.
 * 3. At the end of the outermost transaction (if this is a nested transaction) and all of that transactions's nested transactions recursively.
 *
 * This over-invalidation is done because transaction isolation semantics are not consistent across all
 * databases (some databases don't even have true nested transactions at all), meaning that whether
 * a change made in a nested transaction is visible to the parent transaction(s) is not necessarily known.
 * This means that the only way to ensure that the dataloader caches are consistent
 * with the database is to invalidate them often, thus delegating consistency to the database. Invalidation
 * of local caches is synchronous and immediate, so the performance impact of over-invalidation is negligible.
 *
 * #### Invalidation pitfalls
 *
 * One may have noticed that the above invalidation strategy still isn't perfect. Cache invalidation is hard.
 * There still exists a very short moment in time between when invalidation occurs and when the transaction is committed,
 * so dirty cache writes are still possible, especially in systems reading an object frequently and writing to the same object.
 * For now, the entity framework does not attempt to provide a further solution to this problem since it is likely
 * solutions will be case-specific. Some fun reads on the topic:
 * - https://engineering.fb.com/2013/06/25/core-infra/tao-the-power-of-the-graph/
 * - https://hazelcast.com/blog/a-hitchhikers-guide-to-caching-patterns/
 */
export abstract class AuthorizationResultBasedBaseMutator<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields,
> {
  constructor(
    protected readonly companionProvider: EntityCompanionProvider,
    protected readonly viewerContext: TViewerContext,
    protected readonly queryContext: EntityQueryContext,
    protected readonly entityConfiguration: EntityConfiguration<TFields, TIDField>,
    protected readonly entityClass: IEntityClass<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
    protected readonly privacyPolicy: TPrivacyPolicy,
    protected readonly mutationValidators: EntityMutationValidatorConfiguration<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
    protected readonly mutationTriggers: EntityMutationTriggerConfiguration<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
    protected readonly entityLoaderFactory: EntityLoaderFactory<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
    protected readonly databaseAdapter: EntityDatabaseAdapter<TFields, TIDField>,
    protected readonly metricsAdapter: IEntityMetricsAdapter,
  ) {}

  protected validateFields(fields: Partial<TFields>): void {
    for (const fieldName in fields) {
      const fieldValue = fields[fieldName];
      const fieldDefinition = this.entityConfiguration.schema.get(fieldName);
      invariant(fieldDefinition, `must have field definition for field = ${fieldName}`);
      const isInputValid = fieldDefinition.validateInputValue(fieldValue);
      if (!isInputValid) {
        throw new EntityInvalidFieldValueError<
          TFields,
          TIDField,
          TViewerContext,
          TEntity,
          TPrivacyPolicy,
          keyof TFields,
          TSelectedFields
        >(this.entityClass, fieldName, fieldValue);
      }
    }
  }

  protected async executeMutationValidatorsAsync(
    validators:
      | readonly EntityMutationValidator<
          TFields,
          TIDField,
          TViewerContext,
          TEntity,
          TSelectedFields
        >[]
      | undefined,
    queryContext: EntityTransactionalQueryContext,
    entity: TEntity,
    mutationInfo: EntityValidatorMutationInfo<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
  ): Promise<void> {
    if (!validators) {
      return;
    }

    await Promise.all(
      validators.map((validator) =>
        validator.executeAsync(this.viewerContext, queryContext, entity, mutationInfo),
      ),
    );
  }

  protected async executeMutationTriggersAsync(
    triggers:
      | readonly EntityMutationTrigger<
          TFields,
          TIDField,
          TViewerContext,
          TEntity,
          TSelectedFields
        >[]
      | undefined,
    queryContext: EntityTransactionalQueryContext,
    entity: TEntity,
    mutationInfo: EntityTriggerMutationInfo<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
  ): Promise<void> {
    if (!triggers) {
      return;
    }
    // Wait for the triggers in this group to settle before propagating a failure
    const started: Promise<void>[] = [];
    try {
      for (const trigger of triggers) {
        started.push(trigger.executeAsync(this.viewerContext, queryContext, entity, mutationInfo));
      }
    } catch (e) {
      started.push(Promise.reject(e));
    }
    const results = await Promise.allSettled(started);
    const firstRejection = results.find((result) => result.status === 'rejected');
    if (firstRejection) {
      throw firstRejection.reason;
    }
  }

  protected async executeNonTransactionalMutationTriggersAsync(
    triggers:
      | readonly EntityNonTransactionalMutationTrigger<
          TFields,
          TIDField,
          TViewerContext,
          TEntity,
          TSelectedFields
        >[]
      | undefined,
    entity: TEntity,
    mutationInfo: EntityTriggerMutationInfo<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
  ): Promise<void> {
    if (!triggers) {
      return;
    }
    await settleAllThenRethrowFirstAsync(
      triggers.map(
        (trigger) => () => trigger.executeAsync(this.viewerContext, entity, mutationInfo),
      ),
    );
  }

  /**
   * Immediately clear transactional DataLoaders for the given entity field versions and schedule
   * post-commit cache and DataLoader invalidation for when the transaction commits.
   */
  protected invalidateOnCommit(
    queryContext: EntityTransactionalQueryContext,
    ...objectFieldsVersions: readonly Readonly<TFields>[]
  ): void {
    const invalidationUtils = this.entityLoaderFactory.invalidationUtils();
    queryContext.appendPostCommitInvalidationCallback(async () => {
      let firstFailure: { error: unknown } | undefined;
      try {
        await invalidationUtils.invalidateFieldsAsync(...objectFieldsVersions);
      } catch (e) {
        firstFailure = { error: e };
      }
      try {
        invalidationUtils.invalidateFieldsForTransaction(queryContext, ...objectFieldsVersions);
      } catch (e) {
        firstFailure ??= { error: e };
      }
      if (firstFailure) {
        throw firstFailure.error;
      }
    });
    invalidationUtils.invalidateFieldsForTransaction(queryContext, ...objectFieldsVersions);
  }
}

/**
 * Mutator for creating a new entity.
 */
export class AuthorizationResultBasedCreateMutator<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields,
> extends AuthorizationResultBasedBaseMutator<
  TFields,
  TIDField,
  TViewerContext,
  TEntity,
  TPrivacyPolicy,
  TSelectedFields
> {
  private readonly fieldsForEntity: Partial<TFields> = {};

  /**
   * Set the value for entity field.
   * @param fieldName - entity field being set
   * @param value - value for entity field
   */
  setField<K extends keyof Pick<TFields, TSelectedFields>>(fieldName: K, value: TFields[K]): this {
    this.fieldsForEntity[fieldName] = value;
    return this;
  }

  /**
   * Commit the new entity after authorizing against creation privacy rules. Invalidates all caches for
   * queries that would return new entity.
   * @returns authorized, cached, newly-created entity result, where result error can be UnauthorizedError
   */
  async createAsync(): Promise<Result<TEntity>> {
    return await timeAndLogMutationEventAsync(
      this.metricsAdapter,
      EntityMetricsMutationType.CREATE,
      this.entityClass.name,
      this.queryContext,
    )(this.createInTransactionAsync());
  }

  private async createInTransactionAsync(): Promise<Result<TEntity>> {
    return await this.queryContext.runInTransactionIfNotInTransactionAsync((innerQueryContext) =>
      this.createInternalAsync(innerQueryContext),
    );
  }

  private async createInternalAsync(
    queryContext: EntityTransactionalQueryContext,
  ): Promise<Result<TEntity>> {
    this.validateFields(this.fieldsForEntity);

    const entityLoader = this.entityLoaderFactory.forLoad(this.viewerContext, queryContext, {
      previousValue: null,
      cascadingDeleteCause: null,
    });
    const constructionUtils = this.entityLoaderFactory.constructionUtils(
      this.viewerContext,
      queryContext,
      {
        previousValue: null,
        cascadingDeleteCause: null,
      },
    );

    const temporaryEntityForPrivacyCheck = constructionUtils.constructEntity({
      [this.entityConfiguration.idField]: '00000000-0000-0000-0000-000000000000', // zero UUID
      ...this.fieldsForEntity,
    } as unknown as TFields);

    const authorizeCreateResult = await asyncResult(
      this.privacyPolicy.authorizeCreateAsync(
        this.viewerContext,
        queryContext,
        { previousValue: null, cascadingDeleteCause: null },
        temporaryEntityForPrivacyCheck,
        this.metricsAdapter,
      ),
    );
    if (!authorizeCreateResult.ok) {
      return authorizeCreateResult;
    }

    await this.executeMutationValidatorsAsync(
      this.mutationValidators.beforeCreateAndUpdate,
      queryContext,
      temporaryEntityForPrivacyCheck,
      { type: EntityMutationType.CREATE },
    );
    await this.executeMutationTriggersAsync(
      this.mutationTriggers.beforeAll,
      queryContext,
      temporaryEntityForPrivacyCheck,
      { type: EntityMutationType.CREATE },
    );
    await this.executeMutationTriggersAsync(
      this.mutationTriggers.beforeCreate,
      queryContext,
      temporaryEntityForPrivacyCheck,
      { type: EntityMutationType.CREATE },
    );

    const insertResult = await this.databaseAdapter.insertAsync(queryContext, this.fieldsForEntity);

    // Invalidate all caches for the new entity so that any previously-negatively-cached loads
    // are removed from the caches.
    this.invalidateOnCommit(queryContext, insertResult);

    const unauthorizedEntityAfterInsert = constructionUtils.constructEntity(insertResult);
    const newEntity = await enforceAsyncResult(
      entityLoader.loadByIDAsync(unauthorizedEntityAfterInsert.getID()),
    );

    await this.executeMutationTriggersAsync(
      this.mutationTriggers.afterCreate,
      queryContext,
      newEntity,
      { type: EntityMutationType.CREATE },
    );
    await this.executeMutationTriggersAsync(
      this.mutationTriggers.afterAll,
      queryContext,
      newEntity,
      { type: EntityMutationType.CREATE },
    );

    queryContext.appendPostCommitCallback(
      this.executeNonTransactionalMutationTriggersAsync.bind(
        this,
        this.mutationTriggers.afterCommit,
        newEntity,
        { type: EntityMutationType.CREATE },
      ),
    );

    return result(newEntity);
  }
}

/**
 * Mutator for updating an existing entity.
 */
export class AuthorizationResultBasedUpdateMutator<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields,
> extends AuthorizationResultBasedBaseMutator<
  TFields,
  TIDField,
  TViewerContext,
  TEntity,
  TPrivacyPolicy,
  TSelectedFields
> {
  private readonly originalEntity: TEntity;
  private readonly fieldsForEntity: TFields;
  private readonly updatedFields: Partial<TFields> = {};

  constructor(
    companionProvider: EntityCompanionProvider,
    viewerContext: TViewerContext,
    queryContext: EntityQueryContext,
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    entityClass: IEntityClass<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
    privacyPolicy: TPrivacyPolicy,
    mutationValidators: EntityMutationValidatorConfiguration<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
    mutationTriggers: EntityMutationTriggerConfiguration<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
    entityLoaderFactory: EntityLoaderFactory<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
    databaseAdapter: EntityDatabaseAdapter<TFields, TIDField>,
    metricsAdapter: IEntityMetricsAdapter,
    originalEntity: TEntity,
    private readonly cascadingDeleteCause: EntityCascadingDeletionInfo | null,
  ) {
    super(
      companionProvider,
      viewerContext,
      queryContext,
      entityConfiguration,
      entityClass,
      privacyPolicy,
      mutationValidators,
      mutationTriggers,
      entityLoaderFactory,
      databaseAdapter,
      metricsAdapter,
    );
    this.originalEntity = originalEntity;
    this.fieldsForEntity = { ...originalEntity.getAllDatabaseFields() };
  }

  /**
   * Set the value for entity field.
   * @param fieldName - entity field being updated
   * @param value - value for entity field
   */
  setField<K extends keyof Pick<TFields, TSelectedFields>>(fieldName: K, value: TFields[K]): this {
    this.fieldsForEntity[fieldName] = value;
    this.updatedFields[fieldName] = value;
    return this;
  }

  /**
   * Commit the changes to the entity after authorizing against update privacy rules.
   * Invalidates all caches for pre-update entity.
   * @returns authorized updated entity result, where result error can be UnauthorizedError
   */
  async updateAsync(): Promise<Result<TEntity>> {
    return await timeAndLogMutationEventAsync(
      this.metricsAdapter,
      EntityMetricsMutationType.UPDATE,
      this.entityClass.name,
      this.queryContext,
    )(this.updateInTransactionAsync());
  }

  private async updateInTransactionAsync(): Promise<Result<TEntity>> {
    return await this.queryContext.runInTransactionIfNotInTransactionAsync((innerQueryContext) =>
      this.updateInternalAsync(innerQueryContext),
    );
  }

  private async updateInternalAsync(
    queryContext: EntityTransactionalQueryContext,
  ): Promise<Result<TEntity>> {
    const authorizeUpdateResult = await this.authorizeUpdateAsync(queryContext);
    if (!authorizeUpdateResult.ok) {
      return authorizeUpdateResult;
    }

    return await this.executeAuthorizedUpdateAsync(
      queryContext,
      authorizeUpdateResult.value,
      false,
    );
  }

  private async authorizeUpdateAsync(
    queryContext: EntityTransactionalQueryContext,
  ): Promise<Result<TEntity>> {
    this.validateFields(this.updatedFields);
    this.ensureStableIDField(this.updatedFields);

    const constructionUtils = this.entityLoaderFactory.constructionUtils(
      this.viewerContext,
      queryContext,
      {
        previousValue: this.originalEntity,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );

    const entityAboutToBeUpdated = constructionUtils.constructEntity(this.fieldsForEntity);
    const authorizeUpdateResult = await asyncResult(
      this.privacyPolicy.authorizeUpdateAsync(
        this.viewerContext,
        queryContext,
        { previousValue: this.originalEntity, cascadingDeleteCause: this.cascadingDeleteCause },
        entityAboutToBeUpdated,
        this.metricsAdapter,
      ),
    );
    if (!authorizeUpdateResult.ok) {
      return authorizeUpdateResult;
    }

    return result(entityAboutToBeUpdated);
  }

  private async executeAuthorizedUpdateAsync(
    queryContext: EntityTransactionalQueryContext,
    entityAboutToBeUpdated: TEntity,
    skipDatabaseUpdate: boolean,
  ): Promise<Result<TEntity>> {
    const entityLoader = this.entityLoaderFactory.forLoad(this.viewerContext, queryContext, {
      previousValue: this.originalEntity,
      cascadingDeleteCause: this.cascadingDeleteCause,
    });

    await this.executeMutationValidatorsAsync(
      this.mutationValidators.beforeCreateAndUpdate,
      queryContext,
      entityAboutToBeUpdated,
      {
        type: EntityMutationType.UPDATE,
        previousValue: this.originalEntity,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );
    await this.executeMutationTriggersAsync(
      this.mutationTriggers.beforeAll,
      queryContext,
      entityAboutToBeUpdated,
      {
        type: EntityMutationType.UPDATE,
        previousValue: this.originalEntity,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );
    await this.executeMutationTriggersAsync(
      this.mutationTriggers.beforeUpdate,
      queryContext,
      entityAboutToBeUpdated,
      {
        type: EntityMutationType.UPDATE,
        previousValue: this.originalEntity,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );

    // skip the database update when specified
    if (!skipDatabaseUpdate) {
      await this.databaseAdapter.updateAsync(
        queryContext,
        this.entityConfiguration.idField,
        entityAboutToBeUpdated.getID(),
        this.updatedFields,
      );
    }

    // Invalidate all caches for the entity being updated so that any previously-cached loads
    // are consistent. This means:
    // - any query that returned this entity (pre-update) in the past should no longer have that entity in cache for that query.
    // - any query that will return this entity (post-update) that would not have returned the entity in the past should not
    //   be negatively cached for the entity.
    // To do this we simply invalidate all of the entity's caches for both the previous version of the entity and the upcoming
    // version of the entity.

    this.invalidateOnCommit(
      queryContext,
      this.originalEntity.getAllDatabaseFields(),
      this.fieldsForEntity,
    );

    const updatedEntity = await enforceAsyncResult(
      entityLoader.loadByIDAsync(entityAboutToBeUpdated.getID()),
    ); // ID is guaranteed to be stable by ensureStableIDField

    await this.executeMutationTriggersAsync(
      this.mutationTriggers.afterUpdate,
      queryContext,
      updatedEntity,
      {
        type: EntityMutationType.UPDATE,
        previousValue: this.originalEntity,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );
    await this.executeMutationTriggersAsync(
      this.mutationTriggers.afterAll,
      queryContext,
      updatedEntity,
      {
        type: EntityMutationType.UPDATE,
        previousValue: this.originalEntity,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );

    queryContext.appendPostCommitCallback(
      this.executeNonTransactionalMutationTriggersAsync.bind(
        this,
        this.mutationTriggers.afterCommit,
        updatedEntity,
        {
          type: EntityMutationType.UPDATE,
          previousValue: this.originalEntity,
          cascadingDeleteCause: this.cascadingDeleteCause,
        },
      ),
    );

    return result(updatedEntity);
  }

  private ensureStableIDField(updatedFields: Partial<TFields>): void {
    const originalId = this.originalEntity.getID();
    const idField = this.entityConfiguration.idField;
    if (updatedFields.hasOwnProperty(idField) && originalId !== updatedFields[idField]) {
      throw new Error(`id field updates not supported: (entityClass = ${this.entityClass.name})`);
    }
  }
}

/**
 * Planned deletion of one entity in a cascade.
 */
interface CascadeDeletion {
  readonly mutator: AuthorizationResultBasedDeleteMutator<any, any, any, any, any, any>;

  readonly inboundReferences: InboundReference[];

  /**
   * Additional copies of the row loaded while planning inbound references, invalidated alongside
   * the mutator's own copy so deleting a stale entity still evicts current SET_NULL values.
   */
  readonly additionalFieldsToInvalidate: Readonly<Record<string, any>>[];

  /**
   * False when only CASCADE_DELETE_INVALIDATE_CACHE_ONLY edges lead to the entity, in which case the
   * database deletes the row.
   */
  deletesDatabaseRow: boolean;
}

interface InboundReference {
  readonly edge: InboundEdge;
  readonly referencingEntity: Entity<any, any, any, any>;
  readonly referencingEntityIdentifier: string;
}

/**
 * Move deletions of entities ahead of the deletions of the entities that they reference through edges
 * with the specified behaviors. In a cycle, one entity stays behind an entity that it references.
 */
function orderReferencingEntitiesFirst(
  deletions: ReadonlyMap<string, CascadeDeletion>,
  edgeDeletionBehaviors: readonly EntityEdgeDeletionBehavior[],
): ReadonlyMap<string, CascadeDeletion> {
  const orderedDeletions = new Map<string, CascadeDeletion>();
  const visitedIdentifiers = new Set<string>();
  // Traverse with an explicit stack so that a long chain of references can't overflow the call stack
  const stack: {
    identifier: string;
    deletion: CascadeDeletion;
    remainingReferences: Iterator<InboundReference>;
  }[] = [];
  const visit = (identifier: string): void => {
    const deletion = deletions.get(identifier);
    if (deletion && !visitedIdentifiers.has(identifier)) {
      visitedIdentifiers.add(identifier);
      const remainingReferences = deletion.inboundReferences.values();
      stack.push({ identifier, deletion, remainingReferences });
    }
  };

  for (const firstIdentifier of deletions.keys()) {
    visit(firstIdentifier);
    while (stack.length > 0) {
      const { identifier, deletion, remainingReferences } = stack[stack.length - 1]!;
      const next = remainingReferences.next();
      if (next.done) {
        orderedDeletions.set(identifier, deletion);
        stack.pop();
      } else if (edgeDeletionBehaviors.includes(next.value.edge.association.edgeDeletionBehavior)) {
        visit(next.value.referencingEntityIdentifier);
      }
    }
  }
  return orderedDeletions;
}

/**
 * Mutator for deleting an existing entity.
 */
export class AuthorizationResultBasedDeleteMutator<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields,
> extends AuthorizationResultBasedBaseMutator<
  TFields,
  TIDField,
  TViewerContext,
  TEntity,
  TPrivacyPolicy,
  TSelectedFields
> {
  constructor(
    companionProvider: EntityCompanionProvider,
    viewerContext: TViewerContext,
    queryContext: EntityQueryContext,
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    entityClass: IEntityClass<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
    privacyPolicy: TPrivacyPolicy,
    mutationValidators: EntityMutationValidatorConfiguration<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
    mutationTriggers: EntityMutationTriggerConfiguration<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
    entityLoaderFactory: EntityLoaderFactory<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
    databaseAdapter: EntityDatabaseAdapter<TFields, TIDField>,
    metricsAdapter: IEntityMetricsAdapter,
    private readonly entity: TEntity,
    private readonly cascadingDeleteCause: EntityCascadingDeletionInfo | null,
  ) {
    super(
      companionProvider,
      viewerContext,
      queryContext,
      entityConfiguration,
      entityClass,
      privacyPolicy,
      mutationValidators,
      mutationTriggers,
      entityLoaderFactory,
      databaseAdapter,
      metricsAdapter,
    );
  }

  /**
   * Delete the entity after authorizing against delete privacy rules. The entity is invalidated in all caches.
   * @returns void result, where result error can be UnauthorizedError
   */
  async deleteAsync(): Promise<Result<void>> {
    return await timeAndLogMutationEventAsync(
      this.metricsAdapter,
      EntityMetricsMutationType.DELETE,
      this.entityClass.name,
      this.queryContext,
    )(
      this.queryContext.runInTransactionIfNotInTransactionAsync((innerQueryContext) =>
        this.deleteInternalAsync(innerQueryContext),
      ),
    );
  }

  /**
   * Delete the entity and process the edges that reference it, recursively, according to their
   * EntityEdgeDeletionBehavior.
   *
   * @remarks
   * The cascade is planned before it writes anything, so which entities it deletes doesn't depend
   * on which of its branches runs first:
   * 1. Authorize every deletion in the cascade and load the entities that reference each entity.
   * 2. Authorize every SET_NULL update for entities that the cascade doesn't delete, then nullify
   *    SET_NULL references.
   * 3. Delete each entity after the entities that reference it. If cascading edges form a cycle,
   *    an entity in the cycle can be deleted while another still references it.
   *
   * An entity that several edges reach is authorized once, with the `cascadingDeleteCause` of the
   * edge that reaches it first, so a rule that reads the cause can depend on the order.
   */
  private async deleteInternalAsync(
    queryContext: EntityTransactionalQueryContext,
  ): Promise<Result<void>> {
    const plannedDeletions = new Map<string, CascadeDeletion>();
    const planResult = await this.planDeletionAsync(queryContext, plannedDeletions, true);
    if (!planResult.ok) {
      return planResult;
    }

    // Order by SET_NULL and cascading edges so that few references need to be nullified, then by
    // cascading edges so that triggers run for referencing entities first, then by CASCADE_DELETE
    // edges because the database can reject deleting a row that they reference. Each pass takes
    // precedence over the ones before it.
    let deletions: ReadonlyMap<string, CascadeDeletion> = plannedDeletions;
    for (const edgeDeletionBehaviors of [
      [
        EntityEdgeDeletionBehavior.SET_NULL,
        EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
        EntityEdgeDeletionBehavior.CASCADE_DELETE,
      ],
      [
        EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
        EntityEdgeDeletionBehavior.CASCADE_DELETE,
      ],
      [EntityEdgeDeletionBehavior.CASCADE_DELETE],
    ]) {
      deletions = orderReferencingEntitiesFirst(deletions, edgeDeletionBehaviors);
    }

    await this.nullifyReferencesAsync(queryContext, deletions);

    const startedDeletions = new Map<string, Promise<void>>();
    for (const [identifier, deletion] of deletions) {
      // Wait only for deletions earlier in the order so that waits can't form a cycle
      const earlierReferencingDeletions = deletion.inboundReferences.flatMap(
        (reference) => startedDeletions.get(reference.referencingEntityIdentifier) ?? [],
      );
      startedDeletions.set(
        identifier,
        Promise.all(earlierReferencingDeletions).then(() =>
          deletion.mutator.executeDeletionAsync(
            queryContext,
            deletion.deletesDatabaseRow,
            deletion.additionalFieldsToInvalidate,
          ),
        ),
      );
    }
    await Promise.all(startedDeletions.values());

    return result();
  }

  /**
   * Authorize the deletion of this mutator's entity, load the references to the entity, and
   * recursively plan the deletions that it cascades to.
   */
  private async planDeletionAsync(
    queryContext: EntityTransactionalQueryContext,
    plannedDeletions: Map<string, CascadeDeletion>,
    deletesDatabaseRow: boolean,
  ): Promise<Result<void>> {
    const entityIdentifier = this.entity.getUniqueIdentifier();
    const existingDeletion = plannedDeletions.get(entityIdentifier);
    if (existingDeletion) {
      existingDeletion.deletesDatabaseRow ||= deletesDatabaseRow;
      return result();
    }
    const deletion: CascadeDeletion = {
      mutator: this,
      inboundReferences: [],
      additionalFieldsToInvalidate: [],
      deletesDatabaseRow,
    };
    plannedDeletions.set(entityIdentifier, deletion);

    const authorizeDeleteResult = await asyncResult(
      this.privacyPolicy.authorizeDeleteAsync(
        this.viewerContext,
        queryContext,
        { previousValue: null, cascadingDeleteCause: this.cascadingDeleteCause },
        this.entity,
        this.metricsAdapter,
      ),
    );
    if (!authorizeDeleteResult.ok) {
      return authorizeDeleteResult;
    }

    const newCascadingDeleteCause = {
      entity: this.entity,
      cascadingDeleteCause: this.cascadingDeleteCause,
    };

    await Promise.all(
      getInboundEdges(this.companionProvider, this.entityClass, this.entity).map(async (edge) => {
        const companion = this.viewerContext.getViewerScopedEntityCompanionForClass(
          edge.entityClass,
        );
        const mutatorFactory = companion.getMutatorFactory();
        const referencingEntities = await enforceResultsAsync(
          companion
            .getLoaderFactory()
            .forLoad(queryContext, {
              previousValue: null,
              cascadingDeleteCause: newCascadingDeleteCause,
            })
            .loadManyByFieldEqualingAsync(edge.fieldName, edge.fieldValue),
        );

        for (const referencingEntity of referencingEntities) {
          deletion.inboundReferences.push({
            edge,
            referencingEntity,
            referencingEntityIdentifier: referencingEntity.getUniqueIdentifier(),
          });
        }

        const { edgeDeletionBehavior } = edge.association;
        if (
          edgeDeletionBehavior === EntityEdgeDeletionBehavior.CASCADE_DELETE ||
          edgeDeletionBehavior === EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY
        ) {
          await Promise.all(
            referencingEntities.map((referencingEntity) =>
              enforceAsyncResult(
                mutatorFactory
                  .forDelete(referencingEntity, queryContext, newCascadingDeleteCause)
                  .planDeletionAsync(
                    queryContext,
                    plannedDeletions,
                    edgeDeletionBehavior === EntityEdgeDeletionBehavior.CASCADE_DELETE,
                  ),
              ),
            ),
          );
        }
      }),
    );

    return result();
  }

  /**
   * Authorize and execute SET_NULL updates for entities that the cascade doesn't delete, and clear
   * SET_NULL columns on rows that it does delete, unless the row is known to be deleted no later
   * than the row it references.
   */
  private async nullifyReferencesAsync(
    queryContext: EntityTransactionalQueryContext,
    deletions: ReadonlyMap<string, CascadeDeletion>,
  ): Promise<void> {
    // Key deleted rows by the class definition's entity configuration and ID (matching
    // getInboundEdges and canViewerDeleteAsync) so classes sharing a configuration recognize each
    // other while classes with separate configurations on the same table stay separate
    const rowDeletions = new Map<
      EntityConfiguration<any, any>,
      Map<unknown, { readonly identifier: string; readonly deletion: CascadeDeletion }[]>
    >();
    for (const [identifier, deletion] of deletions) {
      const { entityConfiguration } = this.companionProvider.getCompanionForEntity(
        deletion.mutator.entityClass,
      ).entityCompanionDefinition;
      const serializedID = SingleFieldValueHolder.serializeValue(deletion.mutator.entity.getID());
      let deletionsByID = rowDeletions.get(entityConfiguration);
      if (!deletionsByID) {
        deletionsByID = new Map();
        rowDeletions.set(entityConfiguration, deletionsByID);
      }
      let entries = deletionsByID.get(serializedID);
      if (!entries) {
        entries = [];
        deletionsByID.set(serializedID, entries);
      }
      entries.push({ identifier, deletion });
    }

    const pendingUpdates: {
      readonly updater: AuthorizationResultBasedUpdateMutator<any, any, any, any, any, any>;
      readonly skipDatabaseUpdate: boolean;
    }[] = [];
    const pendingFieldClears: {
      readonly mutator: AuthorizationResultBasedDeleteMutator<any, any, any, any, any, any>;
      readonly fieldName: string;
      readonly referencingEntity: Entity<any, any, any, any>;
    }[] = [];
    const pendingTransactionInvalidations: {
      readonly mutator: AuthorizationResultBasedDeleteMutator<any, any, any, any, any, any>;
      readonly referencingEntity: Entity<any, any, any, any>;
    }[] = [];
    const precedingIdentifiers = new Set<string>();
    for (const [identifier, deletion] of deletions) {
      precedingIdentifiers.add(identifier);
      for (const reference of deletion.inboundReferences) {
        const { edgeDeletionBehavior } = reference.edge.association;
        if (
          edgeDeletionBehavior !== EntityEdgeDeletionBehavior.SET_NULL &&
          edgeDeletionBehavior !== EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY
        ) {
          continue;
        }
        const referencingRowDeletions = rowDeletions
          .get(reference.edge.entityConfiguration)
          ?.get(SingleFieldValueHolder.serializeValue(reference.referencingEntity.getID()));
        if (!referencingRowDeletions) {
          pendingUpdates.push({
            updater: deletion.mutator.createNullificationUpdater(queryContext, reference),
            skipDatabaseUpdate:
              edgeDeletionBehavior === EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY,
          });
        } else {
          // Record the fresh copy loaded during planning so deleting a stale entity still
          // invalidates the current SET_NULL field value when the deletion executes, and clear
          // transactional DataLoaders once authorization succeeds (including for
          // SET_NULL_INVALIDATE_CACHE_ONLY where no column clear runs)
          referencingRowDeletions[0]!.deletion.additionalFieldsToInvalidate.push(
            reference.referencingEntity.getAllDatabaseFields(),
          );
          pendingTransactionInvalidations.push({
            mutator: referencingRowDeletions[0]!.deletion.mutator,
            referencingEntity: reference.referencingEntity,
          });
          // Skip clearing the column only if this row is the referenced entity itself, or if the
          // exact deletion that `deletion` waits on already deletes the row earlier in the order
          if (
            edgeDeletionBehavior === EntityEdgeDeletionBehavior.SET_NULL &&
            !referencingRowDeletions.some(
              ({ identifier: rowIdentifier, deletion: rowDeletion }) =>
                rowDeletion.deletesDatabaseRow &&
                (rowDeletion === deletion ||
                  (rowIdentifier === reference.referencingEntityIdentifier &&
                    precedingIdentifiers.has(rowIdentifier))),
            )
          ) {
            pendingFieldClears.push({
              mutator: referencingRowDeletions[0]!.deletion.mutator,
              fieldName: reference.edge.fieldName,
              referencingEntity: reference.referencingEntity,
            });
          }
        }
      }
    }

    // Authorize every surviving SET_NULL update before running any triggers or writes
    const authorizedUpdates = await Promise.all(
      pendingUpdates.map(async ({ updater, skipDatabaseUpdate }) => ({
        updater,
        skipDatabaseUpdate,
        entityAboutToBeUpdated: await enforceAsyncResult(
          updater['authorizeUpdateAsync'](queryContext),
        ),
      })),
    );

    for (const { mutator, referencingEntity } of pendingTransactionInvalidations) {
      mutator.entityLoaderFactory
        .invalidationUtils()
        .invalidateFieldsForTransaction(queryContext, referencingEntity.getAllDatabaseFields());
    }

    await Promise.all([
      ...authorizedUpdates.map(({ updater, entityAboutToBeUpdated, skipDatabaseUpdate }) =>
        enforceAsyncResult(
          updater['executeAuthorizedUpdateAsync'](
            queryContext,
            entityAboutToBeUpdated,
            skipDatabaseUpdate,
          ),
        ),
      ),
      ...pendingFieldClears.map(({ mutator, fieldName, referencingEntity }) =>
        mutator.clearFieldBeforeDeletionAsync(queryContext, fieldName, referencingEntity),
      ),
    ]);
  }

  /**
   * Build the update mutator that nullifies a surviving entity's reference to this mutator's
   * entity.
   */
  private createNullificationUpdater(
    queryContext: EntityTransactionalQueryContext,
    { edge, referencingEntity }: InboundReference,
  ): AuthorizationResultBasedUpdateMutator<any, any, any, any, any, any> {
    return this.viewerContext
      .getViewerScopedEntityCompanionForClass(edge.entityClass)
      .getMutatorFactory()
      .forUpdate(referencingEntity, queryContext, {
        entity: this.entity,
        cascadingDeleteCause: this.cascadingDeleteCause,
      })
      .setField(edge.fieldName, null);
  }

  /**
   * Set a field of this mutator's entity to null in the database. The entity's deletion is already
   * authorized and covers this write, so update privacy rules, validators, and triggers don't run.
   */
  private async clearFieldBeforeDeletionAsync(
    queryContext: EntityTransactionalQueryContext,
    fieldName: keyof TFields,
    referencingEntity: Entity<any, any, any, any>,
  ): Promise<void> {
    const updatedFields: Partial<TFields> = {};
    updatedFields[fieldName] = null as TFields[keyof TFields];
    await this.databaseAdapter.updateAsync(
      queryContext,
      this.entityConfiguration.idField,
      this.entity.getID(),
      updatedFields,
    );
    this.entityLoaderFactory
      .invalidationUtils()
      .invalidateFieldsForTransaction(
        queryContext,
        this.entity.getAllDatabaseFields(),
        referencingEntity.getAllDatabaseFields() as Readonly<TFields>,
      );
  }

  private async executeDeletionAsync(
    queryContext: EntityTransactionalQueryContext,
    deletesDatabaseRow: boolean,
    additionalFieldsToInvalidate: readonly Readonly<TFields>[],
  ): Promise<void> {
    await this.executeMutationValidatorsAsync(
      this.mutationValidators.beforeDelete,
      queryContext,
      this.entity,
      {
        type: EntityMutationType.DELETE,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );
    await this.executeMutationTriggersAsync(
      this.mutationTriggers.beforeAll,
      queryContext,
      this.entity,
      {
        type: EntityMutationType.DELETE,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );
    await this.executeMutationTriggersAsync(
      this.mutationTriggers.beforeDelete,
      queryContext,
      this.entity,
      {
        type: EntityMutationType.DELETE,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );

    if (deletesDatabaseRow) {
      await this.databaseAdapter.deleteAsync(
        queryContext,
        this.entityConfiguration.idField,
        this.entity.getID(),
      );
    }

    // Invalidate all caches for the entity (plus any fresher copies loaded during planning) so
    // previously-cached loads are removed from the caches
    this.invalidateOnCommit(
      queryContext,
      this.entity.getAllDatabaseFields(),
      ...additionalFieldsToInvalidate,
    );

    await this.executeMutationTriggersAsync(
      this.mutationTriggers.afterDelete,
      queryContext,
      this.entity,
      {
        type: EntityMutationType.DELETE,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );
    await this.executeMutationTriggersAsync(
      this.mutationTriggers.afterAll,
      queryContext,
      this.entity,
      {
        type: EntityMutationType.DELETE,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );

    queryContext.appendPostCommitCallback(
      this.executeNonTransactionalMutationTriggersAsync.bind(
        this,
        this.mutationTriggers.afterCommit,
        this.entity,
        {
          type: EntityMutationType.DELETE,
          cascadingDeleteCause: this.cascadingDeleteCause,
        },
      ),
    );
  }
}
