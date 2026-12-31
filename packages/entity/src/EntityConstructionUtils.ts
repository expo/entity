import nullthrows from '@expo/nullthrows';
import type { Result } from '@expo/results';
import { asyncResult, result } from '@expo/results';
import invariant from 'invariant';

import type { EntityClassTarget, IEntityClass } from './Entity.ts';
import type { EntityConfiguration } from './EntityConfiguration.ts';
import type {
  EntityPrivacyPolicy,
  EntityPrivacyPolicyEvaluationContext,
} from './EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from './EntityQueryContext.ts';
import type { ReadonlyEntity } from './ReadonlyEntity.ts';
import type { ViewerContext } from './ViewerContext.ts';
import { pick } from './entityUtils.ts';
import { EntityInvalidFieldValueError } from './errors/EntityInvalidFieldValueError.ts';
import { isSchemaOnlyFieldsObject } from './internal/EntityFieldTransformationUtils.ts';
import { allOrDrainOnRejectionAsync } from './internal/promiseUtils.ts';
import type { IEntityMetricsAdapter } from './metrics/IEntityMetricsAdapter.ts';
import { mapMapAsync } from './utils/collections/maps.ts';

/**
 * Internal row construction, authorization, and field validation interface shared between
 * single-class `EntityConstructionUtils` and `PolymorphicEntityLoader`.
 *
 * @internal
 */
export interface IEntityConstructionUtils<
  TFields extends Record<string, any>,
  TEntity extends ReadonlyEntity<TFields, any, any, any>,
  TSelectedFields extends keyof TFields = keyof TFields,
> {
  constructAndAuthorizeEntityAsync(
    fieldsObject: Readonly<TFields>,
  ): Promise<Result<TEntity> | null>;
  constructAndAuthorizeEntitiesArrayAsync(
    fieldObjects: readonly Readonly<TFields>[],
  ): Promise<readonly Result<TEntity>[]>;
  constructAndAuthorizeEntitiesAsync<K>(
    map: ReadonlyMap<K, readonly Readonly<TFields>[]>,
  ): Promise<ReadonlyMap<K, readonly Result<TEntity>[]>>;
  validateFieldAndValues<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldName: N,
    fieldValues: readonly TFields[N][],
  ): void;
}

/**
 * Common entity loader utilities for entity construction and authorization.
 * Methods are exposed publicly since in rare cases they may need to be called manually.
 */
export class EntityConstructionUtils<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields,
> implements IEntityConstructionUtils<TFields, TEntity, TSelectedFields> {
  constructor(
    private readonly viewerContext: TViewerContext,
    private readonly queryContext: EntityQueryContext,
    private readonly privacyPolicyEvaluationContext: EntityPrivacyPolicyEvaluationContext<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TSelectedFields
    >,
    private readonly entityConfiguration: EntityConfiguration<TFields, TIDField>,
    private readonly entityClass: IEntityClass<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      TSelectedFields
    >,
    private readonly entitySelectedFields: readonly TSelectedFields[] | undefined,
    private readonly privacyPolicy: TPrivacyPolicy,
    protected readonly metricsAdapter: IEntityMetricsAdapter,
  ) {}

  /**
   * Construct an entity from a fields object (applying field selection if applicable),
   * checking that the ID field is specified.
   *
   * @param fieldsObject - fields object
   */
  public constructEntity(fieldsObject: TFields): TEntity {
    const idField = this.entityConfiguration.idField;
    const id = nullthrows(fieldsObject[idField], 'must provide ID to create an entity');
    // Use a loaded fields object as is when it already has exactly the selected fields to avoid a copy
    const selectedFields =
      !this.entitySelectedFields && isSchemaOnlyFieldsObject(this.entityConfiguration, fieldsObject)
        ? fieldsObject
        : pick(fieldsObject, this.entitySelectedFields ?? this.entityConfiguration.schemaKeys);
    return new this.entityClass({
      viewerContext: this.viewerContext,
      id,
      databaseFields: fieldsObject,
      selectedFields,
    });
  }

  /**
   * Construct and authorize entities from fields map, returning error results for entities that fail
   * to construct or fail to authorize.
   *
   * @param map - map from an arbitrary key type to an array of entity field objects
   */
  public async constructAndAuthorizeEntitiesAsync<K>(
    map: ReadonlyMap<K, readonly Readonly<TFields>[]>,
  ): Promise<ReadonlyMap<K, readonly Result<TEntity>[]>> {
    return await mapMapAsync(map, (fieldObjects) =>
      this.constructAndAuthorizeEntitiesArrayAsync(fieldObjects),
    );
  }

  /**
   * Construct and authorize entities from field objects array, returning error results for entities that fail
   * to construct or fail to authorize.
   *
   * @param fieldObjects - array of field objects
   */
  public async constructAndAuthorizeEntitiesArrayAsync(
    fieldObjects: readonly Readonly<TFields>[],
  ): Promise<readonly Result<TEntity>[]> {
    if (fieldObjects.length === 1) {
      return [await this.constructAndAuthorizeEntityAsync(fieldObjects[0]!)];
    }

    const uncheckedEntityResults = this.tryConstructEntities(fieldObjects);
    return await allOrDrainOnRejectionAsync(
      uncheckedEntityResults.map((uncheckedEntityResult) =>
        this.authorizeEntityResultAsync(uncheckedEntityResult),
      ),
    );
  }

  private async authorizeEntityResultAsync(
    uncheckedEntityResult: Result<TEntity>,
  ): Promise<Result<TEntity>> {
    if (!uncheckedEntityResult.ok) {
      return uncheckedEntityResult;
    }
    return await asyncResult(
      this.privacyPolicy.authorizeReadAsync(
        this.viewerContext,
        this.queryContext,
        this.privacyPolicyEvaluationContext,
        uncheckedEntityResult.value,
        this.metricsAdapter,
      ),
    );
  }

  public async constructAndAuthorizeEntityAsync(
    fieldsObject: Readonly<TFields>,
  ): Promise<Result<TEntity>> {
    const uncheckedEntityResult = this.tryConstructEntity(fieldsObject);
    return await this.authorizeEntityResultAsync(uncheckedEntityResult);
  }

  /**
   * Validate that field values are valid according to the field's validation function.
   *
   * @param fieldName - field name to validate
   * @param fieldValues - field values to validate
   * @throws EntityInvalidFieldValueError when a field value is invalid
   */
  public validateFieldAndValues<N extends keyof Pick<TFields, TSelectedFields>>(
    fieldName: N,
    fieldValues: readonly TFields[N][],
  ): void {
    validateEntityFieldValues(this.entityConfiguration, this.entityClass, fieldName, fieldValues);
  }

  private tryConstructEntities(fieldsObjects: readonly TFields[]): readonly Result<TEntity>[] {
    return fieldsObjects.map((fieldsObject) => this.tryConstructEntity(fieldsObject));
  }

  private tryConstructEntity(fieldsObject: TFields): Result<TEntity> {
    try {
      return result(this.constructEntity(fieldsObject));
    } catch (e) {
      if (!(e instanceof Error)) {
        throw e;
      }
      return result(e);
    }
  }
}

/** @internal */
export function validateEntityFieldValues<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  N extends keyof TFields,
>(
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
  entityClassOrClasses:
    | IEntityClass<TFields, TIDField, any, any, any, any>
    | EntityClassTarget<ReadonlyEntity<TFields, TIDField, any, any>>,
  fieldName: N,
  fieldValues: readonly TFields[N][],
): void {
  const fieldDefinition = entityConfiguration.schema.get(fieldName);
  if (!fieldDefinition) {
    invariant(false, 'must have field definition for field = %s', String(fieldName));
  }
  for (const fieldValue of fieldValues) {
    if (!fieldDefinition.validateInputValue(fieldValue)) {
      throw new EntityInvalidFieldValueError(entityClassOrClasses, fieldName, fieldValue);
    }
  }
}
