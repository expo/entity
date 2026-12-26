import type { EntityCompanionDefinition } from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  DateField,
  EntityConfiguration,
  EntityPrivacyPolicy,
  StringField,
  ViewerContext,
} from '@expo/entity';

import { PostgresEntity } from '../PostgresEntity.ts';

export type PostgresDateIDTestEntityFields = {
  dateId: Date;
  label: string;
};

export const postgresDateIDTestEntityConfiguration = new EntityConfiguration<
  PostgresDateIDTestEntityFields,
  'dateId'
>({
  idField: 'dateId',
  tableName: 'postgres_date_id_test_entities',
  schema: {
    dateId: new DateField({ columnName: 'date_id', cache: false }),
    label: new StringField({ columnName: 'label' }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

export class PostgresDateIDTestEntityPrivacyPolicy extends EntityPrivacyPolicy<
  PostgresDateIDTestEntityFields,
  'dateId',
  ViewerContext,
  PostgresDateIDTestEntity
> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<
      PostgresDateIDTestEntityFields,
      'dateId',
      ViewerContext,
      PostgresDateIDTestEntity
    >(),
  ];
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<
      PostgresDateIDTestEntityFields,
      'dateId',
      ViewerContext,
      PostgresDateIDTestEntity
    >(),
  ];
}

export class PostgresDateIDTestEntity extends PostgresEntity<
  PostgresDateIDTestEntityFields,
  'dateId',
  ViewerContext
> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    PostgresDateIDTestEntityFields,
    'dateId',
    ViewerContext,
    PostgresDateIDTestEntity,
    PostgresDateIDTestEntityPrivacyPolicy
  > {
    return {
      entityClass: PostgresDateIDTestEntity,
      entityConfiguration: postgresDateIDTestEntityConfiguration,
      privacyPolicyClass: PostgresDateIDTestEntityPrivacyPolicy,
    };
  }
}
