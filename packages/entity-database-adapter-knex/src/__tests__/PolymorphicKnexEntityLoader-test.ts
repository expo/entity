import type {
  EntityCompanionDefinition,
  EntityCompanionProvider,
  IEntityClass,
  ViewerScopedEntityCompanion,
} from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  DateField,
  Entity,
  EntityConfiguration,
  EntityConstructionUtils,
  EntityInvalidFieldValueError,
  EntityNotAuthorizedError,
  EntityNotFoundError,
  EntityPrivacyPolicy,
  EntityQueryContext,
  EnumField,
  IntField,
  PolymorphicEntityLoader,
  PrivacyPolicyRule,
  ReadonlyEntity,
  RuleEvaluationResult,
  StrictEnumField,
  StringField,
  UUIDField,
  ViewerContext,
} from '@expo/entity';
import { createUnitTestEntityCompanionProvider } from '@expo/entity-testing-utils';
import type { Result } from '@expo/results';
import { describe, expect, it } from '@jest/globals';
import { anything, capture, instance, mock, verify, when } from 'ts-mockito';
import { v4 as uuidv4 } from 'uuid';

import type { StandardPaginationSpecification } from '../AuthorizationResultBasedKnexEntityLoader.ts';
import {
  AuthorizationResultBasedKnexEntityLoader,
  AuthorizationResultBasedSQLQueryBuilder,
} from '../AuthorizationResultBasedKnexEntityLoader.ts';
import type { FieldEqualityCondition } from '../BasePostgresEntityDatabaseAdapter.ts';
import { OrderByOrdering } from '../BasePostgresEntityDatabaseAdapter.ts';
import {
  EnforcingKnexEntityLoader,
  EnforcingSQLQueryBuilder,
} from '../EnforcingKnexEntityLoader.ts';
import { PaginationStrategy } from '../PaginationStrategy.ts';
import { entityField, sql, SQLFragment } from '../SQLOperator.ts';
import { EntityKnexDataManager } from '../internal/EntityKnexDataManager.ts';
import { getKnexDataManager } from '../internal/getKnexDataManager.ts';
import {
  polymorphicKnexLoader,
  polymorphicKnexLoaderWithAuthorizationResults,
} from '../polymorphicKnexLoader.ts';
import { createUnitTestPostgresEntityCompanionProvider } from './fixtures/createUnitTestPostgresEntityCompanionProvider.ts';

enum ActorKind {
  USER = 'user',
  SSO = 'sso',
  ROBOT = 'robot',
}

type SharedActorFields = {
  id: string;
  kind: ActorKind;
  groupId: string;
  username: string | null;
  email: string | null;
  createdAt: Date;
  numericKind: number | null;
};

const sharedActorConfiguration = new EntityConfiguration<SharedActorFields, 'id'>({
  idField: 'id',
  tableName: 'shared_knex_actors',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    kind: new StringField({ columnName: 'kind' }),
    groupId: new StringField({ columnName: 'group_id' }),
    username: new StringField({ columnName: 'username', cache: true }),
    email: new StringField({ columnName: 'email' }),
    createdAt: new DateField({ columnName: 'created_at' }),
    numericKind: new IntField({ columnName: 'numeric_kind' }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

class ActorViewerContext extends ViewerContext {
  public readPolicyEvaluationCount = 0;

  constructor(
    entityCompanionProvider: EntityCompanionProvider,
    public readonly allowedKinds: ReadonlySet<ActorKind>,
  ) {
    super(entityCompanionProvider);
  }
}

class RestrictedActorViewerContext extends ActorViewerContext {
  constructor(
    entityCompanionProvider: EntityCompanionProvider,
    allowedKinds: ReadonlySet<ActorKind>,
    private readonly forbiddenClasses: ReadonlySet<IEntityClass<any, any, any, any, any, any>>,
  ) {
    super(entityCompanionProvider, allowedKinds);
  }

  override getViewerScopedEntityCompanionForClass<
    TMFields extends object,
    TMIDField extends keyof NonNullable<Pick<TMFields, TMSelectedFields>>,
    TMViewerContext extends ViewerContext,
    TMEntity extends ReadonlyEntity<TMFields, TMIDField, TMViewerContext, TMSelectedFields>,
    TMPrivacyPolicy extends EntityPrivacyPolicy<
      TMFields,
      TMIDField,
      TMViewerContext,
      TMEntity,
      TMSelectedFields
    >,
    TMSelectedFields extends keyof TMFields,
  >(
    entityClass: IEntityClass<
      TMFields,
      TMIDField,
      TMViewerContext,
      TMEntity,
      TMPrivacyPolicy,
      TMSelectedFields
    >,
  ): ViewerScopedEntityCompanion<
    TMFields,
    TMIDField,
    TMViewerContext,
    TMEntity,
    TMPrivacyPolicy,
    TMSelectedFields
  > {
    if (this.forbiddenClasses.has(entityClass)) {
      throw new Error(`ViewerContext forbids ${entityClass.name}`);
    }
    return super.getViewerScopedEntityCompanionForClass(entityClass);
  }
}

class AllowIfKindPermittedRule<
  TSelected extends keyof SharedActorFields,
  TEntity extends Entity<SharedActorFields, 'id', ActorViewerContext, TSelected | 'id'>,
> extends PrivacyPolicyRule<
  SharedActorFields,
  'id',
  ActorViewerContext,
  TEntity,
  TSelected | 'id'
> {
  constructor(private readonly kind: ActorKind) {
    super();
  }

  async evaluateAsync(viewerContext: ActorViewerContext): Promise<RuleEvaluationResult> {
    viewerContext.readPolicyEvaluationCount++;
    return viewerContext.allowedKinds.has(this.kind)
      ? RuleEvaluationResult.ALLOW
      : RuleEvaluationResult.DENY;
  }
}

type RegularUserSelectedFields =
  | 'id'
  | 'kind'
  | 'groupId'
  | 'username'
  | 'email'
  | 'createdAt'
  | 'numericKind';

class RegularUserPrivacyPolicy extends EntityPrivacyPolicy<
  SharedActorFields,
  'id',
  ActorViewerContext,
  RegularUserEntity,
  RegularUserSelectedFields
> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<
      SharedActorFields,
      'id',
      ActorViewerContext,
      RegularUserEntity,
      RegularUserSelectedFields
    >(),
  ];
  protected override readonly readRules = [
    new AllowIfKindPermittedRule<RegularUserSelectedFields, RegularUserEntity>(ActorKind.USER),
  ];
}

class RegularUserEntity extends Entity<
  SharedActorFields,
  'id',
  ActorViewerContext,
  RegularUserSelectedFields
> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    SharedActorFields,
    'id',
    ActorViewerContext,
    RegularUserEntity,
    RegularUserPrivacyPolicy,
    RegularUserSelectedFields
  > {
    return {
      entityClass: RegularUserEntity,
      entityConfiguration: sharedActorConfiguration,
      privacyPolicyClass: RegularUserPrivacyPolicy,
      entitySelectedFields: [
        'id',
        'kind',
        'groupId',
        'username',
        'email',
        'createdAt',
        'numericKind',
      ],
    };
  }
}

type SSOUserSelectedFields = 'id' | 'kind' | 'groupId' | 'username' | 'createdAt' | 'numericKind';

class SSOUserPrivacyPolicy extends EntityPrivacyPolicy<
  SharedActorFields,
  'id',
  ActorViewerContext,
  SSOUserEntity,
  SSOUserSelectedFields
> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<
      SharedActorFields,
      'id',
      ActorViewerContext,
      SSOUserEntity,
      SSOUserSelectedFields
    >(),
  ];
  protected override readonly readRules = [
    new AllowIfKindPermittedRule<SSOUserSelectedFields, SSOUserEntity>(ActorKind.SSO),
  ];
}

class SSOUserEntity extends Entity<
  SharedActorFields,
  'id',
  ActorViewerContext,
  SSOUserSelectedFields
> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    SharedActorFields,
    'id',
    ActorViewerContext,
    SSOUserEntity,
    SSOUserPrivacyPolicy,
    SSOUserSelectedFields
  > {
    return {
      entityClass: SSOUserEntity,
      entityConfiguration: sharedActorConfiguration,
      privacyPolicyClass: SSOUserPrivacyPolicy,
      entitySelectedFields: ['id', 'kind', 'groupId', 'username', 'createdAt', 'numericKind'],
    };
  }
}

type RobotSelectedFields = 'id' | 'kind' | 'groupId' | 'createdAt' | 'numericKind';

class RobotPrivacyPolicy extends EntityPrivacyPolicy<
  SharedActorFields,
  'id',
  ActorViewerContext,
  RobotEntity,
  RobotSelectedFields
> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<
      SharedActorFields,
      'id',
      ActorViewerContext,
      RobotEntity,
      RobotSelectedFields
    >(),
  ];
  protected override readonly readRules = [
    new AllowIfKindPermittedRule<RobotSelectedFields, RobotEntity>(ActorKind.ROBOT),
  ];
}

class RobotEntity extends Entity<SharedActorFields, 'id', ActorViewerContext, RobotSelectedFields> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    SharedActorFields,
    'id',
    ActorViewerContext,
    RobotEntity,
    RobotPrivacyPolicy,
    RobotSelectedFields
  > {
    return {
      entityClass: RobotEntity,
      entityConfiguration: sharedActorConfiguration,
      privacyPolicyClass: RobotPrivacyPolicy,
      entitySelectedFields: ['id', 'kind', 'groupId', 'createdAt', 'numericKind'],
    };
  }
}

const AllActorEntities = PolymorphicEntityLoader.byField('kind', {
  [ActorKind.USER]: RegularUserEntity,
  [ActorKind.SSO]: SSOUserEntity,
  [ActorKind.ROBOT]: RobotEntity,
});

const HumanActorEntities = PolymorphicEntityLoader.byField('kind', {
  [ActorKind.USER]: RegularUserEntity,
  [ActorKind.SSO]: SSOUserEntity,
});

const NumericHumanActorEntities = PolymorphicEntityLoader.byField(
  'numericKind',
  new Map<number, typeof RegularUserEntity | typeof SSOUserEntity>([
    [1, RegularUserEntity],
    [2, SSOUserEntity],
  ]),
);

async function seedActorsAsync(companionProvider: EntityCompanionProvider): Promise<{
  viewerContext: ActorViewerContext;
  robot: RobotEntity;
  user: RegularUserEntity;
  ssoUser: SSOUserEntity;
}> {
  const viewerContext = new ActorViewerContext(
    companionProvider,
    new Set([ActorKind.USER, ActorKind.SSO, ActorKind.ROBOT]),
  );

  // Robot has the oldest createdAt so ASC LIMIT 1 tests whether SQL pushdown skips excluded rows
  const robot = await RobotEntity.creator(viewerContext)
    .setField('id', uuidv4())
    .setField('kind', ActorKind.ROBOT)
    .setField('groupId', 'group-1')
    .setField('createdAt', new Date('2026-01-01T00:00:00.000Z'))
    .setField('numericKind', 3)
    .createAsync();

  const user = await RegularUserEntity.creator(viewerContext)
    .setField('id', uuidv4())
    .setField('kind', ActorKind.USER)
    .setField('groupId', 'group-1')
    .setField('username', 'alice')
    .setField('email', 'alice@example.com')
    .setField('createdAt', new Date('2026-01-02T00:00:00.000Z'))
    .setField('numericKind', 1)
    .createAsync();

  const ssoUser = await SSOUserEntity.creator(viewerContext)
    .setField('id', uuidv4())
    .setField('kind', ActorKind.SSO)
    .setField('groupId', 'group-1')
    .setField('username', 'bob-sso')
    .setField('createdAt', new Date('2026-01-03T00:00:00.000Z'))
    .setField('numericKind', 2)
    .createAsync();

  return { viewerContext, robot, user, ssoUser };
}

describe('polymorphicKnexLoader', () => {
  describe('construction, viewer scoping, and row-locking database loads', () => {
    it('vends EnforcingKnexEntityLoader and AuthorizationResultBasedKnexEntityLoader instances', () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const viewerContext = new ActorViewerContext(companionProvider, new Set([ActorKind.USER]));

      expect(polymorphicKnexLoader(HumanActorEntities, viewerContext)).toBeInstanceOf(
        EnforcingKnexEntityLoader,
      );
      expect(
        polymorphicKnexLoaderWithAuthorizationResults(HumanActorEntities, viewerContext),
      ).toBeInstanceOf(AuthorizationResultBasedKnexEntityLoader);
    });

    it('enforces viewer scoping across all candidate classes up front before any SQL', () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const restrictedViewer = new RestrictedActorViewerContext(
        companionProvider,
        new Set([ActorKind.USER, ActorKind.SSO]),
        new Set([SSOUserEntity]),
      );

      expect(() => polymorphicKnexLoader(HumanActorEntities, restrictedViewer)).toThrow(
        'ViewerContext forbids SSOUserEntity',
      );
      expect(() =>
        polymorphicKnexLoaderWithAuthorizationResults(HumanActorEntities, restrictedViewer),
      ).toThrow('ViewerContext forbids SSOUserEntity');
    });

    it('loads by ID and many IDs from database with row locking, subtype filtering, and auth results', async () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const { viewerContext, robot, user, ssoUser } = await seedActorsAsync(companionProvider);
      const missingId = uuidv4();

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const loader = polymorphicKnexLoader(HumanActorEntities, viewerContext, queryContext);

          expect(
            await loader.loadByIDFromDatabaseAsync(user.getID(), { forUpdate: true }),
          ).toStrictEqual(user);
          expect(
            await loader.loadByIDNullableFromDatabaseAsync(ssoUser.getID(), {
              forShare: true,
              skipLocked: true,
            }),
          ).toStrictEqual(ssoUser);

          // Excluded subtype (robot) and missing ID are reported as missing without authorization
          expect(
            await loader.loadByIDNullableFromDatabaseAsync(robot.getID(), { forUpdate: true }),
          ).toBeNull();
          expect(
            await loader.loadByIDNullableFromDatabaseAsync(missingId, { forUpdate: true }),
          ).toBeNull();
          await expect(
            loader.loadByIDFromDatabaseAsync(robot.getID(), { forUpdate: true }),
          ).rejects.toThrow(EntityNotFoundError);
          await expect(
            loader.loadByIDFromDatabaseAsync(missingId, { forUpdate: true }),
          ).rejects.toThrow(EntityNotFoundError);

          // Batch ID loads (enforcing + nullable + empty + in-flight array mutation)
          const batchIds = [user.getID(), ssoUser.getID()];
          const batchPromise = loader.loadManyByIDsFromDatabaseAsync(batchIds, { forUpdate: true });
          batchIds.length = 0;
          const batchMap = await batchPromise;
          expect(batchMap.get(user.getID())).toStrictEqual(user);
          expect(batchMap.get(ssoUser.getID())).toStrictEqual(ssoUser);

          const nullableMap = await loader.loadManyByIDsNullableFromDatabaseAsync(
            [user.getID(), robot.getID(), missingId],
            { forShare: true },
          );
          expect(nullableMap.get(user.getID())).toStrictEqual(user);
          expect(nullableMap.get(robot.getID())).toBeNull();
          expect(nullableMap.get(missingId)).toBeNull();

          expect(
            (await loader.loadManyByIDsNullableFromDatabaseAsync([], { forUpdate: true })).size,
          ).toBe(0);

          // Authorization-result-based mode isolates authorization failures per ID
          const partialViewer = new ActorViewerContext(
            companionProvider,
            new Set([ActorKind.USER]),
          );
          const resultMap = await polymorphicKnexLoaderWithAuthorizationResults(
            HumanActorEntities,
            partialViewer,
            queryContext,
          ).loadManyByIDsFromDatabaseAsync([user.getID(), ssoUser.getID(), missingId], {
            forUpdate: true,
          });
          expect(resultMap.get(user.getID())?.enforceValue()).toBeInstanceOf(RegularUserEntity);
          expect(resultMap.get(ssoUser.getID())?.enforceError()).toBeInstanceOf(
            EntityNotAuthorizedError,
          );
          expect(resultMap.get(missingId)?.enforceError()).toBeInstanceOf(EntityNotFoundError);

          // Invalid IDs fail validation with class union name before SQL
          await expect(
            loader.loadByIDFromDatabaseAsync('not-a-uuid', { forUpdate: true }),
          ).rejects.toThrow(
            'Entity field not valid: RegularUserEntity | SSOUserEntity (id = not-a-uuid)',
          );
        },
      );
    });

    it('checks table-wide uniqueness before authorization in loadByFieldEqualingFromDatabaseAsync', async () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const { viewerContext, robot, user, ssoUser } = await seedActorsAsync(companionProvider);

      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          const loader = polymorphicKnexLoader(HumanActorEntities, viewerContext, queryContext);

          expect(
            await loader.loadByFieldEqualingFromDatabaseAsync('username', 'alice', {
              forUpdate: true,
            }),
          ).toStrictEqual(user);
          expect(
            await loader.loadByFieldEqualingFromDatabaseAsync('username', 'nobody', {
              forUpdate: true,
            }),
          ).toBeNull();
          expect(
            await loader.loadByFieldEqualingFromDatabaseAsync('id', robot.getID(), {
              forUpdate: true,
            }),
          ).toBeNull();

          // Even when filtered to one subtype, duplicate table rows throw table-level error with 0 privacy evaluations
          viewerContext.readPolicyEvaluationCount = 0;
          await expect(
            polymorphicKnexLoader(
              PolymorphicEntityLoader.byField('kind', { [ActorKind.ROBOT]: RobotEntity }),
              viewerContext,
              queryContext,
            ).loadByFieldEqualingFromDatabaseAsync('groupId', 'group-1', { forUpdate: true }),
          ).rejects.toThrow(
            'loadByFieldEqualingFromDatabase: Multiple rows in table "shared_knex_actors" found for groupId=group-1',
          );
          expect(viewerContext.readPolicyEvaluationCount).toBe(0);

          // Single-class loader keeps its original entity-type error wording on duplicates
          await expect(
            new AuthorizationResultBasedKnexEntityLoader(
              queryContext,
              sharedActorConfiguration,
              RegularUserEntity,
              getKnexDataManager(
                companionProvider.getCompanionForEntity(RegularUserEntity).tableDataCoordinator,
              ),
              companionProvider.metricsAdapter,
              new EntityConstructionUtils(
                viewerContext,
                queryContext,
                { previousValue: null, cascadingDeleteCause: null },
                sharedActorConfiguration,
                RegularUserEntity,
                undefined,
                companionProvider.getCompanionForEntity(RegularUserEntity).privacyPolicy,
                companionProvider.metricsAdapter,
              ),
            ).loadByFieldEqualingFromDatabaseAsync('groupId', 'group-1', { forUpdate: true }),
          ).rejects.toThrow(
            'loadByFieldEqualingFromDatabase: Multiple entities of type RegularUserEntity found for groupId=group-1',
          );

          // Overridden EntityConstructionUtils.constructAndAuthorizeEntitiesArrayAsync and
          // validateFieldAndValues run on loadByFieldEqualingFromDatabaseAsync even on 0-row misses
          let arrayOverrideCalls = 0;
          let validateOverrideCalls = 0;
          class OverrideConstructionUtils extends EntityConstructionUtils<
            SharedActorFields,
            'id',
            ActorViewerContext,
            RegularUserEntity,
            RegularUserPrivacyPolicy,
            RegularUserSelectedFields
          > {
            override validateFieldAndValues(fieldName: any, fieldValues: readonly any[]): void {
              validateOverrideCalls++;
              super.validateFieldAndValues(fieldName, fieldValues);
            }

            override async constructAndAuthorizeEntitiesArrayAsync(
              fieldObjects: readonly Readonly<SharedActorFields>[],
            ): Promise<readonly Result<RegularUserEntity>[]> {
              arrayOverrideCalls++;
              return await super.constructAndAuthorizeEntitiesArrayAsync(fieldObjects);
            }
          }
          const overrideLoader = new AuthorizationResultBasedKnexEntityLoader(
            queryContext,
            sharedActorConfiguration,
            RegularUserEntity,
            getKnexDataManager(
              companionProvider.getCompanionForEntity(RegularUserEntity).tableDataCoordinator,
            ),
            companionProvider.metricsAdapter,
            new OverrideConstructionUtils(
              viewerContext,
              queryContext,
              { previousValue: null, cascadingDeleteCause: null },
              sharedActorConfiguration,
              RegularUserEntity,
              undefined,
              companionProvider.getCompanionForEntity(RegularUserEntity).privacyPolicy,
              companionProvider.metricsAdapter,
            ),
          );
          expect(
            await overrideLoader.loadByFieldEqualingFromDatabaseAsync('username', 'no-such-user', {
              forUpdate: true,
            }),
          ).toBeNull();
          expect(validateOverrideCalls).toBe(1);
          expect(arrayOverrideCalls).toBe(1);

          // loadManyByFieldEqualingFromDatabaseAsync pushes discriminator filter down
          const groupHumans = await loader.loadManyByFieldEqualingFromDatabaseAsync(
            'groupId',
            'group-1',
            { forShare: true },
          );
          expect(groupHumans).toStrictEqual([user, ssoUser]);
        },
      );
    });

    it('rejects non-postgres database adapters when vending a polymorphic knex loader', () => {
      const nonPostgresProvider = createUnitTestEntityCompanionProvider();
      const vc = new ActorViewerContext(nonPostgresProvider, new Set([ActorKind.USER]));
      expect(() => polymorphicKnexLoader(HumanActorEntities, vc)).toThrow(
        'Cannot create KnexDataManager for EntityTableDataCoordinator with non-Postgres database adapter.',
      );
    });
  });

  describe('field equality conjunctions, SQL pushdown, counts, and numeric discriminators', () => {
    it('pushes byField discriminator into SQL so LIMIT 1 and counts exclude unmatched subtypes', async () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const { viewerContext, user, ssoUser } = await seedActorsAsync(companionProvider);

      const humanLoader = polymorphicKnexLoader(HumanActorEntities, viewerContext);
      const allLoader = polymorphicKnexLoader(AllActorEntities, viewerContext);

      // Robot has the earliest createdAt, yet LIMIT 1 on HumanActorEntities returns user because
      // `kind = ANY(['user', 'sso'])` is pushed down into SQL
      const firstHuman = await humanLoader.loadFirstByFieldEqualityConjunctionAsync(
        [{ fieldName: 'groupId', fieldValue: 'group-1' }],
        { orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }] },
      );
      expect(firstHuman).toStrictEqual(user);

      // Missing match returns null
      expect(
        await humanLoader.loadFirstByFieldEqualityConjunctionAsync(
          [{ fieldName: 'groupId', fieldValue: 'missing-group' }],
          { orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }] },
        ),
      ).toBeNull();

      // Multi-value operands + single-value operands work together with discriminator pushdown
      const subset = await humanLoader.loadManyByFieldEqualityConjunctionAsync([
        { fieldName: 'groupId', fieldValues: ['group-1', 'group-2'] },
        { fieldName: 'kind', fieldValue: ActorKind.SSO },
      ]);
      expect(subset).toStrictEqual([ssoUser]);

      // ReadonlyMap numeric definitions preserve exact integer discriminator values in SQL pushdown
      const numericLoader = polymorphicKnexLoader(NumericHumanActorEntities, viewerContext);
      expect(
        await numericLoader.loadManyByFieldEqualityConjunctionAsync(
          [{ fieldName: 'groupId', fieldValue: 'group-1' }],
          { orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }] },
        ),
      ).toStrictEqual([user, ssoUser]);
      expect(
        await numericLoader.countByFieldEqualityConjunctionAsync([
          { fieldName: 'groupId', fieldValue: 'group-1' },
        ]),
      ).toBe(2);

      // Works even when the discriminator column is not included in entitySelectedFields
      type MinimalActorFields = 'id' | 'groupId';
      class MinimalActorPolicy extends EntityPrivacyPolicy<
        SharedActorFields,
        'id',
        ActorViewerContext,
        MinimalActorEntity,
        MinimalActorFields
      > {
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<
            SharedActorFields,
            'id',
            ActorViewerContext,
            MinimalActorEntity,
            MinimalActorFields
          >(),
        ];
      }
      class MinimalActorEntity extends Entity<
        SharedActorFields,
        'id',
        ActorViewerContext,
        MinimalActorFields
      > {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          SharedActorFields,
          'id',
          ActorViewerContext,
          MinimalActorEntity,
          MinimalActorPolicy,
          MinimalActorFields
        > {
          return {
            entityClass: MinimalActorEntity,
            entityConfiguration: sharedActorConfiguration,
            privacyPolicyClass: MinimalActorPolicy,
            entitySelectedFields: ['id', 'groupId'],
          };
        }
      }
      const hiddenDiscriminatorDef = PolymorphicEntityLoader.byField('kind', {
        [ActorKind.USER]: MinimalActorEntity,
      });
      const hiddenLoader = polymorphicKnexLoader(hiddenDiscriminatorDef, viewerContext);
      const hiddenLoaded = await hiddenLoader.loadManyByFieldEqualityConjunctionAsync([
        { fieldName: 'groupId', fieldValue: 'group-1' },
      ]);
      expect(hiddenLoaded.map((e) => e.getID())).toEqual([user.getID()]);
      // Count verifies SQL pushdown itself excludes non-matching subtypes without row classification
      expect(
        await hiddenLoader.countByFieldEqualityConjunctionAsync([
          { fieldName: 'groupId', fieldValue: 'group-1' },
        ]),
      ).toBe(1);

      // Exact SQL-filtered counts (both single-value and multi-value operands)
      expect(
        await humanLoader.countByFieldEqualityConjunctionAsync([
          { fieldName: 'groupId', fieldValue: 'group-1' },
        ]),
      ).toBe(2);
      expect(
        await humanLoader.countByFieldEqualityConjunctionAsync([
          { fieldName: 'groupId', fieldValues: ['group-1', 'group-2'] },
        ]),
      ).toBe(2);
      expect(
        await allLoader.countByFieldEqualityConjunctionAsync([
          { fieldName: 'groupId', fieldValue: 'group-1' },
        ]),
      ).toBe(3);

      // Invalid operand values throw EntityInvalidFieldValueError with class union name
      await expect(
        humanLoader.loadManyByFieldEqualityConjunctionAsync([
          { fieldName: 'id', fieldValue: 'not-a-uuid' },
        ]),
      ).rejects.toThrow(EntityInvalidFieldValueError);
      await expect(
        humanLoader.loadManyByFieldEqualityConjunctionAsync([
          { fieldName: 'id', fieldValues: ['not-a-uuid'] },
        ]),
      ).rejects.toThrow(
        'Entity field not valid: RegularUserEntity | SSOUserEntity (id = not-a-uuid)',
      );
    });
  });

  describe('loadManyBySQL, countBySQLAsync, and loadPageAsync (SQL fragment & pagination)', () => {
    it('pushes byField discriminator into SQL fragments, countBySQLAsync, and loadPageAsync', async () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const { viewerContext, robot, user, ssoUser } = await seedActorsAsync(companionProvider);

      const userRow = user.getAllDatabaseFields();
      const ssoRow = ssoUser.getAllDatabaseFields();
      const robotRow = robot.getAllDatabaseFields();

      const resolved = HumanActorEntities.resolveForViewer(viewerContext);
      const mockKnexDataManager =
        mock<EntityKnexDataManager<SharedActorFields, 'id'>>(EntityKnexDataManager);

      when(
        mockKnexDataManager.loadManyBySQLFragmentAsync(anything(), anything(), anything()),
      ).thenResolve([userRow, ssoRow]);
      when(mockKnexDataManager.countBySQLFragmentAsync(anything(), anything())).thenResolve(2);
      when(mockKnexDataManager.getCursorForEntityID(user.getID())).thenReturn('cursor-user');

      const resultLoader = new AuthorizationResultBasedKnexEntityLoader<
        SharedActorFields,
        'id',
        ActorViewerContext,
        RegularUserEntity | SSOUserEntity,
        EntityPrivacyPolicy<any, any, any, any, any>,
        'id' | 'kind' | 'groupId' | 'username' | 'createdAt' | 'numericKind'
      >(
        resolved.queryContext,
        resolved.entityConfiguration,
        resolved.entityClasses,
        instance(mockKnexDataManager),
        resolved.metricsAdapter,
        resolved.constructionUtils,
        resolved.discriminatorFilter,
      );
      const enforcingLoader = new EnforcingKnexEntityLoader(
        resultLoader,
        resolved.queryContext,
        instance(mockKnexDataManager),
        resolved.metricsAdapter,
        resolved.constructionUtils,
      );

      // ID loads push discriminator condition and row-locking modifiers into the manager
      when(
        mockKnexDataManager.loadManyByFieldEqualityConjunctionAsync(
          anything(),
          anything(),
          anything(),
        ),
      ).thenResolve([userRow]);
      await resultLoader.loadManyByIDsNullableFromDatabaseAsync([user.getID(), robot.getID()], {
        forUpdate: true,
        skipLocked: true,
      });
      const [, capturedIdOperands, capturedIdModifiers] = capture(
        mockKnexDataManager.loadManyByFieldEqualityConjunctionAsync as (
          qc: EntityQueryContext,
          ops: readonly FieldEqualityCondition<SharedActorFields, keyof SharedActorFields>[],
          mods: unknown,
        ) => Promise<readonly Readonly<SharedActorFields>[]>,
      ).last();
      expect(capturedIdOperands).toEqual([
        { fieldName: 'id', fieldValues: [user.getID(), robot.getID()] },
        {
          fieldName: 'kind',
          fieldValues: [ActorKind.USER, ActorKind.SSO],
        },
      ]);
      expect(capturedIdModifiers).toEqual({ forUpdate: true, skipLocked: true });

      // loadManyBySQL (enforcing + builder modifiers + result-based)
      const queryBuilder = enforcingLoader
        .loadManyBySQL(sql`${entityField('groupId')} = ${'group-1'}`)
        .orderBy('createdAt', OrderByOrdering.DESCENDING)
        .limit(10);
      expect(queryBuilder).toBeInstanceOf(EnforcingSQLQueryBuilder);
      const loadedBySql = await queryBuilder.executeAsync();
      expect(loadedBySql).toStrictEqual([user, ssoUser]);

      const [, capturedSqlFragment, capturedModifiers] = capture(
        mockKnexDataManager.loadManyBySQLFragmentAsync,
      ).last();
      expect(capturedSqlFragment.sql).toBe('(?? = ?) AND (?? = ANY(?))');
      expect(capturedSqlFragment.bindings).toEqual([
        { type: 'entityField', fieldName: 'groupId' },
        { type: 'value', value: 'group-1' },
        { type: 'entityField', fieldName: 'kind' },
        { type: 'value', value: [ActorKind.USER, ActorKind.SSO] },
      ]);
      expect(capturedModifiers).toEqual({
        orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.DESCENDING, nulls: undefined }],
        limit: 10,
      });

      const resultBuilder = resultLoader.loadManyBySQL(
        sql`${entityField('groupId')} = ${'group-1'}`,
      );
      expect(resultBuilder).toBeInstanceOf(AuthorizationResultBasedSQLQueryBuilder);
      const sqlResults = await resultBuilder.executeAsync();
      expect(sqlResults.map((r) => r.enforceValue())).toStrictEqual([user, ssoUser]);

      // OR SQL fragments are parenthesized by SQLExpression.and so precedence never leaks excluded rows
      await enforcingLoader
        .loadManyBySQL(
          sql`${entityField('groupId')} = ${'group-1'} OR ${entityField('groupId')} = ${'group-2'}`,
        )
        .executeAsync();
      const [, capturedOrFragment] = capture(mockKnexDataManager.loadManyBySQLFragmentAsync).last();
      expect(capturedOrFragment.sql).toBe('(?? = ? OR ?? = ?) AND (?? = ANY(?))');
      expect(capturedOrFragment.bindings).toEqual([
        { type: 'entityField', fieldName: 'groupId' },
        { type: 'value', value: 'group-1' },
        { type: 'entityField', fieldName: 'groupId' },
        { type: 'value', value: 'group-2' },
        { type: 'entityField', fieldName: 'kind' },
        { type: 'value', value: [ActorKind.USER, ActorKind.SSO] },
      ]);

      // countBySQLAsync pushes discriminator predicate into SQL
      expect(
        await enforcingLoader.countBySQLAsync(sql`${entityField('groupId')} = ${'group-1'}`),
      ).toBe(2);
      const [, capturedCountFragment] = capture(mockKnexDataManager.countBySQLFragmentAsync).last();
      expect(capturedCountFragment.sql).toBe('(?? = ?) AND (?? = ANY(?))');
      expect(capturedCountFragment.bindings).toEqual([
        { type: 'entityField', fieldName: 'groupId' },
        { type: 'value', value: 'group-1' },
        { type: 'entityField', fieldName: 'kind' },
        { type: 'value', value: [ActorKind.USER, ActorKind.SSO] },
      ]);

      // Empty binding-free SQLFragment (such as SQLFragment.concat()) emits only the discriminator predicate
      const emptyFragment =
        SQLFragment.concat<
          Pick<
            SharedActorFields,
            'id' | 'kind' | 'groupId' | 'username' | 'createdAt' | 'numericKind'
          >
        >();
      await enforcingLoader.loadManyBySQL(emptyFragment).executeAsync();
      const [, capturedEmptyLoadFragment] = capture(
        mockKnexDataManager.loadManyBySQLFragmentAsync,
      ).last();
      expect(capturedEmptyLoadFragment.sql).toBe('?? = ANY(?)');
      expect(capturedEmptyLoadFragment.bindings).toEqual([
        { type: 'entityField', fieldName: 'kind' },
        { type: 'value', value: [ActorKind.USER, ActorKind.SSO] },
      ]);

      expect(await enforcingLoader.countBySQLAsync(emptyFragment)).toBe(2);
      const [, capturedEmptyCountFragment] = capture(
        mockKnexDataManager.countBySQLFragmentAsync,
      ).last();
      expect(capturedEmptyCountFragment.sql).toBe('?? = ANY(?)');
      expect(capturedEmptyCountFragment.bindings).toEqual([
        { type: 'entityField', fieldName: 'kind' },
        { type: 'value', value: [ActorKind.USER, ActorKind.SSO] },
      ]);

      // getPaginationCursorForEntity delegates to knexDataManager
      expect(enforcingLoader.getPaginationCursorForEntity(user)).toBe('cursor-user');

      // loadPageAsync (without where + with where) pushes discriminator filter and preserves cursors
      when(mockKnexDataManager.loadPageAsync(anything(), anything())).thenResolve({
        edges: [
          { cursor: 'c1', node: userRow },
          { cursor: 'c2', node: ssoRow },
        ],
        pageInfo: {
          hasNextPage: true,
          hasPreviousPage: false,
          startCursor: 'c1',
          endCursor: 'c2',
        },
      });

      const pageWithoutWhere = await enforcingLoader.loadPageAsync({
        first: 10,
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
        },
      });
      expect(pageWithoutWhere.edges.map((e) => e.node)).toStrictEqual([user, ssoUser]);
      expect(pageWithoutWhere.pageInfo.startCursor).toBe('c1');
      expect(pageWithoutWhere.pageInfo.endCursor).toBe('c2');
      const [, capturedPageArgsNoWhere] = capture(mockKnexDataManager.loadPageAsync).last();
      expect(capturedPageArgsNoWhere.where?.sql).toBe('?? = ANY(?)');
      expect(capturedPageArgsNoWhere.where?.bindings).toEqual([
        { type: 'entityField', fieldName: 'kind' },
        { type: 'value', value: [ActorKind.USER, ActorKind.SSO] },
      ]);
      expect('after' in capturedPageArgsNoWhere).toBe(false);

      await enforcingLoader.loadPageAsync({
        first: 10,
        where: sql`${entityField('groupId')} = ${'group-1'}`,
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
        },
      });
      const [, capturedPageArgsWithWhere] = capture(mockKnexDataManager.loadPageAsync).last();
      expect(capturedPageArgsWithWhere.where?.sql).toBe('(?? = ?) AND (?? = ANY(?))');

      await enforcingLoader.loadPageAsync({
        first: 10,
        where: emptyFragment,
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
        },
      });
      const [, capturedPageArgsEmptyWhere] = capture(mockKnexDataManager.loadPageAsync).last();
      expect(capturedPageArgsEmptyWhere.where?.sql).toBe('?? = ANY(?)');
      expect(capturedPageArgsEmptyWhere.where?.bindings).toEqual([
        { type: 'entityField', fieldName: 'kind' },
        { type: 'value', value: [ActorKind.USER, ActorKind.SSO] },
      ]);

      // Prototype getters on forward and backward pagination args are preserved without spread loss
      type HumanSelectedFields =
        | 'id'
        | 'kind'
        | 'groupId'
        | 'username'
        | 'createdAt'
        | 'numericKind';
      class ForwardGetterPage {
        get first(): number {
          return 1;
        }
        get after(): string {
          return 'cursor-after';
        }
        get where(): SQLFragment<Pick<SharedActorFields, HumanSelectedFields>> {
          return sql<
            Pick<SharedActorFields, HumanSelectedFields>
          >`${entityField('groupId')} = ${'group-1'}`;
        }
        get pagination(): StandardPaginationSpecification<SharedActorFields, HumanSelectedFields> {
          return {
            strategy: PaginationStrategy.STANDARD,
            orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
          };
        }
      }
      class BackwardGetterPage {
        get last(): number {
          return 2;
        }
        get before(): string {
          return this.cursor;
        }
        get pagination(): StandardPaginationSpecification<SharedActorFields, HumanSelectedFields> {
          return {
            strategy: PaginationStrategy.STANDARD,
            orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.DESCENDING }],
          };
        }
        constructor(private readonly cursor: string) {}
      }
      class BackwardNoCursorGetterPage {
        get last(): number {
          return 2;
        }
        get pagination(): StandardPaginationSpecification<SharedActorFields, HumanSelectedFields> {
          return {
            strategy: PaginationStrategy.STANDARD,
            orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.DESCENDING }],
          };
        }
      }

      await enforcingLoader.loadPageAsync(new ForwardGetterPage());
      const [, capturedForwardGetterArgs] = capture(mockKnexDataManager.loadPageAsync).last();
      expect(capturedForwardGetterArgs.first).toBe(1);
      expect(capturedForwardGetterArgs.after).toBe('cursor-after');
      expect(capturedForwardGetterArgs.pagination).toEqual({
        strategy: PaginationStrategy.STANDARD,
        orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
      });
      expect(capturedForwardGetterArgs.where?.sql).toBe('(?? = ?) AND (?? = ANY(?))');

      await resultLoader.loadPageAsync(new BackwardGetterPage('cursor-before'));
      const [, capturedBackwardGetterArgs] = capture(mockKnexDataManager.loadPageAsync).last();
      expect(capturedBackwardGetterArgs.last).toBe(2);
      expect(capturedBackwardGetterArgs.before).toBe('cursor-before');
      expect(capturedBackwardGetterArgs.where?.sql).toBe('?? = ANY(?)');

      await enforcingLoader.loadPageAsync(new BackwardNoCursorGetterPage());
      const [, capturedBackwardNoCursorArgs] = capture(mockKnexDataManager.loadPageAsync).last();
      expect(capturedBackwardNoCursorArgs.last).toBe(2);
      expect('before' in capturedBackwardNoCursorArgs).toBe(false);

      // Enforcing loadPageAsync skips an excluded row if one ever arrives and recomputes cursors
      when(mockKnexDataManager.loadPageAsync(anything(), anything())).thenResolve({
        edges: [
          { cursor: 'c0', node: robotRow },
          { cursor: 'c1', node: userRow },
        ],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: false,
          startCursor: 'c0',
          endCursor: 'c1',
        },
      });
      const enforcingSkippedPage = await enforcingLoader.loadPageAsync({
        first: 10,
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
        },
      });
      expect(enforcingSkippedPage.edges.map((e) => e.node)).toStrictEqual([user]);
      expect(enforcingSkippedPage.pageInfo.startCursor).toBe('c1');
      expect(enforcingSkippedPage.pageInfo.endCursor).toBe('c1');

      // Enforcing loadPageAsync with only excluded edges sets null cursors
      when(mockKnexDataManager.loadPageAsync(anything(), anything())).thenResolve({
        edges: [{ cursor: 'c0', node: robotRow }],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: false,
          startCursor: 'c0',
          endCursor: 'c0',
        },
      });
      const enforcingAllExcludedPage = await enforcingLoader.loadPageAsync({
        first: 10,
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
        },
      });
      expect(enforcingAllExcludedPage.edges).toEqual([]);
      expect(enforcingAllExcludedPage.pageInfo.startCursor).toBeNull();
      expect(enforcingAllExcludedPage.pageInfo.endCursor).toBeNull();

      // Result-based loadPageAsync filters unauthorized & excluded edges and recomputes cursors
      const partialViewer = new ActorViewerContext(companionProvider, new Set([ActorKind.USER]));
      const partialResolved = HumanActorEntities.resolveForViewer(partialViewer);
      const partialResultLoader = new AuthorizationResultBasedKnexEntityLoader<
        SharedActorFields,
        'id',
        ActorViewerContext,
        RegularUserEntity | SSOUserEntity,
        EntityPrivacyPolicy<any, any, any, any, any>,
        'id' | 'kind' | 'groupId' | 'username' | 'createdAt' | 'numericKind'
      >(
        partialResolved.queryContext,
        partialResolved.entityConfiguration,
        partialResolved.entityClasses,
        instance(mockKnexDataManager),
        partialResolved.metricsAdapter,
        partialResolved.constructionUtils,
        partialResolved.discriminatorFilter,
      );
      when(mockKnexDataManager.loadPageAsync(anything(), anything())).thenResolve({
        edges: [
          { cursor: 'c0', node: robotRow },
          { cursor: 'c1', node: userRow },
          { cursor: 'c2', node: ssoRow },
        ],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: false,
          startCursor: 'c0',
          endCursor: 'c2',
        },
      });

      const filteredPage = await partialResultLoader.loadPageAsync({
        first: 10,
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
        },
      });
      expect(filteredPage.edges).toHaveLength(1);
      expect(filteredPage.edges[0]!.node.getID()).toBe(user.getID());
      expect(filteredPage.pageInfo.startCursor).toBe('c1');
      expect(filteredPage.pageInfo.endCursor).toBe('c1');

      // Enforcing loadPageAsync throws on denied matched row and inherits wrapped filter via 5-arg constructor
      const partialEnforcingLoader = new EnforcingKnexEntityLoader(
        partialResultLoader,
        partialResolved.queryContext,
        instance(mockKnexDataManager),
        partialResolved.metricsAdapter,
        partialResolved.constructionUtils,
      );
      await expect(
        partialEnforcingLoader.loadPageAsync({
          first: 10,
          pagination: {
            strategy: PaginationStrategy.STANDARD,
            orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
          },
        }),
      ).rejects.toThrow(EntityNotAuthorizedError);

      // All edges excluded or unauthorized yields null cursors in result-based mode
      when(mockKnexDataManager.loadPageAsync(anything(), anything())).thenResolve({
        edges: [{ cursor: 'c2', node: ssoRow }],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: false,
          startCursor: 'c2',
          endCursor: 'c2',
        },
      });
      const allDeniedPage = await partialResultLoader.loadPageAsync({
        first: 10,
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
        },
      });
      expect(allDeniedPage.edges).toEqual([]);
      expect(allDeniedPage.pageInfo.startCursor).toBeNull();
      expect(allDeniedPage.pageInfo.endCursor).toBeNull();

      // Verify getKnexDataManager returns the identical data manager across sibling classes sharing the coordinator
      const userCoordinator =
        companionProvider.getCompanionForEntity(RegularUserEntity).tableDataCoordinator;
      const ssoCoordinator =
        companionProvider.getCompanionForEntity(SSOUserEntity).tableDataCoordinator;
      expect(userCoordinator).toBe(ssoCoordinator);
      expect(getKnexDataManager(userCoordinator)).toBe(getKnexDataManager(ssoCoordinator));
      verify(mockKnexDataManager.getCursorForEntityID(user.getID())).once();
    });

    it('enforces built-in discriminator field and homogeneous string/int32 value invariants', () => {
      enum KindEnum {
        A = 'a',
        B = 'b',
      }
      class SubStringField extends StringField<false> {}
      type InvariantFields = {
        id: string;
        strField: string;
        uuidField: string;
        intField: number;
        enumField: string;
        strictField: KindEnum;
        subStrField: string;
      };
      const config = new EntityConfiguration<InvariantFields, 'id'>({
        idField: 'id',
        tableName: 'invariant_test_table',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          strField: new StringField({ columnName: 'str_col' }),
          uuidField: new UUIDField({ columnName: 'uuid_col' }),
          intField: new IntField({ columnName: 'int_col' }),
          enumField: new EnumField({ columnName: 'enum_col' }),
          strictField: new StrictEnumField({ columnName: 'strict_col', enum: KindEnum }),
          subStrField: new SubStringField({ columnName: 'sub_str_col' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const queryContext = instance(mock(EntityQueryContext));
      const dataManager = instance(mock<EntityKnexDataManager<InvariantFields, 'id'>>());
      const utils = instance(
        mock<
          EntityConstructionUtils<
            InvariantFields,
            'id',
            ViewerContext,
            any,
            any,
            keyof InvariantFields
          >
        >(EntityConstructionUtils),
      );
      const DummyEntity = class extends ReadonlyEntity<
        InvariantFields,
        'id',
        ViewerContext,
        keyof InvariantFields
      > {};

      const createLoader = (
        fieldName: keyof InvariantFields,
        fieldValues: readonly (string | number)[],
      ): AuthorizationResultBasedKnexEntityLoader<any, any, any, any, any, any> =>
        new AuthorizationResultBasedKnexEntityLoader<
          InvariantFields,
          'id',
          ViewerContext,
          any,
          EntityPrivacyPolicy<any, any, any, any, any>,
          keyof InvariantFields
        >(
          queryContext,
          config,
          new Set([DummyEntity]),
          dataManager,
          companionProvider.metricsAdapter,
          utils,
          { fieldName, fieldValues },
        );

      // Built-in StringField, UUIDField, IntField (int32), EnumField, and StrictEnumField succeed
      const mutableValues = ['a'];
      const strLoader = createLoader('strField', mutableValues);
      expect(strLoader.discriminatorFilter).toEqual({
        fieldName: 'strField',
        fieldValues: ['a'],
      });
      // Snapshot and freeze prevent caller mutations after construction from widening SQL pushdown
      mutableValues.push('b');
      expect(strLoader.discriminatorFilter?.fieldValues).toEqual(['a']);
      expect(Object.isFrozen(strLoader.discriminatorFilter)).toBe(true);
      expect(Object.isFrozen(strLoader.discriminatorFilter?.fieldValues)).toBe(true);
      expect(createLoader('uuidField', [uuidv4()]).discriminatorFilter?.fieldName).toBe(
        'uuidField',
      );
      expect(
        createLoader('intField', [-2147483648, 0, 2147483647]).discriminatorFilter?.fieldName,
      ).toBe('intField');
      expect(createLoader('enumField', ['a']).discriminatorFilter?.fieldName).toBe('enumField');
      expect(createLoader('strictField', [KindEnum.A]).discriminatorFilter?.fieldName).toBe(
        'strictField',
      );

      // Omitting discriminatorFilter for a polymorphic ReadonlySet target fails fast at runtime
      expect(
        () =>
          new (AuthorizationResultBasedKnexEntityLoader as any)(
            queryContext,
            config,
            new Set([DummyEntity]),
            dataManager,
            companionProvider.metricsAdapter,
            utils,
          ),
      ).toThrow(
        'Polymorphic AuthorizationResultBasedKnexEntityLoader requires a discriminatorFilter',
      );

      // Custom field subclass, empty filter, out-of-int32 integer, and mixed types fail fast
      expect(() => createLoader('subStrField', ['a'])).toThrow(
        'polymorphicKnexLoader requires discriminator field "subStrField" to be a built-in StringField, UUIDField, IntField, EnumField, or StrictEnumField',
      );
      expect(() => createLoader('strField', [])).toThrow(
        'Polymorphic discriminator filter must not be empty',
      );
      expect(() => createLoader('intField', [2147483648])).toThrow(
        'polymorphicKnexLoader requires discriminator values for field "intField" to be either all strings or all signed 32-bit integers',
      );
      expect(() => createLoader('enumField', ['a', 1])).toThrow(
        'polymorphicKnexLoader requires discriminator values for field "enumField" to be either all strings or all signed 32-bit integers',
      );
    });
  });
});

// Compile-time type checks (verified by tsc across source; mirrored against built .d.ts declarations)
async function _verifyPolymorphicKnexCompileTimeTypes(
  actorViewer: ActorViewerContext,
  subActorViewer: ActorViewerContext & { readonly extra: true },
  baseViewer: ViewerContext,
  queryContext: EntityQueryContext,
  knexDataManager: EntityKnexDataManager<SharedActorFields, 'id'>,
  robotClassAsInterface: IEntityClass<
    SharedActorFields,
    'id',
    ActorViewerContext,
    RobotEntity,
    RobotPrivacyPolicy,
    RobotSelectedFields
  >,
): Promise<boolean[]> {
  type AssertExact<A, B> =
    (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
  type KnexViewer<T> =
    T extends AuthorizationResultBasedKnexEntityLoader<any, any, infer V, any, any, any>
      ? V
      : never;
  type KnexPolicy<T> =
    T extends AuthorizationResultBasedKnexEntityLoader<any, any, any, any, infer P, any>
      ? P
      : never;
  type KnexSelected<T> =
    T extends AuthorizationResultBasedKnexEntityLoader<any, any, any, any, any, infer S>
      ? S
      : never;
  type EnforcingKnexViewer<T> =
    T extends EnforcingKnexEntityLoader<any, any, infer V, any, any, any> ? V : never;
  type EnforcingKnexPolicy<T> =
    T extends EnforcingKnexEntityLoader<any, any, any, any, infer P, any> ? P : never;
  type EnforcingKnexSelected<T> =
    T extends EnforcingKnexEntityLoader<any, any, any, any, any, infer S> ? S : never;

  const loader = polymorphicKnexLoader(HumanActorEntities, actorViewer, queryContext);
  const subLoader = polymorphicKnexLoader(HumanActorEntities, subActorViewer, queryContext);
  const resultLoader = polymorphicKnexLoaderWithAuthorizationResults(
    HumanActorEntities,
    subActorViewer,
    queryContext,
  );
  const loaded: RegularUserEntity | SSOUserEntity = await loader.loadByIDFromDatabaseAsync('id', {
    forUpdate: true,
  });
  const polyViewerExact: AssertExact<
    EnforcingKnexViewer<typeof loader>,
    ActorViewerContext & ViewerContext
  > = true;
  const polySubViewerExact: AssertExact<
    EnforcingKnexViewer<typeof subLoader>,
    ActorViewerContext & ViewerContext
  > = true;
  const polyResultSelectedExact: AssertExact<
    KnexSelected<typeof resultLoader>,
    'id' | 'kind' | 'groupId' | 'username' | 'createdAt' | 'numericKind'
  > = true;

  // @ts-expect-error - base ViewerContext does not satisfy ActorViewerContext
  polymorphicKnexLoader(HumanActorEntities, baseViewer);
  // @ts-expect-error - base ViewerContext does not satisfy ActorViewerContext on result-based loader
  polymorphicKnexLoaderWithAuthorizationResults(HumanActorEntities, baseViewer);

  // @ts-expect-error - skipLocked is not allowed on non-nullable loadByIDFromDatabaseAsync
  await loader.loadByIDFromDatabaseAsync('id', { forUpdate: true, skipLocked: true });
  await loader.loadByIDNullableFromDatabaseAsync('id', { forUpdate: true, skipLocked: true });

  await loader.loadManyByFieldEqualityConjunctionAsync([
    // @ts-expect-error - email is not selected by SSOUserEntity
    { fieldName: 'email', fieldValue: 'a@b.com' },
  ]);

  // Single-class constructor inference preserves TViewerContext, TPrivacyPolicy, TSelectedFields
  const robotUtils = new EntityConstructionUtils(
    actorViewer,
    queryContext,
    { previousValue: null, cascadingDeleteCause: null },
    sharedActorConfiguration,
    RobotEntity,
    ['id', 'kind', 'groupId', 'createdAt', 'numericKind'],
    new RobotPrivacyPolicy(),
    actorViewer.entityCompanionProvider.metricsAdapter,
  );
  const inferredAuthLoader = new AuthorizationResultBasedKnexEntityLoader(
    queryContext,
    sharedActorConfiguration,
    RobotEntity,
    knexDataManager,
    actorViewer.entityCompanionProvider.metricsAdapter,
    robotUtils,
  );
  const interfaceAuthLoader = new AuthorizationResultBasedKnexEntityLoader(
    queryContext,
    sharedActorConfiguration,
    robotClassAsInterface,
    knexDataManager,
    actorViewer.entityCompanionProvider.metricsAdapter,
    robotUtils,
  );
  const inferredEnforcingLoader = new EnforcingKnexEntityLoader(
    inferredAuthLoader,
    queryContext,
    knexDataManager,
    actorViewer.entityCompanionProvider.metricsAdapter,
    robotUtils,
  );

  const inferredAuthViewerExact: AssertExact<
    KnexViewer<typeof inferredAuthLoader>,
    ActorViewerContext
  > = true;
  const inferredAuthPolicyExact: AssertExact<
    KnexPolicy<typeof inferredAuthLoader>,
    RobotPrivacyPolicy
  > = true;
  const inferredAuthSelectedExact: AssertExact<
    KnexSelected<typeof inferredAuthLoader>,
    RobotSelectedFields
  > = true;
  const inferredEnforcingViewerExact: AssertExact<
    EnforcingKnexViewer<typeof inferredEnforcingLoader>,
    ActorViewerContext
  > = true;
  const inferredEnforcingPolicyExact: AssertExact<
    EnforcingKnexPolicy<typeof inferredEnforcingLoader>,
    RobotPrivacyPolicy
  > = true;
  const inferredEnforcingSelectedExact: AssertExact<
    EnforcingKnexSelected<typeof inferredEnforcingLoader>,
    RobotSelectedFields
  > = true;

  // Unrelated classes like Date are rejected for both inferred and explicit constructors
  const badInferredLoader = new AuthorizationResultBasedKnexEntityLoader(
    queryContext,
    sharedActorConfiguration,
    // @ts-expect-error - unrelated class Date does not construct RobotEntity
    Date,
    knexDataManager,
    actorViewer.entityCompanionProvider.metricsAdapter,
    robotUtils,
  );
  const badExplicitLoader = new AuthorizationResultBasedKnexEntityLoader<
    SharedActorFields,
    'id',
    ActorViewerContext,
    RobotEntity,
    RobotPrivacyPolicy,
    RobotSelectedFields
  >(
    queryContext,
    sharedActorConfiguration,
    // @ts-expect-error - unrelated class Date is rejected even with explicit type arguments
    Date,
    knexDataManager,
    actorViewer.entityCompanionProvider.metricsAdapter,
    robotUtils,
  );

  // Omitting discriminatorFilter on a polymorphic ReadonlySet target is rejected at compile time
  const missingFilterLoader = new AuthorizationResultBasedKnexEntityLoader<
    SharedActorFields,
    'id',
    ActorViewerContext,
    RobotEntity,
    RobotPrivacyPolicy,
    RobotSelectedFields
  >(
    queryContext,
    sharedActorConfiguration,
    // @ts-expect-error - polymorphic ReadonlySet overload requires discriminatorFilter
    new Set([RobotEntity]),
    knexDataManager,
    actorViewer.entityCompanionProvider.metricsAdapter,
    robotUtils,
  );

  // ConstructorParameters on single-class specializations preserves the single-class constructor target
  type RobotLoaderConstructor = new (
    ...args: ConstructorParameters<
      typeof AuthorizationResultBasedKnexEntityLoader<
        SharedActorFields,
        'id',
        ActorViewerContext,
        RobotEntity,
        RobotPrivacyPolicy,
        RobotSelectedFields
      >
    >
  ) => unknown;
  const singleClassParamCheck: ConstructorParameters<RobotLoaderConstructor>[2] = RobotEntity;

  await inferredEnforcingLoader.loadManyByFieldEqualityConjunctionAsync([
    // @ts-expect-error - username is excluded from inferred RobotEntity loader
    { fieldName: 'username', fieldValue: 'x' },
  ]);
  return [
    Boolean(loaded),
    Boolean(interfaceAuthLoader),
    Boolean(badInferredLoader),
    Boolean(badExplicitLoader),
    Boolean(missingFilterLoader),
    Boolean(singleClassParamCheck),
    polyViewerExact,
    polySubViewerExact,
    polyResultSelectedExact,
    inferredAuthViewerExact,
    inferredAuthPolicyExact,
    inferredAuthSelectedExact,
    inferredEnforcingViewerExact,
    inferredEnforcingPolicyExact,
    inferredEnforcingSelectedExact,
  ];
}

export { _verifyPolymorphicKnexCompileTimeTypes };
