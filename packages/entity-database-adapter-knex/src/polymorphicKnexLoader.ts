import type {
  EntityPrivacyPolicy,
  EntityQueryContext,
  PolymorphicEntityLoader,
  ReadonlyEntity,
  ViewerContext,
} from '@expo/entity';

import { AuthorizationResultBasedKnexEntityLoader } from './AuthorizationResultBasedKnexEntityLoader.ts';
import { EnforcingKnexEntityLoader } from './EnforcingKnexEntityLoader.ts';
import { getKnexDataManager } from './internal/getKnexDataManager.ts';

/**
 * Vend an enforcing polymorphic knex loader for non-data-loader SQL queries, row locking,
 * and pagination over a shared table in a given query context.
 *
 * The discriminator filter is pushed down into SQL as native `= ANY(?)` equality before counts,
 * `LIMIT`, pagination cursors, and `FOR UPDATE` / `FOR SHARE` row locks (subject to PostgreSQL
 * `READ COMMITTED` snapshot recheck semantics if a concurrent transaction changes a row's
 * discriminator value while waiting on its lock) on all methods except
 * `loadByFieldEqualingFromDatabaseAsync`, which intentionally omits discriminator pushdown to
 * check uniqueness across all rows returned by the query (excluding any rows skipped by
 * `skipLocked`) before classification or authorization, so its row lock covers all matching rows
 * including unmapped subtypes.
 *
 * SQL pushdown requires the discriminator column to be a built-in `StringField`, `UUIDField`,
 * `IntField`, `EnumField`, or `StrictEnumField` with homogeneous `string` or signed 32-bit
 * integer keys backed by an exact-equality PostgreSQL column (`text`, `varchar`, `uuid`,
 * `integer`, `smallint`, or PostgreSQL `ENUM`). Mapped keys must fit the physical column range
 * and round-trip through the PostgreSQL driver unchanged in value and primitive type (use
 * `UUIDField` rather than `StringField` for `uuid` columns).
 *
 * @param polymorphicLoader - reusable `PolymorphicEntityLoader` definition
 * @param viewerContext - viewer context of loading user
 * @param queryContext - optional query context; defaults to the shared table's default query context
 */
export function polymorphicKnexLoader<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any>,
  TSelectedFields extends keyof TFields,
>(
  polymorphicLoader: PolymorphicEntityLoader<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  viewerContext: NoInfer<TViewerContext>,
  queryContext?: EntityQueryContext,
): EnforcingKnexEntityLoader<
  TFields,
  TIDField,
  TViewerContext,
  TEntity,
  EntityPrivacyPolicy<any, any, any, any, any>,
  TSelectedFields
> {
  const resolved = polymorphicLoader.resolveForViewer(viewerContext, queryContext);
  const knexDataManager = getKnexDataManager(resolved.tableDataCoordinator);
  const authLoader = new AuthorizationResultBasedKnexEntityLoader<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    EntityPrivacyPolicy<any, any, any, any, any>,
    TSelectedFields
  >(
    resolved.queryContext,
    resolved.entityConfiguration,
    resolved.entityClasses,
    knexDataManager,
    resolved.metricsAdapter,
    resolved.constructionUtils,
    resolved.discriminatorFilter,
  );
  return new EnforcingKnexEntityLoader(
    authLoader,
    resolved.queryContext,
    knexDataManager,
    resolved.metricsAdapter,
    resolved.constructionUtils,
  );
}

/**
 * Vend an authorization-result-based polymorphic knex loader for non-data-loader SQL queries,
 * row locking, and pagination over a shared table in a given query context.
 *
 * See {@link polymorphicKnexLoader} for SQL discriminator pushdown semantics.
 *
 * @param polymorphicLoader - reusable `PolymorphicEntityLoader` definition
 * @param viewerContext - viewer context of loading user
 * @param queryContext - optional query context; defaults to the shared table's default query context
 */
export function polymorphicKnexLoaderWithAuthorizationResults<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any>,
  TSelectedFields extends keyof TFields,
>(
  polymorphicLoader: PolymorphicEntityLoader<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  viewerContext: NoInfer<TViewerContext>,
  queryContext?: EntityQueryContext,
): AuthorizationResultBasedKnexEntityLoader<
  TFields,
  TIDField,
  TViewerContext,
  TEntity,
  EntityPrivacyPolicy<any, any, any, any, any>,
  TSelectedFields
> {
  const resolved = polymorphicLoader.resolveForViewer(viewerContext, queryContext);
  const knexDataManager = getKnexDataManager(resolved.tableDataCoordinator);
  return new AuthorizationResultBasedKnexEntityLoader(
    resolved.queryContext,
    resolved.entityConfiguration,
    resolved.entityClasses,
    knexDataManager,
    resolved.metricsAdapter,
    resolved.constructionUtils,
    resolved.discriminatorFilter,
  );
}
