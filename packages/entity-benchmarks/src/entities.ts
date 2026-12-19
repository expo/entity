import type { EntityCompanionDefinition } from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  DateField,
  Entity,
  EntityConfiguration,
  EntityEdgeDeletionBehavior,
  EntityPrivacyPolicy,
  IntField,
  StringField,
  UUIDField,
  ViewerContext,
} from '@expo/entity';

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
  title: string;
  rank: number;
};

export class BenchViewerContext extends ViewerContext {}

export class BenchUserPrivacyPolicy extends EntityPrivacyPolicy<
  BenchUserFields,
  'id',
  BenchViewerContext,
  BenchUserEntity
> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<BenchUserFields, 'id', BenchViewerContext, BenchUserEntity>(),
  ];
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<BenchUserFields, 'id', BenchViewerContext, BenchUserEntity>(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<BenchUserFields, 'id', BenchViewerContext, BenchUserEntity>(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<BenchUserFields, 'id', BenchViewerContext, BenchUserEntity>(),
  ];
}

export class BenchItemPrivacyPolicy extends EntityPrivacyPolicy<
  BenchItemFields,
  'id',
  BenchViewerContext,
  BenchItemEntity
> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<BenchItemFields, 'id', BenchViewerContext, BenchItemEntity>(),
  ];
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<BenchItemFields, 'id', BenchViewerContext, BenchItemEntity>(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<BenchItemFields, 'id', BenchViewerContext, BenchItemEntity>(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<BenchItemFields, 'id', BenchViewerContext, BenchItemEntity>(),
  ];
}

export class BenchUserEntity extends Entity<BenchUserFields, 'id', BenchViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    BenchUserFields,
    'id',
    BenchViewerContext,
    BenchUserEntity,
    BenchUserPrivacyPolicy
  > {
    return {
      entityClass: BenchUserEntity,
      entityConfiguration: benchUserConfiguration,
      privacyPolicyClass: BenchUserPrivacyPolicy,
    };
  }
}

export class BenchItemEntity extends Entity<BenchItemFields, 'id', BenchViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    BenchItemFields,
    'id',
    BenchViewerContext,
    BenchItemEntity,
    BenchItemPrivacyPolicy
  > {
    return {
      entityClass: BenchItemEntity,
      entityConfiguration: benchItemConfiguration,
      privacyPolicyClass: BenchItemPrivacyPolicy,
    };
  }
}

export const benchUserConfiguration = new EntityConfiguration<BenchUserFields, 'id'>({
  idField: 'id',
  tableName: 'bench_users',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    email: new StringField({ columnName: 'email', cache: true }),
    name: new StringField({ columnName: 'name' }),
    createdAt: new DateField({ columnName: 'created_at' }),
  },
  inboundEdges: [BenchItemEntity],
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

export const benchItemConfiguration = new EntityConfiguration<BenchItemFields, 'id'>({
  idField: 'id',
  tableName: 'bench_items',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    ownerId: new UUIDField({
      columnName: 'owner_id',
      association: {
        associatedEntityClass: BenchUserEntity,
        edgeDeletionBehavior: EntityEdgeDeletionBehavior.CASCADE_DELETE,
      },
    }),
    reviewerId: new UUIDField({
      columnName: 'reviewer_id',
      association: {
        associatedEntityClass: BenchUserEntity,
        edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
      },
    }),
    title: new StringField({ columnName: 'title' }),
    rank: new IntField({ columnName: 'rank' }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});
