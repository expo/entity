import type { EntityConfiguration } from './EntityConfiguration.ts';
import type { EntityTransactionalQueryContext } from './EntityQueryContext.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';
import type { EntityDataManager } from './internal/EntityDataManager.ts';
import { getDatabaseFieldForEntityField } from './internal/EntityFieldTransformationUtils.ts';
import type { LoadPair } from './internal/EntityLoadInterfaces.ts';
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
  ) {}

  /**
   * Columns, minus the ID, of every key that a cache can hold an entity by.
   *
   * @internal
   */
  public getLoadKeyColumns(): readonly string[] {
    const { cacheableKeys, compositeFieldInfo, idField } = this.entityConfiguration;
    const loadKeys = [
      ...[...cacheableKeys].map(
        (fieldName) => new SingleFieldHolder<TFields, TIDField, typeof fieldName>(fieldName),
      ),
      ...compositeFieldInfo
        .getAllCompositeFieldHolders()
        .filter((compositeFieldHolder) =>
          compositeFieldHolder.isCacheable(this.entityConfiguration),
        ),
    ];
    const columns = new Set(
      loadKeys.flatMap((loadKey) => loadKey.getDatabaseColumns(this.entityConfiguration)),
    );
    columns.delete(getDatabaseFieldForEntityField(this.entityConfiguration, idField));
    return [...columns];
  }

  /**
   * Get the key-value pairs that load any of the entity data objects, leaving out each pair whose
   * field values match an earlier or excluded object by `Object.is`. Equal values that are separate
   * objects, such as `Date` instances, are invalidated again.
   */
  private getKeyValuePairsFromObjectFieldsList(
    objectFieldsList: readonly Readonly<TFields>[],
    excludedObjectFieldsList: readonly Readonly<TFields>[] = [],
  ): readonly LoadPair<TFields, TIDField, any, any, any>[] {
    const compositeFieldHolders =
      this.entityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders();
    const keyValuePairs: LoadPair<TFields, TIDField, any, any, any>[] = [];
    const seenObjectFieldsList = [...excludedObjectFieldsList];
    for (const objectFields of objectFieldsList) {
      for (const fieldName of Object.keys(objectFields) as (keyof TFields)[]) {
        const value = objectFields[fieldName];
        if (
          value !== undefined &&
          value !== null &&
          !seenObjectFieldsList.some((seen) => Object.is(seen[fieldName], value))
        ) {
          keyValuePairs.push([
            new SingleFieldHolder<TFields, TIDField, typeof fieldName>(fieldName),
            new SingleFieldValueHolder(value),
          ]);
        }
      }

      for (const compositeFieldHolder of compositeFieldHolders) {
        const isSeen = seenObjectFieldsList.some((seen) =>
          compositeFieldHolder.compositeField.every((fieldName) =>
            Object.is(seen[fieldName], objectFields[fieldName]),
          ),
        );
        if (isSeen) {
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
   * Invalidate all caches and local dataloaders for an entity's fields. Exposed primarily for internal use by EntityMutator.
   * @param objectFields - entity data object to be invalidated
   */
  public async invalidateFieldsAsync(objectFields: Readonly<TFields>): Promise<void> {
    await this.invalidateFieldsListAsync([objectFields]);
  }

  /**
   * Invalidate all caches and local dataloaders for several versions of an entity's fields. Field
   * values are compared with `Object.is`, so values shared across versions are invalidated once
   * unless they are separate objects, such as `Date` instances.
   * @param objectFieldsList - entity data objects to be invalidated
   *
   * @internal
   */
  public async invalidateFieldsListAsync(
    objectFieldsList: readonly Readonly<TFields>[],
  ): Promise<void> {
    await this.dataManager.invalidateKeyValuePairsAsync(
      this.getKeyValuePairsFromObjectFieldsList(objectFieldsList),
    );
  }

  /**
   * Invalidate all local dataloaders specific to a transaction for an entity's fields. Exposed primarily for internal use by EntityMutator.
   * @param objectFields - entity data object to be invalidated
   */
  public invalidateFieldsForTransaction(
    queryContext: EntityTransactionalQueryContext,
    objectFields: Readonly<TFields>,
  ): void {
    this.invalidateFieldsListForTransaction(queryContext, [objectFields]);
  }

  /**
   * Invalidate all local dataloaders specific to a transaction for several versions of an entity's fields.
   * @param objectFieldsList - entity data objects to be invalidated
   * @param excludedObjectFieldsList - entity data objects whose keys are left out, such as those already
   *                                   invalidated, so that entities loaded since then stay in the dataloaders
   *
   * @internal
   */
  public invalidateFieldsListForTransaction(
    queryContext: EntityTransactionalQueryContext,
    objectFieldsList: readonly Readonly<TFields>[],
    excludedObjectFieldsList: readonly Readonly<TFields>[] = [],
  ): void {
    this.dataManager.invalidateKeyValuePairsForTransaction(
      queryContext,
      this.getKeyValuePairsFromObjectFieldsList(objectFieldsList, excludedObjectFieldsList),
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
   * framework in sync with changes made to data outside of the framework.
   * @param entity - entity to be invalidated
   */
  public invalidateEntityForTransaction(
    queryContext: EntityTransactionalQueryContext,
    entity: TEntity,
  ): void {
    this.invalidateFieldsForTransaction(queryContext, entity.getAllDatabaseFields());
  }
}
