import type {
  EntityConfiguration,
  EntityMetricsAuthorizationEvent,
  EntityMetricsCountEvent,
  EntityMetricsLoadEvent,
  EntityMetricsMutationEvent,
  FieldTransformerMap,
  IEntityDatabaseAdapterProvider,
  IEntityMetricsAdapter,
  IncrementLoadCountEvent,
  TransactionConfig,
} from '@expo/entity';
import {
  computeIfAbsent,
  EntityQueryContextProvider,
  getDatabaseFieldForEntityField,
  IncrementLoadCountEventType,
  IntField,
  StringField,
} from '@expo/entity';
import type { GenericRedisCacheContext } from '@expo/entity-cache-adapter-redis';
import type {
  SQLFragment,
  TableFieldMultiValueEqualityCondition,
  TableFieldSingleValueEqualityCondition,
  TableQuerySelectionModifiers,
} from '@expo/entity-database-adapter-knex';
import { BasePostgresEntityDatabaseAdapter } from '@expo/entity-database-adapter-knex';
import { v7 as uuidv7 } from 'uuid';

export interface RedisCounts {
  readonly mgetTrips: number;
  readonly mgetBatchSizes: readonly number[];
  readonly mgetHits: number;
  readonly mgetNegHits: number;
  readonly mgetMisses: number;
  readonly setTrips: number;
  readonly setBatchSizes: readonly number[];
  readonly setPositiveKeys: number;
  readonly setNegKeys: number;
  readonly delTrips: number;
  readonly delBatchSizes: readonly number[];
}

export interface SqlVerbCounts {
  readonly queries: number;
  readonly rows: number;
  readonly emptyQueries: number;
}

export interface PostgresCounts {
  readonly select: SqlVerbCounts;
  readonly insert: SqlVerbCounts;
  readonly update: SqlVerbCounts;
  readonly delete: SqlVerbCounts;
}

export interface FrameworkMetricsCounts {
  readonly dataLoaderLoads: number;
  readonly cacheLoads: number;
  readonly databaseLoads: number;
  readonly authorizations: number;
  readonly authorizationActions: Readonly<Record<string, number>>;
}

export interface ScenarioCounters {
  readonly redis: RedisCounts;
  readonly postgres: PostgresCounts;
  readonly metrics: FrameworkMetricsCounts;
}

export interface TimingStats {
  readonly medianNs: number;
  readonly p25Ns: number;
  readonly p75Ns: number;
  readonly p99Ns: number;
  readonly samples: number;
}

export interface ScenarioRunResult {
  readonly id: string;
  readonly name: string;
  readonly counters: ScenarioCounters;
  readonly timing: TimingStats | null;
}

export function createEmptyRedisCounts(): RedisCounts {
  return {
    mgetTrips: 0,
    mgetBatchSizes: [],
    mgetHits: 0,
    mgetNegHits: 0,
    mgetMisses: 0,
    setTrips: 0,
    setBatchSizes: [],
    setPositiveKeys: 0,
    setNegKeys: 0,
    delTrips: 0,
    delBatchSizes: [],
  };
}

export function createEmptyPostgresCounts(): PostgresCounts {
  return {
    select: { queries: 0, rows: 0, emptyQueries: 0 },
    insert: { queries: 0, rows: 0, emptyQueries: 0 },
    update: { queries: 0, rows: 0, emptyQueries: 0 },
    delete: { queries: 0, rows: 0, emptyQueries: 0 },
  };
}

export function createEmptyMetricsCounts(): FrameworkMetricsCounts {
  return {
    dataLoaderLoads: 0,
    cacheLoads: 0,
    databaseLoads: 0,
    authorizations: 0,
    authorizationActions: {},
  };
}

/**
 * In-memory stub of the ioredis surface used by GenericRedisCacher (`mget`, `del`, `multi().set().exec()`).
 * Recording can be toggled off during timed mitata loops so instrumentation adds zero timing overhead.
 */
export class CountingInMemoryRedisClient {
  private readonly store = new Map<string, string>();
  private recording = false;

  private mgetBatchSizes: number[] = [];
  private mgetHits = 0;
  private mgetNegHits = 0;
  private mgetMisses = 0;
  private setBatchSizes: number[] = [];
  private setPositiveKeys = 0;
  private setNegKeys = 0;
  private delBatchSizes: number[] = [];

  public setRecording(enabled: boolean): void {
    this.recording = enabled;
  }

  public resetCounts(): void {
    this.mgetBatchSizes = [];
    this.mgetHits = 0;
    this.mgetNegHits = 0;
    this.mgetMisses = 0;
    this.setBatchSizes = [];
    this.setPositiveKeys = 0;
    this.setNegKeys = 0;
    this.delBatchSizes = [];
  }

  public clearStore(): void {
    this.store.clear();
  }

  public snapshotStore(): Map<string, string> {
    return new Map(this.store);
  }

  public restoreStore(snapshot: ReadonlyMap<string, string>): void {
    this.store.clear();
    for (const [k, v] of snapshot) {
      this.store.set(k, v);
    }
  }

  public getCounts(): RedisCounts {
    return {
      mgetTrips: this.mgetBatchSizes.length,
      mgetBatchSizes: [...this.mgetBatchSizes],
      mgetHits: this.mgetHits,
      mgetNegHits: this.mgetNegHits,
      mgetMisses: this.mgetMisses,
      setTrips: this.setBatchSizes.length,
      setBatchSizes: [...this.setBatchSizes],
      setPositiveKeys: this.setPositiveKeys,
      setNegKeys: this.setNegKeys,
      delTrips: this.delBatchSizes.length,
      delBatchSizes: [...this.delBatchSizes],
    };
  }

  public async mget(...keys: string[]): Promise<(string | null)[]> {
    const results: (string | null)[] = [];
    for (const key of keys) {
      results.push(this.store.get(key) ?? null);
    }
    if (this.recording) {
      this.mgetBatchSizes.push(keys.length);
      for (const value of results) {
        if (value === null) {
          this.mgetMisses++;
        } else if (value === '') {
          this.mgetNegHits++;
        } else {
          this.mgetHits++;
        }
      }
    }
    return results;
  }

  public async del(...keys: string[]): Promise<number> {
    let deleted = 0;
    for (const key of keys) {
      if (this.store.delete(key)) {
        deleted++;
      }
    }
    if (this.recording) {
      this.delBatchSizes.push(keys.length);
    }
    return deleted;
  }

  public multi(): {
    set: (key: string, value: string, _mode: 'EX', _ttl: number) => any;
    exec: () => Promise<[null, 'OK'][]>;
  } {
    const ops: { key: string; value: string }[] = [];
    const pipeline = {
      set: (key: string, value: string, _mode: 'EX', _ttl: number) => {
        ops.push({ key, value });
        return pipeline;
      },
      exec: async (): Promise<[null, 'OK'][]> => {
        for (const op of ops) {
          this.store.set(op.key, op.value);
        }
        if (this.recording && ops.length > 0) {
          this.setBatchSizes.push(ops.length);
          for (const op of ops) {
            if (op.value === '') {
              this.setNegKeys++;
            } else {
              this.setPositiveKeys++;
            }
          }
        }
        return ops.map(() => [null, 'OK']);
      },
    };
    return pipeline;
  }

  public asRedisClient(): GenericRedisCacheContext['redisClient'] {
    return this;
  }
}

export class PostgresCounterRecorder {
  private recording = false;
  private select = { queries: 0, rows: 0, emptyQueries: 0 };
  private insert = { queries: 0, rows: 0, emptyQueries: 0 };
  private update = { queries: 0, rows: 0, emptyQueries: 0 };
  private del = { queries: 0, rows: 0, emptyQueries: 0 };

  public setRecording(enabled: boolean): void {
    this.recording = enabled;
  }

  public resetCounts(): void {
    this.select = { queries: 0, rows: 0, emptyQueries: 0 };
    this.insert = { queries: 0, rows: 0, emptyQueries: 0 };
    this.update = { queries: 0, rows: 0, emptyQueries: 0 };
    this.del = { queries: 0, rows: 0, emptyQueries: 0 };
  }

  public recordSelect(rows: number): void {
    if (!this.recording) {
      return;
    }
    this.select.queries++;
    this.select.rows += rows;
    if (rows === 0) {
      this.select.emptyQueries++;
    }
  }

  public recordInsert(rows: number): void {
    if (!this.recording) {
      return;
    }
    this.insert.queries++;
    this.insert.rows += rows;
    if (rows === 0) {
      this.insert.emptyQueries++;
    }
  }

  public recordUpdate(rows: number): void {
    if (!this.recording) {
      return;
    }
    this.update.queries++;
    this.update.rows += rows;
    if (rows === 0) {
      this.update.emptyQueries++;
    }
  }

  public recordDelete(rows: number): void {
    if (!this.recording) {
      return;
    }
    this.del.queries++;
    this.del.rows += rows;
    if (rows === 0) {
      this.del.emptyQueries++;
    }
  }

  public getCounts(): PostgresCounts {
    return {
      select: { ...this.select },
      insert: { ...this.insert },
      update: { ...this.update },
      delete: { ...this.del },
    };
  }
}

export class InMemoryQueryContextProvider extends EntityQueryContextProvider {
  protected getQueryInterface(): any {
    return {};
  }

  protected createTransactionRunner<T>(
    _transactionConfig?: TransactionConfig,
  ): (transactionScope: (queryInterface: any) => Promise<T>) => Promise<T> {
    return (transactionScope) => Promise.resolve(transactionScope({}));
  }

  protected createNestedTransactionRunner<T>(
    _outerQueryInterface: any,
  ): (transactionScope: (queryInterface: any) => Promise<T>) => Promise<T> {
    return (transactionScope) => Promise.resolve(transactionScope({}));
  }
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) {
    return a.equals(b);
  }
  return false;
}

export class CountingStubPostgresDatabaseAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> extends BasePostgresEntityDatabaseAdapter<TFields, TIDField> {
  constructor(
    private readonly benchEntityConfiguration: EntityConfiguration<TFields, TIDField>,
    private readonly dataStore: Map<string, Readonly<{ [key: string]: any }>[]>,
    private readonly recorder: PostgresCounterRecorder,
  ) {
    super(benchEntityConfiguration);
  }

  private getTableRows(tableName: string): { [key: string]: any }[] {
    return computeIfAbsent(this.dataStore, tableName, () => []);
  }

  protected getFieldTransformerMap(): FieldTransformerMap {
    return new Map();
  }

  private filterByTuples(
    tableName: string,
    tableColumns: readonly string[],
    tableTuples: (readonly any[])[],
  ): { [key: string]: any }[] {
    const rows = this.getTableRows(tableName);
    const seen = new Set<string>();
    const results: { [key: string]: any }[] = [];
    for (const tuple of tableTuples) {
      const tupleKey = JSON.stringify(tuple);
      if (seen.has(tupleKey)) {
        continue;
      }
      seen.add(tupleKey);
      for (const row of rows) {
        if (tableColumns.every((col, idx) => valuesEqual(row[col], tuple[idx]))) {
          results.push(row);
        }
      }
    }
    return results;
  }

  protected override async fetchManyWhereInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableColumns: readonly string[],
    tableTuples: (readonly any[])[],
  ): Promise<object[]> {
    const results = this.filterByTuples(tableName, tableColumns, tableTuples);
    this.recorder.recordSelect(results.length);
    return results;
  }

  protected override async fetchOneWhereInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableColumns: readonly string[],
    tableTuple: readonly any[],
  ): Promise<object | null> {
    const results = this.filterByTuples(tableName, tableColumns, [tableTuple]);
    const row = results[0] ?? null;
    this.recorder.recordSelect(row ? 1 : 0);
    return row;
  }

  protected override async fetchManyByFieldEqualityConjunctionInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableFieldSingleValueEqualityOperands: TableFieldSingleValueEqualityCondition[],
    tableFieldMultiValueEqualityOperands: TableFieldMultiValueEqualityCondition[],
    querySelectionModifiers: TableQuerySelectionModifiers<TFields>,
  ): Promise<object[]> {
    let rows = this.getTableRows(tableName);
    for (const { tableField, tableValue } of tableFieldSingleValueEqualityOperands) {
      rows = rows.filter((obj) => valuesEqual(obj[tableField], tableValue));
    }
    for (const { tableField, tableValues } of tableFieldMultiValueEqualityOperands) {
      rows = rows.filter((obj) => tableValues.some((v) => valuesEqual(obj[tableField], v)));
    }
    if (querySelectionModifiers.offset !== undefined) {
      rows = rows.slice(querySelectionModifiers.offset);
    }
    if (querySelectionModifiers.limit !== undefined) {
      rows = rows.slice(0, querySelectionModifiers.limit);
    }
    this.recorder.recordSelect(rows.length);
    return rows;
  }

  protected override fetchManyBySQLFragmentInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _sqlFragment: SQLFragment<TFields>,
    _querySelectionModifiers: TableQuerySelectionModifiers<TFields>,
  ): Promise<object[]> {
    throw new Error('SQL fragments not supported in benchmark in-memory adapter');
  }

  protected override async countByFieldEqualityConjunctionInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableFieldSingleValueEqualityOperands: TableFieldSingleValueEqualityCondition[],
    tableFieldMultiValueEqualityOperands: TableFieldMultiValueEqualityCondition[],
  ): Promise<number> {
    let rows = this.getTableRows(tableName);
    for (const { tableField, tableValue } of tableFieldSingleValueEqualityOperands) {
      rows = rows.filter((obj) => valuesEqual(obj[tableField], tableValue));
    }
    for (const { tableField, tableValues } of tableFieldMultiValueEqualityOperands) {
      rows = rows.filter((obj) => tableValues.some((v) => valuesEqual(obj[tableField], v)));
    }
    // COUNT(*) always returns one scalar result row.
    this.recorder.recordSelect(1);
    return rows.length;
  }

  protected override countBySQLFragmentInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _sqlFragment: SQLFragment<TFields>,
  ): Promise<number> {
    throw new Error('SQL fragment count not supported in benchmark in-memory adapter');
  }

  protected override async insertInternalAsync(
    _queryInterface: any,
    tableName: string,
    object: object,
  ): Promise<object[]> {
    const idColumn = getDatabaseFieldForEntityField(
      this.benchEntityConfiguration,
      this.benchEntityConfiguration.idField,
    );
    const idFieldDef = this.benchEntityConfiguration.schema.get(
      this.benchEntityConfiguration.idField,
    );
    const generatedId =
      idFieldDef instanceof StringField
        ? uuidv7()
        : idFieldDef instanceof IntField
          ? Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)
          : undefined;
    const row: Record<string, any> = {
      ...(generatedId !== undefined ? { [idColumn]: generatedId } : {}),
      ...object,
    };
    this.getTableRows(tableName).push(row);
    this.recorder.recordInsert(1);
    return [row];
  }

  protected override async updateInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
    object: object,
  ): Promise<{ updatedRowCount: number }> {
    const rows = this.getTableRows(tableName);
    const idx = rows.findIndex((obj) => valuesEqual(obj[tableIdField], id));
    if (idx === -1) {
      this.recorder.recordUpdate(0);
      return { updatedRowCount: 0 };
    }
    rows[idx] = { ...rows[idx], ...object };
    this.recorder.recordUpdate(1);
    return { updatedRowCount: 1 };
  }

  protected override async deleteInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
  ): Promise<number> {
    const rows = this.getTableRows(tableName);
    const idx = rows.findIndex((obj) => valuesEqual(obj[tableIdField], id));
    if (idx === -1) {
      this.recorder.recordDelete(0);
      return 0;
    }
    rows.splice(idx, 1);
    this.recorder.recordDelete(1);
    return 1;
  }
}

export class CountingStubPostgresDatabaseAdapterProvider implements IEntityDatabaseAdapterProvider {
  public readonly dataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
  public readonly recorder = new PostgresCounterRecorder();

  public getDatabaseAdapter<TFields extends Record<string, any>, TIDField extends keyof TFields>(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
  ): CountingStubPostgresDatabaseAdapter<TFields, TIDField> {
    return new CountingStubPostgresDatabaseAdapter(
      entityConfiguration,
      this.dataStore,
      this.recorder,
    );
  }

  public snapshotDataStore(): Map<string, Readonly<{ [key: string]: any }>[]> {
    const copy = new Map<string, Readonly<{ [key: string]: any }>[]>();
    for (const [table, rows] of this.dataStore) {
      copy.set(
        table,
        rows.map((row) => ({ ...row })),
      );
    }
    return copy;
  }

  public restoreDataStore(snapshot: ReadonlyMap<string, Readonly<{ [key: string]: any }>[]>): void {
    this.dataStore.clear();
    for (const [table, rows] of snapshot) {
      this.dataStore.set(
        table,
        rows.map((row) => ({ ...row })),
      );
    }
  }
}

export class CountingMetricsAdapter implements IEntityMetricsAdapter {
  private recording = false;
  private dataLoaderLoads = 0;
  private cacheLoads = 0;
  private databaseLoads = 0;
  private authorizations = 0;
  private authorizationActions: Record<string, number> = {};

  public setRecording(enabled: boolean): void {
    this.recording = enabled;
  }

  public resetCounts(): void {
    this.dataLoaderLoads = 0;
    this.cacheLoads = 0;
    this.databaseLoads = 0;
    this.authorizations = 0;
    this.authorizationActions = {};
  }

  public getCounts(): FrameworkMetricsCounts {
    return {
      dataLoaderLoads: this.dataLoaderLoads,
      cacheLoads: this.cacheLoads,
      databaseLoads: this.databaseLoads,
      authorizations: this.authorizations,
      authorizationActions: { ...this.authorizationActions },
    };
  }

  public logAuthorizationEvent(event: EntityMetricsAuthorizationEvent): void {
    if (!this.recording) {
      return;
    }
    this.authorizations++;
    const key = String(event.action);
    this.authorizationActions[key] = (this.authorizationActions[key] ?? 0) + 1;
  }

  public logDataManagerLoadEvent(_event: EntityMetricsLoadEvent): void {}
  public logDataManagerCountEvent(_event: EntityMetricsCountEvent): void {}
  public logMutatorMutationEvent(_event: EntityMetricsMutationEvent): void {}

  public incrementDataManagerLoadCount(event: IncrementLoadCountEvent): void {
    if (!this.recording) {
      return;
    }
    switch (event.type) {
      case IncrementLoadCountEventType.DATALOADER:
        this.dataLoaderLoads += event.fieldValueCount;
        break;
      case IncrementLoadCountEventType.CACHE:
        this.cacheLoads += event.fieldValueCount;
        break;
      case IncrementLoadCountEventType.DATABASE:
        this.databaseLoads += event.fieldValueCount;
        break;
    }
  }
}

export function getTotalRedisTrips(redis: RedisCounts): number {
  return redis.mgetTrips + redis.setTrips + redis.delTrips;
}

export function getTotalPostgresQueries(pg: PostgresCounts): number {
  return pg.select.queries + pg.insert.queries + pg.update.queries + pg.delete.queries;
}

export function sumNumbers(values: readonly number[]): number {
  let total = 0;
  for (const v of values) {
    total += v;
  }
  return total;
}

export function medianNumber(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}
