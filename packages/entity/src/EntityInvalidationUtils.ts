import type { EntityConfiguration } from './EntityConfiguration.ts';
import type { EntityTransactionalQueryContext } from './EntityQueryContext.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';
import type { CompositeFieldHolder } from './internal/CompositeFieldHolder.ts';
import type { EntityDataManager } from './internal/EntityDataManager.ts';
import type { EntityLoadKeyValuePair } from './internal/EntityLoadInterfaces.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from './internal/SingleFieldHolder.ts';
import type { IEntityMetricsAdapter } from './metrics/IEntityMetricsAdapter.ts';

/**
 * Entity invalidation utilities.
 * Methods are exposed publicly since in rare cases they may need to be called manually.
 */
export class EntityInvalidationUtils<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TSelectedFields extends keyof TFields,
> {
  constructor(
    private readonly entityConfiguration: EntityConfiguration<TFields, TIDField>,
    private readonly dataManager: EntityDataManager<TFields, TIDField>,
    protected readonly metricsAdapter: IEntityMetricsAdapter,
    private readonly classEntityConfiguration: EntityConfiguration<
      TFields,
      TIDField
    > = entityConfiguration,
  ) {}

  private getTransactionalCompositeFieldHolders(): readonly CompositeFieldHolder<
    TFields,
    TIDField
  >[] {
    const coordinatorHolders =
      this.entityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders();
    if (this.classEntityConfiguration === this.entityConfiguration) {
      return coordinatorHolders;
    }
    const classHolders =
      this.classEntityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders();
    if (classHolders.length === 0) {
      return coordinatorHolders;
    }
    const union: CompositeFieldHolder<TFields, TIDField>[] = [...coordinatorHolders];
    for (const holder of classHolders) {
      if (
        !this.entityConfiguration.compositeFieldInfo.getCompositeFieldHolderForCompositeField(
          holder.compositeField,
        )
      ) {
        union.push(holder);
      }
    }
    return union;
  }

  /**
   * Get the key-value pairs that load any of the entity data objects, leaving out each pair whose
   * field values already appear in an earlier or excluded object. Values are compared with
   * `SingleFieldValueHolder.areValuesEqual`, so equal primitives, `NaN`, `Date`, and `Buffer`
   * values are emitted once, while distinct plain objects or arrays are invalidated again.
   */
  private getKeyValuePairsFromObjectFieldsList(
    objectFieldsList: readonly Readonly<Partial<TFields>>[],
    compositeFieldHolders: readonly CompositeFieldHolder<TFields, TIDField>[],
    excludedObjectFieldsList?: readonly Readonly<Partial<TFields>>[],
  ): readonly EntityLoadKeyValuePair<TFields, TIDField>[] {
    const keyValuePairs: EntityLoadKeyValuePair<TFields, TIDField>[] = [];
    const seenObjectFieldsList = excludedObjectFieldsList ? [...excludedObjectFieldsList] : [];
    for (const objectFields of objectFieldsList) {
      for (const fieldName of Object.keys(objectFields) as (keyof TFields)[]) {
        const value = objectFields[fieldName];
        if (
          value !== undefined &&
          value !== null &&
          !hasSeenFieldValue(seenObjectFieldsList, fieldName, value)
        ) {
          keyValuePairs.push([
            new SingleFieldHolder<TFields, TIDField, typeof fieldName>(fieldName),
            new SingleFieldValueHolder(value),
          ]);
        }
      }

      for (const compositeFieldHolder of compositeFieldHolders) {
        if (
          hasSeenCompositeFieldValues(
            seenObjectFieldsList,
            compositeFieldHolder.compositeField,
            objectFields,
          )
        ) {
          continue;
        }
        const compositeFieldValueHolder =
          compositeFieldHolder.extractCompositeFieldValueHolderFromObjectFields(objectFields);
        if (compositeFieldValueHolder) {
          keyValuePairs.push([compositeFieldHolder, compositeFieldValueHolder]);
        }
      }

      seenObjectFieldsList.push(objectFields);
    }

    return keyValuePairs;
  }

  /**
   * Invalidate all caches and local dataloaders for one or more versions of an entity's fields,
   * such as those from before and after an update. Duplicate key-value pairs across versions are
   * omitted using `SingleFieldValueHolder.areValuesEqual`. Exposed primarily for internal use by
   * EntityMutator.
   * @param objectFieldsVersions - entity data objects to be invalidated
   */
  public async invalidateFieldsAsync(
    ...objectFieldsVersions: readonly Readonly<Partial<TFields>>[]
  ): Promise<void> {
    await this.dataManager.invalidateKeyValuePairsAsync(
      this.getKeyValuePairsFromObjectFieldsList(
        objectFieldsVersions,
        this.entityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders(),
      ),
    );
  }

  /**
   * Invalidate all local dataloaders specific to a transaction for one or more versions of an
   * entity's fields. Exposed primarily for internal use by EntityMutator.
   * @param queryContext - transactional query context whose tree of dataloaders should be cleared
   * @param objectFieldsVersions - entity data objects to be invalidated
   */
  public invalidateFieldsForTransaction(
    queryContext: EntityTransactionalQueryContext,
    ...objectFieldsVersions: readonly Readonly<Partial<TFields>>[]
  ): void {
    this.invalidateFieldsListForTransaction(queryContext, objectFieldsVersions);
  }

  /**
   * Invalidate all local dataloaders specific to a transaction for several versions of an entity's
   * fields, omitting keys shared with `excludedObjectFieldsList` (such as versions already
   * invalidated) so entities reloaded since then stay in the transaction's dataloaders.
   * @param queryContext - transactional query context whose tree of dataloaders should be cleared
   * @param objectFieldsList - entity data objects to be invalidated
   * @param excludedObjectFieldsList - entity data objects whose keys are left out
   *
   * @internal
   */
  public invalidateFieldsListForTransaction(
    queryContext: EntityTransactionalQueryContext,
    objectFieldsList: readonly Readonly<Partial<TFields>>[],
    excludedObjectFieldsList?: readonly Readonly<Partial<TFields>>[],
  ): void {
    this.dataManager.invalidateKeyValuePairsForTransaction(
      queryContext,
      this.getKeyValuePairsFromObjectFieldsList(
        objectFieldsList,
        this.getTransactionalCompositeFieldHolders(),
        excludedObjectFieldsList,
      ),
    );
  }

  /**
   * Clear every live non-ID transactional DataLoader of this entity's table coordinator (shared
   * by entity classes using the same database flavor, cache flavor, and table) across the
   * transaction tree containing `queryContext`, leaving the ID loader intact.
   *
   * @internal
   */
  public clearNonIDTransactionalDataLoaders(
    queryContext: EntityTransactionalQueryContext,
    preserveClassIDField = false,
  ): void {
    this.dataManager.clearNonIDTransactionalDataLoaders(
      queryContext,
      preserveClassIDField
        ? this.classEntityConfiguration.idField
        : this.entityConfiguration.idField,
    );
  }

  /**
   * Whether creates for this entity class should reload the inserted row from the database instead
   * of using the row returned by the insert statement. Checks `reloadAfterCreate` on the class
   * configuration and requires `canReuseReturnedID` from both the class schema and the table
   * coordinator schema for the class's ID field (failing closed if the coordinator omits it).
   *
   * @internal
   */
  public shouldReloadAfterCreate(): boolean {
    if (this.classEntityConfiguration.reloadAfterCreate) {
      return true;
    }
    const idField = this.classEntityConfiguration.idField;
    const classFieldDefinition = this.classEntityConfiguration.schema.get(idField)!;
    const coordinatorFieldDefinition = this.entityConfiguration.schema.get(idField);
    return (
      !classFieldDefinition.canReuseReturnedID || !coordinatorFieldDefinition?.canReuseReturnedID
    );
  }

  /**
   * Run `fn` while a single-ID transactional load in the same async call chain for `id` in
   * `queryContext` either serves the inserted `row` (when provided and still fresh) without
   * querying the database or populating external caches, or clears any warmed ID entry before
   * reloading fresh from the database.
   *
   * @internal
   */
  public async runWithInsertedRowAsync<T>(
    queryContext: EntityTransactionalQueryContext,
    id: TFields[TIDField],
    row: Readonly<TFields> | undefined,
    expectedGeneration: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    return await this.dataManager.runWithInsertedRowAsync(
      queryContext,
      this.classEntityConfiguration.idField,
      id,
      row,
      expectedGeneration,
      fn,
    );
  }

  /**
   * Invalidate all caches and local dataloaders for an entity. One potential use case would be to keep the entity
   * framework in sync with changes made to data outside of the framework.
   * @param entity - entity to be invalidated
   */
  public async invalidateEntityAsync(entity: TEntity): Promise<void> {
    await this.invalidateFieldsAsync(entity.getAllDatabaseFields());
  }

  /**
   * Invalidate all local dataloaders specific to a transaction for an entity. One potential use case would be to keep the entity
   * framework in sync with changes made to data outside of the framework. When performing raw SQL
   * writes outside Entity mutators and database adapters in the same transaction tree as
   * `createAsync`, serialize the raw write and this invalidation call with `createAsync`.
   * @param entity - entity to be invalidated
   */
  public invalidateEntityForTransaction(
    queryContext: EntityTransactionalQueryContext,
    entity: TEntity,
  ): void {
    this.invalidateFieldsForTransaction(queryContext, entity.getAllDatabaseFields());
  }

  /**
   * Run post-commit cache invalidation followed by transactional DataLoader cleanup, continuing
   * cleanup even when cache invalidation fails and rethrowing the first error.
   *
   * @internal
   */
  public async invalidateFieldsPostCommitAsync(
    queryContext: EntityTransactionalQueryContext,
    ...objectFieldsVersions: readonly Readonly<Partial<TFields>>[]
  ): Promise<void> {
    let firstFailure: { error: unknown } | undefined;
    try {
      await this.invalidateFieldsAsync(...objectFieldsVersions);
    } catch (e) {
      firstFailure = { error: e };
    }
    try {
      this.invalidateFieldsForTransaction(queryContext, ...objectFieldsVersions);
    } catch (e) {
      firstFailure ??= { error: e };
    }
    if (firstFailure) {
      throw firstFailure.error;
    }
  }

  /**
   * Compare two field values for invalidation deduplication, retaining pairs when serialization
   * fails so downstream caches and DataLoaders still invalidate valid keys and report per-key
   * serialization errors independently.
   *
   * @internal
   */
  public static areFieldValuesEqual(a: unknown, b: unknown): boolean {
    if (a === b) {
      return true;
    }
    try {
      return SingleFieldValueHolder.areValuesEqual(a, b);
    } catch {
      return false;
    }
  }
}

function hasSeenFieldValue<TFields extends Record<string, any>>(
  seenObjectFieldsList: readonly Readonly<Partial<TFields>>[],
  fieldName: keyof TFields,
  value: unknown,
): boolean {
  for (const seen of seenObjectFieldsList) {
    if (EntityInvalidationUtils.areFieldValuesEqual(seen[fieldName], value)) {
      return true;
    }
  }
  return false;
}

function hasSeenCompositeFieldValues<TFields extends Record<string, any>>(
  seenObjectFieldsList: readonly Readonly<Partial<TFields>>[],
  compositeField: readonly (keyof TFields)[],
  objectFields: Readonly<Partial<TFields>>,
): boolean {
  for (const seen of seenObjectFieldsList) {
    let matchesAll = true;
    for (const fieldName of compositeField) {
      if (!EntityInvalidationUtils.areFieldValuesEqual(seen[fieldName], objectFields[fieldName])) {
        matchesAll = false;
        break;
      }
    }
    if (matchesAll) {
      return true;
    }
  }
  return false;
}
