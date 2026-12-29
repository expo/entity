import type { Result } from '@expo/results';
import invariant from 'invariant';

import { AuthorizationResultBasedEntityLoader } from './AuthorizationResultBasedEntityLoader.ts';
import { EnforcingEntityLoader } from './EnforcingEntityLoader.ts';
import type { IEntityClass } from './Entity.ts';
import type { EntityConfiguration } from './EntityConfiguration.ts';
import type {
  EntityConstructionUtils,
  IEntityConstructionUtils,
} from './EntityConstructionUtils.ts';
import { validateEntityFieldValues } from './EntityConstructionUtils.ts';
import type { EntityFieldDefinition } from './EntityFieldDefinition.ts';
import { EnumField, IntField, StringField } from './EntityFields.ts';
import type {
  EntityPrivacyPolicy,
  EntityPrivacyPolicyEvaluationContext,
} from './EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from './EntityQueryContext.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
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
  readonly fieldValues: readonly (string | number)[];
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

/**
 * Reusable definition for loading heterogeneous entity classes that share a single database table.
 *
 * Define once at module scope with {@link PolymorphicEntityLoader.byField}, then vend
 * request-scoped loaders with {@link loader} or {@link loaderWithAuthorizationResults} (mirroring
 * `ReadonlyEntity.loader` and `ReadonlyEntity.loaderWithAuthorizationResults`).
 *
 * Rows are fetched once through the shared `EntityDataManager` (reusing DataLoader batching,
 * read-through caching, and transactional semantics with single-class `EntityLoader` calls),
 * matched by the discriminator column before authorization, and constructed and authorized using
 * only the matched class's field selection and privacy policy. Rows whose discriminator value is
 * absent from the mapping (or null/undefined) are skipped before authorization.
 *
 * All candidate classes must share the same `EntityConfiguration` instance, and the discriminator
 * column must be a `StringField` (including `UUIDField`), `IntField`, or `EnumField` (including
 * `StrictEnumField`) with homogeneous `string` or integer keys. Query methods are restricted to
 * the intersection of fields selected by every candidate class.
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
  private readonly entityClasses: ReadonlySet<PolymorphicEntityClass<TFields, TIDField, TEntity>>;

  private constructor(
    private readonly discriminatorField: keyof TFields,
    private readonly entityClassesByValue: ReadonlyMap<
      string | number,
      PolymorphicEntityClass<TFields, TIDField, TEntity>
    >,
  ) {
    const uniqueEntityClasses = new Set<PolymorphicEntityClass<TFields, TIDField, TEntity>>(
      entityClassesByValue.values(),
    );
    if (uniqueEntityClasses.size === 0) {
      invariant(false, 'PolymorphicEntityLoader.byField requires at least one entity class');
    }
    this.entityClasses = uniqueEntityClasses;
  }

  /**
   * Define a polymorphic loader from a `ReadonlyMap` mapping homogeneous `string` or integer
   * discriminator values to concrete entity classes.
   *
   * @param discriminatorField - homogeneous `string` or `number` discriminator field on the shared table
   * @param entityClassesByValue - map from discriminator values to concrete entity classes
   */
  static byField<
    TKey extends string | number,
    TClass extends AnyEntityClass,
    TDiscriminatorField extends DiscriminatorField<EntityFields<TClass>>,
  >(
    discriminatorField: TDiscriminatorField,
    entityClassesByValue: ReadonlyMap<
      TKey & NonNullable<EntityFields<TClass>[TDiscriminatorField]>,
      (TClass & CompatibleEntityClass<TClass>) | undefined
    >,
  ): PolymorphicLoaderForClasses<TClass>;

  /**
   * Define a polymorphic loader that selects each row's entity class by looking up a `string`
   * `discriminatorField` in `entityClassesByValue`. For integer discriminators (such as numeric
   * TypeScript enums), pass a `Map` instead.
   *
   * @param discriminatorField - `string` discriminator field on the shared table
   * @param entityClassesByValue - mapping from discriminator values to concrete entity classes
   */
  static byField<
    TMap extends Readonly<Record<string, AnyEntityClass | undefined>>,
    TDiscriminatorField extends StringDiscriminatorField<EntityFields<MappingClasses<TMap>>>,
  >(
    discriminatorField: TDiscriminatorField,
    entityClassesByValue: TMap &
      Readonly<
        Partial<
          Record<
            NonNullable<EntityFields<MappingClasses<TMap>>[TDiscriminatorField]>,
            CompatibleEntityClass<MappingClasses<TMap>> | undefined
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
    entityClassesByValue:
      | ReadonlyMap<string | number, AnyEntityClass | undefined>
      | Readonly<Record<string, AnyEntityClass | undefined>>,
  ): PolymorphicEntityLoader<any, any, any, any, any> {
    // Snapshot entries so later caller mutations cannot diverge from validated candidate classes
    // and inherited prototype properties on plain objects never participate in dispatch
    const rawEntries: Iterable<readonly [string | number, AnyEntityClass | undefined]> =
      entityClassesByValue instanceof Map
        ? entityClassesByValue.entries()
        : Object.entries(entityClassesByValue);
    const entries = new Map<string | number, PolymorphicEntityClass<any, any>>();
    for (const [key, entityClass] of rawEntries) {
      if (entityClass !== undefined) {
        entries.set(key, entityClass);
      }
    }
    return new PolymorphicEntityLoader(discriminatorField, entries);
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

    for (const entityClass of this.entityClasses) {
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
          'PolymorphicEntityLoader requires all entity classes to share the same table, database adapter flavor, and cache adapter flavor (%s uses %s/%s/%s; %s uses %s/%s/%s)',
          firstEntityClass!.name,
          coordinatorConfiguration.databaseAdapterFlavor,
          coordinatorConfiguration.cacheAdapterFlavor,
          coordinatorConfiguration.tableName,
          entityClass.name,
          companionConfiguration.databaseAdapterFlavor,
          companionConfiguration.cacheAdapterFlavor,
          companionConfiguration.tableName,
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

    const discriminatorFieldDefinition = coordinatorConfiguration!.schema.get(
      this.discriminatorField,
    );
    if (!discriminatorFieldDefinition) {
      invariant(
        false,
        'PolymorphicEntityLoader.byField discriminator field "%s" is not defined in schema for table "%s"',
        String(this.discriminatorField),
        coordinatorConfiguration!.tableName,
      );
    }
    if (
      !(
        discriminatorFieldDefinition instanceof StringField ||
        discriminatorFieldDefinition instanceof IntField ||
        discriminatorFieldDefinition instanceof EnumField
      )
    ) {
      invariant(
        false,
        'PolymorphicEntityLoader.byField discriminator field "%s" (%s) must be a StringField, IntField, or EnumField',
        String(this.discriminatorField),
        discriminatorFieldDefinition.constructor.name,
      );
    }

    let expectedKeyType: 'string' | 'number' | undefined;
    for (const key of this.entityClassesByValue.keys()) {
      const keyType = typeof key;
      if (
        (keyType !== 'string' && keyType !== 'number') ||
        (keyType === 'number' && !Number.isInteger(key)) ||
        !(discriminatorFieldDefinition as EntityFieldDefinition<any, any>).validateInputValue(key)
      ) {
        const formattedKey: string = keyType === 'string' ? JSON.stringify(key) : String(key);
        invariant(
          false,
          keyType === 'string'
            ? 'PolymorphicEntityLoader.byField discriminator key %s is not a valid value for field "%s" (pass a Map for integer discriminator keys)'
            : 'PolymorphicEntityLoader.byField discriminator key %s is not a valid value for field "%s"',
          formattedKey,
          String(this.discriminatorField),
        );
      } else if (expectedKeyType === undefined) {
        expectedKeyType = keyType;
      } else if (keyType !== expectedKeyType) {
        invariant(
          false,
          'PolymorphicEntityLoader.byField discriminator keys for field "%s" must be all strings or all integers (do not mix string and number keys)',
          String(this.discriminatorField),
        );
      }
    }

    const resolvedQueryContext =
      queryContext ?? firstViewerScopedCompanion!.getQueryContextProvider().getQueryContext();
    const constructionUtils = new PolymorphicEntityConstructionUtils<
      TFields,
      TIDField,
      TEntity,
      TSelectedFields
    >(
      resolvedQueryContext,
      coordinatorConfiguration!,
      this.entityClasses,
      this.discriminatorField,
      this.entityClassesByValue,
      viewerScopedCompanionsByClass,
    );

    return {
      queryContext: resolvedQueryContext,
      entityConfiguration: coordinatorConfiguration!,
      entityClasses: this.entityClasses,
      tableDataCoordinator: tableDataCoordinator!,
      metricsAdapter: firstViewerScopedCompanion!.getMetricsAdapter(),
      constructionUtils,
      discriminatorFilter: {
        fieldName: this.discriminatorField,
        fieldValues: Object.freeze(Array.from(this.entityClassesByValue.keys())),
      },
    };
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
      string | number,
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
    if (!isDiscriminatorKeyValue(value)) {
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

/** @internal */
export type AnyEntityClass = IEntityClass<any, any, any, any, any, any>;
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
export type MappingClasses<TMap> = TMap extends unknown
  ? Exclude<TMap[keyof TMap], undefined>
  : never;

/** @internal */
export type StringDiscriminatorField<TFields extends Record<string, any>> = {
  [K in keyof TFields]-?: [NonNullable<TFields[K]>] extends [never]
    ? never
    : [NonNullable<TFields[K]>] extends [string]
      ? K
      : never;
}[keyof TFields];

/** @internal */
export type DiscriminatorField<TFields extends Record<string, any>> = {
  [K in keyof TFields]-?: [NonNullable<TFields[K]>] extends [never]
    ? never
    : [NonNullable<TFields[K]>] extends [string]
      ? K
      : [NonNullable<TFields[K]>] extends [number]
        ? K
        : never;
}[keyof TFields];

function isDiscriminatorKeyValue(value: unknown): value is string | number {
  return typeof value === 'string' || typeof value === 'number';
}
