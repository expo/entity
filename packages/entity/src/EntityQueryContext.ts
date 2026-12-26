import assert from 'assert';

import type { EntityQueryContextProvider } from './EntityQueryContextProvider.ts';
import { settleAllOrRethrowFirstAsync } from './internal/promiseUtils.ts';

export type PostCommitCallback = (...args: any) => Promise<any>;
export type PreCommitCallback = (
  queryContext: EntityTransactionalQueryContext,
  ...args: any
) => Promise<any>;

/**
 * Database transaction isolation level. Controls the visibility of changes made by
 * concurrent transactions, trading off between consistency and performance.
 */
export enum TransactionIsolationLevel {
  /**
   * Each statement sees only data committed before it began. Default for most databases.
   */
  READ_COMMITTED = 'READ_COMMITTED',

  /**
   * All statements in the transaction see the same snapshot taken at the start of the transaction.
   */
  REPEATABLE_READ = 'REPEATABLE_READ',

  /**
   * Transactions execute as if they were run one at a time. Strongest guarantee but lowest throughput.
   */
  SERIALIZABLE = 'SERIALIZABLE',
}

/**
 * Controls DataLoader behavior within a transaction.
 */
export enum TransactionalDataLoaderMode {
  /**
   * Default mode where DataLoader is fully enabled, providing both batching and caching benefits within the transaction.
   */
  ENABLED = 'ENABLED',

  /**
   * DataLoader is enabled for batching queries together but does not cache results. Use this mode when you want to benefit from batching but need to ensure that each load reflects the most current database state, even within the same transaction.
   */
  ENABLED_BATCH_ONLY = 'ENABLED_BATCH_ONLY',

  /**
   * DataLoader is completely disabled for the transaction. Each load will directly query the database without any batching or caching. Use this mode when you need to ensure that every load reflects the most current database state and are not concerned about the performance benefits of batching or caching within the transaction.
   */
  DISABLED = 'DISABLED',
}

/**
 * Configuration options for running a transaction. This includes the isolation level and DataLoader mode for the transaction.
 */
export type TransactionConfig = {
  /**
   * Transaction isolation level. When omitted, the database default is used (typically READ_COMMITTED).
   */
  isolationLevel?: TransactionIsolationLevel;
  /**
   * DataLoader mode for the transaction. When omitted, defaults to ENABLED.
   */
  transactionalDataLoaderMode?: TransactionalDataLoaderMode;
};

/**
 * Resolved transaction configuration with all default values filled in.
 * This is the configuration that is actually used for a transaction after applying defaults.
 */
export type ResolvedTransactionConfig = Pick<TransactionConfig, 'isolationLevel'> &
  Required<Pick<TransactionConfig, 'transactionalDataLoaderMode'>>;

/**
 * Entity framework representation of transactional and non-transactional database
 * query execution units.
 *
 * The behavior of EntityMutator and EntityLoader
 * differs when in a transactional context.
 */
export abstract class EntityQueryContext {
  constructor(private readonly queryInterface: any) {}

  abstract isInTransaction(): this is EntityTransactionalQueryContext;

  getQueryInterface(): any {
    return this.queryInterface;
  }

  abstract runInTransactionIfNotInTransactionAsync<T>(
    transactionScope: (queryContext: EntityTransactionalQueryContext) => Promise<T>,
    transactionConfig?: TransactionConfig,
  ): Promise<T>;
}

/**
 * Entity framework representation of a non-transactional query execution unit.
 * When supplied to EntityMutator and EntityLoader methods, they will be
 * run independently of any running transaction (though mutations start their own
 * independent transactions internally when not being run in a transaction).
 */
export class EntityNonTransactionalQueryContext extends EntityQueryContext {
  constructor(
    queryInterface: any,
    private readonly entityQueryContextProvider: EntityQueryContextProvider,
  ) {
    super(queryInterface);
  }

  override isInTransaction(): this is EntityTransactionalQueryContext {
    return false;
  }

  async runInTransactionIfNotInTransactionAsync<T>(
    transactionScope: (queryContext: EntityTransactionalQueryContext) => Promise<T>,
    transactionConfig?: TransactionConfig,
  ): Promise<T> {
    return await this.entityQueryContextProvider.runInTransactionAsync(
      transactionScope,
      transactionConfig,
    );
  }
}

/**
 * Entity framework representation of a transactional query execution unit. When supplied
 * to EntityMutator and EntityLoader methods, those methods and their
 * dependent triggers and validators will run within the transaction.
 */
export class EntityTransactionalQueryContext extends EntityQueryContext {
  /**
   * Nested transactions of this transaction that have not ended.
   *
   * @internal
   */
  public readonly childQueryContexts: EntityNestedTransactionalQueryContext[] = [];

  private readonly postCommitInvalidationCallbacks: PostCommitCallback[] = [];
  private readonly postCommitCallbacks: PostCommitCallback[] = [];

  // sorted by order, then by when each was scheduled
  private readonly preCommitCallbacks: { callback: PreCommitCallback; order: number }[] = [];

  private readonly transactionEndCallbacks: (() => void)[] = [];

  constructor(
    queryInterface: any,
    private readonly entityQueryContextProvider: EntityQueryContextProvider,
    /**
     * @internal
     */
    readonly transactionId: string,
    public readonly transactionConfig: ResolvedTransactionConfig,
  ) {
    super(queryInterface);
  }

  /**
   * DataLoader mode for this transaction set at time of transaction creation, controlling DataLoader caching and batching behavior within the transaction.
   */
  get transactionalDataLoaderMode(): TransactionalDataLoaderMode {
    return this.transactionConfig.transactionalDataLoaderMode;
  }

  /**
   * Transaction isolation level for this transaction set at time of transaction creation.
   * This controls the visibility of changes made by concurrent transactions.
   * When undefined, the database default isolation level is used (typically READ_COMMITTED).
   */
  get isolationLevel(): TransactionIsolationLevel | undefined {
    return this.transactionConfig.isolationLevel;
  }

  /**
   * Schedule a pre-commit callback. These run one at a time within the transaction right before it
   * is committed, in ascending order. Callbacks with the same order run in the order they were scheduled.
   *
   * A running pre-commit callback can schedule more pre-commit callbacks, which take their place by
   * order among the callbacks that have not run yet.
   * @param callback - callback to schedule
   * @param order - order in which this should be run relative to other scheduled pre-commit callbacks,
   *                with higher numbers running later than lower numbers.
   */
  public appendPreCommitCallback(callback: PreCommitCallback, order: number): void {
    assert(
      order >= Number.MIN_SAFE_INTEGER && order <= Number.MAX_SAFE_INTEGER,
      `Invalid order specified: ${order}`,
    );
    const insertionIndex =
      this.preCommitCallbacks.findLastIndex((scheduled) => scheduled.order <= order) + 1;
    this.preCommitCallbacks.splice(insertionIndex, 0, { callback, order });
  }

  /**
   * Schedule a post-commit cache invalidation callback. These are run before normal
   * post-commit callbacks in order to have cache consistency in normal post-commit callbacks.
   *
   * When an invalidation callback fails, the other invalidation callbacks and the normal post-commit
   * callbacks still run, so normal post-commit callbacks can read stale caches in this case. The error
   * surfaces as described in `appendPostCommitCallback`.
   * @param callback - callback to schedule
   */
  public appendPostCommitInvalidationCallback(callback: PostCommitCallback): void {
    this.postCommitInvalidationCallbacks.push(callback);
  }

  /**
   * Schedule a post-commit callback. These will be run after the transaction has
   * been committed.
   *
   * When a post-commit callback fails, the others still run and the transaction stays committed. The
   * call that ran the transaction rejects with the first error after every callback has settled.
   *
   * A running post-commit callback can schedule more callbacks on the outermost transaction, which
   * runs them too. Callbacks scheduled on a transaction that has ended, such as the nested
   * transaction that a callback came from, never run.
   * @param callback - callback to schedule
   */
  public appendPostCommitCallback(callback: PostCommitCallback): void {
    this.postCommitCallbacks.push(callback);
  }

  /**
   * Schedule a callback to run when the transaction ends, regardless of whether it commits or rolls back.
   * When the transaction is successful, these run after post-commit callbacks. When the transaction rolls back,
   * these run after the rollback is complete. Use for resource cleanup tied to the transaction's
   * lifetime (e.g. dropping per-transaction in-memory state).
   * @param callback - synchronous cleanup callback to schedule
   *
   * @internal
   */
  public appendTransactionEndCallback(callback: () => void): void {
    this.transactionEndCallbacks.push(callback);
  }

  /**
   * @internal
   */
  public runTransactionEndCallbacks(): void {
    const callbacks = [...this.transactionEndCallbacks];
    this.transactionEndCallbacks.length = 0;
    for (const callback of callbacks) {
      callback();
    }
  }

  /**
   * @internal
   */
  public async runPreCommitCallbacksAsync(): Promise<void> {
    // Take one callback at a time since a running callback can schedule more
    while (this.preCommitCallbacks.length > 0) {
      const { callback } = this.preCommitCallbacks.shift()!;
      await callback(this);
    }
  }

  /**
   * @internal
   */
  public async runPostCommitCallbacksAsync(): Promise<void> {
    let hasError = false;
    let firstError: unknown;
    // Repeat until both lists are empty since a running callback can schedule more
    while (this.postCommitInvalidationCallbacks.length > 0 || this.postCommitCallbacks.length > 0) {
      const callbacks =
        this.postCommitInvalidationCallbacks.length > 0
          ? this.postCommitInvalidationCallbacks.splice(0)
          : this.postCommitCallbacks.splice(0);
      try {
        // Call each callback in an async function so that a synchronous throw becomes a rejection
        await settleAllOrRethrowFirstAsync(callbacks.map(async (callback) => await callback()));
      } catch (e) {
        if (!hasError) {
          hasError = true;
          firstError = e;
        }
      }
    }
    if (hasError) {
      throw firstError;
    }
  }

  override isInTransaction(): this is EntityTransactionalQueryContext {
    return true;
  }

  isInNestedTransaction(): this is EntityNestedTransactionalQueryContext {
    return false;
  }

  async runInTransactionIfNotInTransactionAsync<T>(
    transactionScope: (queryContext: EntityTransactionalQueryContext) => Promise<T>,
    transactionConfig?: TransactionConfig,
  ): Promise<T> {
    assert(
      transactionConfig === undefined,
      'Should not pass transactionConfig to a nested transaction',
    );
    return await transactionScope(this);
  }

  async runInNestedTransactionAsync<T>(
    transactionScope: (innerQueryContext: EntityTransactionalQueryContext) => Promise<T>,
  ): Promise<T> {
    return await this.entityQueryContextProvider.runInNestedTransactionAsync(
      this,
      transactionScope,
    );
  }
}

/**
 * Entity framework representation of a nested transactional query execution unit. When supplied
 * to EntityMutator and EntityLoader methods, those methods and their
 * dependent triggers and validators will run within the nested transaction.
 *
 * This exists to forward post-commit callbacks to the parent query context but only after
 * successful commit of the nested transaction.
 */
export class EntityNestedTransactionalQueryContext extends EntityTransactionalQueryContext {
  private readonly postCommitInvalidationCallbacksToTransfer: PostCommitCallback[] = [];
  private readonly postCommitCallbacksToTransfer: PostCommitCallback[] = [];

  constructor(
    queryInterface: any,
    /**
     * @internal
     */
    readonly parentQueryContext: EntityTransactionalQueryContext,
    entityQueryContextProvider: EntityQueryContextProvider,
    transactionId: string,
    transactionConfig: ResolvedTransactionConfig,
  ) {
    super(queryInterface, entityQueryContextProvider, transactionId, transactionConfig);
    const siblingQueryContexts = parentQueryContext.childQueryContexts;
    siblingQueryContexts.push(this);
    this.appendTransactionEndCallback(() => {
      const index = siblingQueryContexts.indexOf(this);
      if (index !== -1) {
        siblingQueryContexts.splice(index, 1);
      }
    });
  }

  override isInNestedTransaction(): this is EntityNestedTransactionalQueryContext {
    return true;
  }

  public override appendPostCommitCallback(callback: PostCommitCallback): void {
    // explicitly do not add to the super-class's post-commit callbacks
    // instead, we will add them to the parent transaction's post-commit callbacks
    // after the nested transaction has been committed
    this.postCommitCallbacksToTransfer.push(callback);
  }

  public override appendPostCommitInvalidationCallback(callback: PostCommitCallback): void {
    super.appendPostCommitInvalidationCallback(callback);
    this.postCommitInvalidationCallbacksToTransfer.push(callback);
  }

  /**
   * The behavior of callbacks for nested transactions are a bit different than for normal
   * transactions.
   * - Post-commit (non-invalidation) callbacks are run at the end of the outermost transaction
   *   since they often contain side-effects that only should run if the transaction doesn't roll back.
   *   The outermost transaction has the final say on the commit state of itself and all sub-transactions.
   * - Invalidation callbacks are run at the end of the nested transaction and also transferred to the
   *   parent transaction to be run at the end of it (and recurse upwards, accumulating invalidations).
   *   This is to ensure the dataloader cache is never stale no matter the DBMS transaction isolation
   *   semantics. See the note in `AuthorizationResultBasedBaseMutator` for more details.
   *
   * @internal
   */
  public override async runPostCommitCallbacksAsync(): Promise<void> {
    try {
      // run the post-commit callbacks for the nested transaction now
      // (this technically also would run regular post-commit callbacks, but they are empty)
      await super.runPostCommitCallbacksAsync();
    } finally {
      // Transfer the callbacks even when an invalidation fails, since the parent transaction can
      // catch the error and commit the nested transaction's changes. Transfer them last to include
      // callbacks that the invalidations schedule.
      for (const callback of this.postCommitInvalidationCallbacksToTransfer.splice(0)) {
        this.parentQueryContext.appendPostCommitInvalidationCallback(callback);
      }
      for (const callback of this.postCommitCallbacksToTransfer.splice(0)) {
        this.parentQueryContext.appendPostCommitCallback(callback);
      }
    }
  }
}
