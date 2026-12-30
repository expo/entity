import type { AnyEntityClass, IEntityClass } from '../../Entity.ts';
import { Entity } from '../../Entity.ts';
import type { EntityCompanionDefinition } from '../../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../../EntityConfiguration.ts';
import type {
  EntityAssociationDefinition,
  EntityEdgeDeletionBehavior,
  EntityFieldDefinition,
} from '../../EntityFieldDefinition.ts';
import { StringField } from '../../EntityFields.ts';
import type { EntityMutationTriggerConfiguration } from '../../EntityMutationTriggerConfiguration.ts';
import { EntityMutationTrigger } from '../../EntityMutationTriggerConfiguration.ts';
import { EntityPrivacyPolicy } from '../../EntityPrivacyPolicy.ts';
import type {
  EntityQueryContext,
  EntityTransactionalQueryContext,
} from '../../EntityQueryContext.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { PrivacyPolicyRule, RuleEvaluationResult } from '../../rules/PrivacyPolicyRule.ts';
import type { TestViewerContext } from './TestViewerContext.ts';

type TestPrivacyPolicy = EntityPrivacyPolicy<any, 'id', TestViewerContext, any, any>;

export type TestEntityClass<
  TFields extends { id: string },
  TSelectedFields extends keyof TFields = keyof TFields,
> = Pick<typeof Entity, keyof typeof Entity> &
  IEntityClass<
    TFields,
    'id',
    TestViewerContext,
    Entity<TFields, 'id', TestViewerContext, TSelectedFields | 'id'>,
    TestPrivacyPolicy,
    TSelectedFields | 'id'
  >;

const allowAllRule = new AlwaysAllowPrivacyPolicyRule<any, 'id', TestViewerContext, any, any>();

export class AllowAllTestPrivacyPolicy extends EntityPrivacyPolicy<
  any,
  'id',
  TestViewerContext,
  any,
  any
> {
  protected override readonly readRules = [allowAllRule];
  protected override readonly createRules = [allowAllRule];
  protected override readonly updateRules = [allowAllRule];
  protected override readonly deleteRules = [allowAllRule];
}

export class DenyIDsTestPrivacyPolicyRule extends PrivacyPolicyRule<
  any,
  'id',
  TestViewerContext,
  any,
  any
> {
  constructor(
    private readonly deniedIDs: readonly string[],
    private readonly beforeEvaluateAsync?: (id: string) => Promise<void>,
  ) {
    super();
  }

  async evaluateAsync(
    _viewerContext: TestViewerContext,
    _queryContext: EntityQueryContext,
    _evaluationContext: unknown,
    entity: { getID(): string },
  ): Promise<RuleEvaluationResult> {
    await this.beforeEvaluateAsync?.(entity.getID());
    return this.deniedIDs.includes(entity.getID())
      ? RuleEvaluationResult.DENY
      : RuleEvaluationResult.ALLOW;
  }
}

export function createTestMutationTrigger(
  executeAsync: (
    viewerContext: TestViewerContext,
    queryContext: EntityTransactionalQueryContext,
    entity: Entity<any, 'id', TestViewerContext, any>,
  ) => Promise<void>,
): EntityMutationTrigger<any, 'id', TestViewerContext, any, any> {
  return new (class extends EntityMutationTrigger<any, 'id', TestViewerContext, any, any> {
    override executeAsync = executeAsync;
  })();
}

export function createTestEdgeField(
  columnName: string,
  associatedEntityClass: AnyEntityClass,
  edgeDeletionBehavior: EntityEdgeDeletionBehavior,
  options: {
    cache?: boolean;
    association?: Partial<EntityAssociationDefinition<any, any, any, any, any, any>>;
  } = {},
): StringField<false> {
  return new StringField({
    columnName,
    cache: options.cache ?? false,
    association: { associatedEntityClass, edgeDeletionBehavior, ...options.association },
  });
}

export function createTestEntityConfiguration<TFields extends { id: string }>(
  tableName: string,
  schema: Omit<Record<keyof TFields, EntityFieldDefinition<any, false>>, 'id'>,
  inboundEdges?: readonly AnyEntityClass[],
): EntityConfiguration<TFields, 'id'> {
  return new EntityConfiguration<TFields, 'id'>({
    idField: 'id',
    tableName,
    ...(inboundEdges ? { inboundEdges } : {}),
    schema: { id: new StringField({ columnName: 'id', cache: true }), ...schema } as Omit<
      Record<keyof TFields, EntityFieldDefinition<any, false>>,
      'id'
    > &
      Record<'id', EntityFieldDefinition<any, true>>,
    databaseAdapterFlavor: 'postgres',
    cacheAdapterFlavor: 'redis',
  });
}

export function defineTestEntityClass<
  TFields extends { id: string },
  TSelectedFields extends keyof TFields = keyof TFields,
>(
  name: string,
  getConfiguration: () => EntityConfiguration<TFields, 'id'>,
  options: {
    privacyPolicyClass?: new () => TestPrivacyPolicy;
    entitySelectedFields?: readonly (TSelectedFields | 'id')[];
    mutationTriggers?: EntityMutationTriggerConfiguration<
      TFields,
      'id',
      TestViewerContext,
      any,
      TSelectedFields | 'id'
    >;
  } = {},
): TestEntityClass<TFields, TSelectedFields> {
  const privacyPolicyClass = options.privacyPolicyClass ?? AllowAllTestPrivacyPolicy;

  class GeneratedTestEntity extends Entity<
    TFields,
    'id',
    TestViewerContext,
    TSelectedFields | 'id'
  > {
    static defineCompanionDefinition(): EntityCompanionDefinition<
      TFields,
      'id',
      TestViewerContext,
      GeneratedTestEntity,
      TestPrivacyPolicy,
      TSelectedFields | 'id'
    > {
      return {
        entityClass: GeneratedTestEntity,
        entityConfiguration: getConfiguration(),
        privacyPolicyClass,
        ...(options.entitySelectedFields
          ? { entitySelectedFields: options.entitySelectedFields }
          : {}),
        ...(options.mutationTriggers ? { mutationTriggers: options.mutationTriggers } : {}),
      };
    }
  }

  Object.defineProperty(GeneratedTestEntity, 'name', { value: name });
  return GeneratedTestEntity;
}
