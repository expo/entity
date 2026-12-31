import type { EntityConfiguration, FieldTransformer, FieldTransformerMap } from '@expo/entity';
import { getDatabaseFieldForEntityField, RESERVED_ENTITY_COUNT_QUERY_ALIAS } from '@expo/entity';
import type { Knex } from 'knex';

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
    columnsToReturn: readonly string[] = [],
  ): Promise<{ updatedRowCount: number; objectBefore?: object | undefined }> {
    if (columnsToReturn.length === 0) {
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
        .returning(returnOldColumns(queryInterface, tableName, columnsToReturn)),
    );
    return { updatedRowCount: rows.length, objectBefore: rows[0] };
  }

  protected deleteInternalAsync(
    queryInterface: Knex,
    tableName: string,
    tableIdField: string,
    id: any,
  ): Promise<number>;
  protected deleteInternalAsync(
    queryInterface: Knex,
    tableName: string,
    tableIdField: string,
    id: any,
    columnsToReturn: readonly string[],
  ): Promise<number | { deletedRowCount: number; deletedObject?: object | undefined }>;
  protected async deleteInternalAsync(
    queryInterface: Knex,
    tableName: string,
    tableIdField: string,
    id: any,
    columnsToReturn: readonly string[] = [],
  ): Promise<number | { deletedRowCount: number; deletedObject?: object | undefined }> {
    if (columnsToReturn.length === 0) {
      return await wrapNativePostgresCallAsync(() =>
        queryInterface.into(tableName).where(tableIdField, id).del(),
      );
    }

    const rows = await wrapNativePostgresCallAsync<object[]>(() =>
      queryInterface
        .into(tableName)
        .where(tableIdField, id)
        .returning(returnOldColumns(queryInterface, tableName, columnsToReturn))
        .del(),
    );
    return { deletedRowCount: rows.length, deletedObject: rows[0] };
  }
}

/**
 * Pick a `RETURNING WITH (OLD AS ...)` alias that does not collide with the target table name,
 * alias, or deterministic `wrapIdentifier` output when the target identifier appears in ordinary
 * SQL spelling (custom self-quoting hooks that emit Unicode-escaped target names remain outside
 * this text check), so the target table keeps its configured name and alias intact for qualified
 * write expressions.
 */
function pickOldRowAlias(queryInterface: Knex, tableName: string): string {
  const wrappedTarget = queryInterface.raw('??', [tableName]).toSQL().sql.toLowerCase();
  let alias = '__entity_old__';
  for (let suffix = 2; wrappedTarget.includes(alias); suffix++) {
    alias = `__entity_old_${suffix}__`;
  }
  return alias;
}

function quotePostgresIdentifier(identifier: string): string {
  const escapedQuotes = identifier.replaceAll('"', '""');
  if (escapedQuotes.includes('\\?')) {
    const escaped = escapedQuotes.replace(/[\\?]/g, (char) =>
      char === '\\' ? '\\005C' : '\\003F',
    );
    return `U&"${escaped}"`;
  }
  return `"${escapedQuotes}"`;
}

/**
 * Build a RETURNING list of the values that an update or delete overwrites using PostgreSQL 18's
 * `RETURNING WITH (OLD AS ...)` clause: https://www.postgresql.org/docs/18/dml-returning.html.
 * Naming the old row explicitly avoids re-aliasing the target table (preserving qualified write
 * expressions) and avoids shadowing when the target table or its alias is named "old". Pass each
 * column whole through `customWrapIdentifier` with a literal PostgreSQL quoter so Knex neither
 * splits on "." or " as " nor rewrites "*" or bracketed digits, while still applying a configured
 * `wrapIdentifier`. Escape "?" so the PostgreSQL client doesn't turn it into a binding
 * placeholder; when a backslash precedes "?", `quotePostgresIdentifier` emits a PostgreSQL
 * Unicode identifier escape (`U&"..."`) with no "?" for Knex to substitute. Custom
 * `wrapIdentifier` hooks must delegate final quoting to the supplied `origImpl` function for
 * column names containing `\?`.
 */
function returnOldColumns(
  queryInterface: Knex,
  tableName: string,
  columns: readonly string[],
): Knex.Raw {
  const oldAlias = pickOldRowAlias(queryInterface, tableName);
  const projectedColumns = columns
    .map((column) => {
      const wrapped = queryInterface.client.customWrapIdentifier(column, quotePostgresIdentifier);
      if (wrapped.includes('\\?')) {
        throw new Error(
          `Cannot return column ${JSON.stringify(column)} because the configured wrapIdentifier returned ${JSON.stringify(wrapped)} containing "\\?" without delegating quoting to the supplied origImpl function. Call origImpl inside wrapIdentifier so PostgreSQL Unicode identifier escapes are applied.`,
        );
      }
      return `"${oldAlias}".${wrapped.replaceAll('?', '\\?')}`;
    })
    .join(', ');
  return queryInterface.raw(`with (old as "${oldAlias}") ${projectedColumns}`);
}
