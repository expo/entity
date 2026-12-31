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

const AllActorEntities = PolymorphicEntityLoader.byField('kind', {
  [ActorKind.USER]: RegularUserEntity,
  [ActorKind.SSO]: SSOUserEntity,
  [ActorKind.ROBOT]: RobotEntity,
});

const HumanActorEntities = PolymorphicEntityLoader.byField('kind', {
  [ActorKind.USER]: RegularUserEntity,
  [ActorKind.SSO]: SSOUserEntity,
});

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

      const mixedLoader = PolymorphicEntityLoader.byField('kind', {
        [ActorKind.USER]: RegularUserEntity,
        [ActorKind.SSO]: undefined,
        [ActorKind.ROBOT]: ReadonlyRobotEntity,
      }).loader(viewerContext);
      expect(await mixedLoader.loadByIDAsync(user.getID())).toBeInstanceOf(RegularUserEntity);
      expect(await mixedLoader.loadByIDNullableAsync(ssoUser.getID())).toBeNull();
      expect(await mixedLoader.loadByIDAsync(robot.getID())).toBeInstanceOf(ReadonlyRobotEntity);
      const mixedBatch = await mixedLoader.loadManyByIDsAsync([user.getID(), robot.getID()]);
      expect(mixedBatch.get(user.getID())).toBeInstanceOf(RegularUserEntity);
      expect(mixedBatch.get(robot.getID())).toBeInstanceOf(ReadonlyRobotEntity);

      // Mapping multiple keys to the same class deduplicates candidate companions
      const multiKeyLoader = PolymorphicEntityLoader.byField('groupId', {
        'group-1': RegularUserEntity,
        'group-2': RegularUserEntity,
      }).loader(viewerContext);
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

      const robotOnlyLoader = PolymorphicEntityLoader.byField('kind', {
        [ActorKind.ROBOT]: RobotEntity,
      }).loader(viewerContext);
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
      const unmatchedLoader = PolymorphicEntityLoader.byField('groupId', {
        'other-group': RegularUserEntity,
      }).loader(viewerContext);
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
      const userOnlyDefinition = PolymorphicEntityLoader.byField('kind', {
        [ActorKind.USER]: RegularUserEntity,
      });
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

  describe('Map discriminators, invariants, and validation', () => {
    it('supports Map for integer discriminators, snapshots inputs, and ignores prototype keys', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user, ssoUser } = await seedActorsAsync(companionProvider);

      const numericMap = new Map<
        number,
        typeof RegularUserEntity | typeof SSOUserEntity | undefined
      >([
        [1, RegularUserEntity],
        [2, SSOUserEntity],
        [3, undefined],
      ]);
      const numericDef = PolymorphicEntityLoader.byField('numericKind', numericMap);
      numericMap.set(1, SSOUserEntity);
      numericMap.delete(2);

      const numericLoader = numericDef.loader(viewerContext);
      expect(await numericLoader.loadByIDAsync(user.getID())).toStrictEqual(user);
      expect(await numericLoader.loadByIDAsync(ssoUser.getID())).toStrictEqual(ssoUser);

      // Null discriminator row is skipped cleanly
      const nullNumericUser = await RegularUserEntity.creator(viewerContext)
        .setField('id', uuidv4())
        .setField('kind', ActorKind.USER)
        .setField('groupId', 'toString')
        .setField('username', 'null-num')
        .setField('email', null)
        .setField('createdAt', new Date())
        .setField('numericKind', null)
        .setField('floatKind', null)
        .setField('mixedKind', null)
        .createAsync();
      expect(await numericLoader.loadByIDNullableAsync(nullNumericUser.getID())).toBeNull();

      // Inherited prototype keys do not match unless explicitly present as own enumerable properties
      const absentProtoLoader = PolymorphicEntityLoader.byField('groupId', {
        'other-group': RegularUserEntity,
      }).loader(viewerContext);
      expect(await absentProtoLoader.loadByIDNullableAsync(nullNumericUser.getID())).toBeNull();

      const explicitProtoLoader = PolymorphicEntityLoader.byField('groupId', {
        toString: RegularUserEntity,
      }).loader(viewerContext);
      expect(await explicitProtoLoader.loadByIDAsync(nullNumericUser.getID())).toStrictEqual(
        nullNumericUser,
      );
    });

    it('enforces shared EntityConfiguration, supported discriminator fields, homogeneous keys, and input validation', async () => {
      const companionProvider = createUnitTestEntityCompanionProvider();
      const { viewerContext, user } = await seedActorsAsync(companionProvider);

      // Empty definition fails at definition time
      expect(() => PolymorphicEntityLoader.byField('kind', {} as any)).toThrow(
        'PolymorphicEntityLoader.byField requires at least one entity class',
      );

      // Unknown or unsupported discriminator fields fail fast
      expect(() =>
        PolymorphicEntityLoader.byField('nonexistent' as any, {
          x: RegularUserEntity,
        }).loader(viewerContext),
      ).toThrow('discriminator field "nonexistent" is not defined in schema');
      expect(() =>
        PolymorphicEntityLoader.byField(
          'floatKind' as any,
          new Map([[1, RegularUserEntity]]),
        ).loader(viewerContext),
      ).toThrow(
        'discriminator field "floatKind" (FloatField) must be a StringField, IntField, or EnumField',
      );

      // Invalid keys, non-integer keys, and mixed string/number keys fail fast
      expect(() =>
        PolymorphicEntityLoader.byField(
          'numericKind' as any,
          {
            '1': RegularUserEntity,
          } as any,
        ).loader(viewerContext),
      ).toThrow(
        'discriminator key "1" is not a valid value for field "numericKind" (pass a Map for integer discriminator keys)',
      );
      expect(() =>
        PolymorphicEntityLoader.byField('numericKind', new Map([[1.5, RegularUserEntity]])).loader(
          viewerContext,
        ),
      ).toThrow('discriminator key 1.5 is not a valid value for field "numericKind"');
      expect(() =>
        PolymorphicEntityLoader.byField(
          'kind',
          new Map<any, any>([[undefined, RegularUserEntity]]),
        ).loader(viewerContext),
      ).toThrow('discriminator key undefined is not a valid value for field "kind"');
      expect(() =>
        PolymorphicEntityLoader.byField(
          'mixedKind' as any,
          new Map<any, any>([
            [1, RegularUserEntity],
            ['1', SSOUserEntity],
          ]),
        ).loader(viewerContext),
      ).toThrow(
        'discriminator keys for field "mixedKind" must be all strings or all integers (do not mix string and number keys)',
      );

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
        PolymorphicEntityLoader.byField('kind', {
          [ActorKind.USER]: RegularUserEntity,
          [ActorKind.SSO]: DifferentTableEntity,
        }).loader(viewerContext),
      ).toThrow('PolymorphicEntityLoader requires all entity classes to share the same table');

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
        PolymorphicEntityLoader.byField('kind', {
          [ActorKind.USER]: RegularUserEntity,
          [ActorKind.SSO]: SeparateConfigEntity,
        }).loader(viewerContext),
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
        PolymorphicEntityLoader.byField('kind', {
          [ActorKind.USER]: RegularUserEntity,
          [ActorKind.SSO]: OtherFlavorEntity,
        }).loader(new ActorViewerContext(multiFlavorProvider, new Set([ActorKind.USER]))),
      ).toThrow('PolymorphicEntityLoader requires all entity classes to share the same table');

      // Constructor throw is captured as Result error in authorization-result mode
      const mismatchedResult = await PolymorphicEntityLoader.byField('kind', {
        [ActorKind.USER]: SSOUserEntity,
      })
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
      const checkTypes = async (
        actorViewer: ActorViewerContext,
        baseViewer: ViewerContext,
      ): Promise<void> => {
        const userAndSso = HumanActorEntities.loader(actorViewer);
        const loaded: RegularUserEntity | SSOUserEntity | null =
          await userAndSso.loadByFieldEqualingAsync('username', 'alice');
        expect(loaded).toBeDefined();

        // @ts-expect-error - email is not selected by SSOUserEntity
        await userAndSso.loadByFieldEqualingAsync('email', 'alice@example.com');

        const allActors = AllActorEntities.loader(actorViewer);
        // @ts-expect-error - username is not selected by RobotEntity
        await allActors.loadByFieldEqualingAsync('username', 'alice');

        // @ts-expect-error - base ViewerContext does not satisfy ActorViewerContext
        HumanActorEntities.loader(baseViewer);

        // @ts-expect-error - Date field cannot be a discriminator
        PolymorphicEntityLoader.byField('createdAt', { x: RegularUserEntity });

        // @ts-expect-error - numeric field requires Map rather than a plain object
        PolymorphicEntityLoader.byField('numericKind', { 1: RegularUserEntity });

        // @ts-expect-error - mixed string | number field is rejected for both plain objects and Map
        PolymorphicEntityLoader.byField('mixedKind', { 1: RegularUserEntity });
        // @ts-expect-error - mixed string | number field is rejected for Map too
        PolymorphicEntityLoader.byField(
          'mixedKind',
          new Map<1 | '1', typeof RegularUserEntity>([[1, RegularUserEntity]]),
        );

        // @ts-expect-error - empty mapping is rejected
        PolymorphicEntityLoader.byField('kind', {});

        PolymorphicEntityLoader.byField('kind', {
          // @ts-expect-error - invalid discriminator enum value
          bogus: RegularUserEntity,
        });

        // Union of object mappings checks keys from every branch (catches misspelled branch keys)
        type BadUnionMapping =
          | { [ActorKind.USER]: typeof RegularUserEntity; [ActorKind.SSO]: typeof SSOUserEntity }
          | { [ActorKind.USER]: typeof RegularUserEntity; robto: typeof RobotEntity };
        type GoodUnionMapping =
          | { [ActorKind.USER]: typeof RegularUserEntity; [ActorKind.SSO]: typeof SSOUserEntity }
          | { [ActorKind.USER]: typeof RegularUserEntity; [ActorKind.ROBOT]: typeof RobotEntity };
        const checkUnionMapping = (bad: BadUnionMapping, good: GoodUnionMapping): void => {
          // @ts-expect-error - misspelled 'robto' key on second branch is rejected
          PolymorphicEntityLoader.byField('kind', bad);
          PolymorphicEntityLoader.byField('kind', good);
        };
        expect(typeof checkUnionMapping).toBe('function');

        // @ts-expect-error - cannot mix entity classes with different TFields
        PolymorphicEntityLoader.byField('id', {
          a: RegularUserEntity,
          b: SimpleTestEntity,
        });

        PolymorphicEntityLoader.byField('kind', {
          // @ts-expect-error - cannot mix entity classes with different TIDField
          [ActorKind.USER]: RegularUserEntity,
          [ActorKind.SSO]: DifferentIdFieldActorEntity,
        });

        // Map overload accepts homogeneous integer discriminators and rejects mismatched keys
        const numericFromMap: RegularUserEntity | SSOUserEntity | null =
          await PolymorphicEntityLoader.byField(
            'numericKind',
            new Map<number, typeof RegularUserEntity | typeof SSOUserEntity>([
              [1, RegularUserEntity],
              [2, SSOUserEntity],
            ]),
          )
            .loader(actorViewer)
            .loadByIDNullableAsync('id');
        expect(numericFromMap).toBeDefined();

        PolymorphicEntityLoader.byField(
          'kind',
          // @ts-expect-error - invalid Map discriminator key
          new Map([['bogus' as const, RegularUserEntity]]),
        );

        const maybeQueryContext: EntityQueryContext | undefined = undefined;
        await HumanActorEntities.loader(actorViewer, maybeQueryContext).loadByIDNullableAsync('id');
      };

      expect(typeof checkTypes).toBe('function');
    });
  });
});
