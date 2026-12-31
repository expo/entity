import type { EntityConfiguration, FieldTransformer, FieldTransformerMap } from '@expo/entity';
import { getDatabaseFieldForEntityField, RESERVED_ENTITY_COUNT_QUERY_ALIAS } from '@expo/entity';
import type { Knex } from 'knex';
import { Buffer } from 'node:buffer';

import type {
  TableFieldMultiValueEqualityCondition,
  TableFieldSingleValueEqualityCondition,
  TableQuerySelectionModifiers,
} from './BasePostgresEntityDatabaseAdapter.ts';
import {
  BasePostgresEntityDatabaseAdapter,
  NullsOrdering,
  OrderByOrdering,
} from './BasePostgresEntityDatabaseAdapter.ts';
import { JSONArrayField, MaybeJSONArrayField } from './EntityFields.ts';
import type { PostgresEntityDatabaseAdapterConfiguration } from './PostgresEntityDatabaseAdapterProvider.ts';
import type { SQLFragment } from './SQLOperator.ts';
import { wrapNativePostgresCallAsync } from './errors/wrapNativePostgresCallAsync.ts';

export class PostgresEntityDatabaseAdapter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> extends BasePostgresEntityDatabaseAdapter<TFields, TIDField> {
  constructor(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    private readonly adapterConfiguration: PostgresEntityDatabaseAdapterConfiguration = {},
  ) {
    super(entityConfiguration);
  }

  override get paginationMaxPageSize(): number | undefined {
    return this.adapterConfiguration.paginationMaxPageSize;
  }

  protected getFieldTransformerMap(): FieldTransformerMap {
    // Stringify JSON arrays because node-postgres encodes a JS array as a Postgres array literal.
    // Other values pass through unchanged, so null is stored as SQL NULL instead of JSON null.
    // http://knexjs.org/#Schema-json
    const jsonArrayTransformer: FieldTransformer<any> = {
      write: (val) => (Array.isArray(val) ? JSON.stringify(val) : val),
    };
    return new Map([
      [JSONArrayField.name, jsonArrayTransformer],
      [MaybeJSONArrayField.name, jsonArrayTransformer],
    ]);
  }

  protected async fetchManyWhereInternalAsync(
    queryInterface: Knex,
    tableName: string,
    tableColumns: readonly string[],
    tableTuples: any[][],
  ): Promise<object[]> {
    // For single column queries, use the ANY operator to derive a consistent
    // query shape in the postgres query stats table.
    // This produces a query of the form `SELECT * FROM table WHERE ("id") = ANY(?)`
    // with value bindings of the form `[[1]]`, thus not making different value cardinalities
    // produce different query shapes.
    //
    // But for multi-column queries, we must use the IN operator as the ANY operator
    // does not support anonymous composite types. The solution to keep using the ANY operator would be explicit
    // postgres type casting on each value in each tableTuple, thus creating a unique query shape and defeating the purpose.
    // The same applies to using UNNEST on anonymous composite types.
    // Note that this solution is not possible in entity though since we don't have the postgres column types and they
    // can't be derived dynamically.
    //
    // Therefore, for multi-column quries, we use the IN operator which produces a query of the form
    // `SELECT * FROM table WHERE ("id", "name") IN ((?, ?), (?, ?))` with value bindings of the form
    // `[[1, 'a'], [2, 'b']]`, which will produce a unique query shape in the postgres query stats table for
    // each value cardinality.
    //
    // We could use the IN operator for single column queries as well, but we prefer to use ANY to at least keep some
    // consistency in the query shape for the stats table.

    if (tableColumns.length === 1) {
      return await wrapNativePostgresCallAsync(() =>
        queryInterface
          .select()
          .from(tableName)
          .whereRaw(`(??) = ANY(?)`, [
            tableColumns[0]!,
            tableTuples.map((tableTuple) => tableTuple[0]),
          ]),
      );
    }

    return await wrapNativePostgresCallAsync(() =>
      queryInterface.select().from(tableName).whereIn(tableColumns, tableTuples),
    );
  }

  protected async fetchOneWhereInternalAsync(
    queryInterface: Knex,
    tableName: string,
    tableColumns: readonly string[],
    tableTuple: readonly any[],
  ): Promise<object | null> {
    const results = await this.fetchManyByFieldEqualityConjunctionInternalAsync(
      queryInterface,
      tableName,
      tableColumns.map((column, index) => ({
        tableField: column,
        tableValue: tableTuple[index],
      })),
      [],
      {
        limit: 1,
        orderBy: undefined,
        offset: undefined,
        forUpdate: undefined,
        forShare: undefined,
        skipLocked: undefined,
      },
    );
    return results[0] ?? null;
  }

  private applyQueryModifiersToQuery(
    query: Knex.QueryBuilder,
    querySelectionModifiers: TableQuerySelectionModifiers<TFields>,
  ): Knex.QueryBuilder {
    const { orderBy, offset, limit, forUpdate, forShare, skipLocked } = querySelectionModifiers;

    let ret = query;

    if (orderBy !== undefined) {
      for (const orderBySpecification of orderBy) {
        if ('columnName' in orderBySpecification) {
          ret = ret.orderBy(
            orderBySpecification.columnName,
            orderBySpecification.order,
            orderBySpecification.nulls,
          );
        } else {
          const orderDirection =
            orderBySpecification.order === OrderByOrdering.ASCENDING ? 'ASC' : 'DESC';
          const nullsSuffix = orderBySpecification.nulls
            ? ` NULLS ${orderBySpecification.nulls === NullsOrdering.FIRST ? 'FIRST' : 'LAST'}`
            : '';
          ret = ret.orderByRaw(
            `(${orderBySpecification.columnFragment.sql}) ${orderDirection}${nullsSuffix}`,
            orderBySpecification.columnFragment.getKnexBindings((fieldName) =>
              getDatabaseFieldForEntityField(this.entityConfiguration, fieldName),
            ),
          );
        }
      }
    }

    if (offset !== undefined) {
      ret = ret.offset(offset);
    }

    if (limit !== undefined) {
      ret = ret.limit(limit);
    }

    if (forUpdate) {
      ret = ret.forUpdate();
    }

    if (forShare) {
      ret = ret.forShare();
    }

    if (skipLocked) {
      ret = ret.skipLocked();
    }

    return ret;
  }

  private applyFieldEqualityConjunctionWhereClause(
    query: Knex.QueryBuilder,
    tableFieldSingleValueEqualityOperands: TableFieldSingleValueEqualityCondition[],
    tableFieldMultiValueEqualityOperands: TableFieldMultiValueEqualityCondition[],
  ): Knex.QueryBuilder {
    let result = query;

    for (const { tableField, tableValue } of tableFieldSingleValueEqualityOperands) {
      result =
        tableValue === null ? result.whereNull(tableField) : result.where(tableField, tableValue);
    }

    for (const { tableField, tableValues } of tableFieldMultiValueEqualityOperands) {
      const nonNullTableValues = tableValues.filter((tableValue) => tableValue !== null);
      result = result.where((builder) => {
        builder.whereRaw('?? = ANY(?)', [tableField, [...nonNullTableValues]]);
        // there was at least one null, allow null in this equality clause
        if (nonNullTableValues.length !== tableValues.length) {
          builder.orWhereNull(tableField);
        }
      });
    }

    return result;
  }

  protected async fetchManyByFieldEqualityConjunctionInternalAsync(
    queryInterface: Knex,
    tableName: string,
    tableFieldSingleValueEqualityOperands: TableFieldSingleValueEqualityCondition[],
    tableFieldMultiValueEqualityOperands: TableFieldMultiValueEqualityCondition[],
    querySelectionModifiers: TableQuerySelectionModifiers<TFields>,
  ): Promise<object[]> {
    let query = this.applyFieldEqualityConjunctionWhereClause(
      queryInterface.select().from(tableName),
      tableFieldSingleValueEqualityOperands,
      tableFieldMultiValueEqualityOperands,
    );
    query = this.applyQueryModifiersToQuery(query, querySelectionModifiers);
    return await wrapNativePostgresCallAsync(() => query);
  }

  private applySQLFragmentWhereClause(
    query: Knex.QueryBuilder,
    sqlFragment: SQLFragment<TFields>,
  ): Knex.QueryBuilder {
    return query.whereRaw(
      sqlFragment.sql,
      sqlFragment.getKnexBindings((fieldName) =>
        getDatabaseFieldForEntityField(this.entityConfiguration, fieldName),
      ),
    );
  }

  protected async fetchManyBySQLFragmentInternalAsync(
    queryInterface: Knex,
    tableName: string,
    sqlFragment: SQLFragment<TFields>,
    querySelectionModifiers: TableQuerySelectionModifiers<TFields>,
  ): Promise<object[]> {
    let query = this.applySQLFragmentWhereClause(
      queryInterface.select().from(tableName),
      sqlFragment,
    );
    query = this.applyQueryModifiersToQuery(query, querySelectionModifiers);
    return await wrapNativePostgresCallAsync(() => query);
  }

  protected async countByFieldEqualityConjunctionInternalAsync(
    queryInterface: Knex,
    tableName: string,
    tableFieldSingleValueEqualityOperands: TableFieldSingleValueEqualityCondition[],
    tableFieldMultiValueEqualityOperands: TableFieldMultiValueEqualityCondition[],
  ): Promise<number> {
    const query = this.applyFieldEqualityConjunctionWhereClause(
      queryInterface.count('*', { as: RESERVED_ENTITY_COUNT_QUERY_ALIAS }).from(tableName),
      tableFieldSingleValueEqualityOperands,
      tableFieldMultiValueEqualityOperands,
    );
    const result = await wrapNativePostgresCallAsync(() => query);
    return parseInt(String(result[0][RESERVED_ENTITY_COUNT_QUERY_ALIAS]), 10);
  }

  protected async countBySQLFragmentInternalAsync(
    queryInterface: Knex,
    tableName: string,
    sqlFragment: SQLFragment<TFields>,
  ): Promise<number> {
    const query = this.applySQLFragmentWhereClause(
      queryInterface.count('*', { as: RESERVED_ENTITY_COUNT_QUERY_ALIAS }).from(tableName),
      sqlFragment,
    );
    const result = await wrapNativePostgresCallAsync(() => query);
    return parseInt(String(result[0][RESERVED_ENTITY_COUNT_QUERY_ALIAS]), 10);
  }

  protected async insertInternalAsync(
    queryInterface: Knex,
    tableName: string,
    object: object,
  ): Promise<object[]> {
    return await wrapNativePostgresCallAsync(() =>
      queryInterface.insert(object).into(tableName).returning('*'),
    );
  }

  protected async updateInternalAsync(
    queryInterface: Knex,
    tableName: string,
    tableIdField: string,
    id: any,
    object: object,
    columnsToReturn: readonly string[],
  ): Promise<{ updatedRowCount: number; objectBefore?: object | undefined }> {
    const returningClause = prepareReturningOldColumns(queryInterface, tableName, columnsToReturn);
    if (!returningClause) {
      const updatedRowCount = await wrapNativePostgresCallAsync(() =>
        queryInterface.update(object).into(tableName).where(tableIdField, id),
      );
      return { updatedRowCount };
    }

    const rows = await wrapNativePostgresCallAsync<object[]>(() =>
      queryInterface
        .update(object)
        .into(tableName)
        .where(tableIdField, id)
        .returning(returningClause),
    );
    return rows.length === 1
      ? { updatedRowCount: 1, objectBefore: rows[0] }
      : { updatedRowCount: rows.length };
  }

  protected async deleteInternalAsync(
    queryInterface: Knex,
    tableName: string,
    tableIdField: string,
    id: any,
    columnsToReturn: readonly string[],
  ): Promise<{ deletedRowCount: number; deletedObject?: object | undefined }> {
    const returningClause = prepareReturningOldColumns(queryInterface, tableName, columnsToReturn);
    if (!returningClause) {
      const deletedRowCount = await wrapNativePostgresCallAsync(() =>
        queryInterface.into(tableName).where(tableIdField, id).del(),
      );
      return { deletedRowCount };
    }

    const rows = await wrapNativePostgresCallAsync<object[]>(() =>
      queryInterface.into(tableName).where(tableIdField, id).returning(returningClause).del(),
    );
    return rows.length === 1
      ? { deletedRowCount: 1, deletedObject: rows[0] }
      : { deletedRowCount: rows.length };
  }
}

const RESERVED_ENTITY_OLD_ROW_ALIAS = '__entity_old__';
// Match PostgreSQL's default NAMEDATALEN - 1 (63-byte UTF-8) identifier limit
const MAX_POSTGRES_IDENTIFIER_BYTES = 63;

/**
 * Prepare a RETURNING list of prior column values using PostgreSQL 18's
 * `RETURNING WITH (OLD AS ...)` clause: https://www.postgresql.org/docs/18/dml-returning.html.
 * Returns `undefined` when `columns` is empty so callers keep count-only SQL. Naming the old row
 * explicitly preserves target table names and Knex aliases (including tables or aliases named
 * "old") for qualified write expressions. Requires a Knex client resolving to the PostgreSQL
 * dialect (`client.dialect === 'postgresql'`) without `wrapIdentifier` or `postProcessResponse`
 * hooks, table names not containing `__entity_old__` (case-insensitive), and dense arrays of valid
 * UTF-8 column names (1 to 63 bytes without NUL or `?`) so literal quoting preserves names across
 * Knex and PostgreSQL.
 */
function prepareReturningOldColumns(
  queryInterface: Knex,
  tableName: string,
  columns: readonly string[],
): Knex.Raw | undefined {
  if (!Array.isArray(columns)) {
    throw new Error(
      `Cannot return prior columns from "${tableName}" because columnsToReturn must be a dense array of column names, received ${typeof columns}.`,
    );
  }
  if (columns.length === 0) {
    return undefined;
  }

  const { client } = queryInterface;
  if (client?.dialect !== 'postgresql') {
    throw new Error(
      `Cannot return prior columns from "${tableName}" with Knex dialect ${JSON.stringify(client?.dialect)}. Use a PostgreSQL Knex client connected to PostgreSQL 18 or newer.`,
    );
  }
  const clientConfig = client.config;
  if (clientConfig?.wrapIdentifier) {
    throw new Error(
      `Cannot return prior columns from "${tableName}" because the Knex client configures a custom wrapIdentifier hook. Remove wrapIdentifier from the Knex client and declare exact PostgreSQL column names in EntityConfiguration instead.`,
    );
  }
  if (clientConfig?.postProcessResponse) {
    throw new Error(
      `Cannot return prior columns from "${tableName}" because the Knex client configures a custom postProcessResponse hook. Remove postProcessResponse from the Knex client so returned column names and row shapes stay intact.`,
    );
  }
  if (tableName.toLowerCase().includes(RESERVED_ENTITY_OLD_ROW_ALIAS)) {
    throw new Error(
      `Cannot return prior columns from table ${JSON.stringify(tableName)} because it contains the reserved RETURNING alias "${RESERVED_ENTITY_OLD_ROW_ALIAS}". Rename the table or alias so it does not include "${RESERVED_ENTITY_OLD_ROW_ALIAS}".`,
    );
  }

  const projectedColumns: string[] = [];
  for (let index = 0; index < columns.length; index++) {
    const column: unknown = columns[index];
    if (!Object.hasOwn(columns, index) || typeof column !== 'string') {
      throw new Error(
        `Cannot return prior columns from "${tableName}" because columnsToReturn must be a dense array of strings (invalid entry at index ${index}: ${!Object.hasOwn(columns, index) ? 'empty slot' : typeof column}).`,
      );
    }
    projectedColumns.push(
      `"${RESERVED_ENTITY_OLD_ROW_ALIAS}".${quoteReturningColumn(column, tableName, index)}`,
    );
  }
  return queryInterface.raw(
    `with (old as "${RESERVED_ENTITY_OLD_ROW_ALIAS}") ${projectedColumns.join(', ')}`,
  );
}

function quoteReturningColumn(column: string, tableName: string, index: number): string {
  // Reject empty names, NUL, Knex's `?` positional binding marker, unpaired UTF-16 surrogates, and
  // names exceeding PostgreSQL's 63-byte default identifier limit
  if (
    column.length === 0 ||
    /[\0?\uD800-\uDFFF]/u.test(column) ||
    Buffer.byteLength(column, 'utf8') > MAX_POSTGRES_IDENTIFIER_BYTES
  ) {
    throw new Error(
      `Cannot return column ${JSON.stringify(column)} at index ${index} from "${tableName}". Use a valid UTF-8 column name of 1 to ${MAX_POSTGRES_IDENTIFIER_BYTES} bytes without NUL or "?" so PostgreSQL and Knex preserve it.`,
    );
  }
  return '"' + column.replaceAll('"', '""') + '"';
}
