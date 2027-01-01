import invariant from 'invariant';

import type { EntityConfiguration } from './EntityConfiguration.ts';
import type { EntityQueryContext, EntityTransactionalQueryContext } from './EntityQueryContext.ts';
import {
  EntityDatabaseAdapterEmptyInsertResultError,
  EntityDatabaseAdapterEmptyUpdateResultError,
  EntityDatabaseAdapterExcessiveDeleteResultError,
  EntityDatabaseAdapterExcessiveInsertResultError,
  EntityDatabaseAdapterExcessiveUpdateResultError,
} from './errors/EntityDatabaseAdapterError.ts';
import type { FieldTransformerMap } from './internal/EntityFieldTransformationUtils.ts';
import {
  getDatabaseFieldForEntityField,
  transformDatabaseObjectToFields,
  transformFieldsToDatabaseObject,
  transformPartialDatabaseObjectToFields,
} from './internal/EntityFieldTransformationUtils.ts';
import type { IEntityLoadKey, IEntityLoadValue } from './internal/EntityLoadInterfaces.ts';

export const RESERVED_ENTITY_COUNT_QUERY_ALIAS = '__entity_count__';

const EMPTY_PARTIAL_FIELDS: Readonly<Record<string, never>> = Object.freeze({});

/**
 * A database adapter is an interface by which entity objects can be
 * fetched, inserted, updated, and deleted from a database. This base class
 * handles all entity field transformation. Subclasses are responsible for
 * implementing database-specific logic for a type of database.
 */
export abstract class EntityDatabaseAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> {
  protected readonly fieldTransformerMap: FieldTransformerMap;

  constructor(protected readonly entityConfiguration: EntityConfiguration<TFields, TIDField>) {
    this.fieldTransformerMap = this.getFieldTransformerMap();
  }

  /**
   * Transformer definitions for field types. Used to modify values as they are read from or written to
   * the database. Override in concrete subclasses to change transformation behavior.
   * If a field type is not present in the map, then fields of that type will not be transformed.
   */
  protected abstract getFieldTransformerMap(): FieldTransformerMap;

  /**
   * Fetch many objects where key is one of values.
   *
   * @param queryContext - query context with which to perform the fetch
   * @param key - load key being queried
   * @param values - load values being queried
   * @returns map from value to objects that match the query for that value
   */
  async fetchManyWhereAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    queryContext: EntityQueryContext,
    key: TLoadKey,
    values: readonly TLoadValue[],
  ): Promise<ReadonlyMap<TLoadValue, readonly Readonly<TFields>[]>> {
    const keyDatabaseColumns = key.getDatabaseColumns(this.entityConfiguration);
    const valueDatabaseValues = values.map((value) => key.getDatabaseValues(value));

    const results = await this.fetchManyWhereInternalAsync(
      queryContext.getQueryInterface(),
      this.entityConfiguration.tableName,
      keyDatabaseColumns,
      valueDatabaseValues,
    );

    const objects = results.map((result) =>
      transformDatabaseObjectToFields(this.entityConfiguration, this.fieldTransformerMap, result),
    );

    const objectMap = key.vendNewLoadValueMap<Readonly<TFields>[]>();
    for (const value of values) {
      objectMap.set(value, []);
    }

    objects.forEach((object) => {
      const objectMapKeyForObject = key.getLoadValueForObject(object);
      // Serialize the object only on failure since this runs for every row
      if (objectMapKeyForObject === null) {
        invariant(
          false,
          'One or more fields from the object is invalid for key %s; %s. This may indicate a faulty database adapter implementation.',
          key,
          JSON.stringify(object),
        );
      }
      const objectList = objectMap.get(objectMapKeyForObject);
      invariant(
        objectList !== undefined,
        'Unexpected object field value during database result transformation: %s. This should never happen.',
        objectMapKeyForObject,
      );
      objectList.push(object);
    });

    return objectMap;
  }

  protected abstract fetchManyWhereInternalAsync(
    queryInterface: any,
    tableName: string,
    tableColumns: readonly string[],
    tableTuples: (readonly any[])[],
  ): Promise<object[]>;

  /**
   * Fetch one objects where key is equal to value, null if no matching object exists.
   * Returned object is not guaranteed to be deterministic. Most concrete implementations will implement this
   * with a "first" or "limit 1" query.
   *
   * @param queryContext - query context with which to perform the fetch
   * @param key - load key being queried
   * @param value - load value being queried
   * @returns object that matches the query for the value
   */
  async fetchOneWhereAsync<
    TLoadKey extends IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    queryContext: EntityQueryContext,
    key: TLoadKey,
    value: TLoadValue,
  ): Promise<Readonly<TFields> | null> {
    const keyDatabaseColumns = key.getDatabaseColumns(this.entityConfiguration);
    const valueDatabaseValue = key.getDatabaseValues(value);

    const result = await this.fetchOneWhereInternalAsync(
      queryContext.getQueryInterface(),
      this.entityConfiguration.tableName,
      keyDatabaseColumns,
      valueDatabaseValue,
    );

    if (!result) {
      return null;
    }

    return transformDatabaseObjectToFields(
      this.entityConfiguration,
      this.fieldTransformerMap,
      result,
    );
  }

  protected abstract fetchOneWhereInternalAsync(
    queryInterface: any,
    tableName: string,
    tableColumns: readonly string[],
    tableTuple: readonly any[],
  ): Promise<object | null>;

  /**
   * Insert an object.
   *
   * @param queryContext - query context with which to perform the insert
   * @param object - the object to insert
   * @returns the inserted object
   */
  async insertAsync(
    queryContext: EntityQueryContext,
    object: Readonly<Partial<TFields>>,
  ): Promise<Readonly<TFields>> {
    return await this.runTrackedTransactionalWriteAsync(queryContext, object, async () => {
      const dbObject = transformFieldsToDatabaseObject(
        this.entityConfiguration,
        this.fieldTransformerMap,
        object,
      );
      const results = await this.insertInternalAsync(
        queryContext.getQueryInterface(),
        this.entityConfiguration.tableName,
        dbObject,
      );

      // These should never happen with a properly implemented database adapter unless the underlying database has weird triggers
      // or something.
      // These errors are exposed to help application developers detect and diagnose such issues.
      if (results.length > 1) {
        throw new EntityDatabaseAdapterExcessiveInsertResultError(
          `Excessive results from database adapter insert: ${this.entityConfiguration.tableName}`,
        );
      } else if (results.length === 0) {
        throw new EntityDatabaseAdapterEmptyInsertResultError(
          `Empty results from database adapter insert: ${this.entityConfiguration.tableName}`,
        );
      }

      return transformDatabaseObjectToFields(
        this.entityConfiguration,
        this.fieldTransformerMap,
        results[0]!,
      );
    });
  }

  /**
   * Insert a row with the database columns in `object` into `tableName`. Return the inserted row
   * with every column of the table, including defaults and generated values, as readers will
   * observe it, since the created entity is constructed from it without loading the row unless
   * `EntityConfiguration.reloadAfterCreate` is `true` or an automatic fallback applies. Filtered
   * updatable views should use `WITH CASCADED CHECK OPTION` (or set `reloadAfterCreate: true` on
   * `EntityConfiguration`) so inserts outside the view predicate are not returned as unreadable
   * rows. ID values must round-trip losslessly through the database driver and field codecs to
   * address the inserted row reliably.
   */
  protected abstract insertInternalAsync(
    queryInterface: any,
    tableName: string,
    object: object,
  ): Promise<object[]>;

  /**
   * Update an object.
   *
   * @param queryContext - query context with which to perform the update
   * @param idField - the field in the object that is the ID
   * @param id - the value of the ID field in the object
   * @param object - the object to update
   * @param columnsToReturn - database columns to return from the row before the update
   * @returns the values of `columnsToReturn` before the update as entity fields, or an empty object
   *          if the adapter doesn't return them
   */
  async updateAsync<K extends keyof TFields>(
    queryContext: EntityQueryContext,
    idField: K,
    id: any,
    object: Readonly<Partial<TFields>>,
    columnsToReturn: readonly string[] = [],
  ): Promise<Readonly<Partial<TFields>>> {
    const idColumn = getDatabaseFieldForEntityField(this.entityConfiguration, idField);
    const dbObject = transformFieldsToDatabaseObject(
      this.entityConfiguration,
      this.fieldTransformerMap,
      object,
    );
    return await this.runTrackedTransactionalWriteAsync(queryContext, undefined, async () => {
      const { updatedRowCount, objectBefore } = await this.updateInternalAsync(
        queryContext.getQueryInterface(),
        this.entityConfiguration.tableName,
        idColumn,
        id,
        dbObject,
        columnsToReturn,
      );

      if (updatedRowCount > 1) {
        // This should never happen with a properly implemented database adapter unless the underlying table has a non-unique
        // primary key column.
        throw new EntityDatabaseAdapterExcessiveUpdateResultError(
          `Excessive results from database adapter update: ${this.entityConfiguration.tableName}(id = ${id})`,
        );
      } else if (updatedRowCount === 0) {
        // This happens when the object to update does not exist. It may have been deleted by another process.
        throw new EntityDatabaseAdapterEmptyUpdateResultError(
          `Empty results from database adapter update: ${this.entityConfiguration.tableName}(id = ${id})`,
        );
      }

      return this.transformPartialDatabaseObject(objectBefore);
    });
  }

  /**
   * Update the row in `tableName` whose `tableIdField` equals `id` with the database columns in
   * `object`. Return the affected row count as `updatedRowCount`. For a single match and a
   * nonempty projection, return the previous values of `columnsToReturn` from that same statement
   * in `objectBefore`. Adapters that cannot return those values may omit them, though updating a
   * stale entity can then leave another writer's keys cached.
   */
  protected abstract updateInternalAsync(
    queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
    object: object,
    columnsToReturn: readonly string[],
  ): Promise<{ updatedRowCount: number; objectBefore?: object | undefined }>;

  /**
   * Delete an object by ID.
   *
   * @param queryContext - query context with which to perform the deletion
   * @param idField - the field in the object that is the ID
   * @param id - the value of the ID field in the object
   * @param columnsToReturn - database columns to return from the deleted row
   * @returns the values of `columnsToReturn` in the deleted row as entity fields, or an empty object
   *          if no row was deleted or the adapter doesn't return them
   */
  async deleteAsync<K extends keyof TFields>(
    queryContext: EntityQueryContext,
    idField: K,
    id: any,
    columnsToReturn: readonly string[] = [],
  ): Promise<Readonly<Partial<TFields>>> {
    const idColumn = getDatabaseFieldForEntityField(this.entityConfiguration, idField);
    return await this.runTrackedTransactionalWriteAsync(queryContext, undefined, async () => {
      const { deletedRowCount, deletedObject } = await this.deleteInternalAsync(
        queryContext.getQueryInterface(),
        this.entityConfiguration.tableName,
        idColumn,
        id,
        columnsToReturn,
      );

      if (deletedRowCount > 1) {
        throw new EntityDatabaseAdapterExcessiveDeleteResultError(
          `Excessive deletions from database adapter delete: ${this.entityConfiguration.tableName}(id = ${id})`,
        );
      } else if (deletedRowCount === 0) {
        return EMPTY_PARTIAL_FIELDS as Readonly<Partial<TFields>>;
      }

      return this.transformPartialDatabaseObject(deletedObject);
    });
  }

  /**
   * Delete the row in `tableName` whose `tableIdField` equals `id`. Return the affected row count
   * as `deletedRowCount`. For a single match and a nonempty projection, return the deleted values
   * of `columnsToReturn` from that same statement in `deletedObject`. Adapters that cannot return
   * those values may omit them, though deleting a stale entity can then leave another writer's
   * keys cached.
   */
  protected abstract deleteInternalAsync(
    queryInterface: any,
    tableName: string,
    tableIdField: string,
    id: any,
    columnsToReturn: readonly string[],
  ): Promise<{ deletedRowCount: number; deletedObject?: object | undefined }>;

  private async runTrackedTransactionalWriteAsync<T>(
    queryContext: EntityQueryContext,
    pendingInsertObject: Readonly<Partial<TFields>> | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const transactionalQueryContext = getTransactionalQueryContext(queryContext);
    const shouldTrack =
      transactionalQueryContext !== null &&
      !(
        pendingInsertObject !== undefined &&
        transactionalQueryContext.consumePendingCreateInsert(this, pendingInsertObject)
      );
    if (shouldTrack) {
      transactionalQueryContext.beginTreeWrite();
    }
    try {
      return await fn();
    } finally {
      if (shouldTrack) {
        transactionalQueryContext.endTreeWrite();
      }
    }
  }

  private transformPartialDatabaseObject(object?: object): Readonly<Partial<TFields>> {
    if (!object) {
      return EMPTY_PARTIAL_FIELDS as Readonly<Partial<TFields>>;
    }
    return transformPartialDatabaseObjectToFields(
      this.entityConfiguration,
      this.fieldTransformerMap,
      object,
    );
  }
}

function getTransactionalQueryContext(
  queryContext: EntityQueryContext,
): EntityTransactionalQueryContext | null {
  // Optional chaining tolerates mocked abstract EntityQueryContext instances without a runtime
  // isInTransaction method while matching transactional contexts across module instances
  return queryContext.isInTransaction?.() ? queryContext : null;
}
