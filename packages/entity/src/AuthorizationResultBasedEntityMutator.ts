import type { Result } from '@expo/results';
import { asyncResult, enforceAsyncResult, result } from '@expo/results';
import invariant from 'invariant';
import { types } from 'node:util';

import type { Entity, IEntityClass } from './Entity.ts';
import type { EntityCompanionProvider } from './EntityCompanionProvider.ts';
import type { EntityConfiguration } from './EntityConfiguration.ts';
import type { EntityDatabaseAdapter } from './EntityDatabaseAdapter.ts';
import { EntityEdgeDeletionBehavior } from './EntityFieldDefinition.ts';
import { BufferField, DateField } from './EntityFields.ts';
import { EntityInvalidationUtils } from './EntityInvalidationUtils.ts';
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
import { enforceResultsAsync, pick } from './entityUtils.ts';
import { EntityInvalidFieldValueError } from './errors/EntityInvalidFieldValueError.ts';
import type { InboundEdge } from './internal/EntityEdgeUtils.ts';
import { getInboundEdges } from './internal/EntityEdgeUtils.ts';
import { SingleFieldValueHolder } from './internal/SingleFieldHolder.ts';
import { settleAllThenRethrowFirstAsync } from './internal/promiseUtils.ts';
import { timeAndLogMutationEventAsync } from './metrics/EntityMetricsUtils.ts';
import type { IEntityMetricsAdapter } from './metrics/IEntityMetricsAdapter.ts';
import { EntityMetricsMutationType } from './metrics/IEntityMetricsAdapter.ts';
import { computeIfAbsent } from './utils/collections/maps.ts';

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
 * A reader can still fetch a row before the transaction commits and write it to the cache after post-commit
 * invalidation runs, so dirty cache writes remain possible when an object is read and written concurrently.
 *
 * Invalidation also covers only the field values that the mutator knows. An entity can be stale, lacking values that
 * another writer set after the entity was loaded. The mutators therefore ask the database adapter for the values of
 * cacheable columns that each update overwrites and each delete removes, which the Knex adapter returns and other
 * adapters may omit. Some loads can still stay cached:
 * - Loads by uncached fields in transactional or nontransactional DataLoaders.
 * - Loads by values that database triggers or stored generated columns write, when an update's
 *   reload fails and the transaction still commits.
 * - Loads by values that another writer set, when reading the values that an update or delete returns throws and the
 *   transaction still commits.
 * - Loads of rows that only the database changes or deletes, under `SET_NULL_INVALIDATE_CACHE_ONLY` or
 *   `CASCADE_DELETE_INVALIDATE_CACHE_ONLY`.
 * - Loads by structured or custom mutable values (`JSONObjectField`, `StringArrayField`,
 *   `JSONArrayField`, custom field definitions, subclasses, or decorated `Date` instances) that
 *   callers mutate in place; plain `DateField` and `BufferField` values are detached at call entry
 *   and `Date` and `Buffer` invalidation keys are detached before commit, while callers must treat
 *   other mutable inputs as immutable until the mutation commits.
 *
 * For now, the entity framework does not attempt to provide a further solution to these problems since it is likely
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
    await this.executeMutationValidatorsWithViewsAsync(
      validators,
      queryContext,
      () => entity,
      () => mutationInfo,
    );
  }

  protected async executeMutationValidatorsWithViewsAsync(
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
    createEntity: () => TEntity,
    createMutationInfo: () => EntityValidatorMutationInfo<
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
        validator.executeAsync(
          this.viewerContext,
          queryContext,
          createEntity(),
          createMutationInfo(),
        ),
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
    await this.executeMutationTriggersWithViewsAsync(
      triggers,
      queryContext,
      () => entity,
      () => mutationInfo,
    );
  }

  protected async executeMutationTriggersWithViewsAsync(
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
    createEntity: () => TEntity,
    createMutationInfo: () => EntityTriggerMutationInfo<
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
        started.push(
          trigger.executeAsync(
            this.viewerContext,
            queryContext,
            createEntity(),
            createMutationInfo(),
          ),
        );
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
    await this.executeNonTransactionalMutationTriggersWithViewsAsync(
      triggers,
      () => entity,
      () => mutationInfo,
    );
  }

  protected async executeNonTransactionalMutationTriggersWithViewsAsync(
    triggers:
      | readonly EntityNonTransactionalMutationTrigger<
          TFields,
          TIDField,
          TViewerContext,
          TEntity,
          TSelectedFields
        >[]
      | undefined,
    createEntity: () => TEntity,
    createMutationInfo: () => EntityTriggerMutationInfo<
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
        (trigger) => () =>
          trigger.executeAsync(this.viewerContext, createEntity(), createMutationInfo()),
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
    const invalidationUtils = this.invalidateFieldsListOnCommit(queryContext, objectFieldsVersions);
    invalidationUtils.invalidateFieldsForTransaction(queryContext, ...objectFieldsVersions);
  }

  /**
   * Schedule post-commit cache and DataLoader invalidation of `objectFieldsVersions`, and return the
   * invalidation utilities for immediate cleanup. The callback reads the list when the transaction
   * commits, so it also invalidates versions appended later.
   */
  protected invalidateFieldsListOnCommit(
    queryContext: EntityTransactionalQueryContext,
    objectFieldsVersions: readonly Readonly<TFields>[],
  ): EntityInvalidationUtils<TFields, TIDField, TViewerContext, TEntity, TSelectedFields> {
    const invalidationUtils = this.entityLoaderFactory.invalidationUtils();
    queryContext.appendPostCommitInvalidationCallback(async () => {
      await invalidationUtils.invalidateFieldsPostCommitAsync(
        queryContext,
        ...objectFieldsVersions,
      );
    });
    return invalidationUtils;
  }

  /**
   * Run a database write after post-commit invalidation is scheduled. On failure, clear known
   * versions from the transaction's DataLoaders without masking the write error.
   */
  protected async runWriteWithTransactionalCleanupAsync<TResult>(
    queryContext: EntityTransactionalQueryContext,
    invalidationUtils: EntityInvalidationUtils<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
    objectFieldsVersions: readonly Readonly<TFields>[],
    writeAsync: () => Promise<TResult>,
  ): Promise<TResult> {
    try {
      return await writeAsync();
    } catch (e) {
      try {
        invalidationUtils.invalidateFieldsListForTransaction(queryContext, objectFieldsVersions);
      } catch {
        // Keep the adapter error that triggered cleanup observable
      }
      throw e;
    }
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
  }

  /**
   * Set the value for entity field.
   * @param fieldName - entity field being updated
   * @param value - value for entity field
   */
  setField<K extends keyof Pick<TFields, TSelectedFields>>(fieldName: K, value: TFields[K]): this {
    this.updatedFields[fieldName] = value;
    return this;
  }

  /**
   * Commit the changes to the entity after authorizing against update privacy rules.
   * Invalidates all caches for pre-update entity.
   * @returns authorized updated entity result, where result error can be UnauthorizedError
   */
  async updateAsync(): Promise<Result<TEntity>> {
    const preparedUpdate = this.prepareUpdatedFields();
    return await timeAndLogMutationEventAsync(
      this.metricsAdapter,
      EntityMetricsMutationType.UPDATE,
      this.entityClass.name,
      this.queryContext,
    )(this.updateInTransactionAsync(preparedUpdate));
  }

  /**
   * Validate raw field assignments and ID stability synchronously at call entry, then detach
   * plain `DateField` and `BufferField` values into private prepared fields and independent
   * per-callback view builders so neither caller mutations nor rule/trigger mutations can alter
   * what this call writes, reports to other hooks, or invalidates while custom field definitions,
   * subclasses, decorated `Date` instances, and explicit `undefined` entries stay intact.
   */
  private prepareUpdatedFields(): PreparedUpdate<TFields, TIDField, TEntity> {
    const rawUpdatedFields: Readonly<Partial<TFields>> = {
      ...this.updatedFields,
    };
    this.validateFields(rawUpdatedFields);
    this.ensureStableIDField(rawUpdatedFields);
    const previousSnapshot = detachEntityFields(
      this.originalEntity,
      this.entityConfiguration,
      (queryContext, fields) =>
        this.entityLoaderFactory
          .constructionUtils(this.viewerContext, queryContext, {
            previousValue: null,
            cascadingDeleteCause: null,
          })
          .constructEntity(fields),
    );
    const originalFields = previousSnapshot.fields;
    const updatedFields = cloneMutableFieldsForWrite(rawUpdatedFields, this.entityConfiguration);
    const candidateFieldsBase: Readonly<TFields> = {
      ...originalFields,
      ...updatedFields,
    };
    const detachedCandidateFields = collectPlainMutableFieldsInObject(
      candidateFieldsBase,
      this.entityConfiguration,
    );
    let memoizedCandidateEntity: TEntity | undefined;
    const createCandidateEntity = (queryContext: EntityQueryContext): TEntity => {
      if (detachedCandidateFields.length === 0) {
        memoizedCandidateEntity ??= this.entityLoaderFactory
          .constructionUtils(this.viewerContext, queryContext, {
            previousValue: previousSnapshot.createEntityView(queryContext),
            cascadingDeleteCause: this.cascadingDeleteCause,
          })
          .constructEntity(candidateFieldsBase);
        return memoizedCandidateEntity;
      }
      return this.entityLoaderFactory
        .constructionUtils(this.viewerContext, queryContext, {
          previousValue: null,
          cascadingDeleteCause: this.cascadingDeleteCause,
        })
        .constructEntity(cloneDetachedMutableFields(candidateFieldsBase, detachedCandidateFields));
    };
    return {
      targetID: originalFields[this.entityConfiguration.idField],
      originalFields,
      updatedFields,
      createPreviousEntity: previousSnapshot.createEntityView,
      createCandidateEntity,
    };
  }

  private async updateInTransactionAsync(
    preparedUpdate: PreparedUpdate<TFields, TIDField, TEntity>,
  ): Promise<Result<TEntity>> {
    return await this.queryContext.runInTransactionIfNotInTransactionAsync((innerQueryContext) =>
      this.updateInternalAsync(innerQueryContext, preparedUpdate),
    );
  }

  private async updateInternalAsync(
    queryContext: EntityTransactionalQueryContext,
    preparedUpdate: PreparedUpdate<TFields, TIDField, TEntity>,
  ): Promise<Result<TEntity>> {
    const authorizeUpdateResult = await this.authorizeUpdateAsync(queryContext, preparedUpdate);
    if (!authorizeUpdateResult.ok) {
      return result(authorizeUpdateResult.reason);
    }

    return await this.executeAuthorizedUpdateAsync(queryContext, preparedUpdate, false);
  }

  private async authorizeUpdateAsync(
    queryContext: EntityTransactionalQueryContext,
    { createPreviousEntity, createCandidateEntity }: PreparedUpdate<TFields, TIDField, TEntity>,
  ): Promise<Result<void>> {
    const entityAboutToBeUpdated = createCandidateEntity(queryContext);
    const authorizeUpdateResult = await asyncResult(
      this.privacyPolicy.authorizeUpdateAsync(
        this.viewerContext,
        queryContext,
        {
          previousValue: createPreviousEntity(queryContext),
          cascadingDeleteCause: this.cascadingDeleteCause,
        },
        entityAboutToBeUpdated,
        this.metricsAdapter,
      ),
    );
    if (!authorizeUpdateResult.ok) {
      return result(authorizeUpdateResult.reason);
    }

    return result();
  }

  private async executeAuthorizedUpdateAsync(
    queryContext: EntityTransactionalQueryContext,
    {
      targetID,
      originalFields: preparedOriginalFields,
      updatedFields,
      createPreviousEntity,
      createCandidateEntity,
    }: PreparedUpdate<TFields, TIDField, TEntity>,
    skipDatabaseUpdate: boolean,
  ): Promise<Result<TEntity>> {
    const createBeforeEntity = (): TEntity => createCandidateEntity(queryContext);
    const createUpdateMutationInfo = (): EntityTriggerMutationInfo<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    > => ({
      type: EntityMutationType.UPDATE,
      previousValue: createPreviousEntity(queryContext),
      cascadingDeleteCause: this.cascadingDeleteCause,
    });

    await this.executeMutationValidatorsWithViewsAsync(
      this.mutationValidators.beforeCreateAndUpdate,
      queryContext,
      createBeforeEntity,
      createUpdateMutationInfo,
    );
    await this.executeMutationTriggersWithViewsAsync(
      this.mutationTriggers.beforeAll,
      queryContext,
      createBeforeEntity,
      createUpdateMutationInfo,
    );
    await this.executeMutationTriggersWithViewsAsync(
      this.mutationTriggers.beforeUpdate,
      queryContext,
      createBeforeEntity,
      createUpdateMutationInfo,
    );

    // Schedule post-commit invalidation before the write so a committed write is still invalidated
    // if decoding returned columns or reloading the entity throws and the caller commits. For
    // invalidation, omit `undefined` assignments (which Knex leaves unchanged) and detach `Date`
    // and `Buffer` values so later mutations cannot alter scheduled keys.
    const originalFields = snapshotFieldsForInvalidation(preparedOriginalFields);
    const assignedFields = snapshotFieldsForInvalidation(updatedFields, true);
    let fieldsAfterUpdate: Readonly<TFields> = {
      ...originalFields,
      ...assignedFields,
    };
    const fieldsToInvalidate: Readonly<TFields>[] = [originalFields, fieldsAfterUpdate];
    const invalidationUtils = this.invalidateFieldsListOnCommit(queryContext, fieldsToInvalidate);

    let rowBeforeUpdate: Readonly<Partial<TFields>> | undefined;
    if (!skipDatabaseUpdate) {
      rowBeforeUpdate = await this.runWriteWithTransactionalCleanupAsync(
        queryContext,
        invalidationUtils,
        fieldsToInvalidate,
        () =>
          this.databaseAdapter.updateAsync(
            queryContext,
            this.entityConfiguration.idField,
            targetID,
            updatedFields,
            this.entityConfiguration.cacheableNonIDDatabaseColumns,
          ),
      );
    }

    // When another writer changed the row after originalEntity was loaded, also invalidate the row
    // as the update found it and the predicted row after it while keeping the initial prediction
    // (which still matches when PostgreSQL recomputes a stored generated column back to its
    // original value and reload fails).
    if (rowBeforeUpdate && hasDifferentNonNullField(originalFields, rowBeforeUpdate)) {
      const detachedRowBeforeUpdate = snapshotFieldsForInvalidation(rowBeforeUpdate);
      const fieldsBeforeUpdate: Readonly<TFields> = {
        ...originalFields,
        ...detachedRowBeforeUpdate,
      };
      fieldsAfterUpdate = { ...fieldsBeforeUpdate, ...assignedFields };
      fieldsToInvalidate.push(fieldsBeforeUpdate, fieldsAfterUpdate);
    }
    invalidationUtils.invalidateFieldsListForTransaction(queryContext, fieldsToInvalidate);

    const entityLoader = this.entityLoaderFactory.forLoad(this.viewerContext, queryContext, {
      previousValue: createPreviousEntity(queryContext),
      cascadingDeleteCause: this.cascadingDeleteCause,
    });
    const updatedEntity = await enforceAsyncResult(entityLoader.loadByIDAsync(targetID)); // ID is guaranteed to be stable by ensureStableIDField

    const additionalFieldsList = this.getAdditionalReloadedFieldsToInvalidate(
      originalFields,
      rowBeforeUpdate,
      assignedFields,
      fieldsAfterUpdate,
      updatedEntity.getAllDatabaseFields(),
    );
    if (additionalFieldsList.length > 0) {
      const detachedAdditionalFields = additionalFieldsList.map((fields) =>
        snapshotFieldsForInvalidation(fields),
      );
      const preReloadFieldsToInvalidate = [...fieldsToInvalidate];
      // Append before transactional cleanup so post-commit invalidation still covers the reloaded
      // versions if immediate transactional cleanup throws and the enclosing transaction catches it
      fieldsToInvalidate.push(...detachedAdditionalFields);
      invalidationUtils.invalidateFieldsListForTransaction(
        queryContext,
        detachedAdditionalFields,
        preReloadFieldsToInvalidate,
      );
    }

    const returnUpdatedEntity = (): TEntity => updatedEntity;
    await this.executeMutationTriggersWithViewsAsync(
      this.mutationTriggers.afterUpdate,
      queryContext,
      returnUpdatedEntity,
      createUpdateMutationInfo,
    );
    await this.executeMutationTriggersWithViewsAsync(
      this.mutationTriggers.afterAll,
      queryContext,
      returnUpdatedEntity,
      createUpdateMutationInfo,
    );

    if (this.mutationTriggers.afterCommit) {
      queryContext.appendPostCommitCallback(
        this.executeNonTransactionalMutationTriggersWithViewsAsync.bind(
          this,
          this.mutationTriggers.afterCommit,
          returnUpdatedEntity,
          createUpdateMutationInfo,
        ),
      );
    }

    return result(updatedEntity);
  }

  private getAdditionalReloadedFieldsToInvalidate(
    originalFields: Readonly<TFields>,
    rowBeforeUpdate: Readonly<Partial<TFields>> | undefined,
    updatedFields: Readonly<Partial<TFields>>,
    fieldsAfterUpdate: Readonly<TFields>,
    reloadedFields: Readonly<TFields>,
  ): readonly Readonly<TFields>[] {
    const compositeFieldHolders =
      this.entityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders();
    let hasNewReloadedField = false;
    let changedUnupdatedFields: Set<keyof TFields> | undefined;
    for (const fieldName in reloadedFields) {
      const value = reloadedFields[fieldName];
      if (
        value !== undefined &&
        value !== null &&
        !EntityInvalidationUtils.areFieldValuesEqual(fieldsAfterUpdate[fieldName], value)
      ) {
        hasNewReloadedField = true;
        if (compositeFieldHolders.length > 0 && !Object.hasOwn(updatedFields, fieldName)) {
          changedUnupdatedFields ??= new Set();
          changedUnupdatedFields.add(fieldName);
        }
      }
    }
    if (!hasNewReloadedField) {
      return [];
    }

    // fieldsBeforeUpdate can only add a key when a composite field mixes an updated field with a
    // concurrently changed unupdated field; every single-field value is already in pre-reload
    // versions or reloadedFields
    const needsFieldsBeforeUpdate =
      changedUnupdatedFields !== undefined &&
      compositeFieldHolders.some(
        ({ compositeField }) =>
          compositeField.some((fieldName) => Object.hasOwn(updatedFields, fieldName)) &&
          compositeField.some((fieldName) => changedUnupdatedFields.has(fieldName)),
      );
    if (!needsFieldsBeforeUpdate) {
      return [reloadedFields];
    }

    // Reconstruct the prior row from the values the adapter returned, falling back to original
    // values for updated fields that it did not return
    const fieldsBeforeUpdate = {
      ...reloadedFields,
      ...pick(originalFields, Object.keys(updatedFields)),
      ...rowBeforeUpdate,
    };
    return [fieldsBeforeUpdate, reloadedFields];
  }

  private ensureStableIDField(updatedFields: Partial<TFields>): void {
    const originalId = this.originalEntity.getID();
    const idField = this.entityConfiguration.idField;
    if (Object.hasOwn(updatedFields, idField) && originalId !== updatedFields[idField]) {
      throw new Error(`id field updates not supported: (entityClass = ${this.entityClass.name})`);
    }
  }
}

interface PreparedUpdate<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TEntity extends Entity<TFields, any, any, any>,
> {
  readonly targetID: TFields[TIDField];
  readonly originalFields: Readonly<TFields>;
  readonly updatedFields: Readonly<Partial<TFields>>;
  readonly createPreviousEntity: (queryContext: EntityQueryContext) => TEntity;
  readonly createCandidateEntity: (queryContext: EntityQueryContext) => TEntity;
}

/**
 * Planned deletion of one entity in a cascade.
 */
interface CascadeDeletion {
  readonly mutator: AuthorizationResultBasedDeleteMutator<any, any, any, any, any, any>;

  /**
   * Constructs an independent detached entity view for each callback consumer (rules, cascade
   * causes, validators, triggers) while reusing the original entity when no plain built-in mutable
   * fields were detached.
   */
  readonly createEntityView: (queryContext: EntityQueryContext) => Entity<any, any, any, any>;

  /**
   * Private detached row ID matching the captured fields.
   */
  readonly targetID: any;

  readonly inboundReferences: InboundReference[];

  /**
   * Versions of the row to invalidate: the mutator's copy, copies loaded while planning inbound
   * references, and the values that writes to the row return. Post-commit invalidation reads this
   * list when the transaction commits.
   */
  readonly fieldsToInvalidate: Readonly<Record<string, any>>[];

  /**
   * Invalidation utilities bound once when post-commit invalidation of `fieldsToInvalidate` is
   * scheduled before the first write to the row.
   */
  invalidationUtils?: EntityInvalidationUtils<any, any, any, any, any>;

  /**
   * False when only CASCADE_DELETE_INVALIDATE_CACHE_ONLY edges lead to the entity, in which case the
   * database deletes the row.
   */
  deletesDatabaseRow: boolean;
}

interface InboundReference {
  readonly edge: InboundEdge;
  readonly referencingSnapshot: DetachedEntitySnapshot<
    Record<string, any>,
    Entity<any, any, any, any>
  >;
  readonly referencingEntityIdentifier: string;
}

interface DeletionOrderingNode {
  readonly identifier: string;
  readonly deletion: CascadeDeletion;
  readonly index: number;
  lowLink: number;
  nextReferenceIndex: number;
  isOrdered: boolean;
}

/**
 * Sets of edges to order by, from the most edges to only those that the database can reject. Each
 * set applies only to entities that the edges of the set before it connect in a cycle.
 */
const ORDERING_EDGE_FILTERS: readonly ((
  behavior: EntityEdgeDeletionBehavior,
  referencedDeletion: CascadeDeletion,
) => boolean)[] = [
  (behavior) => behavior !== EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY,
  (behavior) =>
    behavior === EntityEdgeDeletionBehavior.CASCADE_DELETE ||
    behavior === EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY,
  (behavior, referencedDeletion) =>
    behavior === EntityEdgeDeletionBehavior.CASCADE_DELETE && referencedDeletion.deletesDatabaseRow,
];

/**
 * Order deletions of entities ahead of the deletions of the entities that they reference, using
 * Tarjan's strongly connected components algorithm. Plain topological sorting cannot order cycles,
 * and running multiple topological passes rotates cycles so that the root can be deleted first.
 * Tarjan's algorithm emits each component after the components that reference it in one pass, so
 * only entities in a cycle need another ordering by fewer edges. In a cycle of the last set of
 * edges, the entity that the cascade reaches first is deleted last.
 */
function orderReferencingEntitiesFirst(
  deletions: ReadonlyMap<string, CascadeDeletion>,
  filterIndex: number = 0,
): ReadonlyMap<string, CascadeDeletion> {
  const includesEdge = ORDERING_EDGE_FILTERS[filterIndex];
  if (!includesEdge) {
    return deletions;
  }
  const orderedDeletions = new Map<string, CascadeDeletion>();
  let positions: Map<string, number> | undefined;
  const nodes = new Map<string, DeletionOrderingNode>();
  const componentStack: DeletionOrderingNode[] = [];
  // Traverse with an explicit stack so that a long chain of references can't overflow the call stack
  const traversalStack: DeletionOrderingNode[] = [];
  const enter = (identifier: string, deletion: CascadeDeletion): void => {
    const index = nodes.size;
    const node: DeletionOrderingNode = {
      identifier,
      deletion,
      index,
      lowLink: index,
      nextReferenceIndex: 0,
      isOrdered: false,
    };
    nodes.set(identifier, node);
    componentStack.push(node);
    traversalStack.push(node);
  };

  for (const [firstIdentifier, firstDeletion] of deletions) {
    if (!nodes.has(firstIdentifier)) {
      enter(firstIdentifier, firstDeletion);
    }
    while (traversalStack.length > 0) {
      const node = traversalStack[traversalStack.length - 1]!;
      const reference = node.deletion.inboundReferences[node.nextReferenceIndex++];
      if (reference) {
        const identifier = reference.referencingEntityIdentifier;
        const deletion = deletions.get(identifier);
        if (
          deletion &&
          includesEdge(reference.edge.association.edgeDeletionBehavior, node.deletion)
        ) {
          const visitedNode = nodes.get(identifier);
          if (!visitedNode) {
            enter(identifier, deletion);
          } else if (!visitedNode.isOrdered) {
            node.lowLink = Math.min(node.lowLink, visitedNode.index);
          }
        }
        continue;
      }
      traversalStack.pop();
      const parent = traversalStack[traversalStack.length - 1];
      if (parent) {
        parent.lowLink = Math.min(parent.lowLink, node.lowLink);
      }
      if (node.lowLink === node.index) {
        if (componentStack[componentStack.length - 1] === node) {
          componentStack.pop();
          node.isOrdered = true;
          orderedDeletions.set(node.identifier, node.deletion);
        } else {
          positions ??= new Map(Array.from(deletions.keys(), (identifier, i) => [identifier, i]));
          const deletionPositions = positions;
          const component = componentStack
            .splice(componentStack.lastIndexOf(node))
            .sort(
              (a, b) => deletionPositions.get(a.identifier)! - deletionPositions.get(b.identifier)!,
            );
          const members = new Map<string, CascadeDeletion>();
          for (const member of component) {
            member.isOrdered = true;
            members.set(member.identifier, member.deletion);
          }
          for (const [identifier, deletion] of orderReferencingEntitiesFirst(
            members,
            filterIndex + 1,
          )) {
            orderedDeletions.set(identifier, deletion);
          }
        }
      }
    }
  }
  return orderedDeletions;
}

function hasSetNullReferences(deletions: ReadonlyMap<string, CascadeDeletion>): boolean {
  for (const deletion of deletions.values()) {
    for (const reference of deletion.inboundReferences) {
      const { edgeDeletionBehavior } = reference.edge.association;
      if (
        edgeDeletionBehavior === EntityEdgeDeletionBehavior.SET_NULL ||
        edgeDeletionBehavior === EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY
      ) {
        return true;
      }
    }
  }
  return false;
}

function hasDifferentNonNullField<TFields extends Record<string, any>>(
  baseFields: Readonly<TFields>,
  partialFields: Readonly<Partial<TFields>>,
): boolean {
  for (const fieldName in partialFields) {
    const value = partialFields[fieldName];
    if (
      value !== undefined &&
      value !== null &&
      !EntityInvalidationUtils.areFieldValuesEqual(baseFields[fieldName], value)
    ) {
      return true;
    }
  }
  return false;
}

interface PlainMutableField<TFields extends Record<string, any>> {
  readonly fieldName: keyof TFields;
  readonly isDate: boolean;
}

const plainMutableFieldsCache = new WeakMap<
  EntityConfiguration<any, any>,
  readonly PlainMutableField<any>[]
>();

/**
 * Cache the exact built-in `DateField` and `BufferField` entries of an `EntityConfiguration` so
 * mutation hot paths inspect only those fields instead of scanning the entire schema.
 */
function getPlainMutableFields<TFields extends Record<string, any>, TIDField extends keyof TFields>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
): readonly PlainMutableField<TFields>[] {
  let cached = plainMutableFieldsCache.get(entityConfiguration);
  if (!cached) {
    const fields: PlainMutableField<TFields>[] = [];
    for (const [fieldName, fieldDefinition] of entityConfiguration.schema) {
      if (fieldDefinition instanceof DateField && fieldDefinition.constructor === DateField) {
        fields.push({ fieldName, isDate: true });
      } else if (
        fieldDefinition instanceof BufferField &&
        fieldDefinition.constructor === BufferField
      ) {
        fields.push({ fieldName, isDate: false });
      }
    }
    cached = fields;
    plainMutableFieldsCache.set(entityConfiguration, cached);
  }
  return cached;
}

function clonePlainMutableValue(value: unknown, isDate: boolean): Date | Buffer | undefined {
  if (typeof value !== 'object' || value === null || types.isProxy(value)) {
    return undefined;
  }
  if (isDate) {
    return Object.getPrototypeOf(value) === Date.prototype && Reflect.ownKeys(value).length === 0
      ? new Date((value as Date).getTime())
      : undefined;
  }
  return Object.getPrototypeOf(value) === Buffer.prototype
    ? Buffer.from(value as Buffer)
    : undefined;
}

/**
 * Clone plain built-in `DateField` and `BufferField` values in `fields` so caller mutations after
 * call entry cannot alter what authorization, hooks, SQL binding, reloads, or invalidation
 * observe. Runs after `validateFields`, leaving proxies, custom field definitions and subclasses,
 * custom `Date`/`Buffer` prototypes, own-property or symbol-decorated `Date` instances, and
 * explicit `undefined` entries untouched.
 */
function cloneMutableFieldsForWrite<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TObject extends Partial<TFields>,
>(
  fields: Readonly<TObject>,
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
): Readonly<TObject> {
  const plainMutableFields = getPlainMutableFields(entityConfiguration);
  if (plainMutableFields.length === 0) {
    return fields;
  }
  let copied: TObject | undefined;
  for (const { fieldName, isDate } of plainMutableFields) {
    const cloned = clonePlainMutableValue(fields[fieldName], isDate);
    if (cloned !== undefined) {
      copied ??= { ...fields };
      copied[fieldName] = cloned as TObject[typeof fieldName];
    }
  }
  return copied ?? fields;
}

interface DetachedEntitySnapshot<TFields extends Record<string, any>, TEntity> {
  readonly fields: Readonly<TFields>;
  readonly createEntityView: (queryContext: EntityQueryContext) => TEntity;
}

function collectPlainMutableFieldsInObject<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  fields: Readonly<TFields>,
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
): readonly PlainMutableField<TFields>[] {
  const plainMutableFields = getPlainMutableFields(entityConfiguration);
  if (plainMutableFields.length === 0) {
    return plainMutableFields;
  }
  const present: PlainMutableField<TFields>[] = [];
  for (const field of plainMutableFields) {
    if (clonePlainMutableValue(fields[field.fieldName], field.isDate) !== undefined) {
      present.push(field);
    }
  }
  return present;
}

function cloneDetachedMutableFields<TFields extends Record<string, any>>(
  fields: Readonly<TFields>,
  detachedFields: readonly PlainMutableField<TFields>[],
): Readonly<TFields> {
  const copy: TFields = { ...fields };
  for (const { fieldName, isDate } of detachedFields) {
    const value = fields[fieldName];
    copy[fieldName] = (
      isDate ? new Date((value as Date).getTime()) : Buffer.from(value)
    ) as TFields[typeof fieldName];
  }
  return copy;
}

/**
 * Capture private prepared fields for an entity and build an independent view factory. When no
 * plain built-in `DateField` or `BufferField` values are detached, `createEntityView` reuses
 * `entity` directly with zero allocations.
 */
function detachEntityFields<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TEntity extends { getAllDatabaseFields(): Readonly<TFields> },
>(
  entity: TEntity,
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  constructEntity: (queryContext: EntityQueryContext, fields: Readonly<TFields>) => TEntity,
): DetachedEntitySnapshot<TFields, TEntity> {
  const rawFields = entity.getAllDatabaseFields();
  const plainMutableFields = getPlainMutableFields(entityConfiguration);
  if (plainMutableFields.length === 0) {
    return { fields: rawFields, createEntityView: () => entity };
  }
  let privateFields: TFields | undefined;
  let detachedFields: PlainMutableField<TFields>[] | undefined;
  for (const field of plainMutableFields) {
    const cloned = clonePlainMutableValue(rawFields[field.fieldName], field.isDate);
    if (cloned !== undefined) {
      privateFields ??= { ...rawFields };
      detachedFields ??= [];
      privateFields[field.fieldName] = cloned as TFields[typeof field.fieldName];
      detachedFields.push(field);
    }
  }
  if (!privateFields) {
    return { fields: rawFields, createEntityView: () => entity };
  }
  const fieldsToClone = detachedFields!;
  return {
    fields: privateFields,
    createEntityView: (queryContext: EntityQueryContext): TEntity =>
      constructEntity(queryContext, cloneDetachedMutableFields(privateFields, fieldsToClone)),
  };
}

/**
 * Detach `Date` and `Buffer` values (and optionally omit `undefined` entries) for scheduled
 * invalidation snapshots in a single pass, allocating a shallow copy only when a field is omitted
 * or cloned. Uses `node:util` type checks so custom proxy traps (such as `getPrototypeOf`) never
 * run during invalidation preparation.
 */
function snapshotFieldsForInvalidation<TFields extends Record<string, any>>(
  fields: Readonly<TFields>,
  omitUndefined: boolean = false,
): Readonly<TFields> {
  let copied: Partial<TFields> | undefined;
  for (const fieldName in fields) {
    const value: unknown = fields[fieldName];
    if (omitUndefined && value === undefined) {
      copied ??= { ...fields };
      delete copied[fieldName];
      continue;
    }
    if (typeof value !== 'object' || value === null) {
      continue;
    }
    if (types.isDate(value)) {
      copied ??= { ...fields };
      copied[fieldName] = new Date(value.getTime()) as TFields[typeof fieldName];
    } else if (types.isUint8Array(value) && Buffer.isBuffer(value)) {
      copied ??= { ...fields };
      copied[fieldName] = Buffer.from(value) as TFields[typeof fieldName];
    }
  }
  return (copied ?? fields) as Readonly<TFields>;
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
    // Capture private prepared fields synchronously at entry so caller mutations before
    // transaction start or SQL binding cannot split cascade planning, hooks, DELETE, or eviction
    const rootSnapshot = this.detachDeleteEntity();
    return await timeAndLogMutationEventAsync(
      this.metricsAdapter,
      EntityMetricsMutationType.DELETE,
      this.entityClass.name,
      this.queryContext,
    )(
      this.queryContext.runInTransactionIfNotInTransactionAsync((innerQueryContext) =>
        this.deleteInternalAsync(innerQueryContext, rootSnapshot),
      ),
    );
  }

  private detachDeleteEntity(): DetachedEntitySnapshot<TFields, TEntity> {
    return detachEntityFields(this.entity, this.entityConfiguration, (queryContext, fields) =>
      this.entityLoaderFactory
        .constructionUtils(this.viewerContext, queryContext, {
          previousValue: null,
          cascadingDeleteCause: this.cascadingDeleteCause,
        })
        .constructEntity(fields),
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
    rootSnapshot: DetachedEntitySnapshot<TFields, TEntity>,
  ): Promise<Result<void>> {
    const plan = new Map<string, CascadeDeletion>();
    const planResult = await this.planDeletionAsync(queryContext, plan, true, rootSnapshot);
    if (!planResult.ok) {
      return planResult;
    }

    // Cascades reach the entity being deleted first, so reversing keeps it last if it is in a cycle
    const deletions =
      plan.size > 1 ? orderReferencingEntitiesFirst(new Map([...plan].reverse())) : plan;

    if (hasSetNullReferences(deletions)) {
      await this.nullifyReferencesAsync(queryContext, deletions);
    }

    if (deletions.size === 1) {
      const deletion = deletions.values().next().value!;
      await deletion.mutator.executeDeletionAsync(queryContext, deletion);
      return result();
    }

    const startedDeletions = new Map<string, Promise<void>>();
    for (const [identifier, deletion] of deletions) {
      // Wait only for deletions earlier in the order so that waits can't form a cycle
      let earlierDeletions: Promise<void>[] | undefined;
      for (const reference of deletion.inboundReferences) {
        const earlier = startedDeletions.get(reference.referencingEntityIdentifier);
        if (earlier) {
          earlierDeletions ??= [];
          earlierDeletions.push(earlier);
        }
      }
      const runDeletion = (): Promise<void> =>
        deletion.mutator.executeDeletionAsync(queryContext, deletion);
      startedDeletions.set(
        identifier,
        earlierDeletions ? Promise.all(earlierDeletions).then(runDeletion) : runDeletion(),
      );
    }
    try {
      await Promise.all(startedDeletions.values());
    } catch (e) {
      // Wait for started sibling deletions to record returned keys and callbacks before returning
      // control to a caller that may catch the error and commit the transaction
      await Promise.allSettled(startedDeletions.values());
      throw e;
    }

    return result();
  }

  /**
   * Authorize the deletion of this mutator's entity, load the references to the entity, and
   * recursively plan the deletions that it cascades to.
   */
  private async planDeletionAsync(
    queryContext: EntityTransactionalQueryContext,
    plan: Map<string, CascadeDeletion>,
    deletesDatabaseRow: boolean,
    preCapturedSnapshot?: DetachedEntitySnapshot<TFields, TEntity>,
  ): Promise<Result<void>> {
    const { fields: capturedFields, createEntityView } =
      preCapturedSnapshot ?? this.detachDeleteEntity();
    const invalidationFields = snapshotFieldsForInvalidation(capturedFields);
    const authEntity = createEntityView(queryContext);
    const entityIdentifier = authEntity.getUniqueIdentifier();
    const existingDeletion = plan.get(entityIdentifier);
    if (existingDeletion) {
      existingDeletion.deletesDatabaseRow ||= deletesDatabaseRow;
      existingDeletion.fieldsToInvalidate.push(invalidationFields);
      return result();
    }
    const deletion: CascadeDeletion = {
      mutator: this,
      createEntityView,
      targetID: capturedFields[this.entityConfiguration.idField],
      inboundReferences: [],
      fieldsToInvalidate: [invalidationFields],
      deletesDatabaseRow,
    };
    plan.set(entityIdentifier, deletion);

    const authorizeDeleteResult = await asyncResult(
      this.privacyPolicy.authorizeDeleteAsync(
        this.viewerContext,
        queryContext,
        {
          previousValue: null,
          cascadingDeleteCause: this.cascadingDeleteCause,
        },
        authEntity,
        this.metricsAdapter,
      ),
    );
    if (!authorizeDeleteResult.ok) {
      return authorizeDeleteResult;
    }

    const inboundEdges = getInboundEdges(
      this.companionProvider,
      this.entityClass,
      authEntity,
      capturedFields,
    );
    if (inboundEdges.length === 0) {
      return result();
    }

    await Promise.all(
      inboundEdges.map(async (edge) => {
        const companion = this.viewerContext.getViewerScopedEntityCompanionForClass(
          edge.entityClass,
        );
        const edgeCascadingDeleteCause = {
          entity: createEntityView(queryContext),
          cascadingDeleteCause: this.cascadingDeleteCause,
        };
        const referencingEntities = await enforceResultsAsync(
          companion
            .getLoaderFactory()
            .forLoad(queryContext, {
              previousValue: null,
              cascadingDeleteCause: edgeCascadingDeleteCause,
            })
            .loadManyByFieldEqualingAsync(edge.fieldName, edge.fieldValue),
        );
        if (referencingEntities.length === 0) {
          return;
        }

        const detachedReferencingSnapshots = referencingEntities.map((referencingEntity) =>
          detachEntityFields(
            referencingEntity,
            edge.entityConfiguration,
            (innerQueryContext, fields) =>
              companion
                .getLoaderFactory()
                .constructionUtils(innerQueryContext, {
                  previousValue: null,
                  cascadingDeleteCause: {
                    entity: createEntityView(innerQueryContext),
                    cascadingDeleteCause: this.cascadingDeleteCause,
                  },
                })
                .constructEntity(fields),
          ),
        );

        for (const referencingSnapshot of detachedReferencingSnapshots) {
          deletion.inboundReferences.push({
            edge,
            referencingSnapshot,
            referencingEntityIdentifier: referencingSnapshot
              .createEntityView(queryContext)
              .getUniqueIdentifier(),
          });
        }

        const { edgeDeletionBehavior } = edge.association;
        if (
          edgeDeletionBehavior === EntityEdgeDeletionBehavior.CASCADE_DELETE ||
          edgeDeletionBehavior === EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY
        ) {
          const mutatorFactory = companion.getMutatorFactory();
          await Promise.all(
            detachedReferencingSnapshots.map((referencingSnapshot) =>
              enforceAsyncResult(
                mutatorFactory
                  .forDelete(referencingSnapshot.createEntityView(queryContext), queryContext, {
                    entity: createEntityView(queryContext),
                    cascadingDeleteCause: this.cascadingDeleteCause,
                  })
                  .planDeletionAsync(
                    queryContext,
                    plan,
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
    // getInboundEdges and canViewerDeleteAsync) so polymorphic entity types and projections sharing
    // a configuration recognize each other while classes with separate configurations on the same
    // table stay separate
    const rowDeletions = new Map<
      EntityConfiguration<any, any>,
      Map<unknown, { readonly identifier: string; readonly deletion: CascadeDeletion }[]>
    >();
    for (const [identifier, deletion] of deletions) {
      const { entityConfiguration } = this.companionProvider.getCompanionForEntity(
        deletion.mutator.entityClass,
      ).entityCompanionDefinition;
      const serializedID = SingleFieldValueHolder.serializeValue(deletion.targetID);
      const deletionsByID = computeIfAbsent(rowDeletions, entityConfiguration, () => new Map());
      computeIfAbsent(deletionsByID, serializedID, () => []).push({
        identifier,
        deletion,
      });
    }

    const pendingUpdates: {
      readonly updater: AuthorizationResultBasedUpdateMutator<any, any, any, any, any, any>;
      readonly skipDatabaseUpdate: boolean;
    }[] = [];
    const pendingDeletedRowClears: {
      readonly referencingRowDeletion: CascadeDeletion;
      readonly fieldName: string;
      readonly referencingFields: Readonly<Record<string, any>>;
      readonly skipDatabaseUpdate: boolean;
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
          ?.get(
            SingleFieldValueHolder.serializeValue(
              reference.referencingSnapshot.fields[reference.edge.entityConfiguration.idField],
            ),
          );
        if (!referencingRowDeletions) {
          pendingUpdates.push({
            updater: deletion.mutator.createNullificationUpdater(
              queryContext,
              reference,
              deletion.createEntityView(queryContext),
            ),
            skipDatabaseUpdate:
              edgeDeletionBehavior === EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY,
          });
        } else {
          // Classes that share a configuration share its table and caches, so any of the row's
          // deletions can clear the column and invalidate the copy loaded during planning
          const referencingRowDeletion = referencingRowDeletions[0]!.deletion;
          const referencingFields = snapshotFieldsForInvalidation(
            reference.referencingSnapshot.fields,
          );
          referencingRowDeletion.fieldsToInvalidate.push(referencingFields);
          // The column needs no update if this deletion deletes the row itself or waits for the
          // deletion that does
          const isDeletedNoLaterThanReferenced = referencingRowDeletions.some(
            ({ identifier: rowIdentifier, deletion: rowDeletion }) =>
              rowDeletion.deletesDatabaseRow &&
              (rowDeletion === deletion ||
                (rowIdentifier === reference.referencingEntityIdentifier &&
                  precedingIdentifiers.has(rowIdentifier))),
          );
          const skipDatabaseUpdate =
            edgeDeletionBehavior === EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY ||
            isDeletedNoLaterThanReferenced;
          pendingDeletedRowClears.push({
            referencingRowDeletion,
            fieldName: reference.edge.fieldName,
            referencingFields,
            skipDatabaseUpdate,
          });
        }
      }
    }

    // Authorize every surviving SET_NULL update before running any triggers or writes
    const authorizedUpdates = await Promise.all(
      pendingUpdates.map(async ({ updater, skipDatabaseUpdate }) => {
        const preparedUpdate = updater['prepareUpdatedFields']();
        await enforceAsyncResult(updater['authorizeUpdateAsync'](queryContext, preparedUpdate));
        return {
          updater,
          preparedUpdate,
          skipDatabaseUpdate,
        };
      }),
    );

    // Let every started write settle before propagating a failure, so that none is still running
    // when the caller handles the failure and commits or rolls back the transaction
    await settleAllThenRethrowFirstAsync([
      ...authorizedUpdates.map(
        ({ updater, preparedUpdate, skipDatabaseUpdate }) =>
          () =>
            enforceAsyncResult(
              updater['executeAuthorizedUpdateAsync'](
                queryContext,
                preparedUpdate,
                skipDatabaseUpdate,
              ),
            ),
      ),
      ...pendingDeletedRowClears.map(
        ({ referencingRowDeletion, fieldName, referencingFields, skipDatabaseUpdate }) =>
          () =>
            referencingRowDeletion.mutator.clearFieldBeforeDeletionAsync(
              queryContext,
              fieldName,
              referencingFields,
              referencingRowDeletion,
              skipDatabaseUpdate,
            ),
      ),
    ]);
  }

  /**
   * Build the update mutator that nullifies a surviving entity's reference to this mutator's
   * entity.
   */
  // eslint-disable-next-line no-unused-private-class-members -- called on sibling mutator instances in the cascade
  private createNullificationUpdater(
    queryContext: EntityTransactionalQueryContext,
    { edge, referencingSnapshot }: InboundReference,
    deletedEntity: Entity<any, any, any, any>,
  ): AuthorizationResultBasedUpdateMutator<any, any, any, any, any, any> {
    return this.viewerContext
      .getViewerScopedEntityCompanionForClass(edge.entityClass)
      .getMutatorFactory()
      .forUpdate(referencingSnapshot.createEntityView(queryContext), queryContext, {
        entity: deletedEntity,
        cascadingDeleteCause: this.cascadingDeleteCause,
      })
      .setField(edge.fieldName, null);
  }

  /**
   * Set a reference from this mutator's row to null in the database unless skipped, and evict
   * known versions of the row from the transaction's DataLoaders. The entity's deletion is already
   * authorized and covers this write, so update privacy rules, validators, and triggers don't run.
   */
  // eslint-disable-next-line no-unused-private-class-members -- called on sibling mutator instances in the cascade
  private async clearFieldBeforeDeletionAsync(
    queryContext: EntityTransactionalQueryContext,
    fieldName: string,
    referencingFields: Readonly<Record<string, any>>,
    deletion: CascadeDeletion,
    skipDatabaseUpdate: boolean,
  ): Promise<void> {
    const invalidationUtils = skipDatabaseUpdate
      ? this.entityLoaderFactory.invalidationUtils()
      : await this.executeCascadeWriteAsync(
          queryContext,
          deletion,
          referencingFields as Readonly<TFields>,
          () =>
            this.databaseAdapter.updateAsync(
              queryContext,
              this.entityConfiguration.idField,
              deletion.targetID,
              { [fieldName]: null } as Partial<TFields>,
              this.entityConfiguration.cacheableNonIDDatabaseColumns,
            ),
        );
    invalidationUtils.invalidateFieldsListForTransaction(
      queryContext,
      deletion.fieldsToInvalidate as Readonly<TFields>[],
    );
  }

  /**
   * Schedule post-commit invalidation once per planned deletion, run a write to that row with
   * transactional cleanup on failure, and record any concurrently changed values the write returns.
   */
  private async executeCascadeWriteAsync(
    queryContext: EntityTransactionalQueryContext,
    deletion: CascadeDeletion,
    baseFields: Readonly<TFields>,
    writeAsync: () => Promise<Readonly<Partial<TFields>>>,
  ): Promise<EntityInvalidationUtils<TFields, TIDField, TViewerContext, TEntity, TSelectedFields>> {
    const invalidationUtils = this.invalidateDeletionOnCommit(queryContext, deletion);
    const returnedFields = await this.runWriteWithTransactionalCleanupAsync(
      queryContext,
      invalidationUtils,
      deletion.fieldsToInvalidate as Readonly<TFields>[],
      writeAsync,
    );
    if (hasDifferentNonNullField(baseFields, returnedFields)) {
      deletion.fieldsToInvalidate.push({
        ...baseFields,
        ...snapshotFieldsForInvalidation(returnedFields),
      });
    }
    return invalidationUtils;
  }

  /**
   * Schedule post-commit invalidation of a planned deletion's row before the first write to it. The
   * callback reads the row's list of versions at commit, which includes values that later writes
   * append, so it is scheduled once per planned deletion.
   */
  private invalidateDeletionOnCommit(
    queryContext: EntityTransactionalQueryContext,
    deletion: CascadeDeletion,
  ): EntityInvalidationUtils<TFields, TIDField, TViewerContext, TEntity, TSelectedFields> {
    deletion.invalidationUtils ??= this.invalidateFieldsListOnCommit(
      queryContext,
      deletion.fieldsToInvalidate as Readonly<TFields>[],
    );
    return deletion.invalidationUtils;
  }

  // eslint-disable-next-line no-unused-private-class-members -- called on sibling mutator instances in the cascade
  private async executeDeletionAsync(
    queryContext: EntityTransactionalQueryContext,
    deletion: CascadeDeletion,
  ): Promise<void> {
    const createTargetEntity = (): TEntity => deletion.createEntityView(queryContext) as TEntity;
    const createDeleteMutationInfo = (): EntityTriggerMutationInfo<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    > => ({
      type: EntityMutationType.DELETE,
      cascadingDeleteCause: this.cascadingDeleteCause,
    });
    await this.executeMutationValidatorsWithViewsAsync(
      this.mutationValidators.beforeDelete,
      queryContext,
      createTargetEntity,
      createDeleteMutationInfo,
    );
    await this.executeMutationTriggersWithViewsAsync(
      this.mutationTriggers.beforeAll,
      queryContext,
      createTargetEntity,
      createDeleteMutationInfo,
    );
    await this.executeMutationTriggersWithViewsAsync(
      this.mutationTriggers.beforeDelete,
      queryContext,
      createTargetEntity,
      createDeleteMutationInfo,
    );

    const invalidationUtils = deletion.deletesDatabaseRow
      ? await this.executeCascadeWriteAsync(
          queryContext,
          deletion,
          deletion.fieldsToInvalidate[0] as Readonly<TFields>,
          () =>
            this.databaseAdapter.deleteAsync(
              queryContext,
              this.entityConfiguration.idField,
              deletion.targetID,
              this.entityConfiguration.cacheableNonIDDatabaseColumns,
            ),
        )
      : this.invalidateDeletionOnCommit(queryContext, deletion);

    // Clear every known version of the row from the transaction's DataLoaders, including entries
    // that triggers loaded after the row's references were cleared
    invalidationUtils.invalidateFieldsListForTransaction(
      queryContext,
      deletion.fieldsToInvalidate as Readonly<TFields>[],
    );

    await this.executeMutationTriggersWithViewsAsync(
      this.mutationTriggers.afterDelete,
      queryContext,
      createTargetEntity,
      createDeleteMutationInfo,
    );
    await this.executeMutationTriggersWithViewsAsync(
      this.mutationTriggers.afterAll,
      queryContext,
      createTargetEntity,
      createDeleteMutationInfo,
    );

    if (this.mutationTriggers.afterCommit) {
      queryContext.appendPostCommitCallback(
        this.executeNonTransactionalMutationTriggersWithViewsAsync.bind(
          this,
          this.mutationTriggers.afterCommit,
          createTargetEntity,
          createDeleteMutationInfo,
        ),
      );
    }
  }
}
