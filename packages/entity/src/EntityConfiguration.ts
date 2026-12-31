import invariant from 'invariant';

import type { AnyEntityClass } from './Entity.ts';
import type { CacheAdapterFlavor, DatabaseAdapterFlavor } from './EntityCompanionProvider.ts';
import { RESERVED_ENTITY_COUNT_QUERY_ALIAS } from './EntityDatabaseAdapter.ts';
import type { EntityFieldDefinition } from './EntityFieldDefinition.ts';
import type { SerializedCompositeFieldHolder } from './internal/CompositeFieldHolder.ts';
import { CompositeFieldHolder } from './internal/CompositeFieldHolder.ts';
import { invertMap, mapMap, reduceMap } from './utils/collections/maps.ts';

/**
 * A composite field is an unordered set of fields by which entities can be loaded in a batched
 * and (optionally) cached manner akin to how normal fieldName loads are batched and (optionally) cached.
 */
export type EntityCompositeField<TFields extends Record<string, any>> = readonly (keyof TFields)[];

/**
 * Specification of composite field for an entity and whether it can be cached.
 */
export type EntityCompositeFieldDefinition<TFields extends Record<string, any>> = {
  /**
   * The composite field.
   */
  readonly compositeField: EntityCompositeField<TFields>;

  /**
   * Whether or not to cache loaded instances of the entity by this composite field. The column names in
   * the composite field are used to derive a cache key for the cache entry. If true, the set of columns
   * must uniquely identify the entity, the database must have a unique constraint on the
   * set of columns, and none of the member fields may have `isMutableValue === true`. Setting
   * `cache: false` disables shared caching by this composite field; request and transaction
   * DataLoaders still memoize lookups.
   */
  readonly cache: boolean;
};

/**
 * A composite field value is a mapping of fields to values for a composite field.
 */
export type EntityCompositeFieldValue<
  TFields extends Record<string, any>,
  TCompositeField extends EntityCompositeField<TFields>,
> = Record<TCompositeField[number], NonNullable<TFields[TCompositeField[number]]>>;

/**
 * Helper class to validate and store composite field information.
 */
export class CompositeFieldInfo<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> {
  private readonly compositeFieldInfoMap: ReadonlyMap<
    SerializedCompositeFieldHolder,
    {
      readonly compositeFieldHolder: CompositeFieldHolder<TFields, TIDField>;
      readonly cache: boolean;
    }
  >;
  private allCompositeFieldHolders: readonly CompositeFieldHolder<TFields, TIDField>[] | undefined;

  constructor(compositeFieldsDefinitions: readonly EntityCompositeFieldDefinition<TFields>[]) {
    const compositeFieldInfoMap = new Map<
      SerializedCompositeFieldHolder,
      {
        readonly compositeFieldHolder: CompositeFieldHolder<TFields, TIDField>;
        readonly cache: boolean;
      }
    >();
    for (const keyDefinition of compositeFieldsDefinitions) {
      invariant(
        keyDefinition.compositeField.length >= 2,
        'Composite field must have at least two sub-fields',
      );
      invariant(
        keyDefinition.compositeField.length === new Set(keyDefinition.compositeField).size,
        'Composite field must have unique sub-fields',
      );
      const compositeFieldHolder = new CompositeFieldHolder<TFields, TIDField>(
        keyDefinition.compositeField,
      );
      const serialized = compositeFieldHolder.serialize();
      invariant(
        !compositeFieldInfoMap.has(serialized),
        'Duplicate composite field definition (%s) in entity configuration. Combine duplicate definitions into a single entry.',
        keyDefinition.compositeField.map(String).join(', '),
      );
      compositeFieldInfoMap.set(serialized, {
        compositeFieldHolder,
        cache: keyDefinition.cache ?? false,
      });
    }
    this.compositeFieldInfoMap = compositeFieldInfoMap;
  }

  public getCompositeFieldHolderForCompositeField(
    compositeField: EntityCompositeField<TFields>,
  ): CompositeFieldHolder<TFields, TIDField> | undefined {
    return this.compositeFieldInfoMap.get(
      new CompositeFieldHolder<TFields, TIDField>(compositeField).serialize(),
    )?.compositeFieldHolder;
  }

  public getAllCompositeFieldHolders(): readonly CompositeFieldHolder<TFields, TIDField>[] {
    this.allCompositeFieldHolders ??= Object.freeze(
      Array.from(this.compositeFieldInfoMap.values(), (v) => v.compositeFieldHolder),
    );
    return this.allCompositeFieldHolders;
  }

  public canCacheCompositeField(compositeField: EntityCompositeField<TFields>): boolean {
    const compositeFieldInfo = this.compositeFieldInfoMap.get(
      new CompositeFieldHolder<TFields, TIDField>(compositeField).serialize(),
    );
    invariant(
      compositeFieldInfo,
      'Composite field (%s) not found in entity configuration',
      compositeField,
    );
    return compositeFieldInfo.cache;
  }
}

/**
 * The data storage configuration for a type of Entity. Contains information relating to IDs,
 * cachable fields, field mappings, and types of cache and database adapter.
 */
export class EntityConfiguration<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
> {
  readonly idField: TIDField;
  readonly tableName: string;
  readonly cacheableKeys: ReadonlySet<keyof TFields>;
  readonly compositeFieldInfo: CompositeFieldInfo<TFields, TIDField>;
  readonly cacheKeyVersion: number;

  readonly inboundEdges: readonly AnyEntityClass[];
  readonly schema: ReadonlyMap<keyof TFields, EntityFieldDefinition<any, any>>;
  readonly entityToDBFieldsKeyMapping: ReadonlyMap<keyof TFields, string>;
  readonly dbToEntityFieldsKeyMapping: ReadonlyMap<string, keyof TFields>;

  /**
   * Class name of each field's definition, by which field transformers are looked up. Computed once
   * because reading a constructor's name for every field of every loaded entity is slow.
   *
   * @internal
   */
  readonly fieldTypeNames: ReadonlyMap<keyof TFields, string>;

  /**
   * Cached schema field names in schema order so the unmarked-row construction fallback avoids
   * allocating a fresh array from `schema.keys()`.
   *
   * @internal
   */
  readonly schemaKeys: readonly (keyof TFields)[];

  readonly databaseAdapterFlavor: DatabaseAdapterFlavor;
  readonly cacheAdapterFlavor: CacheAdapterFlavor;

  constructor({
    idField,
    tableName,
    schema,
    inboundEdges = [],
    cacheKeyVersion = 0,
    compositeFieldDefinitions,
    databaseAdapterFlavor,
    cacheAdapterFlavor,
  }: {
    /**
     * The field used to identify this entity. Must be a string field name present in `schema` with
     * `isMutableValue === false` and backed by a unique column in the table.
     */
    idField: TIDField;

    /**
     * The name of the table where entities of this type are stored.
     */
    tableName: string;

    /**
     * Map from each entity field to an EntityFieldDefinition specifying information about the field.
     */
    schema: Omit<Record<keyof TFields, EntityFieldDefinition<any, false>>, TIDField> &
      Record<TIDField, EntityFieldDefinition<any, true>>;

    /**
     * List of other entity types that reference this type in EntityFieldDefinition associations.
     */
    inboundEdges?: readonly AnyEntityClass[];

    /**
     * Cache key version for this entity type. Should be bumped when a field is added to, removed from, or changed
     * in this entity and the underlying database table.
     */
    cacheKeyVersion?: number;

    /**
     * Composite field definitions for this entity. Member field names must be strings present in
     * `schema`, and no two definitions may specify the same unordered set of fields.
     */
    compositeFieldDefinitions?: readonly EntityCompositeFieldDefinition<TFields>[];

    /**
     * Backing database and transaction type for this entity.
     */
    databaseAdapterFlavor: DatabaseAdapterFlavor;

    /**
     * Cache system for this entity.
     */
    cacheAdapterFlavor: CacheAdapterFlavor;
  }) {
    this.idField = idField;
    this.tableName = tableName;
    this.cacheKeyVersion = cacheKeyVersion;
    this.databaseAdapterFlavor = databaseAdapterFlavor;
    this.cacheAdapterFlavor = cacheAdapterFlavor;
    this.inboundEdges = inboundEdges;

    const symbolKeys = Object.getOwnPropertySymbols(schema);
    if (symbolKeys.length > 0) {
      throw new Error(
        `Entity "${this.tableName}" schema contains symbol field key "${String(symbolKeys[0])}". Entity field names must be strings.`,
      );
    }

    // external schema is a Record to typecheck that all fields have FieldDefinitions,
    // but internally the most useful representation is a map for lookups
    this.schema = new Map(Object.entries(schema));
    this.validateSchemaMap(compositeFieldDefinitions);

    this.cacheableKeys = EntityConfiguration.computeCacheableKeys(this.schema);
    this.compositeFieldInfo = new CompositeFieldInfo(compositeFieldDefinitions ?? []);
    this.entityToDBFieldsKeyMapping = EntityConfiguration.computeEntityToDBFieldsKeyMapping(
      this.schema,
    );
    this.dbToEntityFieldsKeyMapping = invertMap(this.entityToDBFieldsKeyMapping);
    this.fieldTypeNames = mapMap(this.schema, (v) => v.constructor.name);
    this.schemaKeys = Array.from(this.schema.keys());
  }

  /**
   * Validate that `fieldName` is a string naming a field in `schema`, and (when `requireImmutable`
   * is true) that the field is not mutable.
   *
   * @internal
   */
  public validateFieldSelector(fieldName: unknown, role: string, requireImmutable: boolean): void {
    if (typeof fieldName !== 'string') {
      throw new Error(
        `Entity "${this.tableName}" ${role} must be a string field name, received ${typeof fieldName} (${String(fieldName)}).`,
      );
    }
    const fieldDefinition = this.schema.get(fieldName);
    if (!fieldDefinition) {
      throw new Error(
        `Entity "${this.tableName}" ${role} references unknown field "${fieldName}". Add the field to schema or choose a defined field.`,
      );
    }
    if (requireImmutable && fieldDefinition.isMutableValue) {
      throw new Error(
        `Entity "${this.tableName}" cannot use mutable field "${fieldName}" (${fieldDefinition.constructor.name}) for ${role}. Use an immutable primitive field type.`,
      );
    }
  }

  private validateSchemaMap(
    compositeFieldDefinitions?: readonly EntityCompositeFieldDefinition<TFields>[],
  ): void {
    for (const disallowedFieldName of Object.getOwnPropertyNames(Object.prototype)) {
      if (this.schema.has(disallowedFieldName)) {
        throw new Error(
          `Entity field name not allowed to prevent conflicts with standard Object prototype fields: ${disallowedFieldName}`,
        );
      }
    }

    this.validateFieldSelector(this.idField, 'idField', true);

    const columnNameToFieldName = new Map<string, keyof TFields>();
    for (const [fieldName, fieldDefinition] of this.schema) {
      if (fieldDefinition.columnName === RESERVED_ENTITY_COUNT_QUERY_ALIAS) {
        throw new Error(
          `Entity field "${String(fieldName)}" has disallowed column name "${RESERVED_ENTITY_COUNT_QUERY_ALIAS}" which is reserved for count queries. Choose a different column name.`,
        );
      }

      // Reject a column shared by two fields because dbToEntityFieldsKeyMapping would keep only the
      // last field, leaving the other undefined on every loaded entity
      const existingFieldName = columnNameToFieldName.get(fieldDefinition.columnName);
      if (existingFieldName !== undefined) {
        throw new Error(
          `Entity fields "${String(existingFieldName)}" and "${String(fieldName)}" have the same column name "${fieldDefinition.columnName}", but a column can load into only one field. Choose a different column name for one of them.`,
        );
      }
      columnNameToFieldName.set(fieldDefinition.columnName, fieldName);

      if (fieldDefinition.isMutableValue) {
        if (fieldDefinition.cache) {
          throw new Error(
            `Entity "${this.tableName}" cannot cache mutable field "${String(fieldName)}" (${fieldDefinition.constructor.name}). Set cache: false or use an immutable primitive field type.`,
          );
        }
        if (fieldDefinition.association) {
          throw new Error(
            `Entity "${this.tableName}" cannot define an association on mutable field "${String(fieldName)}" (${fieldDefinition.constructor.name}). Use an immutable primitive field type for foreign-key associations.`,
          );
        }
      }
    }

    if (compositeFieldDefinitions) {
      for (const definition of compositeFieldDefinitions) {
        const compositeRole = `composite field [${definition.compositeField.map(String).join(', ')}]`;
        for (const fieldName of definition.compositeField) {
          this.validateFieldSelector(fieldName, compositeRole, definition.cache);
        }
      }
    }
  }

  private static computeCacheableKeys<TFields extends Record<string, any>>(
    schema: ReadonlyMap<keyof TFields, EntityFieldDefinition<any, any>>,
  ): ReadonlySet<keyof TFields> {
    return reduceMap(
      schema,
      (acc, v, k) => {
        if (v.cache) {
          acc.add(k);
        }
        return acc;
      },
      new Set<keyof TFields>(),
    );
  }

  private static computeEntityToDBFieldsKeyMapping<TFields>(
    schema: ReadonlyMap<keyof TFields, EntityFieldDefinition<any, any>>,
  ): ReadonlyMap<keyof TFields, string> {
    return mapMap(schema, (v) => v.columnName);
  }
}
