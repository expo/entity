import type { Result } from '@expo/results';

import type { IEntityClass } from './Entity.ts';
import type { EntityConstructionUtils } from './EntityConstructionUtils.ts';
import type { EntityPrivacyPolicy } from './EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from './EntityQueryContext.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';
import { mapMapAsync } from './utils/collections/maps.ts';

/**
 * An interface that knows how to load many objects from a cache by load params and invalidate
 * those same load params.
 */
export interface ISecondaryEntityCache<TFields extends Record<string, any>, TLoadParams> {
  /**
   * Read-through cache function.
   * @param loadParamsArray - array of loadParams to load from the cache
   * @param fetcher - closure used to provide underlying data source objects for loadParams
   * @returns map from loadParams to the entity field object
   */
  loadManyThroughAsync(
    loadParamsArray: readonly Readonly<TLoadParams>[],
    fetcher: (
      fetcherLoadParamsArray: readonly Readonly<TLoadParams>[],
    ) => Promise<ReadonlyMap<Readonly<TLoadParams>, Readonly<TFields> | null>>,
  ): Promise<ReadonlyMap<Readonly<TLoadParams>, Readonly<TFields> | null>>;

  /**
   * Invalidate the cache for objects cached by loadParams.
   *
   * @param loadParamsArray - array of load params objects to invalidate
   */
  invalidateManyAsync(loadParamsArray: readonly Readonly<TLoadParams>[]): Promise<void>;
}

/**
 * A secondary cache loader allows for arbitrary cache keying for load params, which are a set of params used to load
 * a single entity field object.
 *
 * Note that this cache cannot be automatically invalidated like other entity caches so it must be manually invalidated
 * when the underlying data of a cache key could be stale.
 *
 * This is most commonly used to further optimize hot paths that cannot make use of normal entity cache loading
 * due to use of a non-unique-field-based EntityLoader method like `loadManyByFieldEqualityConjunctionAsync`.
 */
export abstract class EntitySecondaryCacheLoader<
  TLoadParams,
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields = keyof TFields,
> {
  constructor(
    private readonly secondaryEntityCache: ISecondaryEntityCache<TFields, TLoadParams>,
    private readonly constructionUtils: EntityConstructionUtils<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
  ) {}

  /**
   * Load many by load params objects
   *
   * @param loadParamsArray - array of loadParams to load through the cache
   */
  public async loadManyAsync(
    loadParamsArray: readonly Readonly<TLoadParams>[],
  ): Promise<ReadonlyMap<Readonly<TLoadParams>, Result<TEntity> | null>> {
    const loadParamsToFieldObjects = await this.secondaryEntityCache.loadManyThroughAsync(
      loadParamsArray,
      async (fetcherLoadParamsArray) => {
        const fetchedObjects = await this.fetchObjectsFromDatabaseAsync(fetcherLoadParamsArray);
        return new Map(
          fetcherLoadParamsArray.map((loadParams) => [
            loadParams,
            fetchedObjects.get(loadParams) ?? null,
          ]),
        );
      },
    );

    return await mapMapAsync(loadParamsToFieldObjects, async (fieldObject) =>
      fieldObject
        ? await this.constructionUtils.constructAndAuthorizeEntityAsync(fieldObject)
        : null,
    );
  }

  /**
   * Invalidate the cache for objects cached by loadParams.
   *
   * @param loadParamsArray - array of load params objects to invalidate
   */
  public async invalidateManyAsync(
    loadParamsArray: readonly Readonly<TLoadParams>[],
  ): Promise<void> {
    await this.secondaryEntityCache.invalidateManyAsync(loadParamsArray);
  }

  /**
   * Load through method called to fetch objects when load params objects are not in the cache.
   * May return a sparse map; omitted keys and `undefined` values are treated as cache misses (`null`).
   *
   * @param loadParamsArray - array of load params objects to load
   */
  protected abstract fetchObjectsFromDatabaseAsync(
    loadParamsArray: readonly Readonly<TLoadParams>[],
  ): Promise<ReadonlyMap<Readonly<TLoadParams>, Readonly<TFields> | null | undefined>>;

  /**
   * Helper to get construction utils for instantiating a EntitySecondaryCacheLoader.
   *
   * @param entityClass - the entity class for which to get construction utils for
   * @param viewerContext - the viewer context to use for construction utils
   * @param queryContext - query context to use for construction utils
   * @returns construction utils for the given entity class and viewer context
   */
  public static getConstructionUtilsForEntityClass<
    TFields extends Record<string, any>,
    TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
    TViewerContext extends ViewerContext,
    TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
    TPrivacyPolicy extends EntityPrivacyPolicy<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
    TSelectedFields extends keyof TFields = keyof TFields,
  >(
    entityClass: IEntityClass<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
    viewerContext: TViewerContext,
    queryContext: EntityQueryContext = viewerContext
      .getViewerScopedEntityCompanionForClass(entityClass)
      .getQueryContextProvider()
      .getQueryContext(),
  ): EntityConstructionUtils<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  > {
    return viewerContext
      .getViewerScopedEntityCompanionForClass(entityClass)
      .getLoaderFactory()
      .constructionUtils(queryContext, { previousValue: null, cascadingDeleteCause: null });
  }
}
