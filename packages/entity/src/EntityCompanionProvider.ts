import invariant from 'invariant';

import type { AnyEntityClass, IEntityClass } from './Entity.ts';
import type { IPrivacyPolicyClass } from './EntityCompanion.ts';
import { EntityCompanion } from './EntityCompanion.ts';
import type { EntityConfiguration } from './EntityConfiguration.ts';
import type { EntityMutationTriggerConfiguration } from './EntityMutationTriggerConfiguration.ts';
import type { EntityMutationValidatorConfiguration } from './EntityMutationValidatorConfiguration.ts';
import type { EntityPrivacyPolicy } from './EntityPrivacyPolicy.ts';
import type { EntityQueryContextProvider } from './EntityQueryContextProvider.ts';
import type { IEntityCacheAdapterProvider } from './IEntityCacheAdapterProvider.ts';
import type { IEntityDatabaseAdapterProvider } from './IEntityDatabaseAdapterProvider.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';
import { EntityTableDataCoordinator } from './internal/EntityTableDataCoordinator.ts';
import type { IEntityMetricsAdapter } from './metrics/IEntityMetricsAdapter.ts';
import { computeIfAbsent } from './utils/collections/maps.ts';

/**
 * Backing database and transaction type for an entity. The definitions and implementations
 * are provided by injection in the root EntityCompanionProvider to allow for mocking and sharing.
 */
export type DatabaseAdapterFlavor = string;

/**
 * Cache system for an entity. The definitions and implementations are provided by injection
 * in the root EntityCompanionProvider to allow for mocking and sharing.
 */
export type CacheAdapterFlavor = string;

/**
 * Defines a set interfaces for a entity database adapter flavor. An entity that uses a flavor
 * will use the specified adapter for database accesses and the specified query context provider
 * for providing query contexts.
 */
export interface DatabaseAdapterFlavorDefinition {
  readonly adapterProvider: IEntityDatabaseAdapterProvider;
  readonly queryContextProvider: EntityQueryContextProvider;
}

/**
 * Defines an interface for a cache adapter flavor. An entity that uses a flavor will use the
 * specified adapter for caching.
 */
export interface CacheAdapterFlavorDefinition {
  readonly cacheAdapterProvider: IEntityCacheAdapterProvider;
}

/**
 * Definition for constructing a companion for an entity. Defines the core set of objects
 * used to power the entity framework for a particular type of entity.
 */
export interface EntityCompanionDefinition<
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
  /**
   * The concrete Entity class for which this is the definition.
   */
  readonly entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >;

  /**
   * The EntityConfiguration for this entity.
   */
  readonly entityConfiguration: EntityConfiguration<TFields, TIDField>;

  /**
   * The EntityPrivacyPolicy class for this entity.
   */
  readonly privacyPolicyClass: IPrivacyPolicyClass<TPrivacyPolicy>;

  /**
   * An optional EntityMutationValidatorConfiguration for this entity.
   */
  readonly mutationValidators?: EntityMutationValidatorConfiguration<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >;

  /**
   * An optional EntityMutationTriggerConfiguration for this entity.
   */
  readonly mutationTriggers?: EntityMutationTriggerConfiguration<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >;

  /**
   * An optional subset of fields defined in the EntityConfiguration which belong to this entity.
   * For use when multiple types of entities are backed by a single table (EntityConfiguration) yet
   * only expose a subset of the fields.
   */
  readonly entitySelectedFields?: readonly TSelectedFields[];

  /**
   * Set to `true` when each {@link EntityCompanionProvider} must create its own definition rather
   * than sharing one through an {@link EntityCompanionDefinitionCache}. Defaults to `false`, and
   * has no effect when the provider has no `definitionCache`.
   *
   * Leave this unset for normal definitions: inline `new EntityConfiguration(...)`, custom fields
   * whose properties never change, privacy policies with per-provider instance state, and triggers
   * or validators that keep per-call data in arguments and local variables. Set `true` when
   * `defineCompanionDefinition()` reads runtime state that can change across providers, or when a
   * field, validator, trigger, or closure created inside `defineCompanionDefinition()` holds
   * mutable state that must stay isolated per provider.
   *
   * This flag isolates objects created inside `defineCompanionDefinition()` per provider, not per
   * call. State unsafe across repeated calls on one provider (such as a `/g` or `/y` `RegExp`,
   * whose `lastIndex` can change on each match) must still be fixed, and mutable module-level
   * objects or arrays must be copied per provider rather than shared by reference.
   */
  readonly mustBeScopedToProvider?: boolean;
}

const PENDING_DEFINITION = Symbol('pendingEntityCompanionDefinition');
const DEFINITION_CACHE = Symbol('entityCompanionDefinitionCache');

interface DefinitionWeakMap {
  get<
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
    key: IEntityClass<TFields, TIDField, TViewerContext, TEntity, TPrivacyPolicy, TSelectedFields>,
  ):
    | EntityCompanionDefinition<
        TFields,
        TIDField,
        TViewerContext,
        TEntity,
        TPrivacyPolicy,
        TSelectedFields
      >
    | typeof PENDING_DEFINITION
    | undefined;
  set<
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
    key: IEntityClass<TFields, TIDField, TViewerContext, TEntity, TPrivacyPolicy, TSelectedFields>,
    value:
      | EntityCompanionDefinition<
          TFields,
          TIDField,
          TViewerContext,
          TEntity,
          TPrivacyPolicy,
          TSelectedFields
        >
      | typeof PENDING_DEFINITION,
  ): this;
  delete(key: AnyEntityClass): boolean;
}

/**
 * Opt-in `WeakMap`-backed cache that shares `EntityCompanionDefinition` objects across
 * {@link EntityCompanionProvider} instances, keyed by concrete entity class constructor. It caches
 * companion definitions only and is unrelated to entity row caching (`cacheAdapterFlavor` and
 * `cache: true`).
 *
 * Shared across providers: the cached definition object, its `EntityConfiguration`, fields,
 * selected fields, validators, and triggers, reused by reference without cloning or runtime
 * freezing. This applies to direct lookups as well as entities reached through associations,
 * cascading deletes, and `PolymorphicEntityLoader`. Two classes sharing one `EntityConfiguration`
 * (for example with different `entitySelectedFields`) each get their own cache entry while
 * preserving exact `EntityConfiguration` reference identity.
 *
 * Per-provider instances and injected dependencies: each provider creates its own
 * `EntityCompanion`, `EntityPrivacyPolicy` instance (so instance state on a privacy policy stays
 * per provider), `EntityTableDataCoordinator`, `EntityDataManager` (DataLoaders), and
 * `EntityMutatorFactory`. Dependencies passed to the `EntityCompanionProvider` constructor
 * (`metricsAdapter`, `globalMutationTriggers`, and database/cache adapters) are outside this
 * cache—each provider uses the instances it receives, so pass separate instances to isolate
 * mutable state across providers.
 *
 * Requirements for shared definitions: a cached definition must not depend on runtime state that
 * changes across providers, and nothing it holds (configuration, fields, selected fields,
 * validators, triggers, or variables captured in closures inside `defineCompanionDefinition()`)
 * may be mutated after `defineCompanionDefinition()` returns. Concurrent providers can invoke the
 * same validator, trigger, or custom field at the same time, so keep per-call data in arguments
 * and local variables rather than mutable instance fields or captured state. Framework data fields
 * and collections are declared `readonly` in TypeScript; keeping custom subclasses, closures, and
 * external array/object aliases immutable (or copied) is the caller's responsibility.
 *
 * Opting out: each entity class is judged on its own—referencing a stateful entity through an
 * association or inbound edge does not affect the referencing class. Set
 * `mustBeScopedToProvider: true` on any class that cannot be shared so that class is built fresh
 * per provider while all other classes remain cached.
 */
export class EntityCompanionDefinitionCache {
  private readonly definitions: DefinitionWeakMap = new WeakMap<AnyEntityClass, any>();

  /** @internal */
  getOrCreate<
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
  ): EntityCompanionDefinition<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  > {
    const cached = this.definitions.get(entityClass);
    if (cached === PENDING_DEFINITION) {
      invariant(
        false,
        'Recursive definition of %s. Remove the lookup cycle in defineCompanionDefinition().',
        entityClass.name,
      );
    }
    if (cached !== undefined) {
      return cached;
    }

    this.definitions.set(entityClass, PENDING_DEFINITION);
    try {
      const definition = entityClass.defineCompanionDefinition();
      if (definition.entityClass !== entityClass) {
        invariant(
          false,
          'The definition for %s names another class. Return the requested class as entityClass.',
          entityClass.name,
        );
      }
      if (definition.mustBeScopedToProvider) {
        this.definitions.delete(entityClass);
        return definition;
      }
      this.definitions.set(entityClass, definition);
      return definition;
    } catch (e) {
      this.definitions.delete(entityClass);
      throw e;
    }
  }
}

/**
 * Optional configuration for {@link EntityCompanionProvider}.
 */
export interface EntityCompanionProviderOptions {
  /**
   * Optional cache for sharing `EntityCompanionDefinition` objects across providers. Entities that
   * return `mustBeScopedToProvider: true` are not cached. Unrelated to entity row caching. See
   * {@link EntityCompanionDefinitionCache} for the sharing requirements.
   */
  readonly definitionCache?: EntityCompanionDefinitionCache;
}

/**
 * An instance of the Entity framework.
 *
 * Required to create a ViewerContext, which is the application entry point
 * into the framework.
 *
 * Internally, this is a lazy entity companion factory that instantiates and caches one
 * EntityCompanion for each type of Entity.
 */
export class EntityCompanionProvider {
  private readonly companionMap: Map<
    AnyEntityClass,
    EntityCompanion<any, any, any, any, any, any>
  > = new Map();
  private readonly tableDataCoordinatorMap: Map<string, EntityTableDataCoordinator<any, any>> =
    new Map();
  private readonly [DEFINITION_CACHE]: EntityCompanionDefinitionCache | undefined;

  /**
   * Instantiate an Entity framework.
   * @param metricsAdapter - An IEntityMetricsAdapter for collecting metrics on this instance
   * @param databaseAdapterFlavors - Database adapter configurations for this instance
   * @param cacheAdapterFlavors - Cache adapter configurations for this instance
   * @param globalMutationTriggers - Optional set of EntityMutationTrigger to run for all entity mutations systemwide.
   * @param options - Optional provider configuration such as a shared `EntityCompanionDefinitionCache`
   */
  constructor(
    public readonly metricsAdapter: IEntityMetricsAdapter,
    private readonly databaseAdapterFlavors: ReadonlyMap<
      DatabaseAdapterFlavor,
      DatabaseAdapterFlavorDefinition
    >,
    private readonly cacheAdapterFlavors: ReadonlyMap<
      CacheAdapterFlavor,
      CacheAdapterFlavorDefinition
    >,
    readonly globalMutationTriggers: EntityMutationTriggerConfiguration<
      any,
      any,
      any,
      any,
      any
    > = {},
    options?: EntityCompanionProviderOptions,
  ) {
    this[DEFINITION_CACHE] = options?.definitionCache;
  }

  /**
   * Get the entity companion for specified entity. If not already computed and cached, the entity
   * companion is constructed using the configuration provided by the factory.
   *
   * @param entityClass - entity class to load
   */
  getCompanionForEntity<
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
    TSelectedFields extends keyof TFields,
  >(
    entityClass: IEntityClass<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
  ): EntityCompanion<TFields, TIDField, TViewerContext, TEntity, TPrivacyPolicy, TSelectedFields> {
    return computeIfAbsent(this.companionMap, entityClass, () => {
      const definitionCache = this[DEFINITION_CACHE];
      const entityCompanionDefinition = definitionCache
        ? definitionCache.getOrCreate(entityClass)
        : entityClass.defineCompanionDefinition();
      const tableDataCoordinator = this.getTableDataCoordinatorForEntity(
        entityCompanionDefinition.entityConfiguration,
        entityClass.name,
      );
      return new EntityCompanion(
        this,
        entityCompanionDefinition,
        tableDataCoordinator,
        this.metricsAdapter,
      );
    });
  }

  getQueryContextProviderForDatabaseAdapterFlavor(
    databaseAdapterFlavor: DatabaseAdapterFlavor,
  ): EntityQueryContextProvider {
    const entityDatabaseAdapterFlavor = this.databaseAdapterFlavors.get(databaseAdapterFlavor);
    invariant(
      entityDatabaseAdapterFlavor,
      `No database adapter configuration found for flavor: ${databaseAdapterFlavor}`,
    );

    return entityDatabaseAdapterFlavor.queryContextProvider;
  }

  private getTableDataCoordinatorForEntity<
    TFields extends Record<string, any>,
    TIDField extends keyof TFields,
  >(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    entityClassName: string,
  ): EntityTableDataCoordinator<TFields, TIDField> {
    const tableDataCoordinatorKey = [
      entityConfiguration.databaseAdapterFlavor,
      entityConfiguration.cacheAdapterFlavor,
      entityConfiguration.tableName,
    ].join('\0');
    return computeIfAbsent(this.tableDataCoordinatorMap, tableDataCoordinatorKey, () => {
      const entityDatabaseAdapterFlavor = this.databaseAdapterFlavors.get(
        entityConfiguration.databaseAdapterFlavor,
      );
      invariant(
        entityDatabaseAdapterFlavor,
        `No database adapter configuration found for flavor: ${entityConfiguration.databaseAdapterFlavor}`,
      );

      const entityCacheAdapterFlavor = this.cacheAdapterFlavors.get(
        entityConfiguration.cacheAdapterFlavor,
      );
      invariant(
        entityCacheAdapterFlavor,
        `No cache adapter configuration found for flavor: ${entityConfiguration.cacheAdapterFlavor}`,
      );

      return new EntityTableDataCoordinator(
        entityConfiguration,
        entityDatabaseAdapterFlavor.adapterProvider,
        entityCacheAdapterFlavor.cacheAdapterProvider,
        entityDatabaseAdapterFlavor.queryContextProvider,
        this.metricsAdapter,
        entityClassName,
      );
    });
  }
}
