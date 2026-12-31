import type { Result } from '@expo/results';
import { asyncResult } from '@expo/results';

import type { AnyEntityClass, Entity, IEntityClass } from '../Entity.ts';
import type { EntityConfiguration } from '../EntityConfiguration.ts';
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
import type { SerializedCascadeEntityID } from '../internal/EntityEdgeUtils.ts';
import { getInboundEdges, serializeEntityIDForCascade } from '../internal/EntityEdgeUtils.ts';
import { computeIfAbsent } from './collections/maps.ts';

export type EntityPrivacyEvaluationResultSuccess = {
  readonly allowed: true;
};

export type EntityPrivacyEvaluationResultFailure = {
  readonly allowed: false;
  readonly authorizationErrors: readonly EntityNotAuthorizedError<any, any, any, any, any>[];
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
 * Edges configured with `EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL` sample
 * a single referencing entity, so this check may return `false` for a deletion that would succeed:
 * when the cascade also deletes the row sampled for a `SET_NULL` edge, or a row that a sampled
 * `CASCADE_DELETE` edge didn't sample.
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
  const result = await getCanViewerDeleteResultAsync(entityClass, sourceEntity, queryContext);
  return result.allowed;
}

/**
 * Check whether a single entity loaded by a viewer can be deleted by that same viewer and return
 * the evaluation result.
 *
 * Edges configured with `EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL` sample
 * a single referencing entity, so this check may report `allowed: false` for a deletion that would
 * succeed: when the cascade also deletes the row sampled for a `SET_NULL` edge, or a row that a
 * sampled `CASCADE_DELETE` edge didn't sample.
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
  const processedEntityIDsByClass = new Map<AnyEntityClass, Set<SerializedCascadeEntityID>>();
  const deletedRowsByConfiguration = new Map<
    EntityConfiguration<any, any>,
    Set<SerializedCascadeEntityID>
  >();
  const nullificationChecks: NullificationCheck[] = [];
  const deleteEvaluationResult = await canViewerDeleteInternalAsync(
    entityClass,
    sourceEntity,
    { previousValue: null, cascadingDeleteCause: null },
    queryContext,
    processedEntityIDsByClass,
    deletedRowsByConfiguration,
    nullificationChecks,
  );
  if (!deleteEvaluationResult.allowed) {
    return deleteEvaluationResult;
  }

  // Skip entities that the cascade deletes since it doesn't update them, except for ONE_IMPLIES_ALL
  // samples since the entities they stand in for may be updated
  const applicableChecks = nullificationChecks.filter(
    ({ entityConfiguration, serializedID, isSample }) =>
      isSample || !deletedRowsByConfiguration.get(entityConfiguration)?.has(serializedID),
  );
  return reduceEvaluationResults(
    await Promise.all(applicableChecks.map((check) => check.evaluateAsync())),
  );
}

/**
 * Check of whether the viewer can nullify an entity's reference to an entity that a cascade deletes.
 */
interface NullificationCheck {
  readonly entityConfiguration: EntityConfiguration<any, any>;

  readonly serializedID: SerializedCascadeEntityID;

  /**
   * Whether the entity stands in for every entity at the end of a ONE_IMPLIES_ALL edge.
   */
  readonly isSample: boolean;

  readonly evaluateAsync: () => Promise<EntityPrivacyEvaluationResult>;
}

/**
 * Evaluate the deletions in a cascade. Nullification checks are collected instead of evaluated since
 * they apply only to entities that the cascade doesn't delete, which are known once it is traversed.
 */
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
  processedEntityIDsByClass: Map<AnyEntityClass, Set<SerializedCascadeEntityID>>,
  deletedRowsByConfiguration: Map<EntityConfiguration<any, any>, Set<SerializedCascadeEntityID>>,
  nullificationChecks: NullificationCheck[],
): Promise<EntityPrivacyEvaluationResult> {
  // Prevent infinite reference cycles by short-circuiting on entities already being checked
  // higher up in the recursion; their authorization is determined by the in-progress check
  const serializedID = serializeEntityIDForCascade(sourceEntity.getID());
  const processedEntityIDs = computeIfAbsent(
    processedEntityIDsByClass,
    entityClass,
    () => new Set(),
  );
  if (processedEntityIDs.has(serializedID)) {
    return { allowed: true };
  }
  processedEntityIDs.add(serializedID);

  const viewerContext = sourceEntity.getViewerContext();
  const viewerScopedCompanion = sourceEntity
    .getViewerContext()
    .getViewerScopedEntityCompanionForClass(entityClass);
  const sourceEntityConfiguration =
    viewerScopedCompanion.entityCompanion.entityCompanionDefinition.entityConfiguration;
  computeIfAbsent(deletedRowsByConfiguration, sourceEntityConfiguration, () => new Set()).add(
    serializedID,
  );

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
  // - if EntityEdgeDeletionBehavior is cascade set null, collect a check of whether user can update Y
  // - if EntityEdgeDeletionBehavior is cascade delete, recursively run canViewerDeleteAsync on Y
  // Return the conjunction (returning eagerly when false) of all delete checks recursively.

  const inboundEdges = getInboundEdges(
    viewerContext.entityCompanionProvider,
    entityClass,
    sourceEntity,
  );
  for (const edge of inboundEdges) {
    const loaderFactory = viewerContext
      .getViewerScopedEntityCompanionForClass(edge.entityClass)
      .getLoaderFactory();
    const loader = loaderFactory.forLoad(queryContext, {
      previousValue: null,
      cascadingDeleteCause: newCascadingDeleteCause,
    });

    const isSample =
      edge.association.edgeDeletionAuthorizationInferenceBehavior ===
      EntityEdgeDeletionAuthorizationInferenceBehavior.ONE_IMPLIES_ALL;

    let entityResultsToCheckForInboundEdge: readonly Result<ReadonlyEntity<any, any, any, any>>[];
    if (isSample) {
      const singleEntityResultToTestForInboundEdge = await loader['loadOneByFieldEqualingAsync'](
        edge.fieldName,
        edge.fieldValue,
      );
      entityResultsToCheckForInboundEdge = singleEntityResultToTestForInboundEdge
        ? [singleEntityResultToTestForInboundEdge]
        : [];
    } else {
      entityResultsToCheckForInboundEdge = await loader.loadManyByFieldEqualingAsync(
        edge.fieldName,
        edge.fieldValue,
      );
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

    switch (edge.association.edgeDeletionBehavior) {
      case EntityEdgeDeletionBehavior.CASCADE_DELETE:
      case EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY: {
        const canDeleteEvaluationResults = await Promise.all(
          entitiesForInboundEdge.map((entity) =>
            canViewerDeleteInternalAsync(
              edge.entityClass,
              entity,
              { previousValue: null, cascadingDeleteCause: newCascadingDeleteCause },
              queryContext,
              processedEntityIDsByClass,
              deletedRowsByConfiguration,
              nullificationChecks,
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
        const constructionUtils = loaderFactory.constructionUtils(queryContext, {
          previousValue: null,
          cascadingDeleteCause: newCascadingDeleteCause,
        });
        for (const entity of entitiesForInboundEdge) {
          nullificationChecks.push({
            entityConfiguration: edge.entityConfiguration,
            serializedID: serializeEntityIDForCascade(entity.getID()),
            isSample,
            evaluateAsync: async () =>
              await canViewerUpdateInternalAsync(
                edge.entityClass,
                // create synthetic entity with the reference field set to null to properly evaluate
                // privacy policy as it would be after the cascading SET NULL operation
                constructionUtils.constructEntity({
                  ...entity.getAllDatabaseFields(),
                  [edge.fieldName]: null,
                }),
                { previousValue: entity, cascadingDeleteCause: newCascadingDeleteCause },
                queryContext,
              ),
          });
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
