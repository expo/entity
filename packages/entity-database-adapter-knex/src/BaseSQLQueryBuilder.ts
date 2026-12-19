import type {
  EntityLoaderOrderByClause,
  EntityLoaderQuerySelectionModifiers,
} from './AuthorizationResultBasedKnexEntityLoader.ts';
import type { NullsOrdering } from './BasePostgresEntityDatabaseAdapter.ts';
import { OrderByOrdering } from './BasePostgresEntityDatabaseAdapter.ts';
import type { SQLFragment } from './SQLOperator.ts';

/**
 * Base SQL query builder that provides common functionality for building SQL queries.
 */
export abstract class BaseSQLQueryBuilder<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields,
  TResultType,
> {
  private executed = false;

  private readonly modifiers: {
    limit?: number;
    offset?: number;
    orderBy?: readonly EntityLoaderOrderByClause<TFields, TSelectedFields>[];
    forUpdate?: boolean;
    forShare?: boolean;
    skipLocked?: boolean;
  };

  constructor(
    private readonly sqlFragment: SQLFragment<Pick<TFields, TSelectedFields>>,
    modifiers: {
      limit?: number;
      offset?: number;
      orderBy?: readonly EntityLoaderOrderByClause<TFields, TSelectedFields>[];
      forUpdate?: boolean;
      forShare?: boolean;
      skipLocked?: boolean;
    },
  ) {
    this.modifiers = { ...modifiers };
  }

  /**
   * Limit the number of results
   */
  limit(n: number): this {
    this.modifiers.limit = n;
    return this;
  }

  /**
   * Skip a number of results
   */
  offset(n: number): this {
    this.modifiers.offset = n;
    return this;
  }

  /**
   * Lock the selected rows for update using `SELECT ... FOR UPDATE`. The lock is held until the
   * end of the transaction, so the query must be executed in a transactional query context.
   * Mutually exclusive with `forShare`.
   */
  forUpdate(): this {
    this.modifiers.forUpdate = true;
    return this;
  }

  /**
   * Lock the selected rows in share mode using `SELECT ... FOR SHARE`. The lock is held until the
   * end of the transaction, so the query must be executed in a transactional query context.
   * Mutually exclusive with `forUpdate`.
   */
  forShare(): this {
    this.modifiers.forShare = true;
    return this;
  }

  /**
   * Skip rows that are already locked by another transaction using `SKIP LOCKED` instead of waiting for them.
   * Requires `forUpdate()` or `forShare()`.
   */
  skipLocked(): this {
    this.modifiers.skipLocked = true;
    return this;
  }

  /**
   * Order by a field. Can be called multiple times to add multiple order bys.
   */
  orderBy(
    fieldName: TSelectedFields,
    order: OrderByOrdering = OrderByOrdering.ASCENDING,
    nulls?: NullsOrdering,
  ): this {
    this.modifiers.orderBy = [...(this.modifiers.orderBy ?? []), { fieldName, order, nulls }];
    return this;
  }

  /**
   * Order by a SQL fragment expression.
   * Provides type-safe, parameterized ORDER BY clauses
   *
   * @example
   * ```ts
   * query.orderByFragment(
   *   sql`(data->>'createdAt')::timestamp`,
   *   OrderByOrdering.DESCENDING,
   * );
   * // Generates ORDER BY clause that orders by the createdAt field in the JSONB data column, cast to a timestamp, in descending order.
   * // Note that the SQL fragment is parameterized, so it is safe from SQL injection.
   * // The generated SQL would look like: ORDER BY (data->>'createdAt')::timestamp DESC
   * ```
   *
   * @param fragment - The SQL fragment to order by. Must not include the ASC/DESC keyword, as ordering direction is determined by the `order` parameter.
   * @param order - The ordering direction (ascending or descending). Defaults to ascending.
   */
  orderBySQL(
    fragment: SQLFragment<Pick<TFields, TSelectedFields>>,
    order: OrderByOrdering = OrderByOrdering.ASCENDING,
    nulls?: NullsOrdering,
  ): this {
    this.modifiers.orderBy = [
      ...(this.modifiers.orderBy ?? []),
      { fieldFragment: fragment, order, nulls },
    ];
    return this;
  }

  /**
   * Get the current modifiers as QuerySelectionModifiersWithOrderByFragment<TFields>
   */
  protected getModifiers(): EntityLoaderQuerySelectionModifiers<TFields, TSelectedFields> {
    return this.modifiers;
  }

  /**
   * Get the SQL fragment
   */
  protected getSQLFragment(): SQLFragment<Pick<TFields, TSelectedFields>> {
    return this.sqlFragment;
  }

  /**
   * Execute the query and return results.
   * Implementation depends on the specific loader type.
   */
  public async executeAsync(): Promise<readonly TResultType[]> {
    if (this.executed) {
      throw new Error(
        'Query has already been executed. Create a new query builder to execute again.',
      );
    }
    this.executed = true;
    return await this.executeInternalAsync();
  }

  protected abstract executeInternalAsync(): Promise<readonly TResultType[]>;
}
