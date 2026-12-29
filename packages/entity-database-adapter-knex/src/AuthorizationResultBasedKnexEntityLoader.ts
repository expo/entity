import type {
  EntityClassConstructor,
  EntityClassTarget,
  EntityConfiguration,
  EntityPrivacyPolicy,
  EntityQueryContext,
  IEntityConstructionUtils,
  IEntityMetricsAdapter,
  PolymorphicDiscriminatorFilter,
  ReadonlyEntity,
  SerializedSingleFieldValueHolder,
  ViewerContext,
} from '@expo/entity';
import {
  computeIfAbsent,
  EntityNotFoundError,
  EnumField,
  IntField,
  mapMap,
  resolveEntityClassTarget,
  SingleFieldValueHolder,
  StrictEnumField,
  StringField,
  UUIDField,
} from '@expo/entity';
import type { Result } from '@expo/results';
import { result } from '@expo/results';
import assert, { AssertionError } from 'assert';

import type {
  FieldEqualityCondition,
  NullsOrdering,
  OrderByOrdering,
} from './BasePostgresEntityDatabaseAdapter.ts';
import { isSingleValueFieldEqualityCondition } from './BasePostgresEntityDatabaseAdapter.ts';
import { BaseSQLQueryBuilder } from './BaseSQLQueryBuilder.ts';
import type { PaginationStrategy } from './PaginationStrategy.ts';
import { arrayValue, entityField, sql, SQLExpression, SQLFragment } from './SQLOperator.ts';
import type {
  Connection,
  EntityKnexDataManager,
  PageInfo,
} from './internal/EntityKnexDataManager.ts';
import type { NonNullableKeys } from './internal/utilityTypes.ts';

export type EntityLoaderBaseOrderByClause = {
  /**
   * The OrderByOrdering to order by.
   */
  order: OrderByOrdering;

  /**
   * Optional nulls ordering for this order by clause. If not provided, no specific nulls ordering is applied.
   */
  nulls?: NullsOrdering | undefined;
};

export type EntityLoaderFieldNameOrderByClause<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> = EntityLoaderBaseOrderByClause & {
  /**
   * The field name to order by.
   */
  fieldName: TSelectedFields;
};

export type EntityLoaderFieldFragmentOrderByClause<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> = EntityLoaderBaseOrderByClause & {
  /**
   * The SQL fragment to order by, which can reference selected fields. Example: `COALESCE(NULLIF(display_name, ''), split_part(full_name, '/', 2))`.
   * May not contain ASC or DESC, as ordering direction is controlled by the `order` property.
   */
  fieldFragment: SQLFragment<Pick<TFields, TSelectedFields>>;
};

export type EntityLoaderOrderByClause<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> =
  | EntityLoaderFieldNameOrderByClause<TFields, TSelectedFields>
  | EntityLoaderFieldFragmentOrderByClause<TFields, TSelectedFields>;

/**
 * Row locking modifier that locks the selected rows for update using `SELECT ... FOR UPDATE`.
 * The lock is held until the end of the transaction, so the query context must be transactional.
 */
export interface EntityLoaderForUpdateRowLockingModifier {
  forUpdate: true;
  forShare?: never;
}

/**
 * Row locking modifier that locks the selected rows in share mode using `SELECT ... FOR SHARE`.
 * The lock is held until the end of the transaction, so the query context must be transactional.
 */
export interface EntityLoaderForShareRowLockingModifier {
  forShare: true;
  forUpdate?: never;
}

/**
 * Row locking modifiers for load methods that never report a missing row as an error. Exactly one of
 * `forUpdate` or `forShare` is required. `skipLocked` may be set to skip rows already locked by another
 * transaction (using `SKIP LOCKED`) instead of waiting for them; skipped rows are reported as missing.
 */
export type EntityLoaderRowLockingModifiers = (
  | EntityLoaderForUpdateRowLockingModifier
  | EntityLoaderForShareRowLockingModifier
) & {
  skipLocked?: boolean;
};

/**
 * Row locking modifiers for load methods that throw when a row is missing. Exactly one of `forUpdate`
 * or `forShare` is required. `skipLocked` is not permitted since a row skipped because another transaction
 * holds a lock on it would be indistinguishable from a row that does not exist.
 */
export type EntityLoaderRowLockingModifiersWithoutSkipLocked = (
  | EntityLoaderForUpdateRowLockingModifier
  | EntityLoaderForShareRowLockingModifier
) & {
  skipLocked?: never;
};

/**
 * SQL modifiers that only affect the selection but not the projection.
 */
export interface EntityLoaderQuerySelectionModifiers<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> {
  /**
   * Order the entities by specified columns and orders.
   */
  orderBy?: readonly EntityLoaderOrderByClause<TFields, TSelectedFields>[];

  /**
   * Skip the specified number of entities queried before returning.
   */
  offset?: number;

  /**
   * Limit the number of entities returned.
   */
  limit?: number;

  /**
   * Lock the selected rows for update using `SELECT ... FOR UPDATE`. The lock is held until the
   * end of the transaction, so the query context must be transactional. Mutually exclusive with `forShare`.
   */
  forUpdate?: boolean;

  /**
   * Lock the selected rows in share mode using `SELECT ... FOR SHARE`. The lock is held until the
   * end of the transaction, so the query context must be transactional. Mutually exclusive with `forUpdate`.
   */
  forShare?: boolean;

  /**
   * Skip rows that are already locked by another transaction using `SKIP LOCKED` instead of waiting for them.
   * Requires `forUpdate` or `forShare`.
   */
  skipLocked?: boolean;
}

/**
 * Function to be used for constructing search fields based on field names.
 * The function takes a field name and returns a SQLFragment that can be used in the search field portion.
 */
export type EntityLoaderFieldNameConstructorFn<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> = (fieldName: TSelectedFields) => SQLFragment<TFields>;

/**
 * Specification for a search field that is a manually constructed SQLFragment. Useful for complex search fields that require
 * transformations to make nullable fields non-null or to make combinations of multiple fields.
 */
export type EntityLoaderSearchFieldSQLFragmentFnSpecification<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> = {
  /**
   * Function that constructs the SQLFragment for the search field.
   *
   * @param getFragmentForFieldName - A helper function that takes a field name and returns a SQLFragment for that field, which should be used
   *                                  to construct the final SQLFragment for the search field.
   * @returns a SQLFragment representing the search field, which must reference selected fields through the provided helper function.
   *
   * @example
   * For example, to construct a search field that searches by display name (nullable column) with fallback to full name,
   * the fieldConstructor function could be implemented as follows:
   * ```
   * fieldConstructor: (getFragmentForFieldName) => {
   *   const displayNameFragment = getFragmentForFieldName('display_name');
   *   const fullNameFragment = getFragmentForFieldName('full_name');
   *   return sql`COALESCE(NULLIF(${displayNameFragment}, ''), split_part(${fullNameFragment}, '/', 2))`;
   * }
   * ```
   */
  fieldConstructor: (
    /**
     * Helper function to get a SQLFragment for a given field name, which should be used to construct the final SQLFragment for the search field.
     */
    getFragmentForFieldName: EntityLoaderFieldNameConstructorFn<TFields, TSelectedFields>,
  ) => SQLFragment<Pick<TFields, TSelectedFields>>;
};

/**
 * Set of selected fields that are non-nullable, which can be used for search fields that require non-nullable fields.
 * To use a nullable field as a search field, use an EntityLoaderSearchFieldSQLFragmentFnSpecification with appropriate SQL
 * to handle null values, such as `COALESCE(field_name, '')` to treat nulls as empty strings for searching.
 */
export type NonNullableSelectedFields<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields,
> = TSelectedFields & NonNullableKeys<TFields>;

/**
 * Specification for a search field that can be either a simple selected field name (which must be non-nullable) or a manually constructed
 * SQLFragment using EntityLoaderSearchFieldSQLFragmentFnSpecification.
 */
export type EntityLoaderSearchFieldSpecification<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> =
  | NonNullableSelectedFields<TFields, TSelectedFields>
  | EntityLoaderSearchFieldSQLFragmentFnSpecification<TFields, TSelectedFields>;

/**
 * Base specification shared by all search-based pagination strategies.
 */
export interface SearchSpecificationBase<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> {
  /**
   * The search term to search for. Must be a non-empty string.
   */
  term: string;

  /**
   * The fields to search within.
   */
  fields: readonly EntityLoaderSearchFieldSpecification<TFields, TSelectedFields>[];
}

/**
 * Search specification for case-insensitive pattern matching using the SQL ILIKE operator.
 */
export interface ILikeSearchSpecification<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> extends SearchSpecificationBase<TFields, TSelectedFields> {
  /**
   * Case-insensitive pattern matching search using SQL ILIKE operator.
   * Results are ordered by the fields being searched within in the order specified, then by ID for tie-breaking and stable pagination.
   */
  strategy: PaginationStrategy.ILIKE_SEARCH;
}

/**
 * Search specification for similarity search using PostgreSQL trigram similarity.
 */
export interface TrigramSearchSpecification<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> extends SearchSpecificationBase<TFields, TSelectedFields> {
  /**
   * Similarity search using PostgreSQL trigram similarity. Results are ordered by exact match priority, then by similarity score, then by specified extra order by fields if provided, then by ID for tie-breaking and stable pagination.
   * Note that trigram similarity search can be significantly slower than ILIKE search, especially on large datasets without appropriate indexes, and results may not be as relevant as more advanced full-text search solutions.
   * It is recommended to use this strategy only when ILIKE search does not meet the application's needs and to ensure appropriate database indexing for performance.
   */
  strategy: PaginationStrategy.TRIGRAM_SEARCH;

  /**
   * Similarity threshold for trigram matching.
   * Must be between 0 and 1, where:
   * - 0 matches everything
   * - 1 requires exact match
   *
   * Recommended threshold values:
   * - 0.3: Loose matching, allows more variation (default PostgreSQL similarity threshold)
   * - 0.4-0.5: Moderate matching, good balance for most use cases
   * - 0.6+: Strict matching, requires high similarity
   */
  threshold: number;

  /**
   * Optional additional fields to order by after similarity score and before ID for tie-breaking.
   * These fields are independent of search fields and can be used to provide meaningful
   * ordering when multiple results have the same similarity score.
   */
  extraOrderByFields?: readonly EntityLoaderSearchFieldSpecification<TFields, TSelectedFields>[];
}

/**
 * Pagination specification for standard (non-search) pagination.
 */
export interface StandardPaginationSpecification<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> {
  /**
   * Standard pagination without search. Results are ordered by the specified orderBy fields.
   */
  strategy: PaginationStrategy.STANDARD;

  /**
   * Order the entities by specified columns and orders. If the ID field is not included, it will be automatically added for stable pagination.
   */
  orderBy: readonly EntityLoaderOrderByClause<TFields, TSelectedFields>[];
}

/**
 * Pagination specification for SQL-based pagination (with or without search).
 */
export type PaginationSpecification<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> =
  | StandardPaginationSpecification<TFields, TSelectedFields>
  | ILikeSearchSpecification<TFields, TSelectedFields>
  | TrigramSearchSpecification<TFields, TSelectedFields>;

/**
 * Base unified pagination arguments
 */
interface EntityLoaderBaseUnifiedPaginationArgs<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> {
  /**
   * SQLFragment representing the WHERE clause to filter the entities being paginated.
   */
  where?: SQLFragment<Pick<TFields, TSelectedFields>>;

  /**
   * Pagination specification determining how to order and paginate results.
   */
  pagination: PaginationSpecification<TFields, TSelectedFields>;
}

/**
 * Forward unified pagination arguments
 */
export interface EntityLoaderForwardUnifiedPaginationArgs<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> extends EntityLoaderBaseUnifiedPaginationArgs<TFields, TSelectedFields> {
  /**
   * The number of entities to return starting from the entity after the cursor. Must be a positive integer.
   */
  first: number;

  /**
   * The number of entities to return starting from the entity before the cursor. Must be a positive integer.
   * Not allowed with forward pagination.
   */
  last?: never;

  /**
   * The cursor to paginate after for forward pagination.
   */
  after?: string;

  /**
   * The cursor to paginate before for backward pagination.
   * Not allowed with forward pagination.
   */
  before?: never;
}

/**
 * Backward unified pagination arguments
 */
export interface EntityLoaderBackwardUnifiedPaginationArgs<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> extends EntityLoaderBaseUnifiedPaginationArgs<TFields, TSelectedFields> {
  /**
   * The number of entities to return starting from the entity after the cursor. Must be a positive integer.
   * Not allowed with backward pagination.
   */
  first?: never;

  /**
   * The number of entities to return starting from the entity before the cursor. Must be a positive integer.
   */
  last: number;

  /**
   * The cursor to paginate after for forward pagination.
   * Not allowed with backward pagination.
   */
  after?: never;

  /**
   * The cursor to paginate before for backward pagination.
   */
  before?: string;
}

/**
 * Load page pagination arguments, which can be either forward or backward unified pagination arguments.
 */
export type EntityLoaderLoadPageArgs<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> =
  | EntityLoaderForwardUnifiedPaginationArgs<TFields, TSelectedFields>
  | EntityLoaderBackwardUnifiedPaginationArgs<TFields, TSelectedFields>;

/**
 * Authorization-result-based knex entity loader for non-data-loader-based load methods.
 * All loads through this loader are results (or null for some loader methods), where an
 * unsuccessful result means an authorization error or entity construction error occurred.
 * Other errors are thrown.
 */
export class AuthorizationResultBasedKnexEntityLoader<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any>,
  TPrivacyPolicy extends EntityPrivacyPolicy<any, any, any, any, any>,
  TSelectedFields extends keyof TFields = Extract<
    keyof ReturnType<TEntity['getAllFields']>,
    keyof TFields
  >,
> {
  /** @internal */
  readonly discriminatorFilter: PolymorphicDiscriminatorFilter<TFields> | undefined;

  private readonly entityTarget: EntityClassTarget<TEntity>;
  private readonly entityName: string;
  private readonly isPolymorphic: boolean;

  constructor(
    queryContext: EntityQueryContext,
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    entityClasses: ReadonlySet<EntityClassConstructor<NoInfer<TEntity>>>,
    knexDataManager: EntityKnexDataManager<TFields, TIDField>,
    metricsAdapter: IEntityMetricsAdapter,
    constructionUtils: IEntityConstructionUtils<TFields, TEntity, TSelectedFields>,
    discriminatorFilter: PolymorphicDiscriminatorFilter<TFields>,
  );
  constructor(
    queryContext: EntityQueryContext,
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    entityClass: {
      readonly name: string;
      new (constructorParam: {
        viewerContext: TViewerContext;
        id: TFields[TIDField];
        databaseFields: Readonly<TFields>;
        selectedFields: Readonly<Pick<TFields, TSelectedFields>>;
      }): TEntity;
      defineCompanionDefinition(): {
        readonly privacyPolicyClass: new () => TPrivacyPolicy;
      };
    },
    knexDataManager: EntityKnexDataManager<TFields, TIDField>,
    metricsAdapter: IEntityMetricsAdapter,
    constructionUtils: IEntityConstructionUtils<TFields, TEntity, TSelectedFields>,
  );
  constructor(
    private readonly queryContext: EntityQueryContext,
    private readonly entityConfiguration: EntityConfiguration<TFields, TIDField>,
    entityClassOrClasses:
      | EntityClassConstructor<NoInfer<TEntity>>
      | ReadonlySet<EntityClassConstructor<NoInfer<TEntity>>>,
    private readonly knexDataManager: EntityKnexDataManager<TFields, TIDField>,
    protected readonly metricsAdapter: IEntityMetricsAdapter,
    private readonly constructionUtils: IEntityConstructionUtils<TFields, TEntity, TSelectedFields>,
    discriminatorFilter?: PolymorphicDiscriminatorFilter<TFields>,
  ) {
    const { entityTarget, entityName, isPolymorphic } =
      resolveEntityClassTarget(entityClassOrClasses);
    this.entityTarget = entityTarget;
    this.entityName = entityName;
    this.isPolymorphic = isPolymorphic;
    if (isPolymorphic) {
      assert(
        discriminatorFilter !== undefined,
        'Polymorphic AuthorizationResultBasedKnexEntityLoader requires a discriminatorFilter',
      );
      this.discriminatorFilter = validatePostgresDiscriminatorFilter(
        entityConfiguration,
        discriminatorFilter,
      );
    } else {
      this.discriminatorFilter = undefined;
    }
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * @returns entity result for matching ID, where result error can be UnauthorizedError or EntityNotFoundError.
   */
  async loadByIDFromDatabaseAsync(
    id: TFields[TIDField],
    modifiers: EntityLoaderRowLockingModifiersWithoutSkipLocked,
  ): Promise<Result<TEntity>> {
    const entityResults = await this.loadManyByIDsFromDatabaseAsync([id], modifiers);
    const entityResult = entityResults.get(id);
    assert(entityResult !== undefined, `${id} should be guaranteed to be present in returned map`);
    return entityResult;
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * @returns entity result for matching ID, or null if no entity exists for ID, where result error can be UnauthorizedError.
   */
  async loadByIDNullableFromDatabaseAsync(
    id: TFields[TIDField],
    modifiers: EntityLoaderRowLockingModifiers,
  ): Promise<Result<TEntity> | null> {
    const entityResults = await this.loadManyByIDsNullableFromDatabaseAsync([id], modifiers);
    return entityResults.get(id) ?? null;
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * @returns map from ID to corresponding entity result, where result error can be UnauthorizedError or EntityNotFoundError.
   */
  async loadManyByIDsFromDatabaseAsync(
    ids: readonly TFields[TIDField][],
    modifiers: EntityLoaderRowLockingModifiersWithoutSkipLocked,
  ): Promise<ReadonlyMap<TFields[TIDField], Result<TEntity>>> {
    const entityResults = await this.loadManyByIDsNullableFromDatabaseAsync(ids, modifiers);
    return mapMap(
      entityResults,
      (entityResult, id) =>
        entityResult ??
        result(
          new EntityNotFoundError(
            typeof this.entityTarget === 'function'
              ? {
                  entityClass: this.entityTarget,
                  fieldName: this.entityConfiguration.idField,
                  fieldValue: id,
                }
              : {
                  entityClasses: this.entityTarget,
                  fieldName: this.entityConfiguration.idField,
                  fieldValue: id,
                },
          ),
        ),
    );
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * @returns map from ID to nullable corresponding entity result, where result error can be UnauthorizedError.
   */
  async loadManyByIDsNullableFromDatabaseAsync(
    ids: readonly TFields[TIDField][],
    modifiers: EntityLoaderRowLockingModifiers,
  ): Promise<ReadonlyMap<TFields[TIDField], Result<TEntity> | null>> {
    const idField = this.entityConfiguration.idField;
    // Snapshot ids before awaiting the database query so caller mutations to the input array
    // cannot drop or swap entries in the returned map
    const requestedIds = [...ids];
    this.constructionUtils.validateFieldAndValues(idField, requestedIds);

    const fieldObjects =
      requestedIds.length > 0
        ? await this.knexDataManager.loadManyByFieldEqualityConjunctionAsync(
            this.queryContext,
            appendDiscriminatorCondition(
              [{ fieldName: idField, fieldValues: requestedIds }],
              this.discriminatorFilter,
            ),
            modifiers,
          )
        : [];

    // Match rows to IDs by serialized value because the database may return distinct instances for equal IDs
    const fieldObjectsBySerializedID = new Map<
      SerializedSingleFieldValueHolder,
      Readonly<TFields>[]
    >();
    const idsToFieldObjects = new Map<TFields[TIDField], Readonly<TFields>[]>();
    for (const id of requestedIds) {
      const serializedID = SingleFieldValueHolder.serializeValue(id);
      let fieldObjectsForID = fieldObjectsBySerializedID.get(serializedID);
      if (!fieldObjectsForID) {
        fieldObjectsForID = [];
        fieldObjectsBySerializedID.set(serializedID, fieldObjectsForID);
      }
      idsToFieldObjects.set(id, fieldObjectsForID);
    }
    for (const fieldObject of fieldObjects) {
      const id = fieldObject[idField];
      const fieldObjectsForID = fieldObjectsBySerializedID.get(
        SingleFieldValueHolder.serializeValue(id),
      );
      if (fieldObjectsForID) {
        fieldObjectsForID.push(fieldObject);
      } else {
        // Key the row by its own ID when only the database considers it equal to a requested ID,
        // such as a citext ID in another case
        computeIfAbsent(idsToFieldObjects, id, () => []).push(fieldObject);
      }
    }

    const idsToEntityResults =
      await this.constructionUtils.constructAndAuthorizeEntitiesAsync(idsToFieldObjects);
    return mapMap(idsToEntityResults, (entityResults) => entityResults[0] ?? null);
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * For polymorphic loaders, discriminator pushdown is intentionally omitted so table-wide
   * uniqueness is checked on raw rows before classification or authorization; row locks therefore
   * cover all rows returned by this query, including unmapped subtypes.
   * @returns entity result where uniqueFieldName equals fieldValue, or null if no entity matches the condition, where result error can be UnauthorizedError.
   * @throws when multiple entities match the condition
   */
  async loadByFieldEqualingFromDatabaseAsync<N extends keyof Pick<TFields, TSelectedFields>>(
    uniqueFieldName: N,
    fieldValue: NonNullable<TFields[N]>,
    modifiers: EntityLoaderRowLockingModifiers,
  ): Promise<Result<TEntity> | null> {
    this.constructionUtils.validateFieldAndValues(uniqueFieldName, [fieldValue]);
    // Omit discriminator pushdown so table-wide uniqueness violations are detected on raw rows
    // before classification or authorization, matching AuthorizationResultBasedEntityLoader
    const fieldObjects = await this.knexDataManager.loadManyByFieldEqualityConjunctionAsync(
      this.queryContext,
      [{ fieldName: uniqueFieldName, fieldValue }],
      modifiers,
    );
    if (fieldObjects.length > 1) {
      throw createMultipleRowsError(
        this.isPolymorphic,
        this.entityConfiguration.tableName,
        this.entityName,
        `${String(uniqueFieldName)}=${String(fieldValue)}`,
      );
    }
    const entityResults =
      await this.constructionUtils.constructAndAuthorizeEntitiesArrayAsync(fieldObjects);
    return entityResults[0] ?? null;
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * @returns array of entity results where fieldName equals fieldValue, where result error can be UnauthorizedError
   */
  async loadManyByFieldEqualingFromDatabaseAsync<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldName: N,
    fieldValue: NonNullable<TFields[N]>,
    modifiers: EntityLoaderRowLockingModifiers,
  ): Promise<readonly Result<TEntity>[]> {
    return await this.loadManyByFieldEqualityConjunctionAsync(
      [{ fieldName, fieldValue }],
      modifiers,
    );
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * @returns the first entity results that matches the query, where result error can be
   *  UnauthorizedError
   */
  async loadFirstByFieldEqualityConjunctionAsync<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldEqualityOperands: readonly FieldEqualityCondition<TFields, N>[],
    querySelectionModifiers: Omit<
      EntityLoaderQuerySelectionModifiers<TFields, TSelectedFields>,
      'limit'
    > &
      Required<Pick<EntityLoaderQuerySelectionModifiers<TFields, TSelectedFields>, 'orderBy'>>,
  ): Promise<Result<TEntity> | null> {
    const results = await this.loadManyByFieldEqualityConjunctionAsync(fieldEqualityOperands, {
      ...querySelectionModifiers,
      limit: 1,
    });
    return results[0] ?? null;
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * @returns array of entity results that match the query, where result error can be UnauthorizedError
   */
  async loadManyByFieldEqualityConjunctionAsync<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldEqualityOperands: readonly FieldEqualityCondition<TFields, N>[],
    querySelectionModifiers: EntityLoaderQuerySelectionModifiers<TFields, TSelectedFields> = {},
  ): Promise<readonly Result<TEntity>[]> {
    for (const fieldEqualityOperand of fieldEqualityOperands) {
      const fieldValues = isSingleValueFieldEqualityCondition(fieldEqualityOperand)
        ? [fieldEqualityOperand.fieldValue]
        : fieldEqualityOperand.fieldValues;
      this.constructionUtils.validateFieldAndValues(fieldEqualityOperand.fieldName, fieldValues);
    }

    const fieldObjects = await this.knexDataManager.loadManyByFieldEqualityConjunctionAsync(
      this.queryContext,
      appendDiscriminatorCondition(fieldEqualityOperands, this.discriminatorFilter),
      querySelectionModifiers,
    );
    return await this.constructionUtils.constructAndAuthorizeEntitiesArrayAsync(fieldObjects);
  }

  /**
   * Count entities matching the conjunction of field equality operands.
   * This does not perform authorization since count does not load full entities.
   * Note that this should be used with the same caution as loadManyByFieldEqualityConjunctionAsync
   * regarding indexing since counts can be expensive on large datasets without appropriate indexes.
   *
   * @returns count of entities matching the filters
   */
  async countByFieldEqualityConjunctionAsync<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldEqualityOperands: readonly FieldEqualityCondition<TFields, N>[],
  ): Promise<number> {
    for (const fieldEqualityOperand of fieldEqualityOperands) {
      const fieldValues = isSingleValueFieldEqualityCondition(fieldEqualityOperand)
        ? [fieldEqualityOperand.fieldValue]
        : fieldEqualityOperand.fieldValues;
      this.constructionUtils.validateFieldAndValues(fieldEqualityOperand.fieldName, fieldValues);
    }

    return await this.knexDataManager.countByFieldEqualityConjunctionAsync(
      this.queryContext,
      appendDiscriminatorCondition(fieldEqualityOperands, this.discriminatorFilter),
    );
  }

  /**
   * Count entities matching a SQL fragment.
   * This does not perform authorization since count does not load full entities.
   * Note that this should be used with the same caution as loadManyBySQL regarding indexing
   * since counts can be expensive on large datasets without appropriate indexes.
   *
   * @returns count of entities matching the query
   */
  async countBySQLAsync(fragment: SQLFragment<Pick<TFields, TSelectedFields>>): Promise<number> {
    return await this.knexDataManager.countBySQLFragmentAsync(
      this.queryContext,
      applyDiscriminatorToSQLFragment(fragment, this.discriminatorFilter),
    );
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * @returns SQL query builder for building and executing SQL queries that when executed returns entity results where result error can be UnauthorizedError.
   */
  loadManyBySQL(
    fragment: SQLFragment<Pick<TFields, TSelectedFields>>,
    modifiers: EntityLoaderQuerySelectionModifiers<TFields, TSelectedFields> = {},
  ): AuthorizationResultBasedSQLQueryBuilder<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  > {
    return new AuthorizationResultBasedSQLQueryBuilder(
      this.knexDataManager,
      this.constructionUtils,
      this.queryContext,
      fragment,
      modifiers,
      this.discriminatorFilter,
    );
  }

  /**
   * Load a page of entities with Relay-style cursor pagination using a unified pagination specification.
   * Only returns successfully authorized entities for cursor stability; failed authorization results are filtered out.
   *
   * @returns Connection with only successfully authorized entities
   */
  async loadPageAsync(
    args: EntityLoaderLoadPageArgs<TFields, TSelectedFields>,
  ): Promise<Connection<TEntity>> {
    const pageResult = await this.knexDataManager.loadPageAsync(
      this.queryContext,
      applyDiscriminatorToLoadPageArgs(args, this.discriminatorFilter),
    );

    const edgeResults = await Promise.all(
      pageResult.edges.map(async (edge) => {
        const entityResult = await this.constructionUtils.constructAndAuthorizeEntityAsync(
          edge.node,
        );
        if (!entityResult || !entityResult.ok) {
          return null;
        }
        return {
          ...edge,
          node: entityResult.value,
        };
      }),
    );
    const edges = edgeResults.filter((edge) => edge !== null);
    const pageInfo: PageInfo = {
      ...pageResult.pageInfo,
      startCursor: edges[0]?.cursor ?? null,
      endCursor: edges[edges.length - 1]?.cursor ?? null,
    };

    return {
      edges,
      pageInfo,
    };
  }

  /**
   * Authorization-result-based version of the EnforcingKnexEntityLoader method by the same name.
   * @returns The pagination cursor for the given entity.
   */
  getPaginationCursorForEntity(entity: TEntity): string {
    return this.knexDataManager.getCursorForEntityID(entity.getID());
  }
}

/**
 * SQL query builder implementation for AuthorizationResultBasedKnexEntityLoader.
 */
export class AuthorizationResultBasedSQLQueryBuilder<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  // Preserve the six-parameter public signature for existing callers
  // eslint-disable-next-line no-unused-vars
  _TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any>,
  // eslint-disable-next-line no-unused-vars
  _TPrivacyPolicy extends EntityPrivacyPolicy<any, any, any, any, any>,
  TSelectedFields extends keyof TFields,
> extends BaseSQLQueryBuilder<TFields, TSelectedFields, Result<TEntity>> {
  constructor(
    private readonly knexDataManager: EntityKnexDataManager<TFields, TIDField>,
    private readonly constructionUtils: IEntityConstructionUtils<TFields, TEntity, TSelectedFields>,
    private readonly queryContext: EntityQueryContext,
    sqlFragment: SQLFragment<Pick<TFields, TSelectedFields>>,
    modifiers: EntityLoaderQuerySelectionModifiers<TFields, TSelectedFields>,
    private readonly discriminatorFilter?: PolymorphicDiscriminatorFilter<TFields>,
  ) {
    super(sqlFragment, modifiers);
  }

  /**
   * Execute the query and return results.
   */
  async executeInternalAsync(): Promise<readonly Result<TEntity>[]> {
    const fieldObjects = await this.knexDataManager.loadManyBySQLFragmentAsync(
      this.queryContext,
      applyDiscriminatorToSQLFragment(this.getSQLFragment(), this.discriminatorFilter),
      this.getModifiers(),
    );
    return await this.constructionUtils.constructAndAuthorizeEntitiesArrayAsync(fieldObjects);
  }
}

// Bound numeric discriminators to signed 32-bit integers so narrower integer columns such as
// 2-byte smallint fit while 64-bit bigint (which pg parses as strings) is excluded
const POSTGRES_INT4_MIN = -2147483648;
const POSTGRES_INT4_MAX = 2147483647;

function validatePostgresDiscriminatorFilter<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  discriminatorFilter: PolymorphicDiscriminatorFilter<TFields>,
): PolymorphicDiscriminatorFilter<TFields> {
  const { fieldName } = discriminatorFilter;
  const fieldDefinition = entityConfiguration.schema.get(fieldName);
  assert(
    fieldDefinition &&
      (fieldDefinition.constructor === StringField ||
        fieldDefinition.constructor === UUIDField ||
        fieldDefinition.constructor === IntField ||
        fieldDefinition.constructor === StrictEnumField ||
        fieldDefinition.constructor === EnumField),
    `polymorphicKnexLoader requires discriminator field "${String(fieldName)}" to be a built-in StringField, UUIDField, IntField, EnumField, or StrictEnumField`,
  );
  const fieldValues = Object.freeze([...discriminatorFilter.fieldValues]);
  assert(fieldValues.length > 0, 'Polymorphic discriminator filter must not be empty');
  const allStrings = fieldValues.every((value) => typeof value === 'string');
  const allInt32 = fieldValues.every(
    (value) =>
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= POSTGRES_INT4_MIN &&
      value <= POSTGRES_INT4_MAX,
  );
  assert(
    allStrings || allInt32,
    `polymorphicKnexLoader requires discriminator values for field "${String(fieldName)}" to be either all strings or all signed 32-bit integers`,
  );
  return Object.freeze({ fieldName, fieldValues });
}

function createMultipleRowsError(
  isPolymorphic: boolean,
  tableName: string,
  entityName: string,
  predicate: string,
): AssertionError {
  return new AssertionError({
    message: isPolymorphic
      ? `loadByFieldEqualingFromDatabase: Multiple rows in table "${tableName}" found for ${predicate}`
      : `loadByFieldEqualingFromDatabase: Multiple entities of type ${entityName} found for ${predicate}`,
  });
}

function appendDiscriminatorCondition<TFields extends Record<string, any>, N extends keyof TFields>(
  operands: readonly FieldEqualityCondition<TFields, N>[],
  discriminatorFilter: PolymorphicDiscriminatorFilter<TFields> | undefined,
): readonly FieldEqualityCondition<TFields, keyof TFields>[] {
  if (!discriminatorFilter) {
    return operands;
  }
  return [
    ...operands,
    {
      fieldName: discriminatorFilter.fieldName,
      fieldValues: discriminatorFilter.fieldValues as readonly TFields[keyof TFields][],
    },
  ];
}

function createDiscriminatorSQLFragment<TFields extends Record<string, any>>(
  discriminatorFilter: PolymorphicDiscriminatorFilter<TFields>,
): SQLFragment<TFields> {
  return sql<TFields>`${entityField<TFields, keyof TFields>(discriminatorFilter.fieldName)} = ANY(${arrayValue(discriminatorFilter.fieldValues)})`;
}

function applyDiscriminatorToSQLFragment<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields,
>(
  fragment: SQLFragment<Pick<TFields, TSelectedFields>>,
  discriminatorFilter: PolymorphicDiscriminatorFilter<TFields> | undefined,
): SQLFragment<TFields> {
  if (!discriminatorFilter) {
    return fragment;
  }
  const discriminatorFragment = createDiscriminatorSQLFragment(discriminatorFilter);
  if (fragment.sql.trim() === '' && fragment.bindings.length === 0) {
    return discriminatorFragment;
  }
  return SQLExpression.and<TFields>(fragment, discriminatorFragment);
}

/** @internal */
export function applyDiscriminatorToLoadPageArgs<
  TFields extends Record<string, any>,
  TSelectedFields extends keyof TFields,
>(
  args: EntityLoaderLoadPageArgs<TFields, TSelectedFields>,
  discriminatorFilter: PolymorphicDiscriminatorFilter<TFields> | undefined,
): EntityLoaderLoadPageArgs<TFields, keyof TFields> {
  if (!discriminatorFilter) {
    return args;
  }
  const callerWhere = args.where;
  const pagination = args.pagination as PaginationSpecification<TFields, keyof TFields>;
  const where = callerWhere
    ? applyDiscriminatorToSQLFragment(callerWhere, discriminatorFilter)
    : createDiscriminatorSQLFragment(discriminatorFilter);
  // Build the forwarded pagination object explicitly instead of spreading so prototype getters
  // (such as `after`, `before`, `first`, `last`, or `pagination`) are preserved
  const first = args.first;
  if (first !== undefined) {
    const after = args.after;
    return after !== undefined ? { first, after, pagination, where } : { first, pagination, where };
  }
  const last = args.last;
  const before = args.before;
  return before !== undefined ? { last, before, pagination, where } : { last, pagination, where };
}
