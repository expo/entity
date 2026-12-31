import type { AnyEntityClass } from '../Entity.ts';
import type { EntityCompanionProvider } from '../EntityCompanionProvider.ts';
import type { EntityConfiguration } from '../EntityConfiguration.ts';
import type { EntityAssociationDefinition } from '../EntityFieldDefinition.ts';
import { EntityEdgeDeletionBehavior } from '../EntityFieldDefinition.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';

/**
 * A field through which other entities can reference a specific entity.
 *
 * @internal
 */
export interface InboundEdge {
  /**
   * Class of the referencing entities.
   */
  readonly entityClass: AnyEntityClass;

  /**
   * Configuration of the referencing entities' table.
   */
  readonly entityConfiguration: EntityConfiguration<any, any>;

  /**
   * Field of the referencing entities that holds the reference.
   */
  readonly fieldName: string;

  /**
   * Value of that field in entities that reference the specific entity.
   */
  readonly fieldValue: unknown;

  readonly association: EntityAssociationDefinition<any, any, any, any, any, any>;
}

/**
 * Find the edges through which other entities can reference an entity. Edges that look up the
 * entity by a field that is null are omitted since nothing can reference the entity through them.
 *
 * @internal
 */
export function getInboundEdges(
  companionProvider: EntityCompanionProvider,
  entityClass: AnyEntityClass,
  entity: ReadonlyEntity<any, any, any, any>,
): readonly InboundEdge[] {
  const { entityConfiguration } =
    companionProvider.getCompanionForEntity(entityClass).entityCompanionDefinition;

  const inboundEdges: InboundEdge[] = [];
  for (const declared of iterateDeclaredInboundAssociations(
    companionProvider,
    entityConfiguration,
  )) {
    // When no explicit lookup field is specified, read the entity ID directly (already validated
    // by EntityConfiguration); otherwise validate the explicit selector and read from database
    // fields since the entity's class might not select the lookup field
    const explicitLookupField = declared.association.associatedEntityLookupByField;
    let fieldValue: unknown;
    if (explicitLookupField !== undefined) {
      entityConfiguration.validateFieldSelector(
        explicitLookupField,
        'association lookup field',
        true,
      );
      fieldValue = entity.getAllDatabaseFields()[explicitLookupField];
    } else {
      fieldValue = entity.getID();
    }
    if (fieldValue === null || fieldValue === undefined) {
      continue;
    }

    inboundEdges.push({
      ...declared,
      fieldValue,
    });
  }
  return inboundEdges;
}

/**
 * Whether any declared inbound edge targeting `entityClass`'s configuration uses a database-managed
 * deletion behavior (`CASCADE_DELETE_INVALIDATE_CACHE_ONLY` or `SET_NULL_INVALIDATE_CACHE_ONLY`),
 * regardless of the entity's current in-memory lookup field values.
 *
 * @internal
 */
export function hasDeclaredDatabaseManagedInboundEdges(
  companionProvider: EntityCompanionProvider,
  entityClass: AnyEntityClass,
): boolean {
  const { entityConfiguration } =
    companionProvider.getCompanionForEntity(entityClass).entityCompanionDefinition;

  for (const { association } of iterateDeclaredInboundAssociations(
    companionProvider,
    entityConfiguration,
  )) {
    const { edgeDeletionBehavior } = association;
    if (
      edgeDeletionBehavior === EntityEdgeDeletionBehavior.CASCADE_DELETE_INVALIDATE_CACHE_ONLY ||
      edgeDeletionBehavior === EntityEdgeDeletionBehavior.SET_NULL_INVALIDATE_CACHE_ONLY
    ) {
      return true;
    }
  }
  return false;
}

function* iterateDeclaredInboundAssociations(
  companionProvider: EntityCompanionProvider,
  entityConfiguration: EntityConfiguration<any, any>,
): Generator<{
  readonly entityClass: AnyEntityClass;
  readonly entityConfiguration: EntityConfiguration<any, any>;
  readonly fieldName: string;
  readonly association: EntityAssociationDefinition<any, any, any, any, any, any>;
}> {
  for (const inboundEntityClass of entityConfiguration.inboundEdges) {
    const inboundEntityConfiguration =
      companionProvider.getCompanionForEntity(inboundEntityClass).entityCompanionDefinition
        .entityConfiguration;

    for (const [fieldName, { association }] of inboundEntityConfiguration.schema) {
      if (!association) {
        continue;
      }

      const associatedConfiguration = companionProvider.getCompanionForEntity(
        association.associatedEntityClass,
      ).entityCompanionDefinition.entityConfiguration;
      if (associatedConfiguration !== entityConfiguration) {
        continue;
      }

      yield {
        entityClass: inboundEntityClass,
        entityConfiguration: inboundEntityConfiguration,
        fieldName: String(fieldName),
        association,
      };
    }
  }
}
