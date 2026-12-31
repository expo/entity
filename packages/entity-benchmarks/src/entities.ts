import type {
  EntityCompanionDefinition,
  PolymorphicEntityLoader,
  ViewerContext,
} from '@expo/entity';
import * as EntityModule from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  DateField,
  Entity,
  EntityConfiguration,
  EntityEdgeDeletionBehavior,
  EntityPrivacyPolicy,
  StringField,
  UUIDField,
} from '@expo/entity';

export class BenchActorTypeMismatchError extends Error {
  static {
    this.prototype.name = 'BenchActorTypeMismatchError';
  }
}

export type BenchUserFields = {
  id: string;
  email: string;
  name: string;
  createdAt: Date;
};

export type BenchItemFields = {
  id: string;
  ownerId: string;
  reviewerId: string | null;
};

export type BenchActorKind = 'regular' | 'sso' | 'robot' | 'partner';

export type BenchActorFields = {
  id: string;
  kind: BenchActorKind;
  username: string | null;
  email: string | null;
};

export class BenchPrivacyPolicy<
  TFields extends Record<string, any>,
  TEntity extends Entity<TFields, 'id', ViewerContext, TSelectedFields | 'id'>,
  TSelectedFields extends keyof TFields = keyof TFields,
> extends EntityPrivacyPolicy<TFields, 'id', ViewerContext, TEntity, TSelectedFields | 'id'> {
  private readonly allowRules = [
    new AlwaysAllowPrivacyPolicyRule<
      TFields,
      'id',
      ViewerContext,
      TEntity,
      TSelectedFields | 'id'
    >(),
  ];
  protected override readonly createRules = this.allowRules;
  protected override readonly readRules = this.allowRules;
  protected override readonly updateRules = this.allowRules;
  protected override readonly deleteRules = this.allowRules;
}

export class BenchUserEntity extends Entity<BenchUserFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    BenchUserFields,
    'id',
    ViewerContext,
    BenchUserEntity,
    BenchPrivacyPolicy<BenchUserFields, BenchUserEntity>
  > {
    return {
      entityClass: BenchUserEntity,
      entityConfiguration: benchUserConfiguration,
      privacyPolicyClass: BenchPrivacyPolicy,
    };
  }
}

export class BenchItemEntity extends Entity<BenchItemFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    BenchItemFields,
    'id',
    ViewerContext,
    BenchItemEntity,
    BenchPrivacyPolicy<BenchItemFields, BenchItemEntity>
  > {
    return {
      entityClass: BenchItemEntity,
      entityConfiguration: benchItemConfiguration,
      privacyPolicyClass: BenchPrivacyPolicy,
    };
  }
}

type BenchRegularActorFields = 'id' | 'kind' | 'username' | 'email';
type BenchSSOActorFields = 'id' | 'kind' | 'username';
type BenchRobotActorFields = 'id' | 'kind';
type BenchPartnerActorFields = 'id' | 'kind' | 'username' | 'email';

export class BenchRegularActorEntity extends Entity<
  BenchActorFields,
  'id',
  ViewerContext,
  BenchRegularActorFields
> {
  constructor(params: {
    viewerContext: ViewerContext;
    id: string;
    databaseFields: Readonly<BenchActorFields>;
    selectedFields: Readonly<Pick<BenchActorFields, BenchRegularActorFields>>;
  }) {
    if (params.selectedFields.kind !== 'regular') {
      throw new BenchActorTypeMismatchError('Expected regular actor');
    }
    super(params);
  }

  static defineCompanionDefinition(): EntityCompanionDefinition<
    BenchActorFields,
    'id',
    ViewerContext,
    BenchRegularActorEntity,
    BenchPrivacyPolicy<BenchActorFields, BenchRegularActorEntity, BenchRegularActorFields>,
    BenchRegularActorFields
  > {
    return {
      entityClass: BenchRegularActorEntity,
      entityConfiguration: benchActorConfiguration,
      privacyPolicyClass: BenchPrivacyPolicy,
      entitySelectedFields: ['id', 'kind', 'username', 'email'],
    };
  }
}

export class BenchSSOActorEntity extends Entity<
  BenchActorFields,
  'id',
  ViewerContext,
  BenchSSOActorFields
> {
  constructor(params: {
    viewerContext: ViewerContext;
    id: string;
    databaseFields: Readonly<BenchActorFields>;
    selectedFields: Readonly<Pick<BenchActorFields, BenchSSOActorFields>>;
  }) {
    if (params.selectedFields.kind !== 'sso') {
      throw new BenchActorTypeMismatchError('Expected sso actor');
    }
    super(params);
  }

  static defineCompanionDefinition(): EntityCompanionDefinition<
    BenchActorFields,
    'id',
    ViewerContext,
    BenchSSOActorEntity,
    BenchPrivacyPolicy<BenchActorFields, BenchSSOActorEntity, BenchSSOActorFields>,
    BenchSSOActorFields
  > {
    return {
      entityClass: BenchSSOActorEntity,
      entityConfiguration: benchActorConfiguration,
      privacyPolicyClass: BenchPrivacyPolicy,
      entitySelectedFields: ['id', 'kind', 'username'],
    };
  }
}

export class BenchRobotActorEntity extends Entity<
  BenchActorFields,
  'id',
  ViewerContext,
  BenchRobotActorFields
> {
  constructor(params: {
    viewerContext: ViewerContext;
    id: string;
    databaseFields: Readonly<BenchActorFields>;
    selectedFields: Readonly<Pick<BenchActorFields, BenchRobotActorFields>>;
  }) {
    if (params.selectedFields.kind !== 'robot') {
      throw new BenchActorTypeMismatchError('Expected robot actor');
    }
    super(params);
  }

  static defineCompanionDefinition(): EntityCompanionDefinition<
    BenchActorFields,
    'id',
    ViewerContext,
    BenchRobotActorEntity,
    BenchPrivacyPolicy<BenchActorFields, BenchRobotActorEntity, BenchRobotActorFields>,
    BenchRobotActorFields
  > {
    return {
      entityClass: BenchRobotActorEntity,
      entityConfiguration: benchActorConfiguration,
      privacyPolicyClass: BenchPrivacyPolicy,
      entitySelectedFields: ['id', 'kind'],
    };
  }
}

export class BenchPartnerActorEntity extends Entity<
  BenchActorFields,
  'id',
  ViewerContext,
  BenchPartnerActorFields
> {
  constructor(params: {
    viewerContext: ViewerContext;
    id: string;
    databaseFields: Readonly<BenchActorFields>;
    selectedFields: Readonly<Pick<BenchActorFields, BenchPartnerActorFields>>;
  }) {
    if (params.selectedFields.kind !== 'partner') {
      throw new BenchActorTypeMismatchError('Expected partner actor');
    }
    super(params);
  }

  static defineCompanionDefinition(): EntityCompanionDefinition<
    BenchActorFields,
    'id',
    ViewerContext,
    BenchPartnerActorEntity,
    BenchPrivacyPolicy<BenchActorFields, BenchPartnerActorEntity, BenchPartnerActorFields>,
    BenchPartnerActorFields
  > {
    return {
      entityClass: BenchPartnerActorEntity,
      entityConfiguration: benchActorConfiguration,
      privacyPolicyClass: BenchPrivacyPolicy,
      entitySelectedFields: ['id', 'kind', 'username', 'email'],
    };
  }
}

export type BenchActorEntity =
  | BenchRegularActorEntity
  | BenchSSOActorEntity
  | BenchRobotActorEntity
  | BenchPartnerActorEntity;

export const benchActorClassesByKind = {
  regular: BenchRegularActorEntity,
  sso: BenchSSOActorEntity,
  robot: BenchRobotActorEntity,
  partner: BenchPartnerActorEntity,
} as const;

type BenchActorPolymorphicLoader = PolymorphicEntityLoader<
  BenchActorFields,
  'id',
  ViewerContext,
  BenchActorEntity,
  'id' | 'kind'
>;

let cachedBenchActorLoader: BenchActorPolymorphicLoader | undefined;

/**
 * Lazily construct the polymorphic benchmark loader so comparing unrelated scenarios against older
 * revisions that do not export `PolymorphicEntityLoader` succeeds at module import time.
 */
export function getBenchActorLoader(): BenchActorPolymorphicLoader {
  if (!cachedBenchActorLoader) {
    const PolymorphicLoaderClass = (EntityModule as Record<string, unknown>)[
      'PolymorphicEntityLoader'
    ] as typeof PolymorphicEntityLoader | undefined;
    if (!PolymorphicLoaderClass) {
      throw new Error(
        "PolymorphicEntityLoader is not exported by this revision of @expo/entity (pass --filter '^(?!polymorphic )' when comparing against older revisions)",
      );
    }
    let loader: BenchActorPolymorphicLoader;
    try {
      loader = PolymorphicLoaderClass.byField('kind', () => benchActorClassesByKind);
    } catch (e) {
      if (
        !(e instanceof Error) ||
        !e.message.includes('PolymorphicEntityLoader.byField requires at least one entity class')
      ) {
        throw e;
      }
      // Fall back to the pre-lazy eager signature when bench:compare runs against an older commit
      loader = (PolymorphicLoaderClass.byField as any)('kind', benchActorClassesByKind);
    }
    cachedBenchActorLoader = loader;
  }
  return cachedBenchActorLoader;
}

// Columns have the same names as their fields so that scenarios can store fields as rows

export const benchUserConfiguration = new EntityConfiguration<BenchUserFields, 'id'>({
  idField: 'id',
  tableName: 'bench_users',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    email: new StringField({ columnName: 'email', cache: true }),
    name: new StringField({ columnName: 'name' }),
    createdAt: new DateField({ columnName: 'createdAt' }),
  },
  inboundEdges: [BenchItemEntity],
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

export const benchActorConfiguration = new EntityConfiguration<BenchActorFields, 'id'>({
  idField: 'id',
  tableName: 'bench_actors',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    kind: new StringField({ columnName: 'kind' }),
    username: new StringField({ columnName: 'username', cache: true }),
    email: new StringField({ columnName: 'email' }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

export const benchItemConfiguration = new EntityConfiguration<BenchItemFields, 'id'>({
  idField: 'id',
  tableName: 'bench_items',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    ownerId: new UUIDField({
      columnName: 'ownerId',
      association: {
        associatedEntityClass: BenchUserEntity,
        edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
      },
    }),
    reviewerId: new UUIDField({
      columnName: 'reviewerId',
      association: {
        associatedEntityClass: BenchUserEntity,
        edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
      },
    }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});
