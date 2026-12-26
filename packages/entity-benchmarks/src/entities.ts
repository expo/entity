import type { EntityCompanionDefinition, ViewerContext } from '@expo/entity';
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

export class BenchPrivacyPolicy<
  TFields extends Record<string, any>,
  TEntity extends Entity<TFields, 'id', ViewerContext>,
> extends EntityPrivacyPolicy<TFields, 'id', ViewerContext, TEntity> {
  private readonly allowRules = [
    new AlwaysAllowPrivacyPolicyRule<TFields, 'id', ViewerContext, TEntity>(),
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
