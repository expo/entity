import invariant from 'invariant';

import type { AnyEntityClass } from './Entity.ts';
import type { CacheAdapterFlavor, DatabaseAdapterFlavor } from './EntityCompanionProvider.ts';
import { RESERVED_ENTITY_COUNT_QUERY_ALIAS } from './EntityDatabaseAdapter.ts';
import type { EntityFieldDefinition } from './EntityFieldDefinition.ts';
import type { SerializedCompositeFieldHolder } from './internal/CompositeFieldHolder.ts';
import { CompositeFieldHolder } from './internal/CompositeFieldHolder.ts';
import { SingleFieldHolder } from './internal/SingleFieldHolder.ts';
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
   * must be able uniquely identify the entity and the database must have a unique constraint on the
   * set of columns.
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
  private readonly allCompositeFieldHolders: readonly CompositeFieldHolder<TFields, TIDField>[];

  constructor(compositeFieldsDefinitions: readonly EntityCompositeFieldDefinition<TFields>[]) {
    this.compositeFieldInfoMap = new Map(
      compositeFieldsDefinitions.map((keyDefinition) => {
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
        return [
          compositeFieldHolder.serialize(),
          { compositeFieldHolder, cache: keyDefinition.cache ?? false },
        ];
      }),
    );
    this.allCompositeFieldHolders = Array.from(
      this.compositeFieldInfoMap.values(),
      (v) => v.compositeFieldHolder,
    );
  }

  public getCompositeFieldHolderForCompositeField(
    compositeField: EntityCompositeField<TFields>,
  ): CompositeFieldHolder<TFields, TIDField> | undefined {
    return this.compositeFieldInfoMap.get(
      new CompositeFieldHolder<TFields, TIDField>(compositeField).serialize(),
    )?.compositeFieldHolder;
  }

  public getAllCompositeFieldHolders(): readonly CompositeFieldHolder<TFields, TIDField>[] {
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
   * Cached schema field names in schema order so entity construction avoids allocating a fresh
   * array from `schema.keys()` on every call.
   *
   * @internal
   */
  readonly schemaKeys: readonly (keyof TFields)[];

  /**
   * Cached SingleFieldHolder instances keyed by entity field name so invalidation doesn't allocate
   * a fresh holder per field on every call.
   *
   * @internal
   */
  readonly singleFieldHolders: ReadonlyMap<
    keyof TFields,
    SingleFieldHolder<TFields, TIDField, any>
  >;

  /**
   * Database columns of the cacheable single and composite keys, except the ID column. Updates and
   * deletes ask the database adapter for the values that they overwrite in these columns.
   *
   * @internal
   */
  readonly cacheableNonIDDatabaseColumns: readonly string[];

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
     * The field used to identify this entity. Must be a unique field in the table.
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
     * Composite field definitions for this entity.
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

    // external schema is a Record to typecheck that all fields have FieldDefinitions,
    // but internally the most useful representation is a map for lookups
    this.schema = this.validateSchemaMap(new Map(Object.entries(schema)));

    this.cacheableKeys = EntityConfiguration.computeCacheableKeys(this.schema);
    this.compositeFieldInfo = new CompositeFieldInfo(compositeFieldDefinitions ?? []);
    this.entityToDBFieldsKeyMapping = EntityConfiguration.computeEntityToDBFieldsKeyMapping(
      this.schema,
    );
    this.dbToEntityFieldsKeyMapping = invertMap(this.entityToDBFieldsKeyMapping);
    this.fieldTypeNames = mapMap(this.schema, (v) => v.constructor.name);
    this.schemaKeys = Array.from(this.schema.keys());
    this.singleFieldHolders = mapMap(
      this.schema,
      (_v, k) => new SingleFieldHolder<TFields, TIDField, typeof k>(k),
    );
    this.cacheableNonIDDatabaseColumns = EntityConfiguration.computeCacheableNonIDDatabaseColumns(
      this.idField,
      this.cacheableKeys,
      this.compositeFieldInfo,
      this.entityToDBFieldsKeyMapping,
    );
  }

  private validateSchemaMap(
    schemaMap: ReadonlyMap<keyof TFields, EntityFieldDefinition<any, any>>,
  ): ReadonlyMap<keyof TFields, EntityFieldDefinition<any, any>> {
    for (const disallowedFieldName of Object.getOwnPropertyNames(Object.prototype)) {
      if (schemaMap.has(disallowedFieldName)) {
        throw new Error(
          `Entity field name not allowed to prevent conflicts with standard Object prototype fields: ${disallowedFieldName}`,
        );
      }
    }

    const columnNameToFieldName = new Map<string, keyof TFields>();
    for (const [fieldName, fieldDefinition] of schemaMap) {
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
    }

    return schemaMap;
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

  private static computeCacheableNonIDDatabaseColumns<
    TFields extends Record<string, any>,
    TIDField extends keyof TFields,
  >(
    idField: TIDField,
    cacheableKeys: ReadonlySet<keyof TFields>,
    compositeFieldInfo: CompositeFieldInfo<TFields, TIDField>,
    entityToDBFieldsKeyMapping: ReadonlyMap<keyof TFields, string>,
  ): readonly string[] {
    const columns = new Set<string>();
    const addFieldColumn = (fieldName: keyof TFields): void => {
      if (fieldName === idField) {
        return;
      }
      const columnName = entityToDBFieldsKeyMapping.get(fieldName);
      invariant(columnName, 'database field mapping missing for %s', String(fieldName));
      columns.add(columnName);
    };

    for (const fieldName of cacheableKeys) {
      addFieldColumn(fieldName);
    }
    for (const compositeFieldHolder of compositeFieldInfo.getAllCompositeFieldHolders()) {
      if (compositeFieldInfo.canCacheCompositeField(compositeFieldHolder.compositeField)) {
        for (const fieldName of compositeFieldHolder.compositeField) {
          addFieldColumn(fieldName);
        }
      }
    }
    return [...columns];
  }
}
