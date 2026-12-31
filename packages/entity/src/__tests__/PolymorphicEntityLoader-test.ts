import { describe, expect, it, jest } from '@jest/globals';
import { v4 as uuidv4 } from 'uuid';

import { AuthorizationResultBasedEntityLoader } from '../AuthorizationResultBasedEntityLoader.ts';
import { EnforcingEntityLoader } from '../EnforcingEntityLoader.ts';
import type { IEntityClass } from '../Entity.ts';
import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityCompanionProvider } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import {
  DateField,
  EnumField,
  FloatField,
  IntField,
  StringField,
  UUIDField,
} from '../EntityFields.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from '../EntityQueryContext.ts';
import { PolymorphicEntityLoader } from '../PolymorphicEntityLoader.ts';
import { ReadonlyEntity } from '../ReadonlyEntity.ts';
import { ViewerContext } from '../ViewerContext.ts';
import type { ViewerScopedEntityCompanion } from '../ViewerScopedEntityCompanion.ts';
import { EntityInvalidFieldValueError } from '../errors/EntityInvalidFieldValueError.ts';
import { EntityNotAuthorizedError } from '../errors/EntityNotAuthorizedError.ts';
import { EntityNotFoundError } from '../errors/EntityNotFoundError.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { AlwaysDenyPrivacyPolicyRule } from '../rules/AlwaysDenyPrivacyPolicyRule.ts';
import { PrivacyPolicyRule, RuleEvaluationResult } from '../rules/PrivacyPolicyRule.ts';
import { SimpleTestEntity } from '../utils/__testfixtures__/SimpleTestEntity.ts';
import { InMemoryFullCacheStubCacheAdapterProvider } from '../utils/__testfixtures__/StubCacheAdapter.ts';
import { StubDatabaseAdapterProvider } from '../utils/__testfixtures__/StubDatabaseAdapterProvider.ts';
import { StubQueryContextProvider } from '../utils/__testfixtures__/StubQueryContextProvider.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';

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
  floatKind: number | null;
  mixedKind: 1 | '1' | null;
};

const sharedActorConfiguration = new EntityConfiguration<SharedActorFields, 'id'>({
  idField: 'id',
  tableName: 'shared_actors',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    kind: new StringField({ columnName: 'kind' }),
    groupId: new StringField({ columnName: 'group_id' }),
    username: new StringField({ columnName: 'username', cache: true }),
    email: new StringField({ columnName: 'email' }),
    createdAt: new DateField({ columnName: 'created_at' }),
    numericKind: new IntField({ columnName: 'numeric_kind' }),
    floatKind: new FloatField({ columnName: 'float_kind' }),
    mixedKind: new EnumField({ columnName: 'mixed_kind' }),
  },
  compositeFieldDefinitions: [
    { compositeField: ['groupId', 'username'], cache: true },
    { compositeField: ['groupId', 'kind'], cache: false },
  ],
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

class ScopedActorViewerContext extends ActorViewerContext {
  public active = true;
  public readonly forbiddenClasses: ReadonlySet<IEntityClass<any, any, any, any, any, any>>;

  constructor(
    entityCompanionProvider: EntityCompanionProvider,
    allowedKinds: ReadonlySet<ActorKind>,
    forbiddenClasses: ReadonlySet<IEntityClass<any, any, any, any, any, any>> = new Set(),
  ) {
    super(entityCompanionProvider, allowedKinds);
    this.forbiddenClasses = forbiddenClasses;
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
    if (!this.active) {
      throw new Error('ViewerContext scope ended');
    }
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

type RegularUserSelectedFields = keyof SharedActorFields;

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
  constructor(params: {
    viewerContext: ActorViewerContext;
    id: string;
    databaseFields: Readonly<SharedActorFields>;
    selectedFields: Readonly<Pick<SharedActorFields, RegularUserSelectedFields>>;
  }) {
    if (params.selectedFields.kind !== ActorKind.USER) {
      throw new Error('Expected user row');
    }
    super(params);
  }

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
        'floatKind',
        'mixedKind',
      ],
    };
  }
}

type SSOUserSelectedFields =
  | 'id'
  | 'kind'
  | 'groupId'
  | 'username'
  | 'createdAt'
  | 'numericKind'
  | 'floatKind'
  | 'mixedKind';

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
  constructor(params: {
    viewerContext: ActorViewerContext;
    id: string;
    databaseFields: Readonly<SharedActorFields>;
    selectedFields: Readonly<Pick<SharedActorFields, SSOUserSelectedFields>>;
  }) {
    if (params.selectedFields.kind !== ActorKind.SSO) {
      throw new Error('Expected sso row');
    }
    super(params);
  }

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
      entitySelectedFields: [
        'id',
        'kind',
        'groupId',
        'username',
        'createdAt',
        'numericKind',
        'floatKind',
        'mixedKind',
      ],
    };
  }
}

type RobotSelectedFields =
  | 'id'
  | 'kind'
  | 'groupId'
  | 'createdAt'
  | 'numericKind'
  | 'floatKind'
  | 'mixedKind';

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
  constructor(params: {
    viewerContext: ActorViewerContext;
    id: string;
    databaseFields: Readonly<SharedActorFields>;
    selectedFields: Readonly<Pick<SharedActorFields, RobotSelectedFields>>;
  }) {
    if (params.selectedFields.kind !== ActorKind.ROBOT) {
      throw new Error('Expected robot row');
    }
    super(params);
  }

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
      entitySelectedFields: [
        'id',
        'kind',
        'groupId',
        'createdAt',
        'numericKind',
        'floatKind',
        'mixedKind',
      ],
    };
  }
}

const AllActorEntities = PolymorphicEntityLoader.byField('kind', () => ({
  [ActorKind.USER]: RegularUserEntity,
  [ActorKind.SSO]: SSOUserEntity,
  [ActorKind.ROBOT]: RobotEntity,
}));

const HumanActorEntities = PolymorphicEntityLoader.byField('kind', () => ({
  [ActorKind.USER]: RegularUserEntity,
  [ActorKind.SSO]: SSOUserEntity,
}));

class DifferentIdFieldActorPrivacyPolicy extends EntityPrivacyPolicy<
  SharedActorFields,
  'groupId',
  ActorViewerContext,
  DifferentIdFieldActorEntity
> {
  protected override readonly readRules = [
    new AlwaysDenyPrivacyPolicyRule<
      SharedActorFields,
      'groupId',
      ActorViewerContext,
      DifferentIdFieldActorEntity
    >(),
  ];
}

class DifferentIdFieldActorEntity extends Entity<SharedActorFields, 'groupId', ActorViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    SharedActorFields,
    'groupId',
    ActorViewerContext,
    DifferentIdFieldActorEntity,
    DifferentIdFieldActorPrivacyPolicy
  > {
    return {
      entityClass: DifferentIdFieldActorEntity,
      entityConfiguration: new EntityConfiguration<SharedActorFields, 'groupId'>({
        idField: 'groupId',
        tableName: 'shared_actors',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          kind: new StringField({ columnName: 'kind' }),
          groupId: new StringField({ columnName: 'group_id', cache: true }),
          username: new StringField({ columnName: 'username' }),
          email: new StringField({ columnName: 'email' }),
          createdAt: new DateField({ columnName: 'created_at' }),
          numericKind: new IntField({ columnName: 'numeric_kind' }),
          floatKind: new FloatField({ columnName: 'float_kind' }),
          mixedKind: new EnumField({ columnName: 'mixed_kind' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
      privacyPolicyClass: DifferentIdFieldActorPrivacyPolicy,
    };
  }
}

function createConfiguredEntityClass<
  TFields extends Record<string, any>,
  TIDField extends keyof TFields,
>(
  name: string,
  entityConfiguration: EntityConfiguration<TFields, TIDField>,
): IEntityClass<
  TFields,
  TIDField,
  ViewerContext,
  Entity<TFields, TIDField, ViewerContext>,
  EntityPrivacyPolicy<TFields, TIDField, ViewerContext, Entity<TFields, TIDField, ViewerContext>>,
  keyof TFields
> {
  class AllowAllPolicy extends EntityPrivacyPolicy<
    TFields,
    TIDField,
    ViewerContext,
    Entity<TFields, TIDField, ViewerContext>
  > {
    protected override readonly readRules = [
      new AlwaysAllowPrivacyPolicyRule<
        TFields,
        TIDField,
        ViewerContext,
        Entity<TFields, TIDField, ViewerContext>
      >(),
    ];
  }
  const cls = class extends Entity<TFields, TIDField, ViewerContext> {
    static defineCompanionDefinition(): EntityCompanionDefinition<
      TFields,
      TIDField,
      ViewerContext,
      Entity<TFields, TIDField, ViewerContext>,
      AllowAllPolicy
    > {
      return {
        entityClass: cls,
        entityConfiguration,
        privacyPolicyClass: AllowAllPolicy,
      };
    }
  };
  Object.defineProperty(cls, 'name', { value: name });
  return cls;
}

async function seedActorsAsync(
  companionProvider: EntityCompanionProvider,
  overrides?: { groupId?: string; createdAt?: Date },
): Promise<{
  viewerContext: ActorViewerContext;
  user: RegularUserEntity;
  ssoUser: SSOUserEntity;
  robot: RobotEntity;
}> {
  const viewerContext = new ActorViewerContext(
    companionProvider,
    new Set([ActorKind.USER, ActorKind.SSO, ActorKind.ROBOT]),
  );
  const groupId = overrides?.groupId ?? 'group-1';
  const createdAt = overrides?.createdAt ?? new Date('2026-01-01T00:00:00.000Z');

  const user = await RegularUserEntity.creator(viewerContext)
    .setField('id', uuidv4())
    .setField('kind', ActorKind.USER)
    .setField('groupId', groupId)
    .setField('username', 'alice')
    .setField('email', 'alice@example.com')
    .setField('createdAt', createdAt)
    .setField('numericKind', 1)
    .setField('floatKind', 1.5)
    .setField('mixedKind', 1)
    .createAsync();

  const ssoUser = await SSOUserEntity.creator(viewerContext)
    .setField('id', uuidv4())
    .setField('kind', ActorKind.SSO)
    .setField('groupId', groupId)
    .setField('username', 'bob-sso')
    .setField('createdAt', createdAt)
    .setField('numericKind', 2)
    .setField('floatKind', 2.5)
    .setField('mixedKind', '1')
    .createAsync();

  const robot = await RobotEntity.creator(viewerContext)
    .setField('id', uuidv4())
    .setField('kind', ActorKind.ROBOT)
    .setField('groupId', groupId)
    .setField('createdAt', createdAt)
    .setField('numericKind', 3)
    .setField('floatKind', null)
    .setField('mixedKind', null)
    .createAsync();

  return { viewerContext, user, ssoUser, robot };
}

describe(PolymorphicEntityLoader, () => {
  describe('definition, reuse, and mode selection', () => {
    it('vends enforcing and authorization-result loaders and supports mixing ReadonlyEntity and Entity subclasses', async () => {
      class ReadonlyRobotPrivacyPolicy extends EntityPrivacyPolicy<
        SharedActorFields,
        'id',
        ActorViewerContext,
        ReadonlyRobotEntity,
        RobotSelectedFields
      > {
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<
            SharedActorFields,
            'id',
            ActorViewerContext,
            ReadonlyRobotEntity,
            RobotSelectedFields
          >(),
        ];
      }

      class ReadonlyRobotEntity extends ReadonlyEntity<
        SharedActorFields,
        'id',
        ActorViewerContext,
        RobotSelectedFields
      > {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          SharedActorFields,
          'id',
          ActorViewerContext,
          ReadonlyRobotEntity,
          ReadonlyRobotPrivacyPolicy,
          RobotSelectedFields
        > {
          return {
            entityClass: ReadonlyRobotEntity,
            entityConfiguration: sharedActorConfiguration,
            privacyPolicyClass: ReadonlyRobotPrivacyPolicy,
            entitySelectedFields: [
              'id',
              'kind',
              'groupId',
              'createdAt',
              'numericKind',
              'floatKind',
              'mixedKind',
            ],
          };
        }
      }

      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user, ssoUser, robot } = await seedActorsAsync(companionProvider);

      expect(HumanActorEntities.loader(viewerContext)).toBeInstanceOf(EnforcingEntityLoader);
      expect(HumanActorEntities.loaderWithAuthorizationResults(viewerContext)).toBeInstanceOf(
        AuthorizationResultBasedEntityLoader,
      );

      const mixedLoader = PolymorphicEntityLoader.byField('kind', () => ({
        [ActorKind.USER]: RegularUserEntity,
        [ActorKind.ROBOT]: ReadonlyRobotEntity,
      })).loader(viewerContext);
      expect(await mixedLoader.loadByIDAsync(user.getID())).toBeInstanceOf(RegularUserEntity);
      expect(await mixedLoader.loadByIDNullableAsync(ssoUser.getID())).toBeNull();
      expect(await mixedLoader.loadByIDAsync(robot.getID())).toBeInstanceOf(ReadonlyRobotEntity);
      const mixedBatch = await mixedLoader.loadManyByIDsAsync([user.getID(), robot.getID()]);
      expect(mixedBatch.get(user.getID())).toBeInstanceOf(RegularUserEntity);
      expect(mixedBatch.get(robot.getID())).toBeInstanceOf(ReadonlyRobotEntity);

      // Mapping multiple keys to the same class deduplicates candidate companions
      const multiKeyLoader = PolymorphicEntityLoader.byField('groupId', () => ({
        'group-1': RegularUserEntity,
        'group-2': RegularUserEntity,
      })).loader(viewerContext);
      expect(await multiKeyLoader.loadByIDAsync(user.getID())).toStrictEqual(user);
    });
  });

  describe('load methods and authorization semantics', () => {
    it('loads each matched entity with its own class, selected fields, and privacy policy and skips unmapped rows before authorization', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user, ssoUser, robot } = await seedActorsAsync(companionProvider);

      const allActorsLoader = AllActorEntities.loader(viewerContext);
      expect(await allActorsLoader.loadByIDAsync(user.getID())).toStrictEqual(user);
      expect(await allActorsLoader.loadByIDAsync(ssoUser.getID())).toStrictEqual(ssoUser);
      const loadedRobot = await allActorsLoader.loadByIDAsync(robot.getID());
      expect(loadedRobot).toBeInstanceOf(RobotEntity);
      expect('email' in loadedRobot.getAllFields()).toBe(false);
      expect('username' in loadedRobot.getAllFields()).toBe(false);

      const missingId = uuidv4();
      expect(await allActorsLoader.loadByIDNullableAsync(missingId)).toBeNull();
      await expect(allActorsLoader.loadByIDAsync(missingId)).rejects.toThrow(EntityNotFoundError);

      // Viewer cannot read any kind: matched row fails authorization, unmapped row is skipped with 0 evaluations
      const unauthorizedViewer = new ActorViewerContext(companionProvider, new Set());
      await expect(
        HumanActorEntities.loader(unauthorizedViewer).loadByIDAsync(user.getID()),
      ).rejects.toThrow(EntityNotAuthorizedError);

      unauthorizedViewer.readPolicyEvaluationCount = 0;
      expect(
        await HumanActorEntities.loader(unauthorizedViewer).loadByIDNullableAsync(robot.getID()),
      ).toBeNull();
      await expect(
        HumanActorEntities.loader(unauthorizedViewer).loadByIDAsync(robot.getID()),
      ).rejects.toThrow(EntityNotFoundError);
      const robotResult = await HumanActorEntities.loaderWithAuthorizationResults(
        unauthorizedViewer,
      ).loadByIDAsync(robot.getID());
      expect(robotResult.enforceError()).toBeInstanceOf(EntityNotFoundError);
      expect(unauthorizedViewer.readPolicyEvaluationCount).toBe(0);
    });

    it('supports loadManyByIDsAsync and loadManyByIDsNullableAsync across heterogeneous batches', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { user, ssoUser, robot } = await seedActorsAsync(companionProvider);
      const missingId = uuidv4();

      const partialViewer = new ActorViewerContext(
        companionProvider,
        new Set([ActorKind.USER, ActorKind.SSO]),
      );

      const resultsById = await AllActorEntities.loaderWithAuthorizationResults(
        partialViewer,
      ).loadManyByIDsAsync([user.getID(), ssoUser.getID(), robot.getID(), missingId]);
      expect(resultsById.get(user.getID())?.enforceValue()).toBeInstanceOf(RegularUserEntity);
      expect(resultsById.get(ssoUser.getID())?.enforceValue()).toBeInstanceOf(SSOUserEntity);
      expect(resultsById.get(robot.getID())?.enforceError()).toBeInstanceOf(
        EntityNotAuthorizedError,
      );
      expect(resultsById.get(missingId)?.enforceError()).toBeInstanceOf(EntityNotFoundError);

      const humanLoader = HumanActorEntities.loader(partialViewer);
      const enforcingMap = await humanLoader.loadManyByIDsAsync([user.getID(), ssoUser.getID()]);
      expect(enforcingMap.get(user.getID())).toBeInstanceOf(RegularUserEntity);
      expect(enforcingMap.get(ssoUser.getID())).toBeInstanceOf(SSOUserEntity);

      const nullableMap = await humanLoader.loadManyByIDsNullableAsync([
        user.getID(),
        robot.getID(),
        missingId,
      ]);
      expect(nullableMap.get(user.getID())).toBeInstanceOf(RegularUserEntity);
      expect(nullableMap.get(robot.getID())).toBeNull();
      expect(nullableMap.get(missingId)).toBeNull();
    });

    it('supports single-field and multi-field equality loads including order, Date keys, and pre-auth uniqueness', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const createdAt = new Date('2026-06-15T12:00:00.000Z');
      const { viewerContext, user, ssoUser, robot } = await seedActorsAsync(companionProvider, {
        groupId: 'group-a',
        createdAt,
      });

      const allLoader = AllActorEntities.loader(viewerContext);
      expect(await allLoader.loadManyByFieldEqualingAsync('groupId', 'group-a')).toStrictEqual([
        user,
        ssoUser,
        robot,
      ]);
      expect(await allLoader.loadManyByFieldEqualingAsync('groupId', 'missing-group')).toEqual([]);

      const robotOnlyLoader = PolymorphicEntityLoader.byField('kind', () => ({
        [ActorKind.ROBOT]: RobotEntity,
      })).loader(viewerContext);
      expect(
        await robotOnlyLoader.loadManyByFieldEqualingAsync('groupId', 'group-a'),
      ).toStrictEqual([robot]);
      expect(await robotOnlyLoader.loadManyByFieldEqualingAsync('id', user.getID())).toEqual([]);
      expect(await robotOnlyLoader.loadByFieldEqualingAsync('id', user.getID())).toBeNull();

      expect(
        await HumanActorEntities.loader(viewerContext).loadByFieldEqualingAsync(
          'username',
          'alice',
        ),
      ).toStrictEqual(user);
      expect(await allLoader.loadByFieldEqualingAsync('groupId', 'missing-group')).toBeNull();

      // Table-wide uniqueness fails before authorization even when extra rows are unmapped subtypes
      viewerContext.readPolicyEvaluationCount = 0;
      await expect(robotOnlyLoader.loadByFieldEqualingAsync('groupId', 'group-a')).rejects.toThrow(
        'loadByFieldEqualing: Multiple rows matched in table shared_actors (RobotEntity) for groupId=group-a',
      );
      expect(viewerContext.readPolicyEvaluationCount).toBe(0);

      // Multiple rows of the same class reuse constructionUtils and isolate per-row Result errors
      const secondUser = await RegularUserEntity.creator(viewerContext)
        .setField('id', uuidv4())
        .setField('kind', ActorKind.USER)
        .setField('groupId', 'group-a')
        .setField('username', 'alice-second')
        .setField('email', 'alice-second@example.com')
        .setField('createdAt', createdAt)
        .setField('numericKind', 1)
        .setField('floatKind', 1.5)
        .setField('mixedKind', 1)
        .createAsync();
      const partialViewer = new ActorViewerContext(
        companionProvider,
        new Set([ActorKind.USER, ActorKind.SSO]),
      );
      const mixedResults = await AllActorEntities.loaderWithAuthorizationResults(
        partialViewer,
      ).loadManyByFieldEqualingAsync('groupId', 'group-a');
      expect(mixedResults).toHaveLength(4);
      expect(mixedResults[0]!.enforceValue().getID()).toBe(user.getID());
      expect(mixedResults[1]!.enforceValue().getID()).toBe(ssoUser.getID());
      expect(mixedResults[2]!.enforceError()).toBeInstanceOf(EntityNotAuthorizedError);
      expect(mixedResults[3]!.enforceValue().getID()).toBe(secondUser.getID());

      // All rows unmatched in multi-row batch yields empty array
      const unmatchedLoader = PolymorphicEntityLoader.byField('groupId', () => ({
        'other-group': RegularUserEntity,
      })).loader(viewerContext);
      expect(await unmatchedLoader.loadManyByFieldEqualingAsync('groupId', 'group-a')).toEqual([]);

      // Date object keys survive array mutation in flight; empty input yields empty map
      const queryDate1 = new Date(createdAt.getTime());
      const queryDate2 = new Date(createdAt.getTime());
      const queryDates = [queryDate1, queryDate2];
      const byDatePromise = allLoader.loadManyByFieldEqualingManyAsync('createdAt', queryDates);
      queryDates.length = 0;
      const byDate = await byDatePromise;
      expect(byDate.get(queryDate1)).toHaveLength(4);
      expect(byDate.get(queryDate2)).toHaveLength(4);
      expect((await allLoader.loadManyByFieldEqualingManyAsync('groupId', [])).size).toBe(0);
    });

    it('supports composite field loads and checks unique cardinality before authorization', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user, ssoUser } = await seedActorsAsync(companionProvider, {
        groupId: 'group-%s',
      });

      const humanLoader = HumanActorEntities.loader(viewerContext);

      expect(
        await humanLoader.loadByCompositeFieldEqualingAsync(['groupId', 'username'], {
          groupId: 'group-%s',
          username: 'alice',
        }),
      ).toStrictEqual(user);
      expect(
        await humanLoader.loadByCompositeFieldEqualingAsync(['groupId', 'username'], {
          groupId: 'group-%s',
          username: 'nobody',
        }),
      ).toBeNull();

      viewerContext.readPolicyEvaluationCount = 0;
      expect(
        await humanLoader.loadByCompositeFieldEqualingAsync(['groupId', 'kind'], {
          groupId: 'group-%s',
          kind: ActorKind.ROBOT,
        }),
      ).toBeNull();
      expect(viewerContext.readPolicyEvaluationCount).toBe(0);

      expect(
        await humanLoader.loadManyByCompositeFieldEqualingAsync(['groupId', 'username'], {
          groupId: 'group-%s',
          username: 'bob-sso',
        }),
      ).toStrictEqual([ssoUser]);

      const manyMap = await humanLoader.loadManyByCompositeFieldEqualingManyAsync(
        ['groupId', 'username'],
        [
          { groupId: 'group-%s', username: 'alice' },
          { groupId: 'group-%s', username: 'bob-sso' },
          { groupId: 'group-%s', username: 'missing' },
        ],
      );
      expect(manyMap.get({ groupId: 'group-%s', username: 'alice' })).toStrictEqual([user]);
      expect(manyMap.get({ groupId: 'group-%s', username: 'bob-sso' })).toStrictEqual([ssoUser]);
      expect(manyMap.get({ groupId: 'group-%s', username: 'missing' })).toEqual([]);

      // Duplicate rows spanning included and excluded subtypes throw before authorization
      await SSOUserEntity.creator(viewerContext)
        .setField('id', uuidv4())
        .setField('kind', ActorKind.SSO)
        .setField('groupId', 'group-%s')
        .setField('username', 'alice')
        .setField('createdAt', new Date())
        .setField('numericKind', 2)
        .setField('floatKind', 2.5)
        .setField('mixedKind', '1')
        .createAsync();
      const userOnlyDefinition = PolymorphicEntityLoader.byField('kind', () => ({
        [ActorKind.USER]: RegularUserEntity,
      }));
      await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
        'postgres',
        async (queryContext) => {
          viewerContext.readPolicyEvaluationCount = 0;
          await expect(
            userOnlyDefinition
              .loader(viewerContext, queryContext)
              .loadByCompositeFieldEqualingAsync(['groupId', 'username'], {
                groupId: 'group-%s',
                username: 'alice',
              }),
          ).rejects.toThrow(
            'loadByCompositeFieldEqualing: Multiple rows matched in table shared_actors (RegularUserEntity) for composite field (groupId,username)={"groupId":"group-%s","username":"alice"}',
          );
          expect(viewerContext.readPolicyEvaluationCount).toBe(0);
        },
      );
    });
  });

  describe('single-read coalescing, transactions, and scoped viewer contexts', () => {
    it('performs a single EntityDataManager read and coalesces with single-class EntityLoader', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user, ssoUser, robot } = await seedActorsAsync(companionProvider);

      const { dataManager, databaseAdapter } =
        companionProvider.getCompanionForEntity(RegularUserEntity).tableDataCoordinator;
      const loadSpy = jest.spyOn(dataManager, 'loadManyEqualingAsync');

      expect(
        await AllActorEntities.loader(viewerContext).loadByIDAsync(robot.getID()),
      ).toStrictEqual(robot);
      expect(loadSpy).toHaveBeenCalledTimes(1);

      const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
      const [polyUser, directSso] = await Promise.all([
        AllActorEntities.loader(viewerContext).loadByIDAsync(user.getID()),
        SSOUserEntity.loader(viewerContext).loadByIDAsync(ssoUser.getID()),
      ]);
      expect(polyUser).toStrictEqual(user);
      expect(directSso).toStrictEqual(ssoUser);
      expect(dbSpy).toHaveBeenCalledTimes(1);
      expect(dbSpy.mock.calls[0]![2]).toHaveLength(2);
    });

    it('forwards transactional and nested queryContext and defaults to non-transactional when omitted', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user } = await seedActorsAsync(companionProvider);

      const { dataManager } =
        companionProvider.getCompanionForEntity(RegularUserEntity).tableDataCoordinator;
      const loadSpy = jest.spyOn(dataManager, 'loadManyEqualingAsync');
      const authorizeSpy = jest.spyOn(RegularUserPrivacyPolicy.prototype, 'authorizeReadAsync');

      try {
        await viewerContext.runInTransactionForDatabaseAdapterFlavorAsync(
          'postgres',
          async (queryContext) => {
            expect(
              await HumanActorEntities.loader(viewerContext, queryContext).loadByIDAsync(
                user.getID(),
              ),
            ).toStrictEqual(user);
            expect(loadSpy.mock.calls[0]![0]).toBe(queryContext);
            expect(authorizeSpy.mock.calls[0]![1]).toBe(queryContext);

            await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
              loadSpy.mockClear();
              authorizeSpy.mockClear();
              expect(
                await HumanActorEntities.loader(viewerContext, innerQueryContext).loadByIDAsync(
                  user.getID(),
                ),
              ).toStrictEqual(user);
              expect(loadSpy.mock.calls[0]![0]).toBe(innerQueryContext);
              expect(authorizeSpy.mock.calls[0]![1]).toBe(innerQueryContext);
            });
          },
        );

        loadSpy.mockClear();
        authorizeSpy.mockClear();
        expect(
          await HumanActorEntities.loader(viewerContext).loadByIDAsync(user.getID()),
        ).toStrictEqual(user);
        expect(loadSpy.mock.calls[0]![0].isInTransaction()).toBe(false);
        expect(authorizeSpy.mock.calls[0]![1].isInTransaction()).toBe(false);
      } finally {
        authorizeSpy.mockRestore();
      }
    });

    it('enforces viewer scoping for every candidate class up front before any I/O', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      await seedActorsAsync(companionProvider);

      const { dataManager } =
        companionProvider.getCompanionForEntity(RegularUserEntity).tableDataCoordinator;
      const loadSpy = jest.spyOn(dataManager, 'loadManyEqualingAsync');

      const ssoForbiddenViewer = new ScopedActorViewerContext(
        companionProvider,
        new Set([ActorKind.USER, ActorKind.SSO]),
        new Set([SSOUserEntity]),
      );
      expect(() => HumanActorEntities.loader(ssoForbiddenViewer)).toThrow(
        'ViewerContext forbids SSOUserEntity',
      );

      const expiredViewer = new ScopedActorViewerContext(
        companionProvider,
        new Set([ActorKind.USER]),
      );
      expiredViewer.active = false;
      expect(() => HumanActorEntities.loader(expiredViewer)).toThrow('ViewerContext scope ended');
      expect(loadSpy).not.toHaveBeenCalled();
    });
  });

  describe('invariants and validation', () => {
    it('snapshots plain object inputs, ignores prototype keys, and skips null/non-string rows', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user, ssoUser } = await seedActorsAsync(companionProvider);

      const mutableMapping: Partial<
        Record<ActorKind, typeof RegularUserEntity | typeof SSOUserEntity>
      > = {
        [ActorKind.USER]: RegularUserEntity,
        [ActorKind.SSO]: SSOUserEntity,
      };
      const snapshotDef = PolymorphicEntityLoader.byField('kind', () => mutableMapping);

      const loader = snapshotDef.loader(viewerContext);
      // Mutating the returned object after first resolution does not affect the snapshot
      mutableMapping[ActorKind.USER] = SSOUserEntity;
      delete mutableMapping[ActorKind.SSO];
      const loaderAfterMutation = snapshotDef.loader(viewerContext);
      expect(await loader.loadByIDAsync(user.getID())).toStrictEqual(user);
      expect(await loader.loadByIDAsync(ssoUser.getID())).toStrictEqual(ssoUser);
      expect(await loaderAfterMutation.loadByIDAsync(user.getID())).toStrictEqual(user);
      expect(await loaderAfterMutation.loadByIDAsync(ssoUser.getID())).toStrictEqual(ssoUser);

      // Null discriminator row is skipped cleanly
      const nullEmailUser = await RegularUserEntity.creator(viewerContext)
        .setField('id', uuidv4())
        .setField('kind', ActorKind.USER)
        .setField('groupId', 'toString')
        .setField('username', 'null-email')
        .setField('email', null)
        .setField('createdAt', new Date())
        .setField('numericKind', null)
        .setField('floatKind', null)
        .setField('mixedKind', null)
        .createAsync();
      const emailLoader = PolymorphicEntityLoader.byField('email', () => ({
        'a@example.com': RegularUserEntity,
      })).loader(viewerContext);
      expect(await emailLoader.loadByIDNullableAsync(nullEmailUser.getID())).toBeNull();

      // Inherited prototype keys do not match unless explicitly present as own enumerable properties
      const absentProtoLoader = PolymorphicEntityLoader.byField('groupId', () => ({
        'other-group': RegularUserEntity,
      })).loader(viewerContext);
      expect(await absentProtoLoader.loadByIDNullableAsync(nullEmailUser.getID())).toBeNull();

      const explicitProtoLoader = PolymorphicEntityLoader.byField('groupId', () => ({
        toString: RegularUserEntity,
      })).loader(viewerContext);
      expect(await explicitProtoLoader.loadByIDAsync(nullEmailUser.getID())).toStrictEqual(
        nullEmailUser,
      );
    });

    it('resolves the mapping lazily once, rejects re-entrancy, and does not cache failures', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user } = await seedActorsAsync(companionProvider);

      // Passing a non-function to byField fails immediately at definition time
      expect(() =>
        PolymorphicEntityLoader.byField('kind', { [ActorKind.USER]: RegularUserEntity } as any),
      ).toThrow('PolymorphicEntityLoader.byField requires a factory function');

      // Lazy factory supports forward-declared classes (circular module patterns) and runs once
      let factoryCalls = 0;
      let lateBoundUserClass: typeof RegularUserEntity | undefined;
      const forwardDeclaredDef = PolymorphicEntityLoader.byField('kind', () => {
        factoryCalls++;
        return { [ActorKind.USER]: lateBoundUserClass! };
      });
      expect(factoryCalls).toBe(0);
      lateBoundUserClass = RegularUserEntity;
      expect(
        await forwardDeclaredDef.loader(viewerContext).loadByIDAsync(user.getID()),
      ).toStrictEqual(user);
      expect(
        await forwardDeclaredDef.loader(viewerContext).loadByIDAsync(user.getID()),
      ).toStrictEqual(user);
      expect(factoryCalls).toBe(1);

      // Throws from the factory are not cached, so a subsequent call can succeed
      let shouldFailFactory = true;
      const retryableDef = PolymorphicEntityLoader.byField('kind', () => {
        if (shouldFailFactory) {
          throw new Error('transient factory failure');
        }
        return { [ActorKind.USER]: RegularUserEntity };
      });
      expect(() => retryableDef.loader(viewerContext)).toThrow('transient factory failure');
      shouldFailFactory = false;
      expect(await retryableDef.loader(viewerContext).loadByIDAsync(user.getID())).toStrictEqual(
        user,
      );

      // Direct, getter, and candidate-proxy re-entrancy throw and remain retryable
      let reenterDirectly = true;
      const directReentrantDef: ReturnType<typeof PolymorphicEntityLoader.byField> =
        PolymorphicEntityLoader.byField('kind', () => {
          if (reenterDirectly) {
            directReentrantDef.loader(viewerContext);
          }
          return { [ActorKind.USER]: RegularUserEntity };
        });
      expect(() => directReentrantDef.loader(viewerContext)).toThrow(
        're-entered while resolving its own mapping',
      );
      reenterDirectly = false;
      expect(
        await directReentrantDef.loader(viewerContext).loadByIDAsync(user.getID()),
      ).toStrictEqual(user);

      let reenterInGetter = true;
      const getterReentrantDef: ReturnType<typeof PolymorphicEntityLoader.byField> =
        PolymorphicEntityLoader.byField('kind', () => ({
          get [ActorKind.USER](): typeof RegularUserEntity {
            if (reenterInGetter) {
              getterReentrantDef.loader(viewerContext);
            }
            return RegularUserEntity;
          },
        }));
      expect(() => getterReentrantDef.loader(viewerContext)).toThrow(
        're-entered while resolving its own mapping',
      );
      reenterInGetter = false;
      expect(
        await getterReentrantDef.loader(viewerContext).loadByIDAsync(user.getID()),
      ).toStrictEqual(user);

      let reenterInCandidateProxy = true;
      const candidateProxy = new Proxy(RegularUserEntity, {
        get(target, property, receiver): unknown {
          if (reenterInCandidateProxy && property === 'defineCompanionDefinition') {
            candidateProxyReentrantDef.loader(viewerContext);
          }
          return Reflect.get(target, property, receiver);
        },
      });
      const candidateProxyReentrantDef: ReturnType<typeof PolymorphicEntityLoader.byField> =
        PolymorphicEntityLoader.byField('kind', () => ({ [ActorKind.USER]: candidateProxy }));
      expect(() => candidateProxyReentrantDef.loader(viewerContext)).toThrow(
        're-entered while resolving its own mapping',
      );
      reenterInCandidateProxy = false;
      expect(
        await candidateProxyReentrantDef.loader(viewerContext).loadByIDAsync(user.getID()),
      ).toStrictEqual(user);

      // Non-plain objects (including Map/Set/Date/RegExp) are rejected; null-prototype objects work
      const setWithProp = Object.assign(new Set(), { [ActorKind.USER]: RegularUserEntity });
      const dateWithProp = Object.assign(new Date(), { [ActorKind.USER]: RegularUserEntity });
      const regexWithProp = Object.assign(/a/, { [ActorKind.USER]: RegularUserEntity });
      for (const badReturn of [
        null,
        undefined,
        'not-an-object',
        [RegularUserEntity],
        new Map([[ActorKind.USER, RegularUserEntity]]),
        setWithProp,
        dateWithProp,
        regexWithProp,
      ]) {
        expect(() =>
          PolymorphicEntityLoader.byField('kind', () => badReturn as any).loader(viewerContext),
        ).toThrow('must return a plain object');
      }
      const nullProtoMapping = Object.assign(Object.create(null), {
        [ActorKind.USER]: RegularUserEntity,
      });
      expect(
        await PolymorphicEntityLoader.byField('kind', () => nullProtoMapping)
          .loader(viewerContext)
          .loadByIDAsync(user.getID()),
      ).toStrictEqual(user);

      // Explicit undefined values fail fast without caching and succeed once fixed
      let includeUndefinedObject = true;
      const retryAfterUndefinedObjDef = PolymorphicEntityLoader.byField('kind', () =>
        includeUndefinedObject
          ? ({ [ActorKind.USER]: RegularUserEntity, [ActorKind.SSO]: undefined } as any)
          : { [ActorKind.USER]: RegularUserEntity },
      );
      expect(() => retryAfterUndefinedObjDef.loader(viewerContext)).toThrow(
        'PolymorphicEntityLoader.byField mapping for field "kind" has undefined entity class for key "sso"',
      );
      includeUndefinedObject = false;
      expect(
        await retryAfterUndefinedObjDef.loader(viewerContext).loadByIDAsync(user.getID()),
      ).toStrictEqual(user);

      // Non-entity constructors, arrow functions, and abstract base classes fail before companion
      // lookup and retry cleanly
      const arrowWithDefine = Object.assign(() => RegularUserEntity, {
        defineCompanionDefinition: RegularUserEntity.defineCompanionDefinition,
      });
      class NotAnEntity {}
      class NotAnEntityWithDefine {
        static defineCompanionDefinition = RegularUserEntity.defineCompanionDefinition;
      }
      const getCompanionSpy = jest.spyOn(companionProvider, 'getCompanionForEntity');
      try {
        for (const badCandidate of [
          null,
          () => RegularUserEntity,
          arrowWithDefine,
          NotAnEntity,
          NotAnEntityWithDefine,
          Entity,
          ReadonlyEntity,
        ]) {
          let returnBadCandidate = true;
          const retryableCandidateDef = PolymorphicEntityLoader.byField('kind', () => ({
            [ActorKind.USER]: (returnBadCandidate ? badCandidate : RegularUserEntity) as any,
          }));
          getCompanionSpy.mockClear();
          expect(() => retryableCandidateDef.loader(viewerContext)).toThrow(
            'PolymorphicEntityLoader.byField mapping for field "kind" has invalid entity class for key "user" (expected an entity class constructor with static defineCompanionDefinition)',
          );
          expect(getCompanionSpy).not.toHaveBeenCalled();

          returnBadCandidate = false;
          expect(
            await retryableCandidateDef.loader(viewerContext).loadByIDAsync(user.getID()),
          ).toStrictEqual(user);
        }
      } finally {
        getCompanionSpy.mockRestore();
      }
    });

    it('reuses frozen discriminatorFilter while validating live discriminator rules on each resolution', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const viewerContext1 = new ActorViewerContext(companionProvider, new Set([ActorKind.USER]));
      const viewerContext2 = new ActorViewerContext(companionProvider, new Set([ActorKind.SSO]));

      const memoizedDef = PolymorphicEntityLoader.byField('kind', () => ({
        [ActorKind.USER]: RegularUserEntity,
        [ActorKind.SSO]: SSOUserEntity,
      }));
      const resolved1 = memoizedDef.resolveForViewer(viewerContext1);
      const resolved2 = memoizedDef.resolveForViewer(viewerContext2);
      expect(resolved1.discriminatorFilter).toBe(resolved2.discriminatorFilter);
      expect(Object.isFrozen(resolved1.discriminatorFilter)).toBe(true);
      expect(Object.isFrozen(resolved1.discriminatorFilter.fieldValues)).toBe(true);
      expect(resolved1.discriminatorFilter).toEqual({
        fieldName: 'kind',
        fieldValues: [ActorKind.USER, ActorKind.SSO],
      });

      // The same loader definition validates each provider's configuration independently
      const validConfig = new EntityConfiguration<SharedActorFields, 'id'>({
        idField: 'id',
        tableName: 'shared_actors_per_config',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          kind: new StringField({ columnName: 'kind' }),
          groupId: new StringField({ columnName: 'group_id' }),
          username: new StringField({ columnName: 'username' }),
          email: new StringField({ columnName: 'email' }),
          createdAt: new DateField({ columnName: 'created_at' }),
          numericKind: new IntField({ columnName: 'numeric_kind' }),
          floatKind: new FloatField({ columnName: 'float_kind' }),
          mixedKind: new EnumField({ columnName: 'mixed_kind' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      const incompatibleConfig = new EntityConfiguration<SharedActorFields, 'id'>({
        idField: 'id',
        tableName: 'shared_actors_per_config',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          kind: new FloatField({ columnName: 'kind' }) as any,
          groupId: new StringField({ columnName: 'group_id' }),
          username: new StringField({ columnName: 'username' }),
          email: new StringField({ columnName: 'email' }),
          createdAt: new DateField({ columnName: 'created_at' }),
          numericKind: new IntField({ columnName: 'numeric_kind' }),
          floatKind: new FloatField({ columnName: 'float_kind' }),
          mixedKind: new EnumField({ columnName: 'mixed_kind' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      let activeConfig = validConfig;
      class AllowAllSharedActorPolicy<
        TEntity extends Entity<SharedActorFields, 'id', ActorViewerContext>,
      > extends EntityPrivacyPolicy<SharedActorFields, 'id', ActorViewerContext, TEntity> {
        protected override readonly createRules = [
          new AlwaysAllowPrivacyPolicyRule<SharedActorFields, 'id', ActorViewerContext, TEntity>(),
        ];
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<SharedActorFields, 'id', ActorViewerContext, TEntity>(),
        ];
      }
      class ProviderScopedConfigEntity extends Entity<SharedActorFields, 'id', ActorViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          SharedActorFields,
          'id',
          ActorViewerContext,
          ProviderScopedConfigEntity,
          AllowAllSharedActorPolicy<ProviderScopedConfigEntity>
        > {
          return {
            entityClass: ProviderScopedConfigEntity,
            entityConfiguration: activeConfig,
            privacyPolicyClass: AllowAllSharedActorPolicy,
            mustBeScopedToProvider: true,
          };
        }
      }
      const perConfigDef = PolymorphicEntityLoader.byField('kind', () => ({
        [ActorKind.USER]: ProviderScopedConfigEntity,
      }));
      const validProvider = createUnitTestEntityCompanionProvider();
      const invalidProvider = createUnitTestEntityCompanionProvider();
      expect(() =>
        perConfigDef.resolveForViewer(new ActorViewerContext(validProvider, new Set())),
      ).not.toThrow();
      activeConfig = incompatibleConfig;
      expect(() =>
        perConfigDef.resolveForViewer(new ActorViewerContext(invalidProvider, new Set())),
      ).toThrow('discriminator field "kind" (FloatField) must be a StringField or EnumField');

      // Dynamic custom subclasses, pre-installed and late-installed overrides, and Proxy-backed
      // validators are all re-evaluated on every resolution
      const enabledKinds = new Set<string>([ActorKind.USER]);
      class DynamicKindField extends StringField<false> {
        protected override validateInputValueInternal(value: string): boolean {
          return super.validateInputValueInternal(value) && enabledKinds.has(value);
        }
      }
      const makeActorConfig = (
        tableName: string,
        kindField: StringField<false>,
      ): EntityConfiguration<SharedActorFields, 'id'> =>
        new EntityConfiguration<SharedActorFields, 'id'>({
          idField: 'id',
          tableName,
          schema: {
            id: new UUIDField({ columnName: 'id', cache: true }),
            kind: kindField,
            groupId: new StringField({ columnName: 'group_id' }),
            username: new StringField({ columnName: 'username' }),
            email: new StringField({ columnName: 'email' }),
            createdAt: new DateField({ columnName: 'created_at' }),
            numericKind: new IntField({ columnName: 'numeric_kind' }),
            floatKind: new FloatField({ columnName: 'float_kind' }),
            mixedKind: new EnumField({ columnName: 'mixed_kind' }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });

      const dynamicConfig = makeActorConfig(
        'dynamic_actors',
        new DynamicKindField({ columnName: 'kind' }),
      );
      class DynamicActorEntity extends Entity<SharedActorFields, 'id', ActorViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          SharedActorFields,
          'id',
          ActorViewerContext,
          DynamicActorEntity,
          AllowAllSharedActorPolicy<DynamicActorEntity>
        > {
          return {
            entityClass: DynamicActorEntity,
            entityConfiguration: dynamicConfig,
            privacyPolicyClass: AllowAllSharedActorPolicy,
          };
        }
      }
      const dynamicDef = PolymorphicEntityLoader.byField('kind', () => ({
        [ActorKind.USER]: DynamicActorEntity,
      }));
      const dynamicProvider = createUnitTestEntityCompanionProvider();
      const dynamicViewer = new ActorViewerContext(dynamicProvider, new Set());
      const createdDynamic = await DynamicActorEntity.creator(dynamicViewer)
        .setField('kind', ActorKind.USER)
        .setField('groupId', 'g1')
        .setField('username', 'dyn')
        .setField('email', null)
        .setField('createdAt', new Date())
        .setField('numericKind', null)
        .setField('floatKind', null)
        .setField('mixedKind', null)
        .createAsync();
      expect(
        await dynamicDef.loader(dynamicViewer).loadByIDAsync(createdDynamic.getID()),
      ).toStrictEqual(createdDynamic);

      enabledKinds.delete(ActorKind.USER);
      expect(() => dynamicDef.loader(dynamicViewer)).toThrow(
        'discriminator key "user" is not a valid value for field "kind"',
      );

      enabledKinds.add(ActorKind.USER);
      expect(
        await dynamicDef.loader(dynamicViewer).loadByIDAsync(createdDynamic.getID()),
      ).toStrictEqual(createdDynamic);

      // Own-property overrides installed before or after first resolution take effect immediately
      for (const installAfterFirstResolve of [false, true]) {
        let allowOverride = true;
        const overriddenKindField = new StringField<false>({ columnName: 'kind' });
        const installOverride = (): void => {
          overriddenKindField.validateInputValue = (value) =>
            typeof value === 'string' && allowOverride;
        };
        if (!installAfterFirstResolve) {
          installOverride();
        }
        const overriddenConfig = makeActorConfig(
          installAfterFirstResolve ? 'late_overridden_actors' : 'early_overridden_actors',
          overriddenKindField,
        );
        const OverriddenActorEntity = createConfiguredEntityClass(
          'OverriddenActorEntity',
          overriddenConfig,
        );
        const overriddenDef = PolymorphicEntityLoader.byField('kind', () => ({
          [ActorKind.USER]: OverriddenActorEntity,
        }));
        const overriddenViewer = new ActorViewerContext(
          createUnitTestEntityCompanionProvider(),
          new Set(),
        );
        expect(() => overriddenDef.resolveForViewer(overriddenViewer)).not.toThrow();
        if (installAfterFirstResolve) {
          installOverride();
        }
        allowOverride = false;
        expect(() => overriddenDef.resolveForViewer(overriddenViewer)).toThrow(
          'discriminator key "user" is not a valid value for field "kind"',
        );
      }

      // Proxy-backed validators forwarding prototype and own-property queries also re-evaluate
      let allowProxyValidator = true;
      const proxiedKindField = new Proxy(new StringField<false>({ columnName: 'kind' }), {
        get(target, property, receiver): unknown {
          if (property === 'validateInputValue') {
            return (value: unknown) => typeof value === 'string' && allowProxyValidator;
          }
          return Reflect.get(target, property, receiver);
        },
      });
      const proxiedConfig = makeActorConfig('proxied_actors', proxiedKindField);
      const ProxiedActorEntity = createConfiguredEntityClass('ProxiedActorEntity', proxiedConfig);
      const proxiedDef = PolymorphicEntityLoader.byField('kind', () => ({
        [ActorKind.USER]: ProxiedActorEntity,
      }));
      const proxiedViewer = new ActorViewerContext(
        createUnitTestEntityCompanionProvider(),
        new Set(),
      );
      expect(() => proxiedDef.resolveForViewer(proxiedViewer)).not.toThrow();
      allowProxyValidator = false;
      expect(() => proxiedDef.resolveForViewer(proxiedViewer)).toThrow(
        'discriminator key "user" is not a valid value for field "kind"',
      );

      // Failed schema validation is never cached for that EntityConfiguration
      const invalidFieldDef = PolymorphicEntityLoader.byField(
        'floatKind' as any,
        () => ({ '1': RegularUserEntity }) as any,
      );
      expect(() => invalidFieldDef.loader(viewerContext1)).toThrow(
        'discriminator field "floatKind" (FloatField) must be a StringField or EnumField',
      );
      expect(() => invalidFieldDef.loader(viewerContext2)).toThrow(
        'discriminator field "floatKind" (FloatField) must be a StringField or EnumField',
      );
    });

    it('enforces shared EntityConfiguration, supported discriminator fields, and input validation', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user } = await seedActorsAsync(companionProvider);

      // Empty definition fails at first resolution
      expect(() =>
        PolymorphicEntityLoader.byField('kind', () => ({}) as any).loader(viewerContext),
      ).toThrow('PolymorphicEntityLoader.byField requires at least one entity class');

      // Unknown or unsupported discriminator fields (including IntField and FloatField) fail fast
      expect(() =>
        PolymorphicEntityLoader.byField('nonexistent' as any, () => ({
          x: RegularUserEntity,
        })).loader(viewerContext),
      ).toThrow('discriminator field "nonexistent" is not defined in schema');
      expect(() =>
        PolymorphicEntityLoader.byField(
          'floatKind' as any,
          () => ({ '1': RegularUserEntity }) as any,
        ).loader(viewerContext),
      ).toThrow('discriminator field "floatKind" (FloatField) must be a StringField or EnumField');
      expect(() =>
        PolymorphicEntityLoader.byField(
          'numericKind' as any,
          () => ({ '1': RegularUserEntity }) as any,
        ).loader(viewerContext),
      ).toThrow('discriminator field "numericKind" (IntField) must be a StringField or EnumField');

      // Invalid string keys for stricter string fields (such as UUIDField) fail fast
      expect(() =>
        PolymorphicEntityLoader.byField('id', () => ({ 'not-a-uuid': RegularUserEntity })).loader(
          viewerContext,
        ),
      ).toThrow('discriminator key "not-a-uuid" is not a valid value for field "id"');

      // Invalid load field value throws EntityInvalidFieldValueError with union class name before I/O
      const { dataManager } =
        companionProvider.getCompanionForEntity(RegularUserEntity).tableDataCoordinator;
      const loadSpy = jest.spyOn(dataManager, 'loadManyEqualingAsync');
      await expect(
        HumanActorEntities.loader(viewerContext).loadByIDAsync('not-a-uuid'),
      ).rejects.toThrow(EntityInvalidFieldValueError);
      await expect(
        HumanActorEntities.loader(viewerContext).loadByIDAsync('not-a-uuid'),
      ).rejects.toThrow(
        'Entity field not valid: RegularUserEntity | SSOUserEntity (id = not-a-uuid)',
      );
      await expect(
        HumanActorEntities.loader(viewerContext).loadManyByFieldEqualingAsync(
          'missingField' as any,
          'x' as any,
        ),
      ).rejects.toThrow('must have field definition for field = missingField');
      expect(loadSpy).not.toHaveBeenCalled();

      // Different table, different cache flavor, and separate EntityConfiguration instances fail fast
      const baseSchema = {
        id: new UUIDField<true>({ columnName: 'id', cache: true }),
        kind: new StringField<false>({ columnName: 'kind' }),
        groupId: new StringField<false>({ columnName: 'group_id' }),
        username: new StringField<false>({ columnName: 'username', cache: true }),
        email: new StringField<false>({ columnName: 'email' }),
        createdAt: new DateField<false>({ columnName: 'created_at' }),
        numericKind: new IntField<false>({ columnName: 'numeric_kind' }),
        floatKind: new FloatField<false>({ columnName: 'float_kind' }),
        mixedKind: new EnumField<false>({ columnName: 'mixed_kind' }),
      };

      const DifferentTableEntity = createConfiguredEntityClass(
        'DifferentTableEntity',
        new EntityConfiguration<SharedActorFields, 'id'>({
          idField: 'id',
          tableName: 'other_actors',
          schema: baseSchema,
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        }),
      );
      expect(() =>
        PolymorphicEntityLoader.byField('kind', () => ({
          [ActorKind.USER]: RegularUserEntity,
          [ActorKind.SSO]: DifferentTableEntity,
        })).loader(viewerContext),
      ).toThrow(
        'PolymorphicEntityLoader requires all entity classes to share the same table, database adapter flavor, and cache adapter flavor (RegularUserEntity uses postgres/redis/shared_actors; DifferentTableEntity uses postgres/redis/other_actors)',
      );

      const SeparateConfigEntity = createConfiguredEntityClass(
        'SeparateConfigEntity',
        new EntityConfiguration<SharedActorFields, 'id'>({
          idField: 'id',
          tableName: 'shared_actors',
          schema: baseSchema,
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        }),
      );
      expect(() =>
        PolymorphicEntityLoader.byField('kind', () => ({
          [ActorKind.USER]: RegularUserEntity,
          [ActorKind.SSO]: SeparateConfigEntity,
        })).loader(viewerContext),
      ).toThrow('share the same EntityConfiguration instance');

      const multiFlavorProvider = new EntityCompanionProvider(
        new NoOpEntityMetricsAdapter(),
        new Map([
          [
            'postgres',
            {
              adapterProvider: new StubDatabaseAdapterProvider(),
              queryContextProvider: new StubQueryContextProvider(),
            },
          ],
        ]),
        new Map([
          ['redis', { cacheAdapterProvider: new InMemoryFullCacheStubCacheAdapterProvider() }],
          ['other', { cacheAdapterProvider: new InMemoryFullCacheStubCacheAdapterProvider() }],
        ]),
      );
      const OtherFlavorEntity = createConfiguredEntityClass(
        'OtherFlavorEntity',
        new EntityConfiguration<SharedActorFields, 'id'>({
          idField: 'id',
          tableName: 'shared_actors',
          schema: baseSchema,
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'other',
        }),
      );
      expect(() =>
        PolymorphicEntityLoader.byField('kind', () => ({
          [ActorKind.USER]: RegularUserEntity,
          [ActorKind.SSO]: OtherFlavorEntity,
        })).loader(new ActorViewerContext(multiFlavorProvider, new Set([ActorKind.USER]))),
      ).toThrow('PolymorphicEntityLoader requires all entity classes to share the same table');

      // Constructor throw is captured as Result error in authorization-result mode
      const mismatchedResult = await PolymorphicEntityLoader.byField('kind', () => ({
        [ActorKind.USER]: SSOUserEntity,
      }))
        .loaderWithAuthorizationResults(viewerContext)
        .loadByIDAsync(user.getID());
      expect(mismatchedResult.enforceError().message).toBe('Expected sso row');

      // Missing-key invariant guard from a misbehaving dataManager
      const missingKeySpy = jest
        .spyOn(dataManager, 'loadManyEqualingAsync')
        .mockResolvedValueOnce(new Map() as any);
      await expect(
        AllActorEntities.loader(viewerContext).loadByIDNullableAsync(user.getID()),
      ).rejects.toThrow('should be guaranteed to be present in returned map of entities');
      missingKeySpy.mockRestore();
    });
  });

  describe('compile-time type inference', () => {
    it('infers entity unions, shared selected fields, and rejects invalid mappings', () => {
      type AssertExact<A, B> =
        (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

      class ViewerA extends ViewerContext {
        readonly tagA = true;
      }
      class ViewerB extends ViewerContext {
        readonly tagB = true;
      }
      class ViewerAEntity extends ReadonlyEntity<SharedActorFields, 'id', ViewerA, 'id' | 'kind'> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          SharedActorFields,
          'id',
          ViewerA,
          ViewerAEntity,
          any,
          'id' | 'kind'
        > {
          return undefined as any;
        }
      }
      class ViewerBEntity extends ReadonlyEntity<SharedActorFields, 'id', ViewerB, 'id' | 'kind'> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          SharedActorFields,
          'id',
          ViewerB,
          ViewerBEntity,
          any,
          'id' | 'kind'
        > {
          return undefined as any;
        }
      }

      const checkTypes = async (
        actorViewer: ActorViewerContext,
        baseViewer: ViewerContext,
        viewerA: ViewerA,
        viewerB: ViewerB,
        viewerAB: ViewerA & ViewerB,
      ): Promise<void> => {
        const userAndSso = HumanActorEntities.loader(actorViewer);
        const loaded = await userAndSso.loadByFieldEqualingAsync('username', 'alice');
        const exactHumanCheck: AssertExact<
          typeof loaded,
          RegularUserEntity | SSOUserEntity | null
        > = true;
        expect(exactHumanCheck).toBe(true);
        expect(loaded).toBeDefined();

        // Mixed viewer contexts require the intersection of both viewer types
        const mixedViewerDef = PolymorphicEntityLoader.byField('kind', () => ({
          [ActorKind.USER]: ViewerAEntity,
          [ActorKind.SSO]: ViewerBEntity,
        }));
        // @ts-expect-error - ViewerA alone does not satisfy ViewerA & ViewerB
        mixedViewerDef.loader(viewerA);
        // @ts-expect-error - ViewerB alone does not satisfy ViewerA & ViewerB
        mixedViewerDef.loader(viewerB);
        const mixedLoaded = await mixedViewerDef.loader(viewerAB).loadByIDNullableAsync('id');
        const exactMixedCheck: AssertExact<
          typeof mixedLoaded,
          ViewerAEntity | ViewerBEntity | null
        > = true;
        expect(exactMixedCheck).toBe(true);

        // Finite Partial<Record<...>> is accepted
        const partialRecord: Partial<Record<ActorKind, typeof RegularUserEntity>> = {
          [ActorKind.USER]: RegularUserEntity,
        };
        const partialLoaded = await PolymorphicEntityLoader.byField('kind', () => partialRecord)
          .loader(actorViewer)
          .loadByIDNullableAsync('id');
        const exactPartialCheck: AssertExact<typeof partialLoaded, RegularUserEntity | null> = true;
        expect(exactPartialCheck).toBe(true);

        // @ts-expect-error - email is not selected by SSOUserEntity
        await userAndSso.loadByFieldEqualingAsync('email', 'alice@example.com');

        const allActors = AllActorEntities.loader(actorViewer);
        // @ts-expect-error - username is not selected by RobotEntity
        await allActors.loadByFieldEqualingAsync('username', 'alice');

        // @ts-expect-error - base ViewerContext does not satisfy ActorViewerContext
        HumanActorEntities.loader(baseViewer);

        // @ts-expect-error - eager object mapping is rejected; pass a lazy factory () => mapping
        PolymorphicEntityLoader.byField('kind', { [ActorKind.USER]: RegularUserEntity });

        PolymorphicEntityLoader.byField(
          'kind',
          // @ts-expect-error - Map mapping is rejected; pass a plain object
          () => new Map([[ActorKind.USER, RegularUserEntity]]),
        );

        PolymorphicEntityLoader.byField('kind', () => ({
          [ActorKind.USER]: RegularUserEntity,
          // @ts-expect-error - explicit undefined mapping value is rejected
          [ActorKind.SSO]: undefined,
        }));

        // @ts-expect-error - Date field cannot be a discriminator
        PolymorphicEntityLoader.byField('createdAt', () => ({ x: RegularUserEntity }));

        // @ts-expect-error - numeric field cannot be a discriminator
        PolymorphicEntityLoader.byField('numericKind', () => ({ 1: RegularUserEntity }));

        // @ts-expect-error - mixed string | number field cannot be a discriminator
        PolymorphicEntityLoader.byField('mixedKind', () => ({ 1: RegularUserEntity }));

        // @ts-expect-error - empty mapping is rejected
        PolymorphicEntityLoader.byField('kind', () => ({}));

        PolymorphicEntityLoader.byField('kind', () => ({
          // @ts-expect-error - invalid discriminator enum value
          bogus: RegularUserEntity,
        }));

        // Union of object mappings checks keys from every branch (catches misspelled branch keys)
        type BadUnionMapping =
          | { [ActorKind.USER]: typeof RegularUserEntity; [ActorKind.SSO]: typeof SSOUserEntity }
          | { [ActorKind.USER]: typeof RegularUserEntity; robto: typeof RobotEntity };
        type GoodUnionMapping =
          | { [ActorKind.USER]: typeof RegularUserEntity; [ActorKind.SSO]: typeof SSOUserEntity }
          | { [ActorKind.USER]: typeof RegularUserEntity; [ActorKind.ROBOT]: typeof RobotEntity };
        const checkUnionMapping = (bad: BadUnionMapping, good: GoodUnionMapping): void => {
          // @ts-expect-error - misspelled 'robto' key on second branch is rejected
          PolymorphicEntityLoader.byField('kind', () => bad);
          PolymorphicEntityLoader.byField('kind', () => good);
        };
        expect(typeof checkUnionMapping).toBe('function');

        // @ts-expect-error - cannot mix entity classes with different TFields
        PolymorphicEntityLoader.byField('id', () => ({
          a: RegularUserEntity,
          b: SimpleTestEntity,
        }));

        PolymorphicEntityLoader.byField('kind', () => ({
          // @ts-expect-error - cannot mix entity classes with different TIDField
          [ActorKind.USER]: RegularUserEntity,
          // @ts-expect-error - cannot mix entity classes with different TIDField
          [ActorKind.SSO]: DifferentIdFieldActorEntity,
        }));

        const maybeQueryContext: EntityQueryContext | undefined = undefined;
        await HumanActorEntities.loader(actorViewer, maybeQueryContext).loadByIDNullableAsync('id');
      };

      expect(typeof checkTypes).toBe('function');
    });
  });
});
