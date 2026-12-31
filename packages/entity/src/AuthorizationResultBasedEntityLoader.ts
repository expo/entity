import nullthrows from '@expo/nullthrows';
import type { Result } from '@expo/results';
import { result } from '@expo/results';
import invariant from 'invariant';

import type { EntityClassTarget } from './Entity.ts';
import { resolveEntityClassTarget } from './Entity.ts';
import type {
  EntityCompositeField,
  EntityCompositeFieldValue,
  EntityConfiguration,
} from './EntityConfiguration.ts';
import type { IEntityConstructionUtils } from './EntityConstructionUtils.ts';
import type { EntityPrivacyPolicy } from './EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from './EntityQueryContext.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';
import { EntityNotFoundError } from './errors/EntityNotFoundError.ts';
import type { CompositeFieldHolder } from './internal/CompositeFieldHolder.ts';
import { CompositeFieldValueHolder } from './internal/CompositeFieldHolder.ts';
import { CompositeFieldValueMap } from './internal/CompositeFieldValueMap.ts';
import type { EntityDataManager } from './internal/EntityDataManager.ts';
import type { IEntityLoadKey, IEntityLoadValue } from './internal/EntityLoadInterfaces.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from './internal/SingleFieldHolder.ts';
import { mapMap } from './utils/collections/maps.ts';
import { areSetsEqual } from './utils/collections/sets.ts';

/**
 * Authorization-result-based entity loader. All normal loads are batched,
 * cached, and authorized against the entity's EntityPrivacyPolicy. All loads through this
 * loader are are results (or null for some loader methods), where an unsuccessful result
 * means an authorization error or entity construction error occurred. Other errors are thrown.
 */
export class AuthorizationResultBasedEntityLoader<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, any, any>,
  TPrivacyPolicy extends EntityPrivacyPolicy<any, any, any, any, any>,
  TSelectedFields extends keyof TFields = Extract<
    keyof ReturnType<TEntity['getAllFields']>,
    keyof TFields
  >,
> {
  private readonly entityTarget: EntityClassTarget<TEntity>;
  private readonly entityName: string;
  private readonly isPolymorphic: boolean;

  constructor(
    queryContext: EntityQueryContext,
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    entityClass: {
      readonly name: string;
      new (constructorParam: {
        viewerContext: TViewerContext;
        id: TFields[TIDField];
        databaseFields: Readonly<TFields>;
        selectedFields: Readonly<Pick<TFields, TSelectedFields>>;
      }): TEntity;
      defineCompanionDefinition(): {
        readonly privacyPolicyClass: new () => TPrivacyPolicy;
      };
    },
    dataManager: EntityDataManager<TFields, TIDField>,
    constructionUtils: IEntityConstructionUtils<TFields, TEntity, TSelectedFields>,
  );
  constructor(
    queryContext: EntityQueryContext,
    entityConfiguration: EntityConfiguration<TFields, TIDField>,
    entityClassOrClasses: EntityClassTarget<NoInfer<TEntity>>,
    dataManager: EntityDataManager<TFields, TIDField>,
    constructionUtils: IEntityConstructionUtils<TFields, TEntity, TSelectedFields>,
  );
  constructor(
    private readonly queryContext: EntityQueryContext,
    private readonly entityConfiguration: EntityConfiguration<TFields, TIDField>,
    entityClassOrClasses: EntityClassTarget<NoInfer<TEntity>>,
    private readonly dataManager: EntityDataManager<TFields, TIDField>,
    private readonly constructionUtils: IEntityConstructionUtils<TFields, TEntity, TSelectedFields>,
  ) {
    const { entityTarget, entityName, isPolymorphic } =
      resolveEntityClassTarget(entityClassOrClasses);
    this.entityTarget = entityTarget;
    this.entityName = entityName;
    this.isPolymorphic = isPolymorphic;
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns map from fieldValue to entity results that match the query for that fieldValue,
   *          where result errors can be UnauthorizedError
   */
  async loadManyByFieldEqualingManyAsync<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldName: N,
    fieldValues: readonly NonNullable<TFields[N]>[],
  ): Promise<ReadonlyMap<NonNullable<TFields[N]>, readonly Result<TEntity>[]>> {
    const { loadKey, loadValues } = this.validateFieldAndValuesAndConvertToHolders(
      fieldName,
      fieldValues,
    );

    const loadValuesToFieldObjects = await this.dataManager.loadManyEqualingAsync(
      this.queryContext,
      loadKey,
      loadValues,
    );

    // Key by the caller's values captured in loadValues before the await, because iterating the
    // loaded map creates new Date and Buffer instances and fieldValues may be mutated in flight
    const fieldValuesToFieldObjects = new Map<
      NonNullable<TFields[N]>,
      readonly Readonly<TFields>[]
    >();
    for (const loadValue of loadValues) {
      fieldValuesToFieldObjects.set(
        loadValue.fieldValue,
        nullthrows(loadValuesToFieldObjects.get(loadValue)),
      );
    }
    return await this.constructionUtils.constructAndAuthorizeEntitiesAsync(
      fieldValuesToFieldObjects,
    );
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns map from compositeField to entity results that match the query for that compositeField,
   *          where result errors can be UnauthorizedError
   */
  async loadManyByCompositeFieldEqualingManyAsync<
    N extends EntityCompositeField<Pick<TFields, TSelectedFields>>,
  >(
    compositeField: N,
    compositeFieldValues: readonly EntityCompositeFieldValue<Pick<TFields, TSelectedFields>, N>[],
  ): Promise<ReadonlyMap<EntityCompositeFieldValue<TFields, N>, readonly Result<TEntity>[]>> {
    const { compositeFieldHolder, compositeFieldValueHolders } =
      this.validateCompositeFieldAndValuesAndConvertToHolders(compositeField, compositeFieldValues);

    const compositeFieldValuesToFieldObjects = await this.dataManager.loadManyEqualingAsync(
      this.queryContext,
      compositeFieldHolder,
      compositeFieldValueHolders,
    );

    return await this.constructAndAuthorizeEntitiesFromCompositeFieldValueHolderMapAsync(
      compositeFieldValuesToFieldObjects,
    );
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns array of entity results that match the query for fieldValue, where result error can be UnauthorizedError
   */
  async loadManyByFieldEqualingAsync<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldName: N,
    fieldValue: NonNullable<TFields[N]>,
  ): Promise<readonly Result<TEntity>[]> {
    const entityResults = await this.loadManyByFieldEqualingManyAsync(fieldName, [fieldValue]);
    const entityResultsForFieldValue = entityResults.get(fieldValue);
    invariant(
      entityResultsForFieldValue !== undefined,
      '%s should be guaranteed to be present in returned map of entities',
      fieldValue,
    );
    return entityResultsForFieldValue;
  }

  /**
   * Load one entity where fieldName equals fieldValue, or null if no entity exists matching the condition.
   * Not cached or coalesced, and not guaranteed to be deterministic if multiple entities match the condition.
   *
   * Only used when evaluating EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL.
   *
   * @param fieldName - entity field being queried
   * @param fieldValue - fieldName field value being queried
   * @returns entity result matching the query for fieldValue. Returns null if no entity matches the query.
   * @throws EntityNotAuthorizedError when viewer is not authorized to view the returned entity
   *
   * @internal
   */
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-expect-error -- this method is used in EntityPrivacyUtils, but is not intended to be part of the public API of this class, so it is marked as private.
  // eslint-disable-next-line no-unused-private-class-members
  private async loadOneByFieldEqualingAsync<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldName: N,
    fieldValue: NonNullable<TFields[N]>,
  ): Promise<Result<TEntity> | null> {
    const { loadKey, loadValue } = this.validateFieldAndValueAndConvertToHolders(
      fieldName,
      fieldValue,
    );
    const row = await this.dataManager.loadOneEqualingAsync(this.queryContext, loadKey, loadValue);
    if (!row) {
      return null;
    }

    return await this.constructionUtils.constructAndAuthorizeEntityAsync(row);
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns array of entity results that match the query for compositeFieldValue, where result error can be UnauthorizedError
   */
  async loadManyByCompositeFieldEqualingAsync<
    N extends EntityCompositeField<Pick<TFields, TSelectedFields>>,
  >(
    compositeField: N,
    compositeFieldValue: EntityCompositeFieldValue<Pick<TFields, TSelectedFields>, N>,
  ): Promise<readonly Result<TEntity>[]> {
    const entityResults = await this.loadManyByCompositeFieldEqualingManyAsync(compositeField, [
      compositeFieldValue,
    ]);
    const entityResultsForFieldValue = entityResults.get(compositeFieldValue);
    invariant(
      entityResultsForFieldValue !== undefined,
      '%s should be guaranteed to be present in returned map of entities',
      compositeFieldValue,
    );
    return entityResultsForFieldValue;
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns entity result where uniqueFieldName equals fieldValue, or null if no entity matches the condition.
   * @throws when multiple entities match the condition
   */
  async loadByFieldEqualingAsync<N extends keyof Pick<TFields, TSelectedFields>>(
    uniqueFieldName: N,
    fieldValue: NonNullable<TFields[N]>,
  ): Promise<Result<TEntity> | null> {
    const { loadKey, loadValue } = this.validateFieldAndValueAndConvertToHolders(
      uniqueFieldName,
      fieldValue,
    );
    const fieldObjects = await loadRawRowsForSingleValueAsync(
      this.dataManager,
      this.queryContext,
      loadKey,
      loadValue,
      fieldValue,
    );
    // Check uniqueness across all rows returned by EntityDataManager before construction or
    // authorization, then route through the map construction path so EntityConstructionUtils
    // overrides run consistently with batch loads
    if (fieldObjects.length > 1) {
      throwMultipleRowsError(
        this.isPolymorphic,
        this.entityConfiguration.tableName,
        this.entityName,
        'loadByFieldEqualing',
        `${String(uniqueFieldName)}=${String(fieldValue)}`,
      );
    }
    const entityResults = await this.constructionUtils.constructAndAuthorizeEntitiesAsync(
      new Map([[fieldValue, fieldObjects]]),
    );
    const entityResultsForFieldValue = entityResults.get(fieldValue);
    invariant(
      entityResultsForFieldValue !== undefined,
      '%s should be guaranteed to be present in returned map of entities',
      fieldValue,
    );
    return entityResultsForFieldValue[0] ?? null;
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns entity result where uniqueFieldName equals fieldValue, where result error can be UnauthorizedError.
   */
  async loadByCompositeFieldEqualingAsync<
    N extends EntityCompositeField<Pick<TFields, TSelectedFields>>,
  >(
    compositeField: N,
    compositeFieldValue: EntityCompositeFieldValue<Pick<TFields, TSelectedFields>, N>,
  ): Promise<Result<TEntity> | null> {
    const { compositeFieldHolder, compositeFieldValueHolders } =
      this.validateCompositeFieldAndValuesAndConvertToHolders(compositeField, [
        compositeFieldValue,
      ]);
    const fieldObjects = await loadRawRowsForSingleValueAsync(
      this.dataManager,
      this.queryContext,
      compositeFieldHolder,
      compositeFieldValueHolders[0]!,
      compositeFieldValue,
    );
    // Check table-wide uniqueness before construction or authorization
    if (fieldObjects.length > 1) {
      throwMultipleRowsError(
        this.isPolymorphic,
        this.entityConfiguration.tableName,
        this.entityName,
        'loadByCompositeFieldEqualing',
        `composite field (${compositeField.join(',')})=${JSON.stringify(compositeFieldValue)}`,
      );
    }
    const entityResults =
      await this.constructionUtils.constructAndAuthorizeEntitiesArrayAsync(fieldObjects);
    return entityResults[0] ?? null;
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns entity result for matching ID, where result error can be UnauthorizedError or EntityNotFoundError.
   */
  async loadByIDAsync(id: TFields[TIDField]): Promise<Result<TEntity>> {
    const entityResults = await this.loadManyByIDsAsync([id]);
    // loadManyByIDsAsync is always populated for each id supplied
    return nullthrows(entityResults.get(id));
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns entity result for matching ID, or null if no entity exists for ID.
   */
  async loadByIDNullableAsync(id: TFields[TIDField]): Promise<Result<TEntity> | null> {
    return await this.loadByFieldEqualingAsync(this.entityConfiguration.idField, id);
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns map from ID to corresponding entity result, where result error can be UnauthorizedError or EntityNotFoundError.
   */
  async loadManyByIDsAsync(
    ids: readonly TFields[TIDField][],
  ): Promise<ReadonlyMap<TFields[TIDField], Result<TEntity>>> {
    const entityResults = (await this.loadManyByFieldEqualingManyAsync(
      this.entityConfiguration.idField,
      ids,
    )) as ReadonlyMap<TFields[TIDField], readonly Result<TEntity>[]>;
    return mapMap(entityResults, (entityResultsForId, id) => {
      return (
        entityResultsForId[0] ??
        result(
          new EntityNotFoundError(
            typeof this.entityTarget === 'function'
              ? {
                  entityClass: this.entityTarget,
                  fieldName: this.entityConfiguration.idField,
                  fieldValue: id,
                }
              : {
                  entityClasses: this.entityTarget,
                  fieldName: this.entityConfiguration.idField,
                  fieldValue: id,
                },
          ),
        )
      );
    });
  }

  /**
   * Authorization-result-based version of the EnforcingEntityLoader method by the same name.
   * @returns map from ID to nullable corresponding entity result, where result error can be UnauthorizedError.
   */
  async loadManyByIDsNullableAsync(
    ids: readonly TFields[TIDField][],
  ): Promise<ReadonlyMap<TFields[TIDField], Result<TEntity> | null>> {
    const entityResults = (await this.loadManyByFieldEqualingManyAsync(
      this.entityConfiguration.idField,
      ids,
    )) as ReadonlyMap<TFields[TIDField], readonly Result<TEntity>[]>;
    return mapMap(entityResults, (entityResultsForId) => {
      return entityResultsForId[0] ?? null;
    });
  }

  private validateFieldAndValuesAndConvertToHolders<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldName: N,
    fieldValues: readonly NonNullable<TFields[N]>[],
  ): {
    loadKey: SingleFieldHolder<TFields, TIDField, N>;
    loadValues: readonly SingleFieldValueHolder<TFields, N>[];
  } {
    this.constructionUtils.validateFieldAndValues(fieldName, fieldValues);

    return {
      loadKey: new SingleFieldHolder<TFields, TIDField, N>(fieldName),
      loadValues: fieldValues.map(
        (fieldValue) => new SingleFieldValueHolder<TFields, N>(fieldValue),
      ),
    };
  }

  private validateFieldAndValueAndConvertToHolders<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldName: N,
    fieldValue: NonNullable<TFields[N]>,
  ): {
    loadKey: SingleFieldHolder<TFields, TIDField, N>;
    loadValue: SingleFieldValueHolder<TFields, N>;
  } {
    this.constructionUtils.validateFieldAndValues(fieldName, [fieldValue]);

    return {
      loadKey: new SingleFieldHolder<TFields, TIDField, N>(fieldName),
      loadValue: new SingleFieldValueHolder<TFields, N>(fieldValue),
    };
  }

  private validateCompositeFieldAndValuesAndConvertToHolders<
    N extends EntityCompositeField<Pick<TFields, TSelectedFields>>,
  >(
    compositeField: N,
    compositeFieldValues: readonly EntityCompositeFieldValue<TFields, N>[],
  ): {
    compositeFieldHolder: CompositeFieldHolder<TFields, TIDField>;
    compositeFieldValueHolders: readonly CompositeFieldValueHolder<TFields, N>[];
  } {
    // Validate that the composite field input is defined in the entity configuration
    const compositeFieldHolder =
      this.entityConfiguration.compositeFieldInfo.getCompositeFieldHolderForCompositeField(
        compositeField,
      );
    invariant(
      compositeFieldHolder,
      'must have composite field definition for composite field = %s',
      compositeField,
    );

    const cacheableCompositeFieldFieldsSet = compositeFieldHolder.getFieldSet();

    const compositeFieldValueHolders = compositeFieldValues.map(
      (compositeFieldValue) => new CompositeFieldValueHolder(compositeFieldValue),
    );

    // Validate that the composite field values are valid
    for (const compositeFieldValueHolder of compositeFieldValueHolders) {
      invariant(
        areSetsEqual(cacheableCompositeFieldFieldsSet, compositeFieldValueHolder.getFieldSet()),
        'composite field values must contain exactly the fields defined in the composite field definition: %s',
        compositeField,
      );
      for (const field of compositeField) {
        const fieldValue = compositeFieldValueHolder.compositeFieldValue[field];
        this.constructionUtils.validateFieldAndValues(field, [fieldValue]);
      }
    }

    return {
      compositeFieldHolder,
      compositeFieldValueHolders,
    };
  }

  private async constructAndAuthorizeEntitiesFromCompositeFieldValueHolderMapAsync<
    N extends EntityCompositeField<Pick<TFields, TSelectedFields>>,
  >(
    map: ReadonlyMap<CompositeFieldValueHolder<TFields, N>, readonly Readonly<TFields>[]>,
  ): Promise<ReadonlyMap<EntityCompositeFieldValue<TFields, N>, readonly Result<TEntity>[]>> {
    return new CompositeFieldValueMap(
      await Promise.all(
        Array.from(map.entries()).map(async ([compositeFieldValueHolder, fieldObjects]) => {
          return [
            compositeFieldValueHolder,
            await this.constructionUtils.constructAndAuthorizeEntitiesArrayAsync(fieldObjects),
          ];
        }),
      ),
    );
  }
}

async function loadRawRowsForSingleValueAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  TSerializedLoadValue,
  TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
>(
  dataManager: EntityDataManager<TFields, TIDField>,
  queryContext: EntityQueryContext,
  loadKey: IEntityLoadKey<TFields, TIDField, TSerializedLoadValue, TLoadValue>,
  loadValue: TLoadValue,
  displayValue: unknown,
): Promise<readonly Readonly<TFields>[]> {
  const loadValuesToFieldObjects = await dataManager.loadManyEqualingAsync(queryContext, loadKey, [
    loadValue,
  ]);
  const fieldObjects = loadValuesToFieldObjects.get(loadValue);
  invariant(
    fieldObjects !== undefined,
    '%s should be guaranteed to be present in returned map of entities',
    displayValue,
  );
  return fieldObjects;
}

function throwMultipleRowsError(
  isPolymorphic: boolean,
  tableName: string,
  entityName: string,
  methodName: string,
  predicate: string,
): never {
  if (isPolymorphic) {
    invariant(
      false,
      '%s: Multiple rows matched in table %s (%s) for %s',
      methodName,
      tableName,
      entityName,
      predicate,
    );
  }
  invariant(
    false,
    '%s: Multiple entities of type %s found for %s',
    methodName,
    entityName,
    predicate,
  );
}
