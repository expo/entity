import DataLoader from 'dataloader';
import { AsyncLocalStorage } from 'node:async_hooks';

import type { EntityDatabaseAdapter } from '../EntityDatabaseAdapter.ts';
import type { EntityQueryContext, EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import { TransactionalDataLoaderMode } from '../EntityQueryContext.ts';
import type { EntityQueryContextProvider } from '../EntityQueryContextProvider.ts';
import {
  timeAndLogLoadMapEventAsync,
  timeAndLogLoadOneEventAsync,
} from '../metrics/EntityMetricsUtils.ts';
import type { IEntityMetricsAdapter } from '../metrics/IEntityMetricsAdapter.ts';
import {
  EntityMetricsLoadType,
  IncrementLoadCountEventType,
} from '../metrics/IEntityMetricsAdapter.ts';
import { computeIfAbsent } from '../utils/collections/maps.ts';
import type {
  EntityLoadKeyValuePair,
  IEntityLoadKey,
  IEntityLoadValue,
} from './EntityLoadInterfaces.ts';
import { EntityLoadMethodType } from './EntityLoadInterfaces.ts';
import type { ReadThroughEntityCache } from './ReadThroughEntityCache.ts';
import type { SerializedSingleFieldValueHolder } from './SingleFieldHolder.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from './SingleFieldHolder.ts';

/**
 * @internal
 */
export type DataLoaderMap<TFields extends Record<string, any>> = Map<
  string,
  DataLoader<unknown, readonly Readonly<TFields>[]>
>;

type ScopedInsertedRowPayload = {
  readonly dataManager: EntityDataManager<any, any>;
  readonly queryContext: EntityTransactionalQueryContext;
  readonly idFieldKey: string;
  readonly serializedID: SerializedSingleFieldValueHolder;
  readonly row: Readonly<Record<string, any>> | undefined;
  readonly expectedGeneration: number;
};

// Small mutable holder stored in AsyncLocalStorage so detaching `payload = undefined` releases
// references to the row, manager, and transaction immediately even if an async descendant retains
// the AsyncLocalStorage snapshot
type ScopedInsertedRowHolder = {
  payload: ScopedInsertedRowPayload | undefined;
};

// Isolate one-shot post-insert loads to the creating async call chain so unrelated parallel loads
// in the same or another transaction never observe or consume them
const scopedInsertedRowStorage = new AsyncLocalStorage<ScopedInsertedRowHolder>();
let activeScopedInsertedRowCount = 0;

/**
 * A data manager is responsible for orchestrating multiple sources of entity
 * data including local caches, EntityCacheAdapter, and EntityDatabaseAdapter.
 *
 * It is also responsible for invalidating all sources of data when mutated using EntityMutator.
 *
 * @internal
 */
export class EntityDataManager<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> {
  // map from (load method type + data manager data loader key) to dataloader
  private readonly dataLoaders: DataLoaderMap<TFields> = new Map();

  // Temporary batch-only DataLoaders used during runWithoutCacheReadsAsync so cached entries in
  // dataLoaders stay intact while recovery reads directly from the database
  private cacheBypassState:
    | { activeScopeCount: number; dataLoaders: DataLoaderMap<TFields> }
    | undefined;

  // map from transaction id to dataloader map
  private readonly transactionalDataLoaders: Map<string, DataLoaderMap<TFields>> = new Map();

  constructor(
    private readonly databaseAdapter: EntityDatabaseAdapter<TFields, TIDField>,
    private readonly entityCache: ReadThroughEntityCache<TFields, TIDField>,
    private readonly queryContextProvider: EntityQueryContextProvider,
    private readonly metricsAdapter: IEntityMetricsAdapter,
    private readonly entityClassName: string,
  ) {}

  private static getDataLoaderKey<
    TFields extends Record<string, any>,
    TIDField extends keyof TFields,
  >(key: IEntityLoadKey<TFields, TIDField, any, any>): string {
    return key.getLoadMethodType() + key.getDataManagerDataLoaderKey();
  }

  /**
   * Run `fn` while non-transactional loads of this table use temporary batch-only DataLoaders that
   * read directly from the database instead of cached entries. Existing DataLoaders and their
   * cached entries stay intact until invalidated explicitly.
   *
   * @internal
   */
  public async runWithoutCacheReadsAsync<T>(fn: () => Promise<T>): Promise<T> {
    this.cacheBypassState ??= { activeScopeCount: 0, dataLoaders: new Map() };
    const bypassState = this.cacheBypassState;
    bypassState.activeScopeCount++;
    try {
      return await fn();
    } finally {
      bypassState.activeScopeCount--;
      if (bypassState.activeScopeCount === 0) {
        this.cacheBypassState = undefined;
      }
    }
  }

  /**
   * Run `fn` while a single-ID transactional load in the same async call chain for `idField = id`
   * in `queryContext` is handled as a create's post-insert lookup. When `row` is provided,
   * `row[idField]` equals `id`, `expectedGeneration` still matches, and no other savepoint is
   * active, the load serves `row` without querying the database or touching external caches (and
   * primes the transaction's ID DataLoader only in `TransactionalDataLoaderMode.ENABLED`).
   * Otherwise, any entry memoized for `id` in the creating context's transactional DataLoader is
   * cleared right before the fallback lookup so the reload reads fresh database state.
   *
   * @internal
   */
  public async runWithInsertedRowAsync<T>(
    queryContext: EntityTransactionalQueryContext,
    idField: TIDField,
    id: TFields[TIDField],
    row: Readonly<TFields> | undefined,
    expectedGeneration: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    const reusableRow =
      row !== undefined &&
      !Number.isNaN(id) &&
      SingleFieldValueHolder.areValuesEqual(row[idField], id)
        ? row
        : undefined;
    const holder: ScopedInsertedRowHolder = {
      payload: {
        dataManager: this,
        queryContext,
        idFieldKey: String(idField),
        serializedID: SingleFieldValueHolder.serializeValue(id),
        row: reusableRow,
        expectedGeneration,
      },
    };
    activeScopedInsertedRowCount++;
    try {
      return await scopedInsertedRowStorage.run(holder, fn);
    } finally {
      holder.payload = undefined;
      activeScopedInsertedRowCount--;
    }
  }

  private getDataLoaderForLoadKey<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(key: TLoadKey): DataLoader<TSerializedLoadValue, readonly Readonly<TFields>[]> {
    const isBypassingCache = this.cacheBypassState !== undefined;
    const dataLoaders = this.cacheBypassState?.dataLoaders ?? this.dataLoaders;
    return computeIfAbsent(dataLoaders, EntityDataManager.getDataLoaderKey(key), () => {
      return new DataLoader(
        EntityDataManager.createBatchLoadFn(key, (values) =>
          this.loadManyForNonTransactionalDataLoaderAsync(key, values, isBypassingCache),
        ),
        {
          cache: !isBypassingCache,
        },
      );
    });
  }

  private async loadManyForNonTransactionalDataLoaderAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    values: readonly TLoadValue[],
    isBypassingCache: boolean,
  ): Promise<ReadonlyMap<TLoadValue, readonly Readonly<TFields>[]>> {
    const fetchManyAsync = async (
      fetcherValues: readonly TLoadValue[],
    ): Promise<ReadonlyMap<TLoadValue, readonly Readonly<TFields>[]>> => {
      this.metricsAdapter.incrementDataManagerLoadCount({
        type: IncrementLoadCountEventType.DATABASE,
        isInTransaction: false,
        fieldValueCount: fetcherValues.length,
        entityClassName: this.entityClassName,
        loadType: key.getLoadMethodType(),
      });
      return await this.databaseAdapter.fetchManyWhereAsync(
        this.queryContextProvider.getQueryContext(),
        key,
        fetcherValues,
      );
    };

    if (isBypassingCache) {
      return await fetchManyAsync(values);
    }

    this.metricsAdapter.incrementDataManagerLoadCount({
      type: IncrementLoadCountEventType.CACHE,
      isInTransaction: false,
      fieldValueCount: values.length,
      entityClassName: this.entityClassName,
      loadType: key.getLoadMethodType(),
    });

    return await this.entityCache.readManyThroughAsync(key, values, fetchManyAsync);
  }

  private getTransactionalDataLoaderForLoadKey<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    queryContext: EntityTransactionalQueryContext,
    key: TLoadKey,
  ): DataLoader<TSerializedLoadValue, readonly Readonly<TFields>[]> {
    const dataLoaderMapForTransaction = computeIfAbsent(
      this.transactionalDataLoaders,
      queryContext.transactionId,
      () => {
        const dataLoaders: DataLoaderMap<TFields> = new Map();
        queryContext.addTransactionalDataLoaderMap(dataLoaders);
        queryContext.appendTransactionEndCallback(() => {
          queryContext.removeTransactionalDataLoaderMap(dataLoaders);
          this.transactionalDataLoaders.delete(queryContext.transactionId);
        });
        return dataLoaders;
      },
    );
    return computeIfAbsent(
      dataLoaderMapForTransaction,
      EntityDataManager.getDataLoaderKey(key),
      () => {
        return new DataLoader(
          EntityDataManager.createBatchLoadFn(key, (values) =>
            this.loadManyForTransactionalDataLoaderAsync(queryContext, key, values),
          ),
          {
            // only cache if transactional dataloader caching is enabled for the transactional query context
            cache: queryContext.transactionalDataLoaderMode === TransactionalDataLoaderMode.ENABLED,
          },
        );
      },
    );
  }

  private static createBatchLoadFn<
    TFields extends Record<string, any>,
    TIDField extends keyof TFields,
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    key: TLoadKey,
    loadManyAsync: (
      values: readonly TLoadValue[],
    ) => Promise<ReadonlyMap<TLoadValue, readonly Readonly<TFields>[]>>,
  ): (
    serializedLoadValues: readonly TSerializedLoadValue[],
  ) => Promise<readonly (readonly Readonly<TFields>[])[]> {
    return async (
      serializedLoadValues: readonly TSerializedLoadValue[],
    ): Promise<readonly (readonly Readonly<TFields>[])[]> => {
      // Deduplicate batch keys because clearing a queued key before dispatch lets DataLoader
      // enqueue it again in the same batch
      const uniqueSerializedLoadValues = deduplicateValues(serializedLoadValues);
      const uniqueValues = uniqueSerializedLoadValues.map((serializedLoadValue) =>
        key.deserializeLoadValue(serializedLoadValue),
      );
      const objectMap = await loadManyAsync(uniqueValues);
      if (uniqueSerializedLoadValues === serializedLoadValues) {
        return uniqueValues.map((value) => objectMap.get(value) ?? []);
      }
      const resultsBySerialized = new Map<TSerializedLoadValue, readonly Readonly<TFields>[]>();
      for (let i = 0; i < uniqueValues.length; i++) {
        resultsBySerialized.set(
          uniqueSerializedLoadValues[i]!,
          objectMap.get(uniqueValues[i]!) ?? [],
        );
      }
      return serializedLoadValues.map((serializedLoadValue) =>
        resultsBySerialized.get(serializedLoadValue)!,
      );
    };
  }

  private async loadManyForTransactionalDataLoaderAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    queryContext: EntityTransactionalQueryContext,
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<ReadonlyMap<TLoadValue, readonly Readonly<TFields>[]>> {
    this.metricsAdapter.incrementDataManagerLoadCount({
      type: IncrementLoadCountEventType.DATABASE,
      isInTransaction: true,
      fieldValueCount: values.length,
      entityClassName: this.entityClassName,
      loadType: key.getLoadMethodType(),
    });
    return await this.databaseAdapter.fetchManyWhereAsync(queryContext, key, values);
  }

  /**
   * Load many objects through read-through dataloader (batcher) and cache (optional).
   *
   * @param queryContext - query context in which to perform the load
   * @param key - load key being queried
   * @param values - load values being queried for the key
   * @returns map from load value to objects that match the query for that load value
   */
  async loadManyEqualingAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    queryContext: EntityQueryContext,
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<ReadonlyMap<TLoadValue, readonly Readonly<TFields>[]>> {
    return await timeAndLogLoadMapEventAsync(
      this.metricsAdapter,
      EntityMetricsLoadType.LOAD_MANY,
      this.entityClassName,
      queryContext,
    )(this.loadManyEqualingInternalAsync(queryContext, key, values));
  }

  private async loadManyEqualingInternalAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    queryContext: EntityQueryContext,
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<ReadonlyMap<TLoadValue, readonly Readonly<TFields>[]>> {
    key.validateRuntimeLoadValuesForDataManagerDataLoader(values, this.entityClassName);

    if (activeScopedInsertedRowCount > 0 && queryContext.isInTransaction()) {
      const scopedOutcome = this.consumeScopedInsertedRow(queryContext, key, values);
      if (scopedOutcome?.status === 'use') {
        if (queryContext.transactionalDataLoaderMode === TransactionalDataLoaderMode.ENABLED) {
          this.getTransactionalDataLoaderForLoadKey(queryContext, key).prime(
            scopedOutcome.serializedValue,
            [scopedOutcome.row],
          );
        }
        const mapToReturn = key.vendNewLoadValueMap<readonly Readonly<TFields>[]>();
        mapToReturn.set(values[0]!, [scopedOutcome.row]);
        return mapToReturn;
      }
      if (scopedOutcome?.status === 'reload') {
        // Clear any entry memoized for this ID after the create's initial eviction so the
        // fallback reload reads fresh database state
        this.transactionalDataLoaders
          .get(queryContext.transactionId)
          ?.get(EntityDataManager.getDataLoaderKey(key))
          ?.clear(scopedOutcome.serializedValue);
      }
    }

    if (
      queryContext.isInTransaction() &&
      queryContext.transactionalDataLoaderMode === TransactionalDataLoaderMode.DISABLED
    ) {
      this.metricsAdapter.incrementDataManagerLoadCount({
        type: IncrementLoadCountEventType.DATABASE,
        isInTransaction: true,
        fieldValueCount: values.length,
        entityClassName: this.entityClassName,
        loadType: key.getLoadMethodType(),
      });
      return await this.databaseAdapter.fetchManyWhereAsync(queryContext, key, values);
    }

    this.metricsAdapter.incrementDataManagerLoadCount({
      type: IncrementLoadCountEventType.DATALOADER,
      isInTransaction: queryContext.isInTransaction(),
      fieldValueCount: values.length,
      entityClassName: this.entityClassName,
      loadType: key.getLoadMethodType(),
    });
    const dataLoader = queryContext.isInTransaction()
      ? this.getTransactionalDataLoaderForLoadKey(queryContext, key)
      : this.getDataLoaderForLoadKey(key);

    const mapToReturn = key.vendNewLoadValueMap<readonly Readonly<TFields>[]>();

    // Skip Promise.allSettled and intermediate arrays when loading a single value, the common case
    if (values.length === 1) {
      const value = values[0]!;
      mapToReturn.set(value, await dataLoader.load(key.serializeLoadValue(value)));
      return mapToReturn;
    }

    // Serialize all values before loading any so that a serialization error leaves no load unawaited
    const serializedValues = values.map((value) => key.serializeLoadValue(value));

    // Wait for all loads to settle, even when one fails, so that none is still in flight when this
    // call rejects. They can settle at different times since an earlier call may have started some.
    const loadResults = await Promise.allSettled(
      serializedValues.map((serializedValue) => dataLoader.load(serializedValue)),
    );
    for (let i = 0; i < values.length; i++) {
      const loadResult = loadResults[i]!;
      if (loadResult.status === 'rejected') {
        throw loadResult.reason;
      }
      mapToReturn.set(values[i]!, loadResult.value);
    }
    return mapToReturn;
  }

  /**
   * Load one object matching load key and load value if at least one matching object exists.
   * Returned object is not guaranteed to be deterministic.
   *
   * Used when evaluating EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL.
   *
   * @param queryContext - query context in which to perform the load
   * @param key - load key being queried
   * @param values - load value being queried for the key
   * @returns at most one that match the query for that load value
   */
  public async loadOneEqualingAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    queryContext: EntityQueryContext,
    key: TLoadKey,
    value: TLoadValue,
  ): Promise<Readonly<TFields> | null> {
    return await timeAndLogLoadOneEventAsync(
      this.metricsAdapter,
      EntityMetricsLoadType.LOAD_ONE,
      this.entityClassName,
      queryContext,
    )(this.databaseAdapter.fetchOneWhereAsync(queryContext, key, value));
  }

  private clearDataLoaders(
    dataLoaderMaps: readonly DataLoaderMap<TFields>[],
    pairs: readonly EntityLoadKeyValuePair<TFields, TIDField>[],
  ): void {
    // Clear only existing loaders since an uncreated loader has no entries. Continue past a
    // serialization error on one pair so remaining valid loaders are still cleared.
    let firstFailure: { error: unknown } | undefined;
    for (const [key, value] of pairs) {
      const loaderKey = EntityDataManager.getDataLoaderKey(key);
      let serializedValue: unknown;
      let hasSerializedValue = false;
      for (const dataLoaders of dataLoaderMaps) {
        const dataLoader = dataLoaders.get(loaderKey);
        if (!dataLoader) {
          continue;
        }
        if (!hasSerializedValue) {
          try {
            serializedValue = key.serializeLoadValue(value);
          } catch (e) {
            firstFailure ??= { error: e };
            break;
          }
          hasSerializedValue = true;
        }
        dataLoader.clear(serializedValue);
      }
    }
    if (firstFailure) {
      throw firstFailure.error;
    }
  }

  /**
   * Invalidate all caches, in-memory or otherwise, for sets of key-value pairs.
   * @param pairs - key-value pairs to invalidate
   */
  public async invalidateKeyValuePairsAsync(
    pairs: readonly EntityLoadKeyValuePair<TFields, TIDField>[],
  ): Promise<void> {
    let firstFailure: { error: unknown } | undefined;
    try {
      await this.entityCache.invalidateKeyValuePairsAsync(pairs);
    } catch (e) {
      firstFailure = { error: e };
    }
    // Clear after cache invalidation so a loader created and populated during the await is also
    // cleared, and existing loaders stay clean even if cache invalidation fails, without masking an
    // earlier cache error
    if (this.dataLoaders.size > 0) {
      try {
        this.clearDataLoaders([this.dataLoaders], pairs);
      } catch (e) {
        firstFailure ??= { error: e };
      }
    }
    if (firstFailure) {
      throw firstFailure.error;
    }
  }

  /**
   * Invalidate all in-memory caches for sets of key-value pairs for all transactions and parent transactions.
   * @param pairs - key-value pairs to invalidate
   */
  public invalidateKeyValuePairsForTransaction(
    queryContext: EntityTransactionalQueryContext,
    pairs: readonly EntityLoadKeyValuePair<TFields, TIDField>[],
  ): void {
    queryContext.bumpTreeInvalidationGeneration();
    const dataLoaderMaps = this.getTransactionalDataLoaderMapsInTree(queryContext);
    if (dataLoaderMaps.length > 0) {
      this.clearDataLoaders(dataLoaderMaps, pairs);
    }
  }

  private consumeScopedInsertedRow<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    queryContext: EntityTransactionalQueryContext,
    key: TLoadKey,
    values: readonly TLoadValue[],
  ):
    | {
        readonly status: 'use';
        readonly row: Readonly<TFields>;
        readonly serializedValue: TSerializedLoadValue;
      }
    | {
        readonly status: 'reload';
        readonly serializedValue: TSerializedLoadValue;
      }
    | undefined {
    const holder = scopedInsertedRowStorage.getStore();
    const payload = holder?.payload;
    if (
      !payload ||
      payload.dataManager !== this ||
      payload.queryContext !== queryContext ||
      values.length !== 1 ||
      key.getLoadMethodType() !== EntityLoadMethodType.SINGLE ||
      payload.idFieldKey !== key.getDataManagerDataLoaderKey()
    ) {
      return undefined;
    }
    const serializedValue = key.serializeLoadValue(values[0]!);
    if (
      (payload.serializedID as unknown) !== serializedValue &&
      !(Number.isNaN(payload.serializedID) && Number.isNaN(serializedValue))
    ) {
      return undefined;
    }
    // Detach payload immediately so it cannot be reused or retained by async descendants
    holder.payload = undefined;
    if (
      payload.row !== undefined &&
      queryContext.getTreeInvalidationGeneration() === payload.expectedGeneration &&
      !queryContext.hasActiveOtherSavepoint()
    ) {
      return { status: 'use', row: payload.row as Readonly<TFields>, serializedValue };
    }
    return { status: 'reload', serializedValue };
  }

  /**
   * Clear every live non-ID transactional DataLoader of this table across the transaction tree
   * containing `queryContext`, preserving the ID loader (including any freshly reloaded ID entry
   * and other rows loaded by ID). Used after updates, pre-deletion clears, and deletes so
   * unprojected fields and intermediate composite keys cannot remain memoized in the transaction.
   *
   * @internal
   */
  public clearNonIDTransactionalDataLoaders(
    queryContext: EntityTransactionalQueryContext,
    idField: TIDField,
  ): void {
    queryContext.bumpTreeInvalidationGeneration();
    const dataLoaderMaps = this.getTransactionalDataLoaderMapsInTree(queryContext);
    if (dataLoaderMaps.length === 0) {
      return;
    }
    const idLoaderKey = EntityDataManager.getDataLoaderKey(
      new SingleFieldHolder<TFields, TIDField, TIDField>(idField),
    );
    for (const dataLoaders of dataLoaderMaps) {
      for (const [loaderKey, dataLoader] of dataLoaders) {
        if (loaderKey !== idLoaderKey) {
          dataLoader.clearAll();
        }
      }
    }
  }

  private getTransactionalDataLoaderMapsInTree(
    queryContext: EntityTransactionalQueryContext,
  ): readonly DataLoaderMap<TFields>[] {
    if (
      queryContext.transactionalDataLoaderMode === TransactionalDataLoaderMode.DISABLED ||
      this.transactionalDataLoaders.size === 0
    ) {
      return [];
    }

    if (!queryContext.isInNestedTransaction() && queryContext.childQueryContexts.length === 0) {
      const dataLoaders = this.transactionalDataLoaders.get(queryContext.transactionId);
      return dataLoaders && dataLoaders.size > 0 ? [dataLoaders] : [];
    }

    // Collect existing maps across the transaction tree without instantiating idle loaders
    const outermostTransactionalQueryContext =
      EntityDataManager.getOutermostTransactionalQueryContextIfInNestedTransaction(queryContext);
    const allQueryContextsToInvalidate = [
      outermostTransactionalQueryContext,
      ...EntityDataManager.getAllDescendantTransactionalQueryContexts(
        outermostTransactionalQueryContext,
      ),
    ];
    const dataLoaderMaps: DataLoaderMap<TFields>[] = [];
    for (const currentQueryContext of allQueryContextsToInvalidate) {
      const dataLoaders = this.transactionalDataLoaders.get(currentQueryContext.transactionId);
      if (dataLoaders && dataLoaders.size > 0) {
        dataLoaderMaps.push(dataLoaders);
      }
    }
    return dataLoaderMaps;
  }

  /**
   * Traverse to root of transactional query context tree.
   */
  private static getOutermostTransactionalQueryContextIfInNestedTransaction(
    queryContext: EntityTransactionalQueryContext,
  ): EntityTransactionalQueryContext {
    if (queryContext.isInNestedTransaction()) {
      return EntityDataManager.getOutermostTransactionalQueryContextIfInNestedTransaction(
        queryContext.parentQueryContext,
      );
    } else {
      return queryContext;
    }
  }

  /**
   * Get a list of all child query contexts recursively for a given query context.
   */
  private static getAllDescendantTransactionalQueryContexts(
    queryContext: EntityTransactionalQueryContext,
  ): readonly EntityTransactionalQueryContext[] {
    if (queryContext.childQueryContexts.length === 0) {
      return [];
    }

    return queryContext.childQueryContexts.flatMap((childQueryContext) => {
      return [
        childQueryContext,
        ...EntityDataManager.getAllDescendantTransactionalQueryContexts(childQueryContext),
      ];
    });
  }
}

function deduplicateValues<T>(values: readonly T[]): readonly T[] {
  if (values.length <= 1) {
    return values;
  }
  const unique = new Set(values);
  return unique.size === values.length ? values : Array.from(unique);
}
