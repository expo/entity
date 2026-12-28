import type { EntityConfiguration } from './EntityConfiguration.ts';
import type { EntityTransactionalQueryContext } from './EntityQueryContext.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';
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
  ) {}

  private getKeyValuePairsFromObjectFields(
    objectFields: Readonly<TFields>,
  ): readonly EntityLoadKeyValuePair<TFields, TIDField>[] {
    const keyValuePairs: EntityLoadKeyValuePair<TFields, TIDField>[] = [];
    for (const fieldName of Object.keys(objectFields) as (keyof TFields)[]) {
      const value = objectFields[fieldName];
      if (value !== undefined && value !== null) {
        keyValuePairs.push([
          new SingleFieldHolder<TFields, TIDField, typeof fieldName>(fieldName),
          new SingleFieldValueHolder(value),
        ]);
      }
    }

    const compositeFieldHolders =
      this.entityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders();
    for (const compositeFieldHolder of compositeFieldHolders) {
      const compositeFieldValueHolder =
        compositeFieldHolder.extractCompositeFieldValueHolderFromObjectFields(objectFields);
      if (compositeFieldValueHolder) {
        keyValuePairs.push([compositeFieldHolder, compositeFieldValueHolder]);
      }
    }

    return keyValuePairs;
  }

  /**
   * Invalidate all caches and local dataloaders for one or more versions of an entity's fields,
   * such as those from before and after an update. Exposed primarily for internal use by EntityMutator.
   * @param objectFieldsVersions - entity data objects to be invalidated
   */
  public async invalidateFieldsAsync(
    ...objectFieldsVersions: readonly Readonly<TFields>[]
  ): Promise<void> {
    await this.dataManager.invalidateKeyValuePairsAsync(
      objectFieldsVersions.flatMap((objectFields) =>
        this.getKeyValuePairsFromObjectFields(objectFields),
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
    ...objectFieldsVersions: readonly Readonly<TFields>[]
  ): void {
    this.dataManager.invalidateKeyValuePairsForTransaction(
      queryContext,
      objectFieldsVersions.flatMap((objectFields) =>
        this.getKeyValuePairsFromObjectFields(objectFields),
      ),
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
