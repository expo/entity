import assert from 'assert';

import type { EntityQueryContextProvider } from './EntityQueryContextProvider.ts';
import type { DataLoaderMap } from './internal/EntityDataManager.ts';
import { runAllCallbacksAsync } from './internal/promiseUtils.ts';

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
export type ResolvedTransactionConfig = Readonly<
  Pick<TransactionConfig, 'isolationLevel'> &
    Required<Pick<TransactionConfig, 'transactionalDataLoaderMode'>>
>;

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

enum TransactionLifecyclePhase {
  ACTIVE = 0,
  PRE_COMMIT = 1,
  POST_COMMIT = 2,
  ENDED = 3,
}

type TransactionTreeState = {
  invalidationGeneration: number;
  activeWriteCount: number;
  activeSavepointCount: number;
};

/**
 * Entity framework representation of a transactional query execution unit. When supplied
 * to EntityMutator and EntityLoader methods, those methods and their
 * dependent triggers and validators will run within the transaction.
 */
export class EntityTransactionalQueryContext extends EntityQueryContext {
  /**
   * Active nested transactions of this transaction. Each nested context adds itself via
   * `addChildQueryContext` on construction and removes itself via `removeChildQueryContext` when
   * it ends in `runTransactionEndCallbacks`.
   *
   * @internal
   */
  public readonly childQueryContexts: EntityNestedTransactionalQueryContext[] = [];

  private lifecyclePhase: TransactionLifecyclePhase = TransactionLifecyclePhase.ACTIVE;
  private treeState: TransactionTreeState = {
    invalidationGeneration: 0,
    activeWriteCount: 0,
    activeSavepointCount: 0,
  };
  private nestingDepth = 0;
  private pendingCreateInsert: { readonly adapter: object; readonly object: object } | undefined;
  private readonly postCommitInvalidationCallbacks: PostCommitCallback[] = [];
  private readonly postCommitCallbacks: PostCommitCallback[] = [];
  private readonly preCommitCallbacks: { callback: PreCommitCallback; order: number }[] = [];
  private readonly transactionEndCallbacks: (() => void)[] = [];
  private readonly transactionalDataLoaderMaps: Set<DataLoaderMap<any>> = new Set();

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
   * Throws if pre-commit callbacks have already started or the transaction has ended.
   * @param callback - callback to schedule
   * @param order - order in which this should be run relative to other scheduled pre-commit callbacks,
   *                with higher numbers running later than lower numbers.
   */
  public appendPreCommitCallback(callback: PreCommitCallback, order: number): void {
    assert(
      this.lifecyclePhase < TransactionLifecyclePhase.PRE_COMMIT,
      'Cannot schedule a pre-commit callback after pre-commit callbacks have started or the transaction has ended.',
    );
    assert(
      order >= Number.MIN_SAFE_INTEGER && order <= Number.MAX_SAFE_INTEGER,
      `Invalid order specified: ${order}`,
    );
    this.preCommitCallbacks.push({ callback, order });
  }

  /**
   * Schedule a post-commit cache invalidation callback. Invalidations settle before normal
   * post-commit callbacks start so normal callbacks see invalidated caches when invalidation
   * succeeds.
   *
   * When an invalidation callback fails, the other invalidation callbacks and the normal post-commit
   * callbacks still run, so it is possible for normal post-commit callbacks to read stale caches in
   * this case.
   *
   * Throws if post-commit callbacks have already started or the transaction has ended.
   * @param callback - callback to schedule
   */
  public appendPostCommitInvalidationCallback(callback: PostCommitCallback): void {
    this.assertOpenForPostCommitCallbacks();
    this.postCommitInvalidationCallbacks.push(callback);
  }

  /**
   * Schedule a post-commit callback. These run after the outermost transaction commits, even if an
   * outermost post-commit cache invalidation callback fails (in which case it is possible for a
   * cache read inside the callback to observe stale data).
   *
   * Throws if post-commit callbacks have already started or the transaction has ended.
   * @param callback - callback to schedule
   */
  public appendPostCommitCallback(callback: PostCommitCallback): void {
    this.assertOpenForPostCommitCallbacks();
    this.postCommitCallbacks.push(callback);
  }

  /**
   * Assert that this transaction can still accept post-commit callbacks. Used before database
   * writes when post-commit invalidation is registered with a finalized snapshot after the write
   * settles.
   *
   * @internal
   */
  public assertOpenForPostCommitCallbacks(): void {
    assert(
      this.lifecyclePhase < TransactionLifecyclePhase.POST_COMMIT,
      'Cannot schedule a post-commit callback after post-commit callbacks have started or the transaction has ended.',
    );
  }

  /**
   * Track an active nested transaction of this context. Paired with `removeChildQueryContext`,
   * which runs when the nested transaction ends in `runTransactionEndCallbacks`.
   *
   * @internal
   */
  public addChildQueryContext(childQueryContext: EntityNestedTransactionalQueryContext): void {
    this.childQueryContexts.push(childQueryContext);
  }

  /**
   * Remove a nested transaction added by `addChildQueryContext` once it ends.
   *
   * @internal
   */
  public removeChildQueryContext(childQueryContext: EntityNestedTransactionalQueryContext): void {
    const index = this.childQueryContexts.indexOf(childQueryContext);
    if (index !== -1) {
      this.childQueryContexts.splice(index, 1);
    }
  }

  /**
   * Schedule a callback to run when the transaction ends, regardless of whether it commits or rolls back.
   * When the transaction is successful, these run after post-commit callbacks. When the transaction rolls back,
   * these run after the rollback is complete. Use for resource cleanup tied to the transaction's
   * lifetime (e.g. dropping per-transaction in-memory state).
   *
   * Throws if the transaction has already ended.
   * @param callback - synchronous cleanup callback to schedule
   *
   * @internal
   */
  public appendTransactionEndCallback(callback: () => void): void {
    assert(
      this.lifecyclePhase < TransactionLifecyclePhase.ENDED,
      'Cannot schedule a transaction-end callback after the transaction has ended.',
    );
    this.transactionEndCallbacks.push(callback);
  }

  /**
   * Track a live transactional DataLoader map so nested-transaction rollbacks can clear it
   * directly. Paired with `removeTransactionalDataLoaderMap`, and also cleared when the
   * transaction ends in `runTransactionEndCallbacks`.
   *
   * @internal
   */
  public addTransactionalDataLoaderMap(dataLoaders: DataLoaderMap<any>): void {
    this.transactionalDataLoaderMaps.add(dataLoaders);
  }

  /**
   * Stop tracking a transactional DataLoader map added by `addTransactionalDataLoaderMap`.
   *
   * @internal
   */
  public removeTransactionalDataLoaderMap(dataLoaders: DataLoaderMap<any>): void {
    this.transactionalDataLoaderMaps.delete(dataLoaders);
  }

  /**
   * Return a monotonic counter that advances whenever any transactional write, savepoint,
   * DataLoader invalidation, or tree-wide clear runs in this transaction tree.
   *
   * @internal
   */
  public getTreeInvalidationGeneration(): number {
    return this.treeState.invalidationGeneration;
  }

  /**
   * Advance the transaction tree's invalidation counter so in-flight writes detect concurrent
   * invalidations, mutations, or rollbacks before priming.
   *
   * @internal
   */
  public bumpTreeInvalidationGeneration(): void {
    this.treeState.invalidationGeneration++;
  }

  /**
   * Record the start of a transactional database write in this transaction tree, advancing the
   * invalidation generation and reporting whether another write is already in flight. Pair with
   * `endTreeWrite` in a `finally` block after transactional invalidation or tree cleanup completes.
   *
   * @internal
   */
  public beginTreeWrite(): { generation: number; hadOverlapAtStart: boolean } {
    this.treeState.invalidationGeneration++;
    const hadOverlapAtStart = this.treeState.activeWriteCount > 0;
    this.treeState.activeWriteCount++;
    return { generation: this.treeState.invalidationGeneration, hadOverlapAtStart };
  }

  /**
   * Release a transactional database write recorded by `beginTreeWrite`.
   *
   * @internal
   */
  public endTreeWrite(): void {
    this.treeState.activeWriteCount--;
  }

  /**
   * Mark the next synchronous `EntityDatabaseAdapter.insertAsync` invocation on this context for
   * `(adapter, object)` as already tracked by `AuthorizationResultBasedCreateMutator`'s
   * `beginTreeWrite`, or pass `undefined` to clear any unconsumed marker.
   *
   * @internal
   */
  public setPendingCreateInsert(
    pending: { readonly adapter: object; readonly object: object } | undefined,
  ): void {
    this.pendingCreateInsert = pending;
  }

  /**
   * Consume the marker set by `setPendingCreateInsert` if it matches both `adapter` and `object`.
   * Returns `true` when the insert is already tracked by the create mutator, or `false` for
   * direct or reentrant adapter inserts (leaving any unmatched marker intact).
   *
   * @internal
   */
  public consumePendingCreateInsert(adapter: object, object: object): boolean {
    if (
      this.pendingCreateInsert === undefined ||
      this.pendingCreateInsert.adapter !== adapter ||
      this.pendingCreateInsert.object !== object
    ) {
      return false;
    }
    this.pendingCreateInsert = undefined;
    return true;
  }

  /**
   * Record the start of a nested savepoint in this transaction tree and advance the invalidation
   * generation. Pair with `endTreeSavepoint` in a `finally` block after rollback cleanup completes.
   *
   * @internal
   */
  public beginTreeSavepoint(): void {
    this.treeState.invalidationGeneration++;
    this.treeState.activeSavepointCount++;
  }

  /**
   * Release a nested savepoint recorded by `beginTreeSavepoint`.
   *
   * @internal
   */
  public endTreeSavepoint(): void {
    this.treeState.activeSavepointCount--;
  }

  /**
   * Share `parentQueryContext`'s transaction-tree state and record this context's nesting depth.
   */
  protected attachToParentTreeState(parentQueryContext: EntityTransactionalQueryContext): void {
    this.treeState = parentQueryContext.treeState;
    this.nestingDepth = parentQueryContext.nestingDepth + 1;
  }

  /**
   * Return whether any savepoint outside this context's own ancestor chain is currently active or
   * rolling back in the transaction tree.
   *
   * @internal
   */
  public hasActiveOtherSavepoint(): boolean {
    return this.treeState.activeSavepointCount > this.nestingDepth;
  }

  /**
   * Clear every live transactional DataLoader map in the transaction tree containing
   * `queryContext`. Called on nested-transaction rollbacks, write or cleanup failures, and
   * database-managed cascade boundaries so surviving contexts do not retain stale reads.
   *
   * @internal
   */
  public static clearTransactionalDataLoadersInTree(
    queryContext: EntityTransactionalQueryContext,
  ): void {
    let root: EntityTransactionalQueryContext = queryContext;
    while (root.isInNestedTransaction()) {
      root = root.parentQueryContext;
    }
    root.bumpTreeInvalidationGeneration();
    const stack: EntityTransactionalQueryContext[] = [root];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const dataLoaderMap of current.transactionalDataLoaderMaps) {
        for (const dataLoader of dataLoaderMap.values()) {
          dataLoader.clearAll();
        }
      }
      stack.push(...current.childQueryContexts);
    }
  }

  /**
   * @internal
   */
  public runTransactionEndCallbacks(): void {
    this.lifecyclePhase = TransactionLifecyclePhase.ENDED;
    // Drop any unrun callbacks (for example, after a rollback) so ended contexts never retain them
    this.preCommitCallbacks.length = 0;
    this.postCommitInvalidationCallbacks.length = 0;
    this.postCommitCallbacks.length = 0;
    const callbacks = this.transactionEndCallbacks.splice(0);
    try {
      for (const callback of callbacks) {
        callback();
      }
    } finally {
      this.transactionalDataLoaderMaps.clear();
    }
  }

  /**
   * @internal
   */
  public async runPreCommitCallbacksAsync(): Promise<void> {
    assert(
      this.lifecyclePhase < TransactionLifecyclePhase.PRE_COMMIT,
      'Pre-commit callbacks have already started or the transaction has ended.',
    );
    this.lifecyclePhase = TransactionLifecyclePhase.PRE_COMMIT;
    const callbacks = this.preCommitCallbacks
      .splice(0)
      .sort((a, b) => a.order - b.order)
      .map((c) => c.callback);

    for (const callback of callbacks) {
      await callback(this);
    }
  }

  /**
   * @internal
   */
  public async runPostCommitCallbacksAsync(): Promise<void> {
    assert(
      this.lifecyclePhase < TransactionLifecyclePhase.POST_COMMIT,
      'Post-commit callbacks have already started or the transaction has ended.',
    );
    this.lifecyclePhase = TransactionLifecyclePhase.POST_COMMIT;

    const invalidationCallbacks = this.postCommitInvalidationCallbacks.splice(0);
    const postCommitCallbacks = this.postCommitCallbacks.splice(0);
    await this.executePostCommitCallbacksAsync(invalidationCallbacks, postCommitCallbacks);
  }

  /**
   * @internal
   */
  protected async executePostCommitCallbacksAsync(
    invalidationCallbacks: readonly PostCommitCallback[],
    postCommitCallbacks: readonly PostCommitCallback[],
  ): Promise<void> {
    let firstFailure: { error: unknown } | undefined;
    try {
      // Wait for every invalidation callback to settle before running post-commit callbacks or
      // rejecting so no sibling invalidation or DataLoader cleanup stays in flight
      await runAllCallbacksAsync(invalidationCallbacks);
    } catch (e) {
      firstFailure = { error: e };
    }

    // Run regular post-commit callbacks even when cache invalidation fails, since the database
    // transaction has already committed and side effects like afterCommit triggers still apply
    try {
      await runAllCallbacksAsync(postCommitCallbacks);
    } catch (e) {
      firstFailure ??= { error: e };
    }

    if (firstFailure) {
      throw firstFailure.error;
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
    this.attachToParentTreeState(parentQueryContext);
    // Register on the parent so transactional invalidation traverses active nested contexts;
    // removed in runTransactionEndCallbacks when this nested transaction ends
    parentQueryContext.addChildQueryContext(this);
  }

  override isInNestedTransaction(): this is EntityNestedTransactionalQueryContext {
    return true;
  }

  public override runTransactionEndCallbacks(): void {
    try {
      super.runTransactionEndCallbacks();
    } finally {
      // Detach this nested context from its parent (matching addChildQueryContext in the
      // constructor) even if a transaction-end callback throws, so ended nested contexts do not
      // accumulate on a long-lived parent transaction or get traversed during later invalidations
      this.parentQueryContext.removeChildQueryContext(this);
    }
  }

  /**
   * The behavior of callbacks for nested transactions differs from top-level transactions.
   * - Post-commit (non-invalidation) callbacks are transferred to the parent so they run only
   *   when the outermost transaction commits, since they often have side effects that must not
   *   run if an enclosing transaction rolls back.
   * - Invalidation callbacks are both transferred to the parent (accumulating upward so the
   *   outermost commit invalidates external caches) and run immediately when the nested
   *   transaction commits, so transactional DataLoader caches stay consistent regardless of DBMS
   *   isolation semantics. See the note in `AuthorizationResultBasedBaseMutator` for details.
   *
   * @internal
   */
  protected override async executePostCommitCallbacksAsync(
    invalidationCallbacks: readonly PostCommitCallback[],
    postCommitCallbacks: readonly PostCommitCallback[],
  ): Promise<void> {
    // Transfer queued callbacks to the parent before running nested invalidations so that once
    // the savepoint releases, a transient invalidation error cannot drop them. The parent runs and
    // clears them on commit (in runPostCommitCallbacksAsync) or clears them on rollback (in
    // runTransactionEndCallbacks).
    for (const callback of invalidationCallbacks) {
      this.parentQueryContext.appendPostCommitInvalidationCallback(callback);
    }
    for (const callback of postCommitCallbacks) {
      this.parentQueryContext.appendPostCommitCallback(callback);
    }
    await runAllCallbacksAsync(invalidationCallbacks);
  }
}
