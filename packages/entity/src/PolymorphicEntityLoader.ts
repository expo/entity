import type { Result } from '@expo/results';
import invariant from 'invariant';

import { AuthorizationResultBasedEntityLoader } from './AuthorizationResultBasedEntityLoader.ts';
import { EnforcingEntityLoader } from './EnforcingEntityLoader.ts';
import type { AnyEntityClass, IEntityClass } from './Entity.ts';
import type { EntityConfiguration } from './EntityConfiguration.ts';
import type {
  EntityConstructionUtils,
  IEntityConstructionUtils,
} from './EntityConstructionUtils.ts';
import { validateEntityFieldValues } from './EntityConstructionUtils.ts';
import type { EntityFieldDefinition } from './EntityFieldDefinition.ts';
import { EnumField, StringField } from './EntityFields.ts';
import type {
  EntityPrivacyPolicy,
  EntityPrivacyPolicyEvaluationContext,
} from './EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from './EntityQueryContext.ts';
import { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';
import type { ViewerScopedEntityCompanion } from './ViewerScopedEntityCompanion.ts';
import type { EntityTableDataCoordinator } from './internal/EntityTableDataCoordinator.ts';
import type { IEntityMetricsAdapter } from './metrics/IEntityMetricsAdapter.ts';
import { mapMapAsync } from './utils/collections/maps.ts';

const READ_EVALUATION_CONTEXT: EntityPrivacyPolicyEvaluationContext<any, any, any, any, any> =
  Object.freeze({
    previousValue: null,
    cascadingDeleteCause: null,
  });

/**
 * Validated discriminator column filter for pushing polymorphic candidate filtering down into SQL
 * queries in adapter-specific loaders (such as `@expo/entity-database-adapter-knex`).
 *
 * @internal
 */
export interface PolymorphicDiscriminatorFilter<TFields extends Record<string, any>> {
  readonly fieldName: keyof TFields;
  readonly fieldValues: readonly string[];
}

/**
 * Viewer-scoped resolution of a {@link PolymorphicEntityLoader} used by both the core loader and
 * adapter-specific loaders (such as `polymorphicKnexLoader`).
 *
 * @internal
 */
export interface ResolvedPolymorphicEntityContext<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any>,
  TSelectedFields extends keyof TFields,
> {
  readonly queryContext: EntityQueryContext;
  readonly entityConfiguration: EntityConfiguration<TFields, TIDField>;
  readonly entityClasses: ReadonlySet<PolymorphicEntityClass<TFields, TIDField, TEntity>>;
  readonly tableDataCoordinator: EntityTableDataCoordinator<TFields, TIDField>;
  readonly metricsAdapter: IEntityMetricsAdapter;
  readonly constructionUtils: IEntityConstructionUtils<TFields, TEntity, TSelectedFields>;
  readonly discriminatorFilter: PolymorphicDiscriminatorFilter<TFields>;
}

interface ResolvedPolymorphicMapping<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any>,
> {
  readonly entityClassesByValue: ReadonlyMap<
    string,
    PolymorphicEntityClass<TFields, TIDField, TEntity>
  >;
  readonly entityClasses: ReadonlySet<PolymorphicEntityClass<TFields, TIDField, TEntity>>;
  readonly discriminatorFilter: PolymorphicDiscriminatorFilter<TFields>;
}

type PolymorphicEntityClassMappingFactory = () => Readonly<Record<string, AnyEntityClass>>;

/**
 * Reusable definition for loading heterogeneous entity classes that share a single database table.
 *
 * Define once at module scope with {@link PolymorphicEntityLoader.byField}, passing a lazy factory
 * `() => mapping` so concrete entity classes are read on first resolution rather than at module
 * evaluation time. Then vend request-scoped loaders with {@link loader} or
 * {@link loaderWithAuthorizationResults} (mirroring `ReadonlyEntity.loader` and
 * `ReadonlyEntity.loaderWithAuthorizationResults`).
 *
 * The factory must return a plain object whose own enumerable string properties map discriminator
 * values to concrete entity classes. It runs once on first resolution and its validated mapping
 * and frozen `discriminatorFilter` are snapshotted: errors while calling the factory, reading
 * entries, or validating the mapping shape or entity classes are not cached, and re-entering the
 * same loader while reading the mapping throws. Once a valid mapping is snapshotted, the factory
 * reference is released and subsequent viewer, coordinator, and schema checks run against that
 * snapshot.
 *
 * Rows are fetched once through the shared `EntityDataManager` (reusing DataLoader batching,
 * read-through caching, and transactional semantics with single-class `EntityLoader` calls),
 * matched by the discriminator column before authorization, and constructed and authorized using
 * only the matched class's field selection and privacy policy. Rows whose discriminator value is
 * absent from the mapping (or null/undefined) are skipped before authorization.
 *
 * All candidate classes must share the same `EntityConfiguration` instance, and the discriminator
 * column must be a `StringField` (including `UUIDField`) or `EnumField` (including
 * `StrictEnumField`) with string keys. Query methods are restricted to the intersection of fields
 * selected by every candidate class.
 */
export class PolymorphicEntityLoader<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any>,
  TSelectedFields extends keyof TFields = Extract<
    keyof ReturnType<TEntity['getAllFields']>,
    keyof TFields
  >,
> {
  private getEntityClassesByValue: PolymorphicEntityClassMappingFactory | null;
  private resolvedMapping: ResolvedPolymorphicMapping<TFields, TIDField, TEntity> | null = null;
  private isResolvingMapping = false;

  private constructor(
    private readonly discriminatorField: keyof TFields,
    getEntityClassesByValue: PolymorphicEntityClassMappingFactory,
  ) {
    this.getEntityClassesByValue = getEntityClassesByValue;
  }

  /**
   * Define a polymorphic loader from a lazy factory returning a plain object that selects each
   * row's entity class by looking up a `string` `discriminatorField`. Omit excluded keys rather
   * than mapping them to `undefined`.
   *
   * @param discriminatorField - `string` discriminator field on the shared table
   * @param getEntityClassesByValue - factory returning a plain object from discriminator values to concrete entity classes
   */
  static byField<
    TMap extends Readonly<Record<string, AnyEntityClass>>,
    TDiscriminatorField extends StringDiscriminatorField<EntityFields<MappingClasses<TMap>>>,
  >(
    discriminatorField: TDiscriminatorField,
    getEntityClassesByValue: () => TMap &
      Readonly<
        Partial<
          Record<
            NonNullable<EntityFields<MappingClasses<TMap>>[TDiscriminatorField]>,
            CompatibleEntityClass<MappingClasses<TMap>>
          >
        >
      > &
      Readonly<
        Partial<
          Record<
            Exclude<
              MappingKeys<TMap>,
              NonNullable<EntityFields<MappingClasses<TMap>>[TDiscriminatorField]>
            >,
            never
          >
        >
      >,
  ): PolymorphicLoaderForClasses<MappingClasses<TMap>>;

  static byField(
    discriminatorField: string,
    getEntityClassesByValue: PolymorphicEntityClassMappingFactory,
  ): PolymorphicEntityLoader<any, any, any, any, any> {
    invariant(
      typeof getEntityClassesByValue === 'function',
      'PolymorphicEntityLoader.byField requires a factory function returning the discriminator mapping (pass () => mapping)',
    );
    return new PolymorphicEntityLoader(discriminatorField, getEntityClassesByValue);
  }

  /**
   * Vend an enforcing polymorphic entity loader for a viewer context and optional query context.
   * All loads through this loader return the authorized entity values (or `null` for nullable
   * methods), and throw otherwise.
   */
  loader(
    viewerContext: TViewerContext,
    queryContext?: EntityQueryContext,
  ): EnforcingEntityLoader<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    EntityPrivacyPolicy<any, any, any, any, any>,
    TSelectedFields
  > {
    return new EnforcingEntityLoader(
      this.loaderWithAuthorizationResults(viewerContext, queryContext),
    );
  }

  /**
   * Vend an authorization-result-based polymorphic entity loader for a viewer context and optional
   * query context. All loads through this loader return `Result` values (or `null` for nullable
   * methods), where an unsuccessful result represents an authorization error, entity construction
   * error, or not-found error.
   */
  loaderWithAuthorizationResults(
    viewerContext: TViewerContext,
    queryContext?: EntityQueryContext,
  ): AuthorizationResultBasedEntityLoader<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    EntityPrivacyPolicy<any, any, any, any, any>,
    TSelectedFields
  > {
    const resolved = this.resolveForViewer(viewerContext, queryContext);
    return new AuthorizationResultBasedEntityLoader(
      resolved.queryContext,
      resolved.entityConfiguration,
      resolved.entityClasses,
      resolved.tableDataCoordinator.dataManager,
      resolved.constructionUtils,
    );
  }

  /**
   * Resolve and validate every candidate class for `viewerContext` and build the shared
   * construction utilities and SQL discriminator filter.
   *
   * @internal
   */
  resolveForViewer(
    viewerContext: TViewerContext,
    queryContext?: EntityQueryContext,
  ): ResolvedPolymorphicEntityContext<TFields, TIDField, TEntity, TSelectedFields> {
    const { entityClassesByValue, entityClasses, discriminatorFilter } =
      this.resolvedMapping ?? this.resolveMapping();
    const viewerScopedCompanionsByClass = new Map<
      PolymorphicEntityClass<TFields, TIDField>,
      ViewerScopedEntityCompanion<TFields, TIDField, any, any, any, any>
    >();

    // Resolve every candidate class through viewerContext up front so viewer scoping is enforced
    // deterministically before any I/O, rather than depending on which subtype rows come back
    let tableDataCoordinator: EntityTableDataCoordinator<TFields, TIDField> | undefined;
    let coordinatorConfiguration: EntityConfiguration<TFields, TIDField> | undefined;
    let firstEntityClass: PolymorphicEntityClass<TFields, TIDField> | undefined;
    let firstViewerScopedCompanion:
      | ViewerScopedEntityCompanion<TFields, TIDField, any, any, any, any>
      | undefined;

    for (const entityClass of entityClasses) {
      const viewerScopedCompanion =
        viewerContext.getViewerScopedEntityCompanionForClass(entityClass);
      const companion = viewerScopedCompanion.entityCompanion;
      const companionConfiguration = companion.entityCompanionDefinition.entityConfiguration;

      if (tableDataCoordinator === undefined || coordinatorConfiguration === undefined) {
        tableDataCoordinator = companion.tableDataCoordinator;
        coordinatorConfiguration = tableDataCoordinator.entityConfiguration;
        firstEntityClass = entityClass;
        firstViewerScopedCompanion = viewerScopedCompanion;
      } else if (companion.tableDataCoordinator !== tableDataCoordinator) {
        invariant(
          false,
          'PolymorphicEntityLoader requires all entity classes to share the same table, database adapter flavor, and cache adapter flavor (%s uses %s; %s uses %s)',
          firstEntityClass!.name,
          `${coordinatorConfiguration.databaseAdapterFlavor}/${coordinatorConfiguration.cacheAdapterFlavor}/${coordinatorConfiguration.tableName}`,
          entityClass.name,
          `${companionConfiguration.databaseAdapterFlavor}/${companionConfiguration.cacheAdapterFlavor}/${companionConfiguration.tableName}`,
        );
      }

      if (companionConfiguration !== coordinatorConfiguration) {
        invariant(
          false,
          'PolymorphicEntityLoader requires all entity classes on table %s to share the same EntityConfiguration instance (%s uses a different instance)',
          coordinatorConfiguration.tableName,
          entityClass.name,
        );
      }

      viewerScopedCompanionsByClass.set(entityClass, viewerScopedCompanion);
    }

    const entityConfiguration = coordinatorConfiguration!;
    this.validateDiscriminatorForConfiguration(
      entityConfiguration,
      discriminatorFilter.fieldValues,
    );

    const resolvedQueryContext =
      queryContext ?? firstViewerScopedCompanion!.getQueryContextProvider().getQueryContext();
    const constructionUtils = new PolymorphicEntityConstructionUtils<
      TFields,
      TIDField,
      TEntity,
      TSelectedFields
    >(
      resolvedQueryContext,
      entityConfiguration,
      entityClasses,
      this.discriminatorField,
      entityClassesByValue,
      viewerScopedCompanionsByClass,
    );

    return {
      queryContext: resolvedQueryContext,
      entityConfiguration,
      entityClasses,
      tableDataCoordinator: tableDataCoordinator!,
      metricsAdapter: firstViewerScopedCompanion!.getMetricsAdapter(),
      constructionUtils,
      discriminatorFilter,
    };
  }

  private resolveMapping(): ResolvedPolymorphicMapping<TFields, TIDField, TEntity> {
    invariant(
      !this.isResolvingMapping,
      'PolymorphicEntityLoader.byField factory for field "%s" re-entered while resolving its own mapping',
      this.discriminatorField,
    );
    this.isResolvingMapping = true;
    let resolved: ResolvedPolymorphicMapping<TFields, TIDField, TEntity>;
    try {
      resolved = this.buildResolvedMapping();
    } finally {
      this.isResolvingMapping = false;
    }
    this.resolvedMapping = resolved;
    this.getEntityClassesByValue = null;
    return resolved;
  }

  private buildResolvedMapping(): ResolvedPolymorphicMapping<TFields, TIDField, TEntity> {
    const rawMapping = this.getEntityClassesByValue!();
    invariant(
      typeof rawMapping === 'object' && rawMapping !== null && isPlainObject(rawMapping),
      'PolymorphicEntityLoader.byField factory for field "%s" must return a plain object',
      this.discriminatorField,
    );

    // Snapshot own enumerable string entries once so later caller mutations cannot diverge from
    // validated candidate classes and inherited prototype properties never participate in dispatch
    const entries = new Map<string, PolymorphicEntityClass<TFields, TIDField, TEntity>>();
    for (const [key, entityClass] of Object.entries(rawMapping)) {
      invariant(
        entityClass !== undefined,
        'PolymorphicEntityLoader.byField mapping for field "%s" has undefined entity class for key "%s" (omit excluded keys instead of mapping to undefined, or check for a circular import)',
        this.discriminatorField,
        key,
      );
      invariant(
        typeof entityClass === 'function' &&
          entityClass.prototype instanceof ReadonlyEntity &&
          typeof (entityClass as { defineCompanionDefinition?: unknown })
            .defineCompanionDefinition === 'function',
        'PolymorphicEntityLoader.byField mapping for field "%s" has invalid entity class for key "%s" (expected an entity class constructor with static defineCompanionDefinition)',
        this.discriminatorField,
        key,
      );
      entries.set(key, entityClass as PolymorphicEntityClass<TFields, TIDField, TEntity>);
    }

    const entityClasses = new Set<PolymorphicEntityClass<TFields, TIDField, TEntity>>(
      entries.values(),
    );
    invariant(
      entityClasses.size > 0,
      'PolymorphicEntityLoader.byField requires at least one entity class',
    );

    return {
      entityClassesByValue: entries,
      entityClasses,
      discriminatorFilter: Object.freeze({
        fieldName: this.discriminatorField,
        fieldValues: Object.freeze(Array.from(entries.keys())),
      }),
    };
  }

  private validateDiscriminatorForConfiguration(
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    discriminatorKeys: readonly string[],
  ): void {
    const discriminatorFieldDefinition = entityConfiguration.schema.get(this.discriminatorField);
    if (!discriminatorFieldDefinition) {
      invariant(
        false,
        'PolymorphicEntityLoader.byField discriminator field "%s" is not defined in schema for table "%s"',
        this.discriminatorField,
        entityConfiguration.tableName,
      );
    }
    if (!(
      discriminatorFieldDefinition instanceof StringField ||
      discriminatorFieldDefinition instanceof EnumField
    )) {
      invariant(
        false,
        'PolymorphicEntityLoader.byField discriminator field "%s" (%s) must be a StringField or EnumField',
        this.discriminatorField,
        discriminatorFieldDefinition.constructor.name,
      );
    }

    for (let i = 0; i < discriminatorKeys.length; i++) {
      const key = discriminatorKeys[i]!;
      if (
        !(discriminatorFieldDefinition as EntityFieldDefinition<any, any>).validateInputValue(key)
      ) {
        invariant(
          false,
          'PolymorphicEntityLoader.byField discriminator key "%s" is not a valid value for field "%s"',
          key,
          this.discriminatorField,
        );
      }
    }
  }
}

class PolymorphicEntityConstructionUtils<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any>,
  TSelectedFields extends keyof TFields,
> implements IEntityConstructionUtils<TFields, TEntity, TSelectedFields> {
  private readonly constructionUtilsByClass = new Map<
    PolymorphicEntityClass<TFields, TIDField>,
    EntityConstructionUtils<TFields, TIDField, any, any, any, any>
  >();

  constructor(
    private readonly queryContext: EntityQueryContext,
    private readonly entityConfiguration: EntityConfiguration<TFields, TIDField>,
    private readonly entityClasses: ReadonlySet<PolymorphicEntityClass<TFields, TIDField, TEntity>>,
    private readonly discriminatorField: keyof TFields,
    private readonly entityClassesByValue: ReadonlyMap<
      string,
      PolymorphicEntityClass<TFields, TIDField>
    >,
    private readonly viewerScopedCompanionsByClass: ReadonlyMap<
      PolymorphicEntityClass<TFields, TIDField>,
      ViewerScopedEntityCompanion<TFields, TIDField, any, any, any, any>
    >,
  ) {}

  async constructAndAuthorizeEntityAsync(
    fieldsObject: Readonly<TFields>,
  ): Promise<Result<TEntity> | null> {
    const matchedClass = this.selectEntityClass(fieldsObject);
    if (!matchedClass) {
      return null;
    }
    return await this.getConstructionUtilsForClass(matchedClass).constructAndAuthorizeEntityAsync(
      fieldsObject,
    );
  }

  async constructAndAuthorizeEntitiesArrayAsync(
    fieldObjects: readonly Readonly<TFields>[],
  ): Promise<readonly Result<TEntity>[]> {
    if (fieldObjects.length === 0) {
      return [];
    }
    if (fieldObjects.length === 1) {
      const entityResult = await this.constructAndAuthorizeEntityAsync(fieldObjects[0]!);
      return entityResult ? [entityResult] : [];
    }
    const pending: Promise<Result<TEntity>>[] = [];
    for (const row of fieldObjects) {
      const matchedClass = this.selectEntityClass(row);
      if (matchedClass) {
        pending.push(
          this.getConstructionUtilsForClass(matchedClass).constructAndAuthorizeEntityAsync(row),
        );
      }
    }
    return pending.length === 0 ? [] : await Promise.all(pending);
  }

  async constructAndAuthorizeEntitiesAsync<K>(
    map: ReadonlyMap<K, readonly Readonly<TFields>[]>,
  ): Promise<ReadonlyMap<K, readonly Result<TEntity>[]>> {
    return await mapMapAsync(map, (fieldObjects) =>
      this.constructAndAuthorizeEntitiesArrayAsync(fieldObjects),
    );
  }

  validateFieldAndValues<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldName: N,
    fieldValues: readonly TFields[N][],
  ): void {
    validateEntityFieldValues(this.entityConfiguration, this.entityClasses, fieldName, fieldValues);
  }

  private selectEntityClass(
    row: Readonly<TFields>,
  ): PolymorphicEntityClass<TFields, TIDField> | null {
    const value: unknown = row[this.discriminatorField];
    if (typeof value !== 'string') {
      return null;
    }
    return this.entityClassesByValue.get(value) ?? null;
  }

  private getConstructionUtilsForClass(
    entityClass: PolymorphicEntityClass<TFields, TIDField>,
  ): EntityConstructionUtils<TFields, TIDField, any, any, any, any> {
    let constructionUtils = this.constructionUtilsByClass.get(entityClass);
    if (!constructionUtils) {
      constructionUtils = this.viewerScopedCompanionsByClass
        .get(entityClass)!
        .getLoaderFactory()
        .constructionUtils(this.queryContext, READ_EVALUATION_CONTEXT);
      this.constructionUtilsByClass.set(entityClass, constructionUtils);
    }
    return constructionUtils;
  }
}

type PolymorphicEntityClass<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any> = any,
> = IEntityClass<TFields, TIDField, any, TEntity, any, any>;

/** @internal */
export type EntityFields<TClass> =
  TClass extends IEntityClass<infer TFields, any, any, any, any, any> ? TFields : never;
type SharedIDField<TClass> = ((
  TClass extends IEntityClass<any, infer TIDField, any, any, any, any>
    ? (idField: TIDField) => void
    : never
) extends (idField: infer TSharedIDField) => void
  ? TSharedIDField
  : never) &
  keyof EntityFields<TClass>;
type EntityInstance<TClass> =
  TClass extends IEntityClass<any, any, any, infer TEntity, any, any> ? TEntity : never;
type SharedSelectedFields<TFields extends Record<string, any>, TClass> = Extract<
  keyof (TClass extends IEntityClass<any, any, any, any, any, infer TSelectedFields>
    ? Record<TSelectedFields, unknown>
    : never),
  keyof TFields
>;
type SharedViewerContext<TClass> = ((
  TClass extends IEntityClass<any, any, infer TViewerContext, any, any, any>
    ? (viewer: TViewerContext) => void
    : never
) extends (viewer: infer TSharedViewerContext) => void
  ? TSharedViewerContext
  : never) &
  ViewerContext;
/** @internal */
export type CompatibleEntityClass<TClass extends AnyEntityClass> = IEntityClass<
  EntityFields<TClass>,
  SharedIDField<TClass>,
  any,
  any,
  any,
  any
>;
/** @internal */
export type PolymorphicLoaderForClasses<TClass extends AnyEntityClass> = PolymorphicEntityLoader<
  EntityFields<TClass>,
  SharedIDField<TClass> &
    keyof NonNullable<
      Pick<EntityFields<TClass>, SharedSelectedFields<EntityFields<TClass>, TClass>>
    >,
  SharedViewerContext<TClass>,
  EntityInstance<TClass>,
  SharedSelectedFields<EntityFields<TClass>, TClass>
>;

/** @internal */
export type MappingKeys<TMap> = TMap extends unknown ? keyof TMap : never;
/** @internal */
export type MappingClasses<TMap> = TMap extends unknown ? TMap[keyof TMap] : never;

/** @internal */
export type StringDiscriminatorField<TFields extends Record<string, any>> = {
  [K in keyof TFields]-?: [NonNullable<TFields[K]>] extends [never]
    ? never
    : [NonNullable<TFields[K]>] extends [string]
      ? K
      : never;
}[keyof TFields];

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}
