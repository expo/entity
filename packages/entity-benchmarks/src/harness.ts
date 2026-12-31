import type {
  EntityConfiguration,
  FieldTransformerMap,
  IEntityCacheAdapterProvider,
  IEntityDatabaseAdapterProvider,
} from '@expo/entity';
import {
  EntityCompanionProvider,
  EntityDatabaseAdapter,
  EntityQueryContextProvider,
  NoOpEntityMetricsAdapter,
  pick,
  ViewerContext,
} from '@expo/entity';
import type { IRedis, IRedisTransaction } from '@expo/entity-cache-adapter-redis';
import {
  RedisCacheAdapterProvider,
  RedisCacheInvalidationStrategy,
} from '@expo/entity-cache-adapter-redis';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';

type Row = Readonly<Record<string, any>>;

export type ReplyMode = 'async' | 'immediate';
export type ServiceName = 'redis' | 'postgres';

export interface RecordedOperation {
  readonly service: ServiceName;
  readonly operation: string;
}

export interface HarnessState {
  readonly redis: ReadonlyMap<string, string>;
  readonly tables: ReadonlyMap<string, readonly Row[]>;
}

/**
 * Records simulated Redis and Postgres operations in one ordered sequence and controls whether
 * replies yield across turns of the event loop. Recording and reply scheduling are independent so
 * the runner can verify that immediate-reply timed runs execute the same cross-service workload as
 * turn-separated recorded runs.
 */
class OperationTracker {
  private operations: RecordedOperation[] | null = null;
  private replyMode: ReplyMode = 'immediate';

  public async recordAsync<T>(
    replyMode: ReplyMode,
    run: () => T | Promise<T>,
  ): Promise<{ readonly result: T; readonly operations: readonly RecordedOperation[] }> {
    const operations: RecordedOperation[] = [];
    this.operations = operations;
    this.replyMode = replyMode;
    try {
      const result = await run();
      return { result, operations };
    } finally {
      this.operations = null;
      this.replyMode = 'immediate';
    }
  }

  /**
   * Records a round trip when recording is active, avoiding label formatting during timed runs.
   * Yields to the next event-loop turn in `'async'` mode so concurrent replies do not arrive
   * together and artificially coalesce follow-up DataLoader batches.
   */
  public async waitForReplyAsync(
    service: ServiceName,
    formatOperation: () => string,
  ): Promise<void> {
    if (this.operations) {
      this.operations.push({ service, operation: formatOperation() });
    }
    if (this.replyMode === 'async') {
      await setImmediate();
    }
  }
}

/** Implements the ioredis commands that `GenericRedisCacher` sends. Entries never expire. */
class StubRedis implements IRedis {
  public store = new Map<string, string>();

  constructor(private readonly tracker: OperationTracker) {}

  public async mget(...keys: string[]): Promise<(string | null)[]> {
    const values = keys.map((key) => this.store.get(key) ?? null);
    await this.tracker.waitForReplyAsync('redis', () => `MGET ${keys.length}`);
    return values;
  }

  public async del(...keys: string[]): Promise<number> {
    const deletedKeys = keys.filter((key) => this.store.delete(key));
    await this.tracker.waitForReplyAsync('redis', () => `DEL ${keys.length}`);
    return deletedKeys.length;
  }

  // ioredis sends a transaction's commands together when `exec` is called, in one round trip
  public multi(): IRedisTransaction {
    const entries: [key: string, value: string][] = [];
    const transaction: IRedisTransaction = {
      set: (key, value) => {
        entries.push([key, value]);
        return transaction;
      },
      exec: async () => {
        for (const [key, value] of entries) {
          this.store.set(key, value);
        }
        await this.tracker.waitForReplyAsync('redis', () => `SET ${entries.length}`);
        return entries.map(() => [null, 'OK']);
      },
    };
    return transaction;
  }
}

/**
 * Stores each table as an array that is replaced, never modified, so copying `tables` is enough to
 * save the whole database. The stubs in `@expo/entity-testing-utils` import `@jest/globals`, which
 * throws outside Jest.
 */
class StubDatabase implements IEntityDatabaseAdapterProvider {
  public tables = new Map<string, readonly Row[]>();

  constructor(public readonly tracker: OperationTracker) {}

  public getDatabaseAdapter<TFields extends Record<string, any>, TIDField extends keyof TFields>(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
  ): EntityDatabaseAdapter<TFields, TIDField> {
    return new StubDatabaseAdapter(entityConfiguration, this);
  }

  public getRows(tableName: string): readonly Row[] {
    return this.tables.get(tableName) ?? [];
  }
}

class StubDatabaseAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> extends EntityDatabaseAdapter<TFields, TIDField> {
  constructor(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    private readonly database: StubDatabase,
  ) {
    super(entityConfiguration);
  }

  protected getFieldTransformerMap(): FieldTransformerMap {
    return new Map();
  }

  protected async fetchManyWhereInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableColumns: readonly string[],
    tableTuples: (readonly any[])[],
  ): Promise<object[]> {
    if (tableColumns.length !== 1) {
      throw new Error(
        `StubDatabaseAdapter supports only single-column queries, got columns: ${tableColumns.join(', ')}`,
      );
    }
    // Look tuples up in a set to keep the stub's share of the measured time small
    const column = tableColumns[0]!;
    const values = new Set(tableTuples.map((tuple) => tuple[0]));
    const rows = this.database.getRows(tableName).filter((row) => values.has(row[column]));
    await this.database.tracker.waitForReplyAsync(
      'postgres',
      () => `SELECT ${tableTuples.length} (${rows.length})`,
    );
    return rows;
  }

  protected async fetchOneWhereInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableColumns: readonly string[],
    tableTuple: readonly any[],
  ): Promise<object | null> {
    const row = this.database
      .getRows(tableName)
      .find((row) => tableColumns.every((column, index) => row[column] === tableTuple[index]));
    await this.database.tracker.waitForReplyAsync('postgres', () => `SELECT 1 (${row ? 1 : 0})`);
    return row ?? null;
  }

  protected async insertInternalAsync(
    _queryInterface: any,
    tableName: string,
    object: object,
  ): Promise<object[]> {
    const row = { id: randomUUID(), ...object };
    this.database.tables.set(tableName, [...this.database.getRows(tableName), row]);
    await this.database.tracker.waitForReplyAsync('postgres', () => 'INSERT 1');
    return [row];
  }

  protected async updateInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
    object: object,
    // Comparisons run this harness against refs whose adapters omit columnsToReturn
    columnsToReturn?: readonly string[],
  ): Promise<{ updatedRowCount: number; objectBefore?: object | undefined }> {
    let updatedRowCount = 0;
    let rowBefore: Row | undefined;
    const rows = this.database.getRows(tableName).map((row) => {
      if (row[tableIdField] !== id) {
        return row;
      }
      updatedRowCount++;
      rowBefore ??= row;
      return { ...row, ...object };
    });
    this.database.tables.set(tableName, rows);
    await this.database.tracker.waitForReplyAsync('postgres', () => `UPDATE ${updatedRowCount}`);
    if (!columnsToReturn?.length) {
      return { updatedRowCount };
    }
    return { updatedRowCount, objectBefore: rowBefore && pick(rowBefore, columnsToReturn) };
  }

  protected async deleteInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
    // Comparisons run this harness against older refs whose deleteAsync omits columnsToReturn and expects a count
    columnsToReturn?: readonly string[],
  ): Promise<{ deletedRowCount: number; deletedObject?: object | undefined }> {
    const rows = this.database.getRows(tableName);
    let deletedRow: Row | undefined;
    const remainingRows = rows.filter((row) => {
      if (row[tableIdField] !== id) {
        return true;
      }
      deletedRow ??= row;
      return false;
    });
    this.database.tables.set(tableName, remainingRows);
    const deletedRowCount = rows.length - remainingRows.length;
    await this.database.tracker.waitForReplyAsync('postgres', () => `DELETE ${deletedRowCount}`);
    if (columnsToReturn === undefined) {
      return deletedRowCount as unknown as { deletedRowCount: number };
    }
    return columnsToReturn.length === 0
      ? { deletedRowCount }
      : { deletedRowCount, deletedObject: deletedRow && pick(deletedRow, columnsToReturn) };
  }
}

/** Records the statements that open and close transactions, which are round trips of their own. */
class StubQueryContextProvider extends EntityQueryContextProvider {
  constructor(private readonly tracker: OperationTracker) {
    super();
  }

  protected getQueryInterface(): object {
    return {};
  }

  protected createTransactionRunner<T>(): (
    transactionScope: (queryInterface: any) => Promise<T>,
  ) => Promise<T> {
    return async (transactionScope) => {
      await this.tracker.waitForReplyAsync('postgres', () => 'BEGIN');
      const result = await transactionScope({});
      await this.tracker.waitForReplyAsync('postgres', () => 'COMMIT');
      return result;
    };
  }

  protected createNestedTransactionRunner<T>(): (
    transactionScope: (queryInterface: any) => Promise<T>,
  ) => Promise<T> {
    return async (transactionScope) => {
      await this.tracker.waitForReplyAsync('postgres', () => 'SAVEPOINT');
      const result = await transactionScope({});
      await this.tracker.waitForReplyAsync('postgres', () => 'RELEASE');
      return result;
    };
  }
}

export interface Harness {
  readonly redis: StubRedis;
  readonly database: StubDatabase;
  readonly redisCacheAdapterProvider: IEntityCacheAdapterProvider;

  /** Creates the viewer context of a new request, which starts with empty DataLoaders. */
  readonly createViewerContext: (
    cacheAdapterProvider?: IEntityCacheAdapterProvider,
  ) => ViewerContext;

  /** Runs an operation while recording Redis and Postgres I/O in order under the given reply mode. */
  readonly recordAsync: <T>(
    replyMode: ReplyMode,
    run: () => T | Promise<T>,
  ) => Promise<{ readonly result: T; readonly operations: readonly RecordedOperation[] }>;

  /** Captures a shallow snapshot of Redis and Postgres stores for state-restoration checks. */
  readonly snapshotState: () => HarnessState;

  /** Saves the contents of Redis and Postgres and returns a function that restores them. */
  readonly saveState: () => () => void;
}

export function createHarness(): Harness {
  const tracker = new OperationTracker();
  const redis = new StubRedis(tracker);
  const database = new StubDatabase(tracker);
  const queryContextProvider = new StubQueryContextProvider(tracker);
  const metricsAdapter = new NoOpEntityMetricsAdapter();
  const redisCacheAdapterProvider = new RedisCacheAdapterProvider({
    redisClient: redis,
    cacheKeyPrefix: 'bench-',
    cacheKeyDelimiter: ':',
    ttlSecondsPositive: 86400,
    ttlSecondsNegative: 600,
    invalidationConfig: {
      invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
    },
  });

  const snapshotState = (): HarnessState => ({
    redis: new Map(redis.store),
    tables: new Map(database.tables),
  });

  return {
    redis,
    database,
    redisCacheAdapterProvider,
    createViewerContext: (cacheAdapterProvider = redisCacheAdapterProvider) =>
      new ViewerContext(
        new EntityCompanionProvider(
          metricsAdapter,
          new Map([['postgres', { adapterProvider: database, queryContextProvider }]]),
          new Map([['redis', { cacheAdapterProvider }]]),
        ),
      ),
    recordAsync: (replyMode, run) => tracker.recordAsync(replyMode, run),
    snapshotState,
    saveState: () => {
      const snapshot = snapshotState();
      return () => {
        redis.store = new Map(snapshot.redis);
        database.tables = new Map(snapshot.tables);
      };
    },
  };
}
