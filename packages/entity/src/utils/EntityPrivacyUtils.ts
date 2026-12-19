import type { Result } from '@expo/results';
import { asyncResult } from '@expo/results';

import type { Entity, IEntityClass } from '../Entity.ts';
import {
  EntityEdgeDeletionAuthorizationInferenceBehavior,
  EntityEdgeDeletionBehavior,
} from '../EntityFieldDefinition.ts';
import type {
  EntityPrivacyPolicy,
  EntityPrivacyPolicyEvaluationContext,
} from '../EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from '../EntityQueryContext.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';
import type { ViewerContext } from '../ViewerContext.ts';
import { failedResults, partitionArray } from '../entityUtils.ts';
import { EntityNotAuthorizedError } from '../errors/EntityNotAuthorizedError.ts';

export type EntityPrivacyEvaluationResultSuccess = {
  allowed: true;
};

export type EntityPrivacyEvaluationResultFailure = {
  allowed: false;
  authorizationErrors: EntityNotAuthorizedError<any, any, any, any, any>[];
};

export type EntityPrivacyEvaluationResult =
  | EntityPrivacyEvaluationResultSuccess
  | EntityPrivacyEvaluationResultFailure;

/**
 * Check whether an entity loaded by a viewer can be updated by that same viewer.
 *
 * @remarks
 *
 * This may be useful in situations relying upon the thrown privacy policy thrown authorization error
 * is insufficient for the task at hand. When dealing with purely a sequence of mutations it is easy
 * to roll back all mutations given a single authorization error by wrapping them in a single transaction.
 * When certain portions of a mutation cannot be rolled back transactionally (third pary calls,
 * legacy code, etc), using this method can help decide whether the sequence of mutations will fail before
 * attempting them. Note that if any privacy policy rules use a piece of data being updated in the mutations
 * the result of this method and the update mutation itself may differ.
 *
 * @param entityClass - class of entity
 * @param sourceEntity - entity loaded by viewer
 * @param queryContext - query context in which to perform the check
 */
export async function canViewerUpdateAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields = keyof TFields,
>(
  entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >,
  sourceEntity: TEntity,
  queryContext: EntityQueryContext = sourceEntity
    .getViewerContext()
    .getViewerScopedEntityCompanionForClass(entityClass)
    .getQueryContextProvider()
    .getQueryContext(),
): Promise<boolean> {
  const result = await canViewerUpdateInternalAsync(
    entityClass,
    sourceEntity,
    { previousValue: sourceEntity, cascadingDeleteCause: null },
    queryContext,
  );
  return result.allowed;
}

/**
 * Check whether an entity loaded by a viewer can be updated by that same viewer and return the evaluation result.
 *
 * @see canViewerUpdateAsync
 *
 * @param entityClass - class of entity
 * @param sourceEntity - entity loaded by viewer
 * @param queryContext - query context in which to perform the check
 */
export async function getCanViewerUpdateResultAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields = keyof TFields,
>(
  entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >,
  sourceEntity: TEntity,
  queryContext: EntityQueryContext = sourceEntity
    .getViewerContext()
    .getViewerScopedEntityCompanionForClass(entityClass)
    .getQueryContextProvider()
    .getQueryContext(),
): Promise<EntityPrivacyEvaluationResult> {
  return await canViewerUpdateInternalAsync(
    entityClass,
    sourceEntity,
    { previousValue: sourceEntity, cascadingDeleteCause: null },
    queryContext,
  );
}

async function canViewerUpdateInternalAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields = keyof TFields,
>(
  entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >,
  sourceEntity: TEntity,
  evaluationContext: EntityPrivacyPolicyEvaluationContext<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  queryContext: EntityQueryContext,
): Promise<EntityPrivacyEvaluationResult> {
  const companion = sourceEntity
    .getViewerContext()
    .getViewerScopedEntityCompanionForClass(entityClass);
  const privacyPolicy = companion.entityCompanion.privacyPolicy;
  const evaluationResult = await asyncResult(
    privacyPolicy.authorizeUpdateAsync(
      sourceEntity.getViewerContext(),
      queryContext,
      evaluationContext,
      sourceEntity,
      companion.getMetricsAdapter(),
    ),
  );
  if (!evaluationResult.ok) {
    if (evaluationResult.reason instanceof EntityNotAuthorizedError) {
      return { allowed: false, authorizationErrors: [evaluationResult.reason] };
    } else {
      throw evaluationResult.reason;
    }
  }
  return { allowed: true };
}

/**
 * Check whether a single entity loaded by a viewer can be deleted by that same viewer.
 * This recursively checks edge cascade permissions (EntityEdgeDeletionBehavior) as well.
 *
 * @see canViewerUpdateAsync
 *
 * @param entityClass - class of entity
 * @param sourceEntity - entity loaded by viewer
 * @param queryContext - query context in which to perform the check
 */
export async function canViewerDeleteAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields = keyof TFields,
>(
  entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >,
  sourceEntity: TEntity,
  queryContext: EntityQueryContext = sourceEntity
    .getViewerContext()
    .getViewerScopedEntityCompanionForClass(entityClass)
    .getQueryContextProvider()
    .getQueryContext(),
): Promise<boolean> {
  const result = await canViewerDeleteInternalAsync(
    entityClass,
    sourceEntity,
    { previousValue: null, cascadingDeleteCause: null },
    queryContext,
    new Set(),
  );
  return result.allowed;
}

/**
 * Check whether a single entity loaded by a viewer can be deleted by that same viewer and return the evaluation result.
 *
 * @see canViewerDeleteAsync
 *
 * @param entityClass - class of entity
 * @param sourceEntity - entity loaded by viewer
 * @param queryContext - query context in which to perform the check
 */
export async function getCanViewerDeleteResultAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields = keyof TFields,
>(
  entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >,
  sourceEntity: TEntity,
  queryContext: EntityQueryContext = sourceEntity
    .getViewerContext()
    .getViewerScopedEntityCompanionForClass(entityClass)
    .getQueryContextProvider()
    .getQueryContext(),
): Promise<EntityPrivacyEvaluationResult> {
  return await canViewerDeleteInternalAsync(
    entityClass,
    sourceEntity,
    { previousValue: null, cascadingDeleteCause: null },
    queryContext,
    new Set(),
  );
}

async function canViewerDeleteInternalAsync<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends Entity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TPrivacyPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  TSelectedFields extends keyof TFields = keyof TFields,
>(
  entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >,
  sourceEntity: TEntity,
  evaluationContext: EntityPrivacyPolicyEvaluationContext<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >,
  queryContext: EntityQueryContext,
  processedEntityIdentifiers: Set<string>,
): Promise<EntityPrivacyEvaluationResult> {
  // prevent infinite reference cycles by short-circuiting on entities already being checked
  // higher up in the recursion; their authorization is determined by the in-progress check
  if (processedEntityIdentifiers.has(sourceEntity.getUniqueIdentifier())) {
    return { allowed: true };
  }
  processedEntityIdentifiers.add(sourceEntity.getUniqueIdentifier());

  const viewerContext = sourceEntity.getViewerContext();
  const entityCompanionProvider = viewerContext.entityCompanionProvider;
  const viewerScopedCompanion = sourceEntity
    .getViewerContext()
    .getViewerScopedEntityCompanionForClass(entityClass);

  const privacyPolicy = viewerScopedCompanion.entityCompanion.privacyPolicy;
  const evaluationResult = await asyncResult(
    privacyPolicy.authorizeDeleteAsync(
      sourceEntity.getViewerContext(),
      queryContext,
      evaluationContext,
      sourceEntity,
      viewerScopedCompanion.getMetricsAdapter(),
    ),
  );
  if (!evaluationResult.ok) {
    if (evaluationResult.reason instanceof EntityNotAuthorizedError) {
      return { allowed: false, authorizationErrors: [evaluationResult.reason] };
    } else {
      throw evaluationResult.reason;
    }
  }

  const newCascadingDeleteCause = {
    entity: sourceEntity,
    cascadingDeleteCause: evaluationContext.cascadingDeleteCause,
  };

  // Take entity X which is proposed to be deleted, look at inbound edges (entities that reference X).
  // These inbound edges are the entities that will either get deleted or have their references
  // to X nullified based on the EntityEdgeDeletionBehavior when entity X is deleted.
  // For each of these inboundEdge entities Y, look at the field(s) on Y that reference X.
  // For each of the field(s) on Y that reference X,
  // - if EntityEdgeDeletionBehavior is cascade set null, check if user can update Y
  // - if EntityEdgeDeletionBehavior is cascade delete, recursively run canViewerDeleteAsync on Y
  // Return the conjunction (returning eagerly when false) of all checks recursively.

  const entityConfiguration =
    viewerScopedCompanion.entityCompanion.entityCompanionDefinition.entityConfiguration;
  const inboundEdges = entityConfiguration.inboundEdges;
  if (inboundEdges.length === 0) {
    return { allowed: true };
  }

  type InboundEdgeCheckItem = {
    inboundEdge: IEntityClass<any, any, any, any, any, any>;
    fieldName: string;
    lookupValue: unknown;
    edgeDeletionBehavior: EntityEdgeDeletionBehavior;
    edgeDeletionAuthorizationInferenceBehavior:
      | EntityEdgeDeletionAuthorizationInferenceBehavior
      | undefined;
  };

  const cascadeDeleteEdges: InboundEdgeCheckItem[] = [];
  const setNullEdges: InboundEdgeCheckItem[] = [];

  for (const inboundEdge of inboundEdges) {
    const configurationForInboundEdge =
      entityCompanionProvider.getCompanionForEntity(inboundEdge).entityCompanionDefinition
        .entityConfiguration;

    for (const [fieldName, fieldDefinition] of configurationForInboundEdge.schema) {
      const association = fieldDefinition.association;
      if (!association) {
        continue;
      }

      const associatedConfiguration = entityCompanionProvider.getCompanionForEntity(
        association.associatedEntityClass,
      ).entityCompanionDefinition.entityConfiguration;
      if (associatedConfiguration !== entityConfiguration) {
        continue;
      }

      const lookupValue = association.associatedEntityLookupByField
        ? sourceEntity.getField(association.associatedEntityLookupByField)
        : sourceEntity.getID();
      if (lookupValue === null || lookupValue === undefined) {
        continue;
      }

      const item: InboundEdgeCheckItem = {
        inboundEdge,
        fieldName: String(fieldName),
        lookupValue,
        edgeDeletionBehavior: association.edgeDeletionBehavior,
        edgeDeletionAuthorizationInferenceBehavior:
          association.edgeDeletionAuthorizationInferenceBehavior,
      };
      if (
        association.edgeDeletionBehavior === EntityEdgeDeletionBehavior.CASCADE_DELETE ||
        association.edgeDeletionBehavior ===
          EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY
      ) {
        cascadeDeleteEdges.push(item);
      } else {
        setNullEdges.push(item);
      }
    }
  }

  // Track only this entity and its direct CASCADE_DELETE children rather than reusing
  // processedEntityIdentifiers across sibling branches, so preflight remains conservative.
  const deletedBeforeSetNull = new Set<string>([sourceEntity.getUniqueIdentifier()]);

  // Evaluate CASCADE_DELETE edges before SET_NULL edges so rows deleted in this step are
  // skipped during SET_NULL checks.
  for (const item of [...cascadeDeleteEdges, ...setNullEdges]) {
    const entityCompanion = viewerContext.getViewerScopedEntityCompanionForClass(item.inboundEdge);
    const loaderFactory = entityCompanion.getLoaderFactory();
    const loader = loaderFactory.forLoad(queryContext, {
      previousValue: null,
      cascadingDeleteCause: newCascadingDeleteCause,
    });
    const constructionUtils = loaderFactory.constructionUtils(queryContext, {
      previousValue: null,
      cascadingDeleteCause: newCascadingDeleteCause,
    });

    let entityResultsToCheckForInboundEdge: readonly Result<ReadonlyEntity<any, any, any, any>>[];

    if (
      item.edgeDeletionAuthorizationInferenceBehavior ===
      EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL
    ) {
      const singleEntityResultToTestForInboundEdge = await loader['loadOneByFieldEqualingAsync'](
        item.fieldName,
        item.lookupValue,
      );
      entityResultsToCheckForInboundEdge = singleEntityResultToTestForInboundEdge
        ? [singleEntityResultToTestForInboundEdge]
        : [];
    } else {
      const entityResultsForInboundEdge = await loader.loadManyByFieldEqualingAsync(
        item.fieldName,
        item.lookupValue,
      );
      entityResultsToCheckForInboundEdge = entityResultsForInboundEdge;
    }

    const failedEntityLoadResults = failedResults(entityResultsToCheckForInboundEdge);
    for (const failedResult of failedEntityLoadResults) {
      if (failedResult.reason instanceof EntityNotAuthorizedError) {
        return { allowed: false, authorizationErrors: [failedResult.reason] };
      } else {
        throw failedResult.reason;
      }
    }

    // all results should be success at this point due to check above
    const entitiesForInboundEdge = entityResultsToCheckForInboundEdge.map((r) => r.enforceValue());

    switch (item.edgeDeletionBehavior) {
      case EntityEdgeDeletionBehavior.CASCADE_DELETE:
      case EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY: {
        for (const entity of entitiesForInboundEdge) {
          deletedBeforeSetNull.add(entity.getUniqueIdentifier());
        }
        const canDeleteEvaluationResults = await Promise.all(
          entitiesForInboundEdge.map((entity) =>
            canViewerDeleteInternalAsync(
              item.inboundEdge,
              entity,
              {
                previousValue: null,
                cascadingDeleteCause: newCascadingDeleteCause,
              },
              queryContext,
              processedEntityIdentifiers,
            ),
          ),
        );

        const reducedEvaluationResult = reduceEvaluationResults(canDeleteEvaluationResults);
        if (!reducedEvaluationResult.allowed) {
          return reducedEvaluationResult;
        }

        break;
      }

      case EntityEdgeDeletionBehavior.SET_NULL:
      case EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY: {
        // Skip entities guaranteed deleted before this SET_NULL phase (self-referential or
        // same-parent mixed edges), except under ONE_IMPLIES_ALL where filtering the lone
        // sample could skip checking other surviving rows.
        const entitiesToSetNull =
          item.edgeDeletionAuthorizationInferenceBehavior ===
          EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL
            ? entitiesForInboundEdge
            : entitiesForInboundEdge.filter(
                (entity) => !deletedBeforeSetNull.has(entity.getUniqueIdentifier()),
              );

        // create synthetic entities with the reference field set to null to properly evaluate
        // privacy policy as it would be after the cascading SET NULL operation
        const previousAndSyntheticEntitiesForInboundEdge = entitiesToSetNull.map((entity) => {
          const allFields = entity.getAllDatabaseFields();
          const syntheticFields = {
            ...allFields,
            [item.fieldName]: null,
          };

          return {
            previousValue: entity,
            syntheticallyUpdatedValue: constructionUtils.constructEntity(syntheticFields),
          };
        });

        const canUpdateEvaluationResults = await Promise.all(
          previousAndSyntheticEntitiesForInboundEdge.map(
            ({ previousValue, syntheticallyUpdatedValue }) =>
              canViewerUpdateInternalAsync(
                item.inboundEdge,
                syntheticallyUpdatedValue,
                {
                  previousValue,
                  cascadingDeleteCause: newCascadingDeleteCause,
                },
                queryContext,
              ),
          ),
        );

        const reducedEvaluationResult = reduceEvaluationResults(canUpdateEvaluationResults);
        if (!reducedEvaluationResult.allowed) {
          return reducedEvaluationResult;
        }

        break;
      }
    }
  }

  return { allowed: true };
}

function reduceEvaluationResults(
  evaluationResults: EntityPrivacyEvaluationResult[],
): EntityPrivacyEvaluationResult {
  const [successResults, failureResults] = partitionArray<
    EntityPrivacyEvaluationResultSuccess,
    EntityPrivacyEvaluationResultFailure
  >(evaluationResults, (evaluationResult) => evaluationResult.allowed);

  if (successResults.length === evaluationResults.length) {
    return { allowed: true };
  }

  return {
    allowed: false,
    authorizationErrors: failureResults.flatMap(
      (failureResult) => failureResult.authorizationErrors,
    ),
  };
}
