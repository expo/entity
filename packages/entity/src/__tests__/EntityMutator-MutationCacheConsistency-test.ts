import { describe, expect, test } from '@jest/globals';

import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityCompanionProvider } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { StringField, UUIDField } from '../EntityFields.ts';
import type { EntityTriggerMutationInfo } from '../EntityMutationInfo.ts';
import { EntityMutationType } from '../EntityMutationInfo.ts';
import { EntityNonTransactionalMutationTrigger } from '../EntityMutationTriggerConfiguration.ts';
import { EntityMutatorFactory } from '../EntityMutatorFactory.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { createUnitTestEntityCompanionProvider } from '../utils/__testfixtures__/createUnitTestEntityCompanionProvider.ts';

type BlahFields = {
  id: string;
};

class BlahEntityPrivacyPolicy extends EntityPrivacyPolicy<
  BlahFields,
  'id',
  ViewerContext,
  BlahEntity
> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<BlahFields, 'id', ViewerContext, BlahEntity>(),
  ];
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<BlahFields, 'id', ViewerContext, BlahEntity>(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<BlahFields, 'id', ViewerContext, BlahEntity>(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<BlahFields, 'id', ViewerContext, BlahEntity>(),
  ];
}

class BlahEntity extends Entity<BlahFields, 'id', ViewerContext> {
  static defineCompanionDefinition(): EntityCompanionDefinition<
    BlahFields,
    'id',
    ViewerContext,
    BlahEntity,
    BlahEntityPrivacyPolicy
  > {
    return {
      entityClass: BlahEntity,
      entityConfiguration: new EntityConfiguration<BlahFields, 'id'>({
        idField: 'id',
        tableName: 'blah_table',
        schema: {
          id: new UUIDField({
            columnName: 'id',
            cache: true,
          }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
      privacyPolicyClass: BlahEntityPrivacyPolicy,
      mutationTriggers: {
        afterCommit: [new TestNonTransactionalMutationTrigger()],
      },
    };
  }
}

class TestNonTransactionalMutationTrigger extends EntityNonTransactionalMutationTrigger<
  BlahFields,
  'id',
  ViewerContext,
  BlahEntity
> {
  async executeAsync(
    viewerContext: ViewerContext,
    entity: BlahEntity,
    mutationInfo: EntityTriggerMutationInfo<BlahFields, 'id', ViewerContext, BlahEntity>,
  ): Promise<void> {
    if (mutationInfo.type === EntityMutationType.DELETE) {
      const entityLoaded = await BlahEntity.loader(viewerContext).loadByIDNullableAsync(
        entity.getID(),
      );
      if (entityLoaded) {
        throw new Error(
          'should not have been able to re-load the entity after delete. this means the cache has not been cleared',
        );
      }
    }
  }
}

describe(EntityMutatorFactory, () => {
  test('cache consistency with post-commit callbacks', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);

    // put it in cache
    const entity = await BlahEntity.creator(viewerContext).createAsync();
    const entityLoaded = await BlahEntity.loader(viewerContext).loadByIDAsync(entity.getID());

    await BlahEntity.deleter(entityLoaded).deleteAsync();
  });

  test('update invalidates live cached unique key concurrently modified by another request', async () => {
    type UserFields = {
      id: string;
      email: string;
      name: string;
    };

    class UserPrivacyPolicy extends EntityPrivacyPolicy<
      UserFields,
      'id',
      ViewerContext,
      UserEntity
    > {
      protected override readonly createRules = [
        new AlwaysAllowPrivacyPolicyRule<UserFields, 'id', ViewerContext, UserEntity>(),
      ];
      protected override readonly readRules = [
        new AlwaysAllowPrivacyPolicyRule<UserFields, 'id', ViewerContext, UserEntity>(),
      ];
      protected override readonly updateRules = [
        new AlwaysAllowPrivacyPolicyRule<UserFields, 'id', ViewerContext, UserEntity>(),
      ];
      protected override readonly deleteRules = [
        new AlwaysAllowPrivacyPolicyRule<UserFields, 'id', ViewerContext, UserEntity>(),
      ];
    }

    const userConfig = new EntityConfiguration<UserFields, 'id'>({
      idField: 'id',
      tableName: 'concurrent_users',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        email: new StringField({ columnName: 'email', cache: true }),
        name: new StringField({ columnName: 'name' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    class UserEntity extends Entity<UserFields, 'id', ViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        UserFields,
        'id',
        ViewerContext,
        UserEntity,
        UserPrivacyPolicy
      > {
        return {
          entityClass: UserEntity,
          entityConfiguration: userConfig,
          privacyPolicyClass: UserPrivacyPolicy,
        };
      }
    }

    // Share database and cache adapters across requests (per-request EntityCompanionProvider)
    const req1Provider = createUnitTestEntityCompanionProvider();
    const sharedDbFlavors = req1Provider['databaseAdapterFlavors'];
    const sharedCacheFlavors = req1Provider['cacheAdapterFlavors'];
    const req2Provider = new EntityCompanionProvider(
      new NoOpEntityMetricsAdapter(),
      sharedDbFlavors,
      sharedCacheFlavors,
    );
    const req3Provider = new EntityCompanionProvider(
      new NoOpEntityMetricsAdapter(),
      sharedDbFlavors,
      sharedCacheFlavors,
    );

    const vc1 = new ViewerContext(req1Provider);
    const vc2 = new ViewerContext(req2Provider);
    const vc3 = new ViewerContext(req3Provider);

    const created = await UserEntity.creator(vc1)
      .setField('email', 'a@example.com')
      .setField('name', 'v1')
      .createAsync();

    // Both requests load the initial snapshot (email = a@example.com)
    const snap1 = await UserEntity.loader(vc1).loadByIDAsync(created.getID());
    const snap2 = await UserEntity.loader(vc2).loadByIDAsync(created.getID());

    // Request 1 updates email to b@example.com and caches email = b@example.com
    await UserEntity.updater(snap1).setField('email', 'b@example.com').updateAsync();
    const cachedByB = await UserEntity.loader(vc1).loadByFieldEqualingAsync(
      'email',
      'b@example.com',
    );
    expect(cachedByB?.getField('name')).toBe('v1');

    // Request 2 updates only name using its earlier snapshot (which still had email = a@example.com)
    await UserEntity.updater(snap2).setField('name', 'v2').updateAsync();

    // A fresh request loading by email = b@example.com must see updated name "v2", not stale "v1"
    const freshByB = await UserEntity.loader(vc3).loadByFieldEqualingAsync(
      'email',
      'b@example.com',
    );
    expect(freshByB?.getField('name')).toBe('v2');
  });
});
