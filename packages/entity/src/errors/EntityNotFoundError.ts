import type { EntityClassConstructor, IEntityClass } from '../Entity.ts';
import { resolveEntityClassTarget } from '../Entity.ts';
import type { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';
import type { ViewerContext } from '../ViewerContext.ts';
import { EntityError, EntityErrorCode, EntityErrorState } from './EntityError.ts';

/**
 * Options for constructing an {@link EntityNotFoundError} from a failed single-class load.
 */
export type EntityNotFoundOptions<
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
  N extends keyof TFields,
  TSelectedFields extends keyof TFields = keyof TFields,
> = {
  entityClass: IEntityClass<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TPrivacyPolicy,
    TSelectedFields
  >;
  fieldName: N;
  fieldValue: TFields[N];
};

/**
 * Options for constructing an {@link EntityNotFoundError} from a failed polymorphic load.
 */
export type PolymorphicEntityNotFoundOptions<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
  N extends keyof TFields,
> = {
  entityClasses: ReadonlySet<EntityClassConstructor<ReadonlyEntity<TFields, TIDField, any, any>>>;
  fieldName: N;
  fieldValue: TFields[N];
};

/**
 * Error thrown when an entity is not found during certain load methods.
 */
export class EntityNotFoundError<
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
  N extends keyof TFields,
  TSelectedFields extends keyof TFields = keyof TFields,
> extends EntityError {
  static {
    this.prototype.name = 'EntityNotFoundError';
  }

  get state(): EntityErrorState.PERMANENT {
    return EntityErrorState.PERMANENT;
  }

  get code(): EntityErrorCode.ERR_ENTITY_NOT_FOUND {
    return EntityErrorCode.ERR_ENTITY_NOT_FOUND;
  }

  constructor(message: string, cause?: Error);
  constructor(
    options: EntityNotFoundOptions<
      TFields,
      TIDField,
      TViewerContext,
      TEntity,
      TPrivacyPolicy,
      N,
      TSelectedFields
    >,
  );
  constructor(
    options:
      | PolymorphicEntityNotFoundOptions<TFields, TIDField, N>
      | {
          entityClass: EntityClassConstructor<ReadonlyEntity<TFields, TIDField, any, any>>;
          fieldName: N;
          fieldValue: TFields[N];
        },
  );

  constructor(
    messageOrOptions:
      | string
      | EntityNotFoundOptions<
          TFields,
          TIDField,
          TViewerContext,
          TEntity,
          TPrivacyPolicy,
          N,
          TSelectedFields
        >
      | PolymorphicEntityNotFoundOptions<TFields, TIDField, N>
      | {
          entityClass: EntityClassConstructor<ReadonlyEntity<TFields, TIDField, any, any>>;
          fieldName: N;
          fieldValue: TFields[N];
        },
    cause?: Error,
  ) {
    if (typeof messageOrOptions === 'string') {
      super(messageOrOptions, cause);
    } else {
      const { entityName } = resolveEntityClassTarget(
        'entityClasses' in messageOrOptions
          ? messageOrOptions.entityClasses
          : messageOrOptions.entityClass,
      );
      super(
        `Entity not found: ${entityName} (${String(messageOrOptions.fieldName)} = ${messageOrOptions.fieldValue})`,
      );
    }
  }
}
