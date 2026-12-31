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

  /**
   * Get the key-value pairs that load any of the entity data objects, leaving out each pair whose
   * field values already appear in an earlier or excluded object. Values are compared with
   * `SingleFieldValueHolder.areValuesEqual`, so equal primitives, `NaN`, `Date`, and `Buffer`
   * values are emitted once, while distinct plain objects or arrays are invalidated again.
   */
  private getKeyValuePairsFromObjectFieldsList(
    objectFieldsList: readonly Readonly<TFields>[],
    excludedObjectFieldsList: readonly Readonly<TFields>[] = [],
  ): readonly EntityLoadKeyValuePair<TFields, TIDField>[] {
    const compositeFieldHolders =
      this.entityConfiguration.compositeFieldInfo.getAllCompositeFieldHolders();
    const keyValuePairs: EntityLoadKeyValuePair<TFields, TIDField>[] = [];
    const seenObjectFieldsList =
      excludedObjectFieldsList.length > 0 ? [...excludedObjectFieldsList] : [];
    for (const objectFields of objectFieldsList) {
      for (const fieldName of Object.keys(objectFields) as (keyof TFields)[]) {
        const value = objectFields[fieldName];
        if (
          value !== undefined &&
          value !== null &&
          !hasSeenFieldValue(seenObjectFieldsList, fieldName, value)
        ) {
          keyValuePairs.push([
            this.entityConfiguration.singleFieldHolders.get(fieldName) ??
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

      if (objectFieldsList.length > 1) {
        seenObjectFieldsList.push(objectFields);
      }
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
    ...objectFieldsVersions: readonly Readonly<TFields>[]
  ): Promise<void> {
    await this.dataManager.invalidateKeyValuePairsAsync(
      this.getKeyValuePairsFromObjectFieldsList(objectFieldsVersions),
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

  /**
   * Run post-commit cache invalidation followed by transactional DataLoader cleanup, continuing
   * cleanup even when cache invalidation fails and rethrowing the first error.
   *
   * @internal
   */
  public async invalidateFieldsPostCommitAsync(
    queryContext: EntityTransactionalQueryContext,
    ...objectFieldsVersions: readonly Readonly<TFields>[]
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
    try {
      return SingleFieldValueHolder.areValuesEqual(a, b);
    } catch {
      return false;
    }
  }
}

function hasSeenFieldValue<TFields extends Record<string, any>>(
  seenObjectFieldsList: readonly Readonly<TFields>[],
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
  seenObjectFieldsList: readonly Readonly<TFields>[],
  compositeField: readonly (keyof TFields)[],
  objectFields: Readonly<TFields>,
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
