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

/**
 * Lists the round trips a stub receives while recording: the command, then its number of keys or
 * rows, such as `MGET 100` or `SELECT 10`.
 */
class OperationLog {
  private operations: string[] | null = null;

  public start(): void {
    this.operations = [];
  }

  public stop(): readonly string[] {
    const operations = this.operations ?? [];
    this.operations = null;
    return operations;
  }

  /**
   * Records a round trip and waits for its reply, which arrives on its own turn of the event loop
   * like a server's. If concurrent replies arrived together, DataLoader would batch the loads that
   * follow them, which are separate queries in production. Timed runs do not record and get their
   * replies at once because a turn takes longer than the code being measured.
   */
  public async waitForReplyAsync(command: string, size?: number): Promise<void> {
    if (this.operations) {
      this.operations.push(size === undefined ? command : `${command} ${size}`);
      await setImmediate();
    }
  }
}

/** Implements the ioredis commands that `GenericRedisCacher` sends. Entries never expire. */
class StubRedis implements IRedis {
  public readonly log = new OperationLog();
  public store = new Map<string, string>();

  public async mget(...keys: string[]): Promise<(string | null)[]> {
    const values = keys.map((key) => this.store.get(key) ?? null);
    await this.log.waitForReplyAsync('MGET', keys.length);
    return values;
  }

  public async del(...keys: string[]): Promise<number> {
    const deletedKeys = keys.filter((key) => this.store.delete(key));
    await this.log.waitForReplyAsync('DEL', keys.length);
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
        await this.log.waitForReplyAsync('SET', entries.length);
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
  public readonly log = new OperationLog();
  public tables = new Map<string, readonly Row[]>();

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
    // Look tuples up in a set to keep the stub's share of the measured time small
    const tableRows = this.database.getRows(tableName);
    let rows: Row[];
    if (tableColumns.length === 1) {
      const column = tableColumns[0]!;
      const values = new Set(tableTuples.map((tuple) => tuple[0]));
      rows = tableRows.filter((row) => values.has(row[column]));
    } else {
      const tupleKeys = new Set(tableTuples.map((tuple) => JSON.stringify(tuple)));
      rows = tableRows.filter((row) =>
        tupleKeys.has(JSON.stringify(tableColumns.map((column) => row[column]))),
      );
    }
    await this.database.log.waitForReplyAsync('SELECT', rows.length);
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
    await this.database.log.waitForReplyAsync('SELECT', row ? 1 : 0);
    return row ?? null;
  }

  protected async insertInternalAsync(
    _queryInterface: any,
    tableName: string,
    object: object,
  ): Promise<object[]> {
    const row = { id: randomUUID(), ...object };
    this.database.tables.set(tableName, [...this.database.getRows(tableName), row]);
    await this.database.log.waitForReplyAsync('INSERT', 1);
    return [row];
  }

  protected async updateInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
    object: object,
  ): Promise<{ updatedRowCount: number }> {
    let updatedRowCount = 0;
    const rows = this.database.getRows(tableName).map((row) => {
      if (row[tableIdField] !== id) {
        return row;
      }
      updatedRowCount++;
      return { ...row, ...object };
    });
    this.database.tables.set(tableName, rows);
    await this.database.log.waitForReplyAsync('UPDATE', updatedRowCount);
    return { updatedRowCount };
  }

  protected async deleteInternalAsync(
    _queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
  ): Promise<number> {
    const rows = this.database.getRows(tableName);
    const remainingRows = rows.filter((row) => row[tableIdField] !== id);
    this.database.tables.set(tableName, remainingRows);
    const deletedRowCount = rows.length - remainingRows.length;
    await this.database.log.waitForReplyAsync('DELETE', deletedRowCount);
    return deletedRowCount;
  }
}

/** Records the statements that open and close transactions, which are round trips of their own. */
class StubQueryContextProvider extends EntityQueryContextProvider {
  constructor(private readonly log: OperationLog) {
    super();
  }

  protected getQueryInterface(): object {
    return {};
  }

  protected createTransactionRunner<T>(): (
    transactionScope: (queryInterface: any) => Promise<T>,
  ) => Promise<T> {
    return async (transactionScope) => {
      await this.log.waitForReplyAsync('BEGIN');
      const result = await transactionScope({});
      await this.log.waitForReplyAsync('COMMIT');
      return result;
    };
  }

  protected createNestedTransactionRunner<T>(): (
    transactionScope: (queryInterface: any) => Promise<T>,
  ) => Promise<T> {
    return async (transactionScope) => {
      await this.log.waitForReplyAsync('SAVEPOINT');
      const result = await transactionScope({});
      await this.log.waitForReplyAsync('RELEASE');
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

  /** Saves the contents of Redis and Postgres and returns a function that restores them. */
  readonly saveState: () => () => void;
}

export function createHarness(): Harness {
  const redis = new StubRedis();
  const database = new StubDatabase();
  const queryContextProvider = new StubQueryContextProvider(database.log);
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
    saveState: () => {
      const store = new Map(redis.store);
      const tables = new Map(database.tables);
      return () => {
        redis.store = new Map(store);
        database.tables = new Map(tables);
      };
    },
  };
}
