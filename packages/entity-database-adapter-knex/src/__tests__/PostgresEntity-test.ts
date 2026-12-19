import type { EntityCompanionDefinition } from '@expo/entity';
import {
  AlwaysAllowPrivacyPolicyRule,
  EntityConfiguration,
  EntityPrivacyPolicy,
  StringField,
  UUIDField,
  ViewerContext,
} from '@expo/entity';
import { describe, expect, it } from '@jest/globals';

import { AuthorizationResultBasedKnexEntityLoader } from '../AuthorizationResultBasedKnexEntityLoader.ts';
import { EnforcingKnexEntityLoader } from '../EnforcingKnexEntityLoader.ts';
import { JSONArrayField } from '../EntityFields.ts';
import { PostgresEntity } from '../PostgresEntity.ts';
import { PostgresEntityDatabaseAdapter } from '../PostgresEntityDatabaseAdapter.ts';
import { ReadonlyPostgresEntity } from '../ReadonlyPostgresEntity.ts';
import { sql } from '../SQLOperator.ts';
import { createUnitTestPostgresEntityCompanionProvider } from './fixtures/createUnitTestPostgresEntityCompanionProvider.ts';

type TestPostgresFields = {
  id: string;
  name: string;
};

const testPostgresEntityConfiguration = new EntityConfiguration<TestPostgresFields, 'id'>({
  idField: 'id',
  tableName: 'postgres_entity_test',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    name: new StringField({ columnName: 'name' }),
  },
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

class TestPostgresEntityPrivacyPolicy extends EntityPrivacyPolicy<
  TestPostgresFields,
  'id',
  ViewerContext,
  TestPostgresEntity
> {
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<TestPostgresFields, 'id', ViewerContext, TestPostgresEntity>(),
  ];
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<TestPostgresFields, 'id', ViewerContext, TestPostgresEntity>(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<TestPostgresFields, 'id', ViewerContext, TestPostgresEntity>(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<TestPostgresFields, 'id', ViewerContext, TestPostgresEntity>(),
  ];
}

class TestPostgresEntity extends PostgresEntity<TestPostgresFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    TestPostgresFields,
    'id',
    ViewerContext,
    TestPostgresEntity,
    TestPostgresEntityPrivacyPolicy
  > {
    return {
      entityClass: TestPostgresEntity,
      entityConfiguration: testPostgresEntityConfiguration,
      privacyPolicyClass: TestPostgresEntityPrivacyPolicy,
    };
  }
}

class TestReadonlyPostgresEntityPrivacyPolicy extends EntityPrivacyPolicy<
  TestPostgresFields,
  'id',
  ViewerContext,
  TestReadonlyPostgresEntity
> {
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<
      TestPostgresFields,
      'id',
      ViewerContext,
      TestReadonlyPostgresEntity
    >(),
  ];
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<
      TestPostgresFields,
      'id',
      ViewerContext,
      TestReadonlyPostgresEntity
    >(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<
      TestPostgresFields,
      'id',
      ViewerContext,
      TestReadonlyPostgresEntity
    >(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<
      TestPostgresFields,
      'id',
      ViewerContext,
      TestReadonlyPostgresEntity
    >(),
  ];
}

class TestReadonlyPostgresEntity extends ReadonlyPostgresEntity<
  TestPostgresFields,
  'id',
  ViewerContext
> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    TestPostgresFields,
    'id',
    ViewerContext,
    TestReadonlyPostgresEntity,
    TestReadonlyPostgresEntityPrivacyPolicy
  > {
    return {
      entityClass: TestReadonlyPostgresEntity,
      entityConfiguration: testPostgresEntityConfiguration,
      privacyPolicyClass: TestReadonlyPostgresEntityPrivacyPolicy,
    };
  }
}

describe(PostgresEntity, () => {
  describe('knexLoader', () => {
    it('creates a new EnforcingKnexEntityLoader', () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      expect(TestPostgresEntity.knexLoader(viewerContext)).toBeInstanceOf(
        EnforcingKnexEntityLoader,
      );
    });
  });

  describe('knexLoaderWithAuthorizationResults', () => {
    it('creates a new AuthorizationResultBasedKnexEntityLoader', () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      expect(TestPostgresEntity.knexLoaderWithAuthorizationResults(viewerContext)).toBeInstanceOf(
        AuthorizationResultBasedKnexEntityLoader,
      );
    });
  });
});

describe(ReadonlyPostgresEntity, () => {
  describe('knexLoader', () => {
    it('creates a new EnforcingKnexEntityLoader', () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      expect(TestReadonlyPostgresEntity.knexLoader(viewerContext)).toBeInstanceOf(
        EnforcingKnexEntityLoader,
      );
    });
  });

  describe('knexLoaderWithAuthorizationResults', () => {
    it('creates a new AuthorizationResultBasedKnexEntityLoader', () => {
      const companionProvider = createUnitTestPostgresEntityCompanionProvider();
      const viewerContext = new ViewerContext(companionProvider);
      expect(
        TestReadonlyPostgresEntity.knexLoaderWithAuthorizationResults(viewerContext),
      ).toBeInstanceOf(AuthorizationResultBasedKnexEntityLoader);
    });
  });

  it('does not mutate caller queryModifiers passed to loadManyBySQL', () => {
    const companionProvider = createUnitTestPostgresEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const sharedModifiers: { limit?: number; offset?: number } = { offset: 2 };

    const builder = TestPostgresEntity.knexLoader(viewerContext).loadManyBySQL(
      sql`TRUE`,
      sharedModifiers,
    );
    builder.limit(10);

    expect(sharedModifiers).toEqual({ offset: 2 });
  });

  it('preserves SQL null in JSONArrayField write transformer and preserves repeated conjunction predicates', () => {
    const adapter = new PostgresEntityDatabaseAdapter(testPostgresEntityConfiguration);
    const transformer = adapter['getFieldTransformerMap']().get(JSONArrayField.name);
    expect(transformer?.write?.(null)).toBeNull();
    expect(transformer?.write?.(undefined as any)).toBeUndefined();
    expect(transformer?.write?.(['a', 'b'])).toBe('["a","b"]');

    const whereCalls: [string, unknown][] = [];
    const fakeKnexQuery = {
      where(field: string, value: unknown) {
        whereCalls.push([field, value]);
        return fakeKnexQuery;
      },
      whereNull() {
        return fakeKnexQuery;
      },
    };
    adapter['applyFieldEqualityConjunctionWhereClause'](
      fakeKnexQuery as any,
      [
        { tableField: 'name', tableValue: 'a' },
        { tableField: 'name', tableValue: 'b' },
      ],
      [],
    );
    expect(whereCalls).toEqual([
      ['name', 'a'],
      ['name', 'b'],
    ]);
  });
});
