import type { Result } from '@expo/results';
import { asyncResult, enforceAsyncResult, result } from '@expo/results';
import invariant from 'invariant';

import type { Entity, IEntityClass } from './Entity.ts';
import type { EntityCompanionProvider } from './EntityCompanionProvider.ts';
import type { EntityConfiguration } from './EntityConfiguration.ts';
import type { EntityDatabaseAdapter } from './EntityDatabaseAdapter.ts';
import { EntityEdgeDeletionBehavior } from './EntityFieldDefinition.ts';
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
import type { EntityQueryContext } from './EntityQueryContext.ts';
import { EntityTransactionalQueryContext } from './EntityQueryContext.ts';
import type { ViewerContext } from './ViewerContext.ts';
import { enforceResultsAsync, pick } from './entityUtils.ts';
import { EntityInvalidFieldValueError } from './errors/EntityInvalidFieldValueError.ts';
import type { InboundEdge } from './internal/EntityEdgeUtils.ts';
import {
  getInboundEdges,
  hasDeclaredDatabaseManagedInboundEdges,
} from './internal/EntityEdgeUtils.ts';
import { SingleFieldValueHolder } from './internal/SingleFieldHolder.ts';
import {
  allOrDrainOnRejectionAsync,
  runAllCallbacksAsync,
  settleInInputOrderAsync,
} from './internal/promiseUtils.ts';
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
 * Post-commit invalidation still leaves a race with concurrent reads: reads between commit and
 * invalidation can briefly see the prior cached value, and a reader that queries the database
 * before commit can write a stale row or negative entry after invalidation runs, which persists
 * until the next invalidation or TTL expiry.
 *
 * Invalidation covers the field values that the mutator knows, including cacheable non-ID columns
 * returned under the row lock by adapters that support `RETURNING` prior rows on update and
 * delete. Limits remain when:
 * - an adapter omits prior columns (so values overwritten by another writer are unknown)
 * - a write fails reload (such as when the viewer can no longer read the row) and the transaction
 *   commits while a database trigger or stored generated column produces a key absent from the
 *   supplied, predicted, and returned values (even with a single writer)
 * - a database foreign-key cascade modifies child rows missed by planning because the parent's
 *   alternate lookup value was stale (those children also bypass child authorization and hooks)
 *   or modifies child rows whose keys changed outside the planned cascade (PostgreSQL `DELETE
 *   RETURNING` describes only the deleted parent row)
 * - an unprojected (`cache: false`) field or arbitrary intermediate state was cached outside the
 *   transaction (inside the transaction, non-ID transactional DataLoaders for entity classes
 *   sharing the table coordinator — same database flavor, cache flavor, and table — are cleared
 *   at each update, pre-deletion clear, and delete).
 *
 * Do not mutate lookup field values (such as `Date`, `Buffer`, arrays, or objects) in place after
 * loading an entity or passing them to a mutator, because caches and DataLoaders key on those
 * values.
 *
 * The framework accepts these cache-aside trade-offs for now. Guarding fills with leases or
 * invalidation markers adds cross-adapter complexity, extra cache traffic and memory, and eviction
 * or slow-query trade-offs that depend on the workload; callers that need tighter bounds can
 * shorten cache TTLs or disable caching on the affected keys or entity. Some fun reads on the
 * topic:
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

    // Don't start later validators after a synchronous throw, and drain every started validator
    // before rethrowing the first rejection observed by the join
    const started: Promise<void>[] = [];
    try {
      for (const validator of validators) {
        started.push(
          validator.executeAsync(this.viewerContext, queryContext, entity, mutationInfo),
        );
      }
    } catch (e) {
      await Promise.allSettled(started);
      throw e;
    }
    await allOrDrainOnRejectionAsync(started);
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
    // Don't start later triggers after a synchronous throw, and wait for every started trigger in
    // this group to settle before rethrowing the first failure in registration order
    const started: Promise<void>[] = [];
    try {
      for (const trigger of triggers) {
        started.push(trigger.executeAsync(this.viewerContext, queryContext, entity, mutationInfo));
      }
    } catch (e) {
      started.push(Promise.reject(e));
    }
    await settleInInputOrderAsync(started);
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
    await runAllCallbacksAsync(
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
    this.invalidateFieldsListOnCommit(queryContext, objectFieldsVersions);
  }

  /**
   * Immediately clear transactional DataLoaders for a snapshot of `objectFieldsVersions` (a copy
   * of the array and each field object) and schedule post-commit invalidation for that snapshot.
   * Later changes to the caller's array or field objects do not affect the scheduled invalidation.
   */
  protected invalidateFieldsListOnCommit(
    queryContext: EntityTransactionalQueryContext,
    objectFieldsVersions: readonly Readonly<TFields>[],
  ): void {
    const objectFieldsVersionsSnapshot = objectFieldsVersions.map((fields): Readonly<TFields> => ({
      ...fields,
    }));
    const invalidationUtils = this.schedulePostCommitInvalidation(
      queryContext,
      objectFieldsVersionsSnapshot,
    );
    invalidationUtils.invalidateFieldsForTransaction(queryContext, ...objectFieldsVersionsSnapshot);
  }

  /**
   * Schedule post-commit cache and DataLoader invalidation for an immutable snapshot of field
   * versions, and return the invalidation utilities for immediate cleanup. Callers must not mutate
   * `objectFieldsVersions` or its elements after scheduling.
   */
  protected schedulePostCommitInvalidation(
    queryContext: EntityTransactionalQueryContext,
    objectFieldsVersions: readonly Readonly<Partial<TFields>>[],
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
   * Evict `objectFieldsVersions` from transactional DataLoaders, falling back to clearing the
   * entire live transaction tree before rethrowing if targeted cleanup fails.
   */
  protected invalidateFieldsForTransactionOrClearTree(
    queryContext: EntityTransactionalQueryContext,
    objectFieldsVersions: readonly Readonly<Partial<TFields>>[],
    excludedObjectFieldsList?: readonly Readonly<Partial<TFields>>[],
  ): void {
    try {
      this.entityLoaderFactory
        .invalidationUtils()
        .invalidateFieldsListForTransaction(
          queryContext,
          objectFieldsVersions,
          excludedObjectFieldsList,
        );
    } catch (e) {
      EntityTransactionalQueryContext.clearTransactionalDataLoadersInTree(queryContext);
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
   *
   * By default, the post-insert `loadByIDAsync` call uses the row returned by
   * `EntityDatabaseAdapter.insertInternalAsync` without querying the database or populating
   * external caches. Read privacy rules, `afterCreate`, `afterAll`, and `afterCommit` receive that
   * snapshot, and later loads by ID in the same query context reuse it until eviction only when
   * `TransactionalDataLoaderMode.ENABLED` is active (parent and nested contexts keep separate
   * loaders, and `ENABLED_BATCH_ONLY` and `DISABLED` query the database).
   *
   * In PostgreSQL, `RETURNING *` includes column defaults and `BEFORE` trigger changes but not
   * `AFTER` trigger changes, and an updatable filtered view without `WITH CASCADED CHECK OPTION`
   * can return a row that readers would not select. Set `reloadAfterCreate: true` on
   * `EntityConfiguration` for tables with `AFTER INSERT` triggers that modify or delete the
   * inserted row, filtered views without `WITH CASCADED CHECK OPTION`, or adapters whose `SELECT`
   * path differs from `insertInternalAsync`.
   *
   * Even when `reloadAfterCreate` is `false`, creates reload by ID when another Entity mutator
   * write, direct `EntityDatabaseAdapter` write, savepoint, invalidation, or rollback overlaps the
   * insert or load, when the ID field's `canReuseReturnedID` is `false` on either the class or
   * table coordinator schema or the ID is not a string, safe integer, or `Buffer` (such as `Date`,
   * unsafe numbers, or reference-keyed values that may not round-trip losslessly), or when
   * `constructEntity` returns an ID that does not match the returned row. ID values must
   * round-trip losslessly through database drivers and field codecs to address the inserted row
   * reliably (disabling reuse falls back to an ID lookup and cannot recover lost precision if a
   * lossy ID collides with another row). Raw SQL writes executed outside Entity mutators and
   * database adapters must be serialized (along with their manual transactional invalidation) with
   * `createAsync` in the same transaction tree.
   *
   * @returns authorized, cached, newly-created entity result, where result error can be UnauthorizedError
   */
  async createAsync(): Promise<Result<TEntity>> {
    // Snapshot caller-supplied fields synchronously at entry so later setField calls on this
    // mutator cannot alter what gets validated, written, or invalidated
    const fieldsForEntity: Readonly<Partial<TFields>> = { ...this.fieldsForEntity };
    return await timeAndLogMutationEventAsync(
      this.metricsAdapter,
      EntityMetricsMutationType.CREATE,
      this.entityClass.name,
      this.queryContext,
    )(
      this.queryContext.runInTransactionIfNotInTransactionAsync((innerQueryContext) =>
        this.createInternalAsync(innerQueryContext, fieldsForEntity),
      ),
    );
  }

  private async createInternalAsync(
    queryContext: EntityTransactionalQueryContext,
    fieldsForEntity: Readonly<Partial<TFields>>,
  ): Promise<Result<TEntity>> {
    this.validateFields(fieldsForEntity);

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
      ...fieldsForEntity,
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

    // Verify the transaction can still accept post-commit callbacks before inserting, since
    // invalidation is scheduled once with a finalized snapshot after the write settles
    queryContext.assertOpenForPostCommitCallbacks();

    let fieldsToInvalidate: readonly Readonly<Partial<TFields>>[] = [fieldsForEntity];
    let newEntity: TEntity;
    const invalidationUtils = this.entityLoaderFactory.invalidationUtils();
    try {
      const { generation: generationBeforeInsert, hadOverlapAtStart } =
        queryContext.beginTreeWrite();
      const expectedGenerationAfterEviction = generationBeforeInsert + 1;
      let insertResult: Readonly<TFields>;
      let hasConcurrentActivity = hadOverlapAtStart || queryContext.hasActiveOtherSavepoint();
      try {
        queryContext.setPendingCreateInsert({
          adapter: this.databaseAdapter,
          object: fieldsForEntity,
        });
        let insertPromise: Promise<Readonly<TFields>>;
        try {
          insertPromise = this.databaseAdapter.insertAsync(queryContext, fieldsForEntity);
        } finally {
          queryContext.setPendingCreateInsert(undefined);
        }
        insertResult = await insertPromise;
        fieldsToInvalidate = [insertResult];
        // Evict the inserted row from transactional DataLoaders so previously negatively cached
        // loads are cleared inside this transaction
        invalidationUtils.invalidateFieldsForTransaction(queryContext, insertResult);
        hasConcurrentActivity ||=
          queryContext.getTreeInvalidationGeneration() !== expectedGenerationAfterEviction ||
          queryContext.hasActiveOtherSavepoint();
      } catch (e) {
        EntityTransactionalQueryContext.clearTransactionalDataLoadersInTree(queryContext);
        throw e;
      } finally {
        queryContext.endTreeWrite();
      }

      // Construct the candidate before loading so missing IDs and entity constructor checks reject
      // first, and derive the ID from the class configuration rather than the shared table coordinator
      const unauthorizedEntityAfterInsert = constructionUtils.constructEntity(insertResult);
      const insertedID = unauthorizedEntityAfterInsert.getID();
      const canUseInsertedRow =
        !hasConcurrentActivity &&
        !invalidationUtils.shouldReloadAfterCreate() &&
        canPrimeReturnedIDValue(insertedID);
      newEntity = await enforceAsyncResult(
        invalidationUtils.runWithInsertedRowAsync(
          queryContext,
          insertedID,
          canUseInsertedRow ? insertResult : undefined,
          expectedGenerationAfterEviction,
          () => entityLoader.loadByIDAsync(insertedID),
        ),
      );
      const reloadedFields = newEntity.getAllDatabaseFields();
      if (hasDifferentNonNullField(insertResult, reloadedFields)) {
        fieldsToInvalidate = [insertResult, reloadedFields];
        // Evict keys modified after INSERT (such as by an AFTER INSERT trigger when
        // reloadAfterCreate is enabled) and clear live non-ID transactional DataLoaders
        // (including sibling classes' composite loaders), leaving the class's reloaded ID entry
        // intact
        this.invalidateFieldsForTransactionOrClearTree(
          queryContext,
          [reloadedFields],
          [insertResult],
        );
        invalidationUtils.clearNonIDTransactionalDataLoaders(queryContext, true);
      }
    } finally {
      this.schedulePostCommitInvalidation(queryContext, fieldsToInvalidate);
    }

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

    if (this.mutationTriggers.afterCommit?.length) {
      queryContext.appendPostCommitCallback(
        this.executeNonTransactionalMutationTriggersAsync.bind(
          this,
          this.mutationTriggers.afterCommit,
          newEntity,
          { type: EntityMutationType.CREATE },
        ),
      );
    }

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
    // Snapshot updated fields synchronously at entry so later setField calls on this mutator
    // cannot alter what gets validated, written, or invalidated
    const updatedFields: Readonly<Partial<TFields>> = { ...this.updatedFields };
    return await timeAndLogMutationEventAsync(
      this.metricsAdapter,
      EntityMetricsMutationType.UPDATE,
      this.entityClass.name,
      this.queryContext,
    )(
      this.queryContext.runInTransactionIfNotInTransactionAsync((innerQueryContext) =>
        this.updateInternalAsync(innerQueryContext, updatedFields),
      ),
    );
  }

  private async updateInternalAsync(
    queryContext: EntityTransactionalQueryContext,
    updatedFields: Readonly<Partial<TFields>>,
  ): Promise<Result<TEntity>> {
    const authorizeUpdateResult = await this.authorizeUpdateAsync(queryContext, updatedFields);
    if (!authorizeUpdateResult.ok) {
      return result(authorizeUpdateResult.reason);
    }

    return await this.executeAuthorizedUpdateAsync(
      queryContext,
      authorizeUpdateResult.value,
      false,
    );
  }

  private async authorizeUpdateAsync(
    queryContext: EntityTransactionalQueryContext,
    updatedFields: Readonly<Partial<TFields>> = { ...this.updatedFields },
  ): Promise<Result<AuthorizedUpdate<TFields, TEntity>>> {
    this.validateFields(updatedFields);
    this.ensureStableIDField(updatedFields);

    const originalFields = this.originalEntity.getAllDatabaseFields();
    const fieldsForEntity: Readonly<TFields> = { ...originalFields, ...updatedFields };

    const constructionUtils = this.entityLoaderFactory.constructionUtils(
      this.viewerContext,
      queryContext,
      {
        previousValue: this.originalEntity,
        cascadingDeleteCause: this.cascadingDeleteCause,
      },
    );

    const entityAboutToBeUpdated = constructionUtils.constructEntity(fieldsForEntity);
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
      return result(authorizeUpdateResult.reason);
    }

    return result({
      entityAboutToBeUpdated,
      originalFields,
      updatedFields,
    });
  }

  private async executeAuthorizedUpdateAsync(
    queryContext: EntityTransactionalQueryContext,
    { entityAboutToBeUpdated, originalFields, updatedFields }: AuthorizedUpdate<TFields, TEntity>,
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

    // Verify the transaction can still accept post-commit callbacks before issuing the update,
    // since invalidation is scheduled once with a finalized snapshot after write and reload settle
    queryContext.assertOpenForPostCommitCallbacks();

    // Omit `undefined` assignments from invalidation predictions to match Knex, which leaves those
    // columns unchanged
    const assignedFields = omitUndefinedFields(updatedFields);
    const initialFieldsAfterUpdate: Readonly<TFields> = { ...originalFields, ...assignedFields };
    let fieldsToInvalidate: readonly Readonly<TFields>[] = [
      originalFields,
      initialFieldsAfterUpdate,
    ];
    const invalidationUtils = this.entityLoaderFactory.invalidationUtils();

    let updatedEntity: TEntity;
    queryContext.beginTreeWrite();
    try {
      let rowBeforeUpdate: Readonly<Partial<TFields>> | undefined;
      let fieldsAfterUpdate = initialFieldsAfterUpdate;
      // skip the database update when specified
      if (!skipDatabaseUpdate) {
        rowBeforeUpdate = await this.databaseAdapter.updateAsync(
          queryContext,
          this.entityConfiguration.idField,
          entityAboutToBeUpdated.getID(),
          updatedFields,
          this.entityConfiguration.cacheableNonIDDatabaseColumns,
        );
        // When another writer changed the row after originalEntity was loaded, also invalidate the
        // locked prior row and the corrected post-update prediction while keeping the initial
        // prediction (which can still match when PostgreSQL recomputes a stored generated column
        // back to its original value and reload fails)
        if (hasDifferentNonNullField(originalFields, rowBeforeUpdate)) {
          const fieldsBeforeUpdate: Readonly<TFields> = {
            ...originalFields,
            ...rowBeforeUpdate,
          };
          fieldsAfterUpdate = { ...fieldsBeforeUpdate, ...assignedFields };
          fieldsToInvalidate = [
            originalFields,
            initialFieldsAfterUpdate,
            fieldsBeforeUpdate,
            fieldsAfterUpdate,
          ];
        }
      }

      invalidationUtils.invalidateFieldsListForTransaction(queryContext, fieldsToInvalidate);
      if (!skipDatabaseUpdate) {
        // Clear live non-ID transactional DataLoaders for this table so unprojected (`cache: false`)
        // columns and arbitrary intermediate composite keys cannot stay memoized in the transaction
        // while keeping the ID loader (including the upcoming reload and other rows' IDs) intact
        invalidationUtils.clearNonIDTransactionalDataLoaders(queryContext);
      }

      updatedEntity = await enforceAsyncResult(
        entityLoader.loadByIDAsync(entityAboutToBeUpdated.getID()),
      ); // ID is guaranteed to be stable by ensureStableIDField

      const reloadedFields = updatedEntity.getAllDatabaseFields();
      const additionalFieldsList = this.getAdditionalReloadedFieldsToInvalidate(
        originalFields,
        rowBeforeUpdate,
        assignedFields,
        fieldsAfterUpdate,
        reloadedFields,
      );
      if (additionalFieldsList.length > 0) {
        const preReloadFieldsToInvalidate = fieldsToInvalidate;
        fieldsToInvalidate = [...preReloadFieldsToInvalidate, ...additionalFieldsList];
        invalidationUtils.invalidateFieldsListForTransaction(
          queryContext,
          additionalFieldsList,
          preReloadFieldsToInvalidate,
        );
      }
    } catch (e) {
      EntityTransactionalQueryContext.clearTransactionalDataLoadersInTree(queryContext);
      throw e;
    } finally {
      queryContext.endTreeWrite();
      this.schedulePostCommitInvalidation(queryContext, fieldsToInvalidate);
    }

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

    if (this.mutationTriggers.afterCommit?.length) {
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
    }

    return result(updatedEntity);
  }

  private getAdditionalReloadedFieldsToInvalidate(
    originalFields: Readonly<TFields>,
    rowBeforeUpdate: Readonly<Partial<TFields>> | undefined,
    assignedFields: Readonly<Partial<TFields>>,
    fieldsAfterUpdate: Readonly<TFields>,
    reloadedFields: Readonly<TFields>,
  ): readonly Readonly<TFields>[] {
    const hasNewReloadedField = hasDifferentNonNullField(fieldsAfterUpdate, reloadedFields);
    const compositeFieldHolders =
      this.entityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders();

    const hasMixedCompositeChange = (
      baseline: Readonly<TFields>,
      candidate: Readonly<Partial<TFields>>,
    ): boolean =>
      compositeFieldHolders.some(
        ({ compositeField }) =>
          compositeField.some((fieldName) => Object.hasOwn(assignedFields, fieldName)) &&
          compositeField.some((fieldName) => {
            if (Object.hasOwn(assignedFields, fieldName)) {
              return false;
            }
            const value = candidate[fieldName];
            return (
              value !== undefined &&
              value !== null &&
              !EntityInvalidationUtils.areFieldValuesEqual(baseline[fieldName], value)
            );
          }),
      );

    const hasReturnedAssignedChange =
      rowBeforeUpdate !== undefined &&
      Object.keys(assignedFields).some(
        (fieldName) =>
          Object.hasOwn(rowBeforeUpdate, fieldName) &&
          !EntityInvalidationUtils.areFieldValuesEqual(
            originalFields[fieldName],
            rowBeforeUpdate[fieldName],
          ),
      );
    const needsReturnedPriorEstimate =
      hasNewReloadedField && hasMixedCompositeChange(fieldsAfterUpdate, reloadedFields);
    const needsOriginalPriorFromReload =
      (needsReturnedPriorEstimate || hasReturnedAssignedChange) &&
      hasMixedCompositeChange(originalFields, reloadedFields);
    const needsOriginalPriorFromReturned =
      hasReturnedAssignedChange &&
      rowBeforeUpdate !== undefined &&
      hasMixedCompositeChange(originalFields, rowBeforeUpdate) &&
      hasMixedCompositeChange(reloadedFields, rowBeforeUpdate);

    if (!hasNewReloadedField && !needsOriginalPriorFromReload && !needsOriginalPriorFromReturned) {
      return [];
    }

    const additionalFields: Readonly<TFields>[] = [];
    if (needsOriginalPriorFromReturned && rowBeforeUpdate) {
      // Recover an earlier intermediate composite for request-loader and shared-cache invalidation
      // before a second writer changed an assigned field, even if a generated column reset the
      // unupdated member back to its original value on reload
      additionalFields.push({
        ...originalFields,
        ...rowBeforeUpdate,
        ...pick(originalFields, Object.keys(assignedFields)),
      });
    }
    if (needsOriginalPriorFromReload) {
      // Preserve the composite estimate combining original assigned fields with reloaded unupdated
      // fields for request-loader and shared-cache invalidation (transactional non-ID loaders are
      // already cleared on write), plus the returned prior row if it differs
      const originalPriorEstimate: Readonly<TFields> = {
        ...reloadedFields,
        ...pick(originalFields, Object.keys(assignedFields)),
      };
      additionalFields.push(originalPriorEstimate);
      if (
        needsReturnedPriorEstimate &&
        rowBeforeUpdate &&
        hasDifferentNonNullField(originalPriorEstimate, rowBeforeUpdate)
      ) {
        additionalFields.push({ ...originalPriorEstimate, ...rowBeforeUpdate });
      }
    }
    if (hasNewReloadedField) {
      additionalFields.push(reloadedFields);
    }
    return additionalFields;
  }

  private ensureStableIDField(updatedFields: Partial<TFields>): void {
    const originalId = this.originalEntity.getID();
    const idField = this.entityConfiguration.idField;
    if (Object.hasOwn(updatedFields, idField) && originalId !== updatedFields[idField]) {
      throw new Error(`id field updates not supported: (entityClass = ${this.entityClass.name})`);
    }
  }
}

interface AuthorizedUpdate<TFields extends Record<string, any>, TEntity> {
  readonly entityAboutToBeUpdated: TEntity;
  readonly originalFields: Readonly<TFields>;
  readonly updatedFields: Readonly<Partial<TFields>>;
}

function omitUndefinedFields<TFields extends Record<string, any>>(
  fields: Readonly<Partial<TFields>>,
): Readonly<Partial<TFields>> {
  let copied: Partial<TFields> | undefined;
  for (const fieldName in fields) {
    if (fields[fieldName] === undefined) {
      copied ??= { ...fields };
      delete copied[fieldName];
    }
  }
  return copied ?? fields;
}

function hasDifferentNonNullField<TFields extends Record<string, any>>(
  baseline: Readonly<TFields>,
  candidate: Readonly<Partial<TFields>>,
): boolean {
  for (const fieldName of Object.keys(candidate) as (keyof TFields)[]) {
    const value = candidate[fieldName];
    if (
      value !== undefined &&
      value !== null &&
      !EntityInvalidationUtils.areFieldValuesEqual(baseline[fieldName], value)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Planned deletion of one entity in a cascade.
 */
interface CascadeDeletion<TFields extends Record<string, any> = Record<string, any>> {
  readonly mutator: AuthorizationResultBasedDeleteMutator<any, any, any, any, any, any>;

  readonly inboundReferences: InboundReference[];

  /**
   * Snapshots of the row collected while planning (the mutator's own copy plus any fresher copies
   * loaded through inbound edges). Sealed once planning and nullification preparation settle.
   */
  readonly plannedFields: Readonly<TFields>[];

  /**
   * False when only CASCADE_DELETE_INVALIDATE_CACHE_ONLY edges lead to the entity, in which case the
   * database deletes the row.
   */
  deletesDatabaseRow: boolean;

  /**
   * True when the entity has any declared inbound `CASCADE_DELETE_INVALIDATE_CACHE_ONLY` or
   * `SET_NULL_INVALIDATE_CACHE_ONLY` edge, so physically deleting this row can modify other rows
   * in the database.
   */
  hasDatabaseManagedInboundEdges: boolean;

  /**
   * True once a direct `deleteAsync` call has been attempted for this node.
   */
  attemptedPhysicalDelete: boolean;

  /**
   * Immutable snapshot of field versions known for this node once a direct database write (a
   * pre-deletion column clear or the deletion itself) has been attempted.
   */
  writeVersions: readonly Readonly<TFields>[] | undefined;
}

interface PreparedNullifications {
  readonly authorizedUpdates: readonly {
    readonly updater: AuthorizationResultBasedUpdateMutator<any, any, any, any, any, any>;
    readonly authorizedUpdate: AuthorizedUpdate<any, any>;
    readonly skipDatabaseUpdate: boolean;
  }[];
  readonly deletedRowClears: readonly {
    readonly deletion: CascadeDeletion;
    readonly reference: InboundReference;
    readonly skipDatabaseUpdate: boolean;
  }[];
}

interface InboundReference {
  readonly edge: InboundEdge;
  readonly referencingEntity: Entity<any, any, any, any>;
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
    const plan = new Map<string, CascadeDeletion>();
    const planResult = await this.planDeletionAsync(queryContext, plan, true);
    if (!planResult.ok) {
      return planResult;
    }

    // Cascades reach the entity being deleted first, so reversing keeps it last if it is in a cycle
    const deletions =
      plan.size > 1 ? orderReferencingEntitiesFirst(new Map([...plan].reverse())) : plan;

    // Authorize every surviving SET_NULL update and finish collecting planned versions before any
    // writes run
    const preparedNullifications = hasSetNullReferences(deletions)
      ? await this.prepareNullificationsAsync(queryContext, deletions)
      : undefined;

    // Drain all started nullifications and deletions before publishing one immutable post-commit
    // invalidation snapshot per node that attempted a direct write or may have been modified by a
    // database-managed cascade
    try {
      if (preparedNullifications) {
        await this.executeNullificationsAsync(queryContext, preparedNullifications);
      }
      await this.executeOrderedDeletionsAsync(queryContext, deletions);
    } finally {
      let mayHaveDatabaseCascaded = false;
      for (const deletion of deletions.values()) {
        if (deletion.attemptedPhysicalDelete && deletion.hasDatabaseManagedInboundEdges) {
          mayHaveDatabaseCascaded = true;
          break;
        }
      }
      for (const deletion of deletions.values()) {
        const versions =
          deletion.writeVersions ?? (mayHaveDatabaseCascaded ? deletion.plannedFields : undefined);
        if (versions) {
          deletion.mutator.schedulePostCommitInvalidation(queryContext, versions);
        }
      }
    }

    return result();
  }

  private async executeOrderedDeletionsAsync(
    queryContext: EntityTransactionalQueryContext,
    deletions: ReadonlyMap<string, CascadeDeletion>,
  ): Promise<void> {
    // Fast path for a single deletion with no other node to wait for
    if (deletions.size === 1) {
      const deletion = deletions.values().next().value!;
      await deletion.mutator.executeDeletionAsync(queryContext, deletion);
      return;
    }

    let hasFailure = false;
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
      const runDeletion = async (): Promise<void> => {
        // Skip unstarted downstream deletions once a sibling fails to avoid extra DELETEs or
        // aborted-transaction errors
        if (hasFailure) {
          return;
        }
        try {
          await deletion.mutator.executeDeletionAsync(queryContext, deletion);
        } catch (e) {
          hasFailure = true;
          throw e;
        }
      };
      startedDeletions.set(
        identifier,
        earlierDeletions ? Promise.all(earlierDeletions).then(runDeletion) : runDeletion(),
      );
    }
    // Wait for started sibling deletions to settle before returning control to a caller that may
    // catch the error and commit or roll back the transaction
    await allOrDrainOnRejectionAsync(Array.from(startedDeletions.values()));
  }

  /**
   * Authorize the deletion of this mutator's entity, load the references to the entity, and
   * recursively plan the deletions that it cascades to.
   */
  private async planDeletionAsync(
    queryContext: EntityTransactionalQueryContext,
    plan: Map<string, CascadeDeletion>,
    deletesDatabaseRow: boolean,
  ): Promise<Result<void>> {
    const entityIdentifier = this.entity.getUniqueIdentifier();
    const existingDeletion = plan.get(entityIdentifier);
    if (existingDeletion) {
      existingDeletion.deletesDatabaseRow ||= deletesDatabaseRow;
      existingDeletion.plannedFields.push(this.entity.getAllDatabaseFields());
      return result();
    }
    const deletion: CascadeDeletion = {
      mutator: this,
      inboundReferences: [],
      plannedFields: [this.entity.getAllDatabaseFields()],
      deletesDatabaseRow,
      hasDatabaseManagedInboundEdges: false,
      attemptedPhysicalDelete: false,
      writeVersions: undefined,
    };
    plan.set(entityIdentifier, deletion);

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

    deletion.hasDatabaseManagedInboundEdges = hasDeclaredDatabaseManagedInboundEdges(
      this.companionProvider,
      this.entityClass,
    );
    const inboundEdges = getInboundEdges(this.companionProvider, this.entityClass, this.entity);
    if (inboundEdges.length === 0) {
      return result();
    }

    const newCascadingDeleteCause = {
      entity: this.entity,
      cascadingDeleteCause: this.cascadingDeleteCause,
    };

    await allOrDrainOnRejectionAsync(
      inboundEdges.map(async (edge) => {
        const companion = this.viewerContext.getViewerScopedEntityCompanionForClass(
          edge.entityClass,
        );
        const referencingEntities = await enforceResultsAsync(
          companion
            .getLoaderFactory()
            .forLoad(queryContext, {
              previousValue: null,
              cascadingDeleteCause: newCascadingDeleteCause,
            })
            .loadManyByFieldEqualingAsync(edge.fieldName, edge.fieldValue),
        );
        if (referencingEntities.length === 0) {
          return;
        }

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
          const mutatorFactory = companion.getMutatorFactory();
          await allOrDrainOnRejectionAsync(
            referencingEntities.map(async (referencingEntity) => {
              await enforceAsyncResult(
                mutatorFactory
                  .forDelete(referencingEntity, queryContext, newCascadingDeleteCause)
                  .planDeletionAsync(
                    queryContext,
                    plan,
                    edgeDeletionBehavior === EntityEdgeDeletionBehavior.CASCADE_DELETE,
                  ),
              );
            }),
          );
        }
      }),
    );

    return result();
  }

  /**
   * Plan and authorize SET_NULL updates for entities that the cascade doesn't delete, and prepare
   * column clears on rows that it does delete, unless the row is known to be deleted no later than
   * the row it references.
   */
  private async prepareNullificationsAsync(
    queryContext: EntityTransactionalQueryContext,
    deletions: ReadonlyMap<string, CascadeDeletion>,
  ): Promise<PreparedNullifications> {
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
      const serializedID = SingleFieldValueHolder.serializeValue(deletion.mutator.entity.getID());
      const deletionsByID = computeIfAbsent(rowDeletions, entityConfiguration, () => new Map());
      computeIfAbsent(deletionsByID, serializedID, () => []).push({ identifier, deletion });
    }

    const pendingUpdates: {
      readonly updater: AuthorizationResultBasedUpdateMutator<any, any, any, any, any, any>;
      readonly skipDatabaseUpdate: boolean;
    }[] = [];
    const deletedRowClears: {
      readonly deletion: CascadeDeletion;
      readonly reference: InboundReference;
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
          ?.get(SingleFieldValueHolder.serializeValue(reference.referencingEntity.getID()));
        if (!referencingRowDeletions) {
          pendingUpdates.push({
            updater: deletion.mutator.createNullificationUpdater(queryContext, reference),
            skipDatabaseUpdate:
              edgeDeletionBehavior === EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY,
          });
        } else {
          // Classes that share a configuration share its table and caches, so any of the row's
          // deletions can clear the column and invalidate the copy loaded during planning
          const targetDeletion = referencingRowDeletions[0]!.deletion;
          targetDeletion.plannedFields.push(reference.referencingEntity.getAllDatabaseFields());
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
          deletedRowClears.push({
            deletion: targetDeletion,
            reference,
            skipDatabaseUpdate,
          });
        }
      }
    }

    // Authorize every surviving SET_NULL update before running any triggers or writes
    const authorizedUpdates = await allOrDrainOnRejectionAsync(
      pendingUpdates.map(async ({ updater, skipDatabaseUpdate }) => ({
        updater,
        skipDatabaseUpdate,
        authorizedUpdate: await enforceAsyncResult(updater['authorizeUpdateAsync'](queryContext)),
      })),
    );

    return { authorizedUpdates, deletedRowClears };
  }

  private async executeNullificationsAsync(
    queryContext: EntityTransactionalQueryContext,
    { authorizedUpdates, deletedRowClears }: PreparedNullifications,
  ): Promise<void> {
    // Drain all started writes before rethrowing the first rejection observed by this join, so
    // none stay in flight when the caller handles the failure
    await allOrDrainOnRejectionAsync([
      ...authorizedUpdates.map(({ updater, authorizedUpdate, skipDatabaseUpdate }) =>
        enforceAsyncResult(
          updater['executeAuthorizedUpdateAsync'](
            queryContext,
            authorizedUpdate,
            skipDatabaseUpdate,
          ),
        ),
      ),
      ...deletedRowClears.map(({ deletion, reference, skipDatabaseUpdate }) =>
        deletion.mutator.clearFieldBeforeDeletionAsync(
          queryContext,
          deletion,
          reference,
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
   * Set a reference from this mutator's row to null, in the database unless skipped, and in the
   * transaction's DataLoaders. The entity's deletion is already authorized and covers this write, so
   * update privacy rules, validators, and triggers don't run.
   */
  // eslint-disable-next-line no-unused-private-class-members -- called on sibling mutator instances in the cascade
  private async clearFieldBeforeDeletionAsync(
    queryContext: EntityTransactionalQueryContext,
    deletion: CascadeDeletion<TFields>,
    { edge, referencingEntity }: InboundReference,
    skipDatabaseUpdate: boolean,
  ): Promise<void> {
    const baseFields = referencingEntity.getAllDatabaseFields() as Readonly<TFields>;
    let localFieldsToEvict: readonly Readonly<TFields>[] = [baseFields];
    if (!skipDatabaseUpdate) {
      queryContext.assertOpenForPostCommitCallbacks();
      deletion.writeVersions ??= deletion.plannedFields;
      queryContext.beginTreeWrite();
      try {
        try {
          const rowBeforeClear = await this.databaseAdapter.updateAsync(
            queryContext,
            this.entityConfiguration.idField,
            this.entity.getID(),
            { [edge.fieldName]: null } as Partial<TFields>,
            this.entityConfiguration.cacheableNonIDDatabaseColumns,
          );
          if (hasDifferentNonNullField(baseFields, rowBeforeClear)) {
            const priorVersion: Readonly<TFields> = { ...baseFields, ...rowBeforeClear };
            // Read deletion.writeVersions synchronously after the await so concurrent clears on the
            // same row never overwrite each other's recorded versions
            deletion.writeVersions = [...deletion.writeVersions, priorVersion];
            localFieldsToEvict = [baseFields, priorVersion];
          }
        } catch (e) {
          EntityTransactionalQueryContext.clearTransactionalDataLoadersInTree(queryContext);
          throw e;
        }
        this.invalidateFieldsForTransactionOrClearTree(queryContext, localFieldsToEvict);
        this.entityLoaderFactory
          .invalidationUtils()
          .clearNonIDTransactionalDataLoaders(queryContext);
      } finally {
        queryContext.endTreeWrite();
      }
    } else {
      this.invalidateFieldsForTransactionOrClearTree(queryContext, localFieldsToEvict);
    }
  }

  // eslint-disable-next-line no-unused-private-class-members -- called on sibling mutator instances in the cascade
  private async executeDeletionAsync(
    queryContext: EntityTransactionalQueryContext,
    deletion: CascadeDeletion<TFields>,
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

    if (deletion.deletesDatabaseRow) {
      queryContext.assertOpenForPostCommitCallbacks();
      deletion.attemptedPhysicalDelete = true;
      deletion.writeVersions ??= deletion.plannedFields;
      queryContext.beginTreeWrite();
      try {
        try {
          const deletedRow = await this.databaseAdapter.deleteAsync(
            queryContext,
            this.entityConfiguration.idField,
            this.entity.getID(),
            this.entityConfiguration.cacheableNonIDDatabaseColumns,
          );
          const originalFields = this.entity.getAllDatabaseFields();
          if (hasDifferentNonNullField(originalFields, deletedRow)) {
            deletion.writeVersions = [
              ...deletion.writeVersions,
              { ...originalFields, ...deletedRow },
            ];
          }
        } catch (e) {
          EntityTransactionalQueryContext.clearTransactionalDataLoadersInTree(queryContext);
          throw e;
        }
        if (deletion.hasDatabaseManagedInboundEdges) {
          // Clear the live transaction tree at the physical delete boundary so any rows cascaded or
          // nullified by database foreign keys (including rows reloaded or recreated by triggers)
          // are read fresh inside afterDelete and the enclosing transaction
          EntityTransactionalQueryContext.clearTransactionalDataLoadersInTree(queryContext);
        } else {
          this.invalidateFieldsForTransactionOrClearTree(queryContext, deletion.writeVersions);
          this.entityLoaderFactory
            .invalidationUtils()
            .clearNonIDTransactionalDataLoaders(queryContext);
        }
      } finally {
        queryContext.endTreeWrite();
      }
    } else {
      // Logical cache-only cascade: preserve intra-cascade local eviction of the planned copies;
      // post-commit invalidation is published if any physical delete in the plan with declared
      // database-managed inbound edges is attempted
      this.invalidateFieldsForTransactionOrClearTree(queryContext, deletion.plannedFields);
    }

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

    if (this.mutationTriggers.afterCommit?.length) {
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
}

// Allowlist IDs that round-trip losslessly and compare by value in DataLoader and database
// adapters. Fall back to reloading for Date (PostgreSQL timestamptz microseconds), unsafe numbers
// (such as int8 parsed as JS Number or lossy floats), and other non-Buffer object/function IDs.
function canPrimeReturnedIDValue(id: unknown): boolean {
  return typeof id === 'string' || Number.isSafeInteger(id) || Buffer.isBuffer(id);
}
