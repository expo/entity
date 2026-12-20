import type { EntityConfiguration } from './EntityConfiguration.ts';
import type { EntityTransactionalQueryContext } from './EntityQueryContext.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';
import type { EntityDataManager } from './internal/EntityDataManager.ts';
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

  private getKeyValuePairsFromObjectFieldsList(
    objectFieldsList: readonly Readonly<TFields>[],
  ): readonly LoadPair<TFields, TIDField, any, any, any>[] {
    const compositeFieldHolders =
      this.entityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders();
    const keyValuePairs: LoadPair<TFields, TIDField, any, any, any>[] = [];
    const seenObjectFieldsList: Readonly<TFields>[] = [];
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
        if (
          seenObjectFieldsList.some((seen) =>
            compositeFieldHolder.compositeField.every((fieldName) =>
              Object.is(seen[fieldName], objectFields[fieldName]),
            ),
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
   * Invalidate all caches and local dataloaders for an entity's fields. Exposed primarily for internal use by EntityMutator.
   * @param objectFields - entity data object to be invalidated
   */
  public async invalidateFieldsAsync(objectFields: Readonly<TFields>): Promise<void> {
    await this.invalidateFieldsListAsync([objectFields]);
  }

  /**
   * Invalidate all caches and local dataloaders for several versions of an entity's fields together, such as those from
   * before and after an update. Field values are compared with `Object.is`, so values shared across versions are
   * invalidated once unless they are separate objects, such as `Date` instances. Exposed primarily for internal use by
   * EntityMutator.
   * @param objectFieldsList - entity data objects to be invalidated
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
    this.dataManager.invalidateKeyValuePairsForTransaction(
      queryContext,
      this.getKeyValuePairsFromObjectFieldsList([objectFields]),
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
