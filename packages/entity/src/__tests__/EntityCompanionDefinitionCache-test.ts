import { describe, expect, it } from '@jest/globals';
import { v4 as uuidv4 } from 'uuid';

import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import {
  EntityCompanionDefinitionCache,
  EntityCompanionProvider,
} from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { EntityEdgeDeletionBehavior, EntityFieldDefinition } from '../EntityFieldDefinition.ts';
import { StringField, UUIDField } from '../EntityFields.ts';
import type {
  EntityTriggerMutationInfo,
  EntityValidatorMutationInfo,
} from '../EntityMutationInfo.ts';
import { EntityMutationTrigger } from '../EntityMutationTriggerConfiguration.ts';
import { EntityMutationValidator } from '../EntityMutationValidatorConfiguration.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import { PolymorphicEntityLoader } from '../PolymorphicEntityLoader.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { EntityInvalidFieldValueError } from '../errors/EntityInvalidFieldValueError.ts';
import { EntityNotAuthorizedError } from '../errors/EntityNotAuthorizedError.ts';
import type { IEntityMetricsAdapter } from '../metrics/IEntityMetricsAdapter.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import { PrivacyPolicyRule, RuleEvaluationResult } from '../rules/PrivacyPolicyRule.ts';
import { canViewerDeleteAsync } from '../utils/EntityPrivacyUtils.ts';
import { InMemoryFullCacheStubCacheAdapterProvider } from '../utils/__testfixtures__/StubCacheAdapter.ts';
import { StubDatabaseAdapterProvider } from '../utils/__testfixtures__/StubDatabaseAdapterProvider.ts';
import { StubQueryContextProvider } from '../utils/__testfixtures__/StubQueryContextProvider.ts';

class LowercaseTagField extends EntityFieldDefinition<string, false> {
  protected validateInputValueInternal(value: string): boolean {
    return typeof value === 'string' && value === value.toLowerCase();
  }
}

class TaggedViewerContext extends ViewerContext {
  constructor(
    entityCompanionProvider: EntityCompanionProvider,
    readonly label: string,
    readonly allowRead: boolean = true,
    readonly allowChildUpdate: boolean = true,
  ) {
    super(entityCompanionProvider);
  }
}

class AllowIfFlagRule extends PrivacyPolicyRule<any, any, TaggedViewerContext, any, any> {
  constructor(private readonly pickFlag: (viewer: TaggedViewerContext) => boolean) {
    super();
  }

  async evaluateAsync(viewerContext: TaggedViewerContext): Promise<RuleEvaluationResult> {
    return this.pickFlag(viewerContext) ? RuleEvaluationResult.ALLOW : RuleEvaluationResult.DENY;
  }
}

class AllowAllPolicy extends EntityPrivacyPolicy<any, any, TaggedViewerContext, any, any> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<any, any, any, any, any>(),
  ];
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<any, any, any, any, any>(),
  ];
  protected override readonly updateRules = [
    new AlwaysAllowPrivacyPolicyRule<any, any, any, any, any>(),
  ];
  protected override readonly deleteRules = [
    new AlwaysAllowPrivacyPolicyRule<any, any, any, any, any>(),
  ];
}

class ReadGatedPolicy extends EntityPrivacyPolicy<any, any, TaggedViewerContext, any, any> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<any, any, any, any, any>(),
  ];
  protected override readonly readRules = [new AllowIfFlagRule((viewer) => viewer.allowRead)];
}

class ChildUpdateGatedPolicy extends EntityPrivacyPolicy<any, any, TaggedViewerContext, any, any> {
  protected override readonly createRules = [
    new AlwaysAllowPrivacyPolicyRule<any, any, any, any, any>(),
  ];
  protected override readonly readRules = [
    new AlwaysAllowPrivacyPolicyRule<any, any, any, any, any>(),
  ];
  protected override readonly updateRules = [
    new AllowIfFlagRule((viewer) => viewer.allowChildUpdate),
  ];
}

function createProvider({
  definitionCache,
  metricsAdapter = new NoOpEntityMetricsAdapter(),
  globalAfterAll,
  includePostgres = true,
}: {
  definitionCache?: EntityCompanionDefinitionCache;
  metricsAdapter?: IEntityMetricsAdapter;
  globalAfterAll?: EntityMutationTrigger<any, any, any, any, any>[];
  includePostgres?: boolean;
} = {}): EntityCompanionProvider {
  const databaseAdapters = new Map();
  if (includePostgres) {
    databaseAdapters.set('postgres', {
      adapterProvider: new StubDatabaseAdapterProvider(),
      queryContextProvider: new StubQueryContextProvider(),
    });
  }
  return new EntityCompanionProvider(
    metricsAdapter,
    databaseAdapters,
    new Map([['redis', { cacheAdapterProvider: new InMemoryFullCacheStubCacheAdapterProvider() }]]),
    globalAfterAll ? { afterAll: globalAfterAll } : {},
    definitionCache ? { definitionCache } : undefined,
  );
}

describe(EntityCompanionDefinitionCache, () => {
  it('reuses cached definitions by class identity across providers, including stateless custom fields', async () => {
    type ItemFields = { id: string; tag: string };

    let definitionCalls = 0;
    let returnedDefinition:
      | EntityCompanionDefinition<ItemFields, 'id', TaggedViewerContext, ItemEntity, AllowAllPolicy>
      | undefined;
    class ItemEntity extends Entity<ItemFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ItemFields,
        'id',
        TaggedViewerContext,
        ItemEntity,
        AllowAllPolicy
      > {
        definitionCalls++;
        const definition: EntityCompanionDefinition<
          ItemFields,
          'id',
          TaggedViewerContext,
          ItemEntity,
          AllowAllPolicy
        > = {
          entityClass: ItemEntity,
          entityConfiguration: new EntityConfiguration<ItemFields, 'id'>({
            idField: 'id',
            tableName: 'cached_items',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              tag: new LowercaseTagField({ columnName: 'tag' }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
          privacyPolicyClass: AllowAllPolicy,
        };
        returnedDefinition ??= definition;
        return definition;
      }
    }

    const cacheA = new EntityCompanionDefinitionCache();
    const provider1 = createProvider({ definitionCache: cacheA });
    const provider2 = createProvider({ definitionCache: cacheA });

    const companion1 = provider1.getCompanionForEntity(ItemEntity);
    expect(provider1.getCompanionForEntity(ItemEntity)).toBe(companion1);
    const companion2 = provider2.getCompanionForEntity(ItemEntity);

    expect(definitionCalls).toBe(1);
    expect(companion2).not.toBe(companion1);
    expect(companion1.entityCompanionDefinition).toBe(returnedDefinition);
    expect(companion2.entityCompanionDefinition).toBe(returnedDefinition);
    expect(companion2.entityCompanionDefinition.entityConfiguration).toBe(
      companion1.entityCompanionDefinition.entityConfiguration,
    );

    // Custom stateless field validation still runs on cached definitions
    const vc2 = new TaggedViewerContext(provider2, 'req-2');
    const created = await ItemEntity.creator(vc2).setField('tag', 'valid-tag').createAsync();
    expect(created.getField('tag')).toBe('valid-tag');
    await expect(ItemEntity.creator(vc2).setField('tag', 'INVALID').createAsync()).rejects.toThrow(
      EntityInvalidFieldValueError,
    );

    // Separate cache and default (uncached) providers each call defineCompanionDefinition()
    const cacheB = new EntityCompanionDefinitionCache();
    const companionOtherCache = createProvider({ definitionCache: cacheB }).getCompanionForEntity(
      ItemEntity,
    );
    expect(definitionCalls).toBe(2);
    expect(companionOtherCache.entityCompanionDefinition).not.toBe(
      companion1.entityCompanionDefinition,
    );

    createProvider().getCompanionForEntity(ItemEntity);
    createProvider().getCompanionForEntity(ItemEntity);
    expect(definitionCalls).toBe(4);

    // Distinct constructors with the same class name never alias in the cache
    const createSameNameClass = (tableName: string): typeof ItemEntity => {
      const NamedEntity = class SameNameEntity extends Entity<
        ItemFields,
        'id',
        TaggedViewerContext
      > {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          ItemFields,
          'id',
          TaggedViewerContext,
          SameNameEntity,
          AllowAllPolicy
        > {
          return {
            entityClass: NamedEntity,
            entityConfiguration: new EntityConfiguration<ItemFields, 'id'>({
              idField: 'id',
              tableName,
              schema: {
                id: new UUIDField({ columnName: 'id', cache: true }),
                tag: new LowercaseTagField({ columnName: 'tag' }),
              },
              databaseAdapterFlavor: 'postgres',
              cacheAdapterFlavor: 'redis',
            }),
            privacyPolicyClass: AllowAllPolicy,
          };
        }
      };
      return NamedEntity;
    };

    const SameOne = createSameNameClass('same_name_one');
    const SameTwo = createSameNameClass('same_name_two');
    expect(SameOne.name).toBe(SameTwo.name);

    const cOne = provider1.getCompanionForEntity(SameOne);
    const cTwo = provider1.getCompanionForEntity(SameTwo);
    expect(cOne.entityCompanionDefinition.entityClass).toBe(SameOne);
    expect(cTwo.entityCompanionDefinition.entityClass).toBe(SameTwo);
    expect(cOne.entityCompanionDefinition.entityConfiguration.tableName).toBe('same_name_one');
    expect(cTwo.entityCompanionDefinition.entityConfiguration.tableName).toBe('same_name_two');
  });

  it('isolates companions, policies, coordinators, DataLoaders, and metrics per provider while applying shared selected fields', async () => {
    type SecretFields = { id: string; publicLabel: string; hiddenSecret: string };
    type PublicSelectedFields = 'id' | 'publicLabel';

    class PublicEntity extends Entity<
      SecretFields,
      'id',
      TaggedViewerContext,
      PublicSelectedFields
    > {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SecretFields,
        'id',
        TaggedViewerContext,
        PublicEntity,
        ReadGatedPolicy,
        PublicSelectedFields
      > {
        return {
          entityClass: PublicEntity,
          entityConfiguration: new EntityConfiguration<SecretFields, 'id'>({
            idField: 'id',
            tableName: 'isolated_secrets',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              publicLabel: new StringField({ columnName: 'public_label' }),
              hiddenSecret: new StringField({ columnName: 'hidden_secret' }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
          privacyPolicyClass: ReadGatedPolicy,
          entitySelectedFields: ['id', 'publicLabel'],
        };
      }
    }

    class CountingMetricsAdapter extends NoOpEntityMetricsAdapter {
      loadEvents = 0;
      override logDataManagerLoadEvent(): void {
        this.loadEvents++;
      }
    }

    const cache = new EntityCompanionDefinitionCache();
    const metrics1 = new CountingMetricsAdapter();
    const metrics2 = new CountingMetricsAdapter();
    const provider1 = createProvider({ definitionCache: cache, metricsAdapter: metrics1 });
    const provider2 = createProvider({ definitionCache: cache, metricsAdapter: metrics2 });

    const companion1 = provider1.getCompanionForEntity(PublicEntity);
    const companion2 = provider2.getCompanionForEntity(PublicEntity);

    expect(companion1.entityCompanionDefinition).toBe(companion2.entityCompanionDefinition);
    expect(companion1).not.toBe(companion2);
    expect(companion1.privacyPolicy).not.toBe(companion2.privacyPolicy);
    expect(companion1.tableDataCoordinator).not.toBe(companion2.tableDataCoordinator);
    expect(companion1.tableDataCoordinator.dataManager).not.toBe(
      companion2.tableDataCoordinator.dataManager,
    );
    expect(companion1.getLoaderFactory()).not.toBe(companion2.getLoaderFactory());
    expect(companion1.getQueryContextProvider()).not.toBe(companion2.getQueryContextProvider());
    expect(companion1.getMetricsAdapter()).toBe(metrics1);
    expect(companion2.getMetricsAdapter()).toBe(metrics2);

    // Seed the same row ID with different data in each provider's isolated backing store
    const sharedId = uuidv4();
    await companion1.tableDataCoordinator.databaseAdapter.insertAsync(
      companion1.getQueryContextProvider().getQueryContext(),
      { id: sharedId, publicLabel: 'store-1', hiddenSecret: 'secret-1' },
    );
    await companion2.tableDataCoordinator.databaseAdapter.insertAsync(
      companion2.getQueryContextProvider().getQueryContext(),
      { id: sharedId, publicLabel: 'store-2', hiddenSecret: 'secret-2' },
    );

    const vc1 = new TaggedViewerContext(provider1, 'req-1', true);
    const vc2Allowed = new TaggedViewerContext(provider2, 'req-2-allow', true);
    const vc2Denied = new TaggedViewerContext(provider2, 'req-2-deny', false);

    const [loaded1, loaded2, denied2] = await Promise.all([
      PublicEntity.loader(vc1).loadByIDAsync(sharedId),
      PublicEntity.loader(vc2Allowed).loadByIDAsync(sharedId),
      PublicEntity.loaderWithAuthorizationResults(vc2Denied).loadByIDAsync(sharedId),
    ]);

    expect(loaded1.getField('publicLabel')).toBe('store-1');
    expect(loaded2.getField('publicLabel')).toBe('store-2');
    expect(denied2.ok).toBe(false);
    expect(denied2.reason).toBeInstanceOf(EntityNotAuthorizedError);

    // Selected fields omit hidden columns on both miss and cache-hit providers while full rows retain them
    expect(loaded1.getAllFields()).toEqual({ id: sharedId, publicLabel: 'store-1' });
    expect(loaded2.getAllFields()).toEqual({ id: sharedId, publicLabel: 'store-2' });
    expect(loaded1.getAllDatabaseFields().hiddenSecret).toBe('secret-1');
    expect(loaded2.getAllDatabaseFields().hiddenSecret).toBe('secret-2');
    const provider1CountBeforeExtraRead = metrics1.loadEvents;
    const provider2CountBeforeExtraRead = metrics2.loadEvents;
    expect(provider1CountBeforeExtraRead).toBeGreaterThan(0);
    expect(provider2CountBeforeExtraRead).toBeGreaterThan(0);

    // A follow-up read on provider1 increments only provider1's metrics adapter
    await PublicEntity.loader(vc1).loadByIDAsync(sharedId);
    expect(metrics1.loadEvents).toBeGreaterThan(provider1CountBeforeExtraRead);
    expect(metrics2.loadEvents).toBe(provider2CountBeforeExtraRead);
  });

  it('supports overlapping stateless validators and triggers while keeping mutator factories lazy and provider-local', async () => {
    type OrderFields = { id: string; code: string };

    const events: string[] = [];
    let releaseFirstValidator!: () => void;
    const firstValidatorGate = new Promise<void>((resolve) => {
      releaseFirstValidator = resolve;
    });
    let markFirstValidatorEntered!: () => void;
    const firstValidatorEntered = new Promise<void>((resolve) => {
      markFirstValidatorEntered = resolve;
    });
    let releaseTriggerB!: () => void;
    const triggerBGate = new Promise<void>((resolve) => {
      releaseTriggerB = resolve;
    });
    let markTriggerBEntered!: () => void;
    const triggerBEntered = new Promise<void>((resolve) => {
      markTriggerBEntered = resolve;
    });

    class StatelessOrderValidator extends EntityMutationValidator<
      OrderFields,
      'id',
      TaggedViewerContext,
      OrderEntity
    > {
      async executeAsync(
        viewerContext: TaggedViewerContext,
        _queryContext: EntityTransactionalQueryContext,
        entity: OrderEntity,
        _mutationInfo: EntityValidatorMutationInfo<
          OrderFields,
          'id',
          TaggedViewerContext,
          OrderEntity
        >,
      ): Promise<void> {
        const code = entity.getField('code');
        events.push(`validate-start:${viewerContext.label}:${code}`);
        if (code === 'reject-me') {
          throw new Error(`Rejected ${code}`);
        }
        if (viewerContext.label === 'req-A') {
          markFirstValidatorEntered();
          await firstValidatorGate;
        }
        events.push(`validate-end:${viewerContext.label}:${code}`);
      }
    }

    class StatelessOrderTrigger extends EntityMutationTrigger<
      OrderFields,
      'id',
      TaggedViewerContext,
      OrderEntity
    > {
      async executeAsync(
        viewerContext: TaggedViewerContext,
        _queryContext: EntityTransactionalQueryContext,
        entity: OrderEntity,
        _mutationInfo: EntityTriggerMutationInfo<
          OrderFields,
          'id',
          TaggedViewerContext,
          OrderEntity
        >,
      ): Promise<void> {
        const code = entity.getField('code');
        events.push(`entity-trigger-start:${viewerContext.label}:${code}`);
        if (viewerContext.label === 'req-B') {
          markTriggerBEntered();
          await triggerBGate;
        }
        events.push(`entity-trigger-end:${viewerContext.label}:${code}`);
      }
    }

    class ProviderGlobalTrigger extends EntityMutationTrigger<any, any, any, any, any> {
      constructor(private readonly providerLabel: string) {
        super();
      }

      async executeAsync(
        viewerContext: TaggedViewerContext,
        _queryContext: EntityTransactionalQueryContext,
        entity: OrderEntity,
      ): Promise<void> {
        events.push(
          `global-trigger:${this.providerLabel}:${viewerContext.label}:${entity.getField('code')}`,
        );
      }
    }

    let definitionCalls = 0;
    class OrderEntity extends Entity<OrderFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        OrderFields,
        'id',
        TaggedViewerContext,
        OrderEntity,
        AllowAllPolicy
      > {
        definitionCalls++;
        return {
          entityClass: OrderEntity,
          entityConfiguration: new EntityConfiguration<OrderFields, 'id'>({
            idField: 'id',
            tableName: 'cached_orders',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              code: new StringField({ columnName: 'code' }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
          privacyPolicyClass: AllowAllPolicy,
          mutationValidators: { beforeCreateAndUpdate: [new StatelessOrderValidator()] },
          mutationTriggers: { afterAll: [new StatelessOrderTrigger()] },
        };
      }
    }

    const cache = new EntityCompanionDefinitionCache();

    // Read-only request warms definition cache without constructing a mutator factory or running hooks
    const readProvider = createProvider({
      definitionCache: cache,
      globalAfterAll: [new ProviderGlobalTrigger('read-only')],
    });
    const readVc = new TaggedViewerContext(readProvider, 'read');
    expect(await OrderEntity.loader(readVc).loadByIDNullableAsync(uuidv4())).toBeNull();
    expect(definitionCalls).toBe(1);
    expect(readProvider.getCompanionForEntity(OrderEntity)['entityMutatorFactory']).toBeNull();
    expect(events).toEqual([]);

    // Overlap two mutations across two providers sharing one cached validator and entity trigger
    const providerA = createProvider({
      definitionCache: cache,
      globalAfterAll: [new ProviderGlobalTrigger('provider-A')],
    });
    const providerB = createProvider({
      definitionCache: cache,
      globalAfterAll: [new ProviderGlobalTrigger('provider-B')],
    });
    const vcA = new TaggedViewerContext(providerA, 'req-A');
    const vcB = new TaggedViewerContext(providerB, 'req-B');

    const createAPromise = OrderEntity.creator(vcA).setField('code', 'A-1').createAsync();
    await firstValidatorEntered;

    await expect(
      OrderEntity.creator(vcB).setField('code', 'reject-me').createAsync(),
    ).rejects.toThrow('Rejected reject-me');
    const createBPromise = OrderEntity.creator(vcB).setField('code', 'B-1').createAsync();
    await triggerBEntered;

    // Release A's validator while B is paused inside the shared entity trigger so both triggers overlap
    releaseFirstValidator();
    const orderA = await createAPromise;
    expect(orderA.getField('code')).toBe('A-1');

    releaseTriggerB();
    const orderB = await createBPromise;
    expect(orderB.getField('code')).toBe('B-1');

    expect(definitionCalls).toBe(1);
    expect(providerA.getCompanionForEntity(OrderEntity).getMutatorFactory()).not.toBe(
      providerB.getCompanionForEntity(OrderEntity).getMutatorFactory(),
    );
    // afterAll triggers start in entity-then-global order and settle via Promise.allSettled, so
    // req-B's global trigger starts while req-B's entity trigger is paused and overlapped by req-A
    expect(events).toEqual([
      'validate-start:req-A:A-1',
      'validate-start:req-B:reject-me',
      'validate-start:req-B:B-1',
      'validate-end:req-B:B-1',
      'entity-trigger-start:req-B:B-1',
      'global-trigger:provider-B:req-B:B-1',
      'validate-end:req-A:A-1',
      'entity-trigger-start:req-A:A-1',
      'entity-trigger-end:req-A:A-1',
      'global-trigger:provider-A:req-A:A-1',
      'entity-trigger-end:req-B:B-1',
    ]);
  });

  it('preserves exact EntityConfiguration identity for PolymorphicEntityLoader and cascading deletes', async () => {
    type ActorFields = { id: string; kind: 'user' | 'bot'; displayName: string };
    type ChildFields = { id: string; actorId: string | null };

    class UserActorEntity extends Entity<
      ActorFields,
      'id',
      TaggedViewerContext,
      'id' | 'kind' | 'displayName'
    > {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ActorFields,
        'id',
        TaggedViewerContext,
        UserActorEntity,
        AllowAllPolicy,
        'id' | 'kind' | 'displayName'
      > {
        return {
          entityClass: UserActorEntity,
          entityConfiguration: sharedActorConfig,
          privacyPolicyClass: AllowAllPolicy,
          entitySelectedFields: ['id', 'kind', 'displayName'],
        };
      }
    }

    class BotActorEntity extends Entity<ActorFields, 'id', TaggedViewerContext, 'id' | 'kind'> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ActorFields,
        'id',
        TaggedViewerContext,
        BotActorEntity,
        AllowAllPolicy,
        'id' | 'kind'
      > {
        return {
          entityClass: BotActorEntity,
          entityConfiguration: sharedActorConfig,
          privacyPolicyClass: AllowAllPolicy,
          entitySelectedFields: ['id', 'kind'],
        };
      }
    }

    class DistinctConfigActorEntity extends Entity<ActorFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ActorFields,
        'id',
        TaggedViewerContext,
        DistinctConfigActorEntity,
        AllowAllPolicy
      > {
        return {
          entityClass: DistinctConfigActorEntity,
          entityConfiguration: new EntityConfiguration<ActorFields, 'id'>({
            idField: 'id',
            tableName: 'shared_poly_actors',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              kind: new StringField({ columnName: 'kind' }),
              displayName: new StringField({ columnName: 'display_name' }),
            },
            inboundEdges: [ActorChildEntity],
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }

    class ActorChildEntity extends Entity<ChildFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ChildFields,
        'id',
        TaggedViewerContext,
        ActorChildEntity,
        ChildUpdateGatedPolicy
      > {
        return {
          entityClass: ActorChildEntity,
          entityConfiguration: new EntityConfiguration<ChildFields, 'id'>({
            idField: 'id',
            tableName: 'shared_poly_actor_children',
            schema: {
              id: new UUIDField({ columnName: 'id', cache: true }),
              actorId: new UUIDField({
                columnName: 'actor_id',
                association: {
                  associatedEntityClass: UserActorEntity,
                  edgeDeletionBehavior: EntityEdgeDeletionBehavior.SET_NULL,
                },
              }),
            },
            databaseAdapterFlavor: 'postgres',
            cacheAdapterFlavor: 'redis',
          }),
          privacyPolicyClass: ChildUpdateGatedPolicy,
        };
      }
    }

    const sharedActorConfig = new EntityConfiguration<ActorFields, 'id'>({
      idField: 'id',
      tableName: 'shared_poly_actors',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        kind: new StringField({ columnName: 'kind' }),
        displayName: new StringField({ columnName: 'display_name' }),
      },
      inboundEdges: [ActorChildEntity],
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });

    const ActorLoader = PolymorphicEntityLoader.byField('kind', () => ({
      user: UserActorEntity,
      bot: BotActorEntity,
    }));
    const SingleUserPolyLoader = PolymorphicEntityLoader.byField('kind', () => ({
      user: UserActorEntity,
    }));

    const cache = new EntityCompanionDefinitionCache();

    // Warm siblings in opposite orders across providers and verify literal config identity
    const provider1 = createProvider({ definitionCache: cache });
    const provider2 = createProvider({ definitionCache: cache });

    expect(
      provider1.getCompanionForEntity(UserActorEntity).entityCompanionDefinition
        .entityConfiguration,
    ).toBe(sharedActorConfig);
    expect(
      provider2.getCompanionForEntity(BotActorEntity).entityCompanionDefinition.entityConfiguration,
    ).toBe(sharedActorConfig);
    expect(
      provider1.getCompanionForEntity(BotActorEntity).entityCompanionDefinition.entityConfiguration,
    ).toBe(sharedActorConfig);
    expect(
      provider2.getCompanionForEntity(UserActorEntity).entityCompanionDefinition
        .entityConfiguration,
    ).toBe(sharedActorConfig);

    const vc1 = new TaggedViewerContext(provider1, 'p1');
    const createdUser = await UserActorEntity.creator(vc1)
      .setField('kind', 'user')
      .setField('displayName', 'Alice')
      .createAsync();
    const createdBot = await BotActorEntity.creator(vc1).setField('kind', 'bot').createAsync();

    const loaded = await ActorLoader.loader(vc1).loadManyByIDsAsync([
      createdUser.getID(),
      createdBot.getID(),
    ]);
    expect(loaded.get(createdUser.getID())).toBeInstanceOf(UserActorEntity);
    expect(loaded.get(createdBot.getID())).toBeInstanceOf(BotActorEntity);

    // Pre-opening the table with a distinct EntityConfiguration rejects polymorphic dispatch before I/O
    const mismatchedProvider = createProvider({ definitionCache: cache });
    mismatchedProvider.getCompanionForEntity(DistinctConfigActorEntity);
    const mismatchedVc = new TaggedViewerContext(mismatchedProvider, 'mismatched');
    expect(() => SingleUserPolyLoader.loader(mismatchedVc)).toThrow(
      'to share the same EntityConfiguration instance',
    );

    // Child references UserActorEntity with SET_NULL; deleting via BotActorEntity follows the shared config
    const child = await ActorChildEntity.creator(vc1)
      .setField('actorId', createdBot.getID())
      .createAsync();

    const vc1NoChildUpdate = new TaggedViewerContext(provider1, 'p1-deny', true, false);
    const botAsDeniedViewer = await BotActorEntity.loader(vc1NoChildUpdate).loadByIDAsync(
      createdBot.getID(),
    );
    expect(await canViewerDeleteAsync(BotActorEntity, botAsDeniedViewer)).toBe(false);

    expect(await canViewerDeleteAsync(BotActorEntity, createdBot)).toBe(true);
    await BotActorEntity.deleter(createdBot).deleteAsync();
    const reloadedChild = await ActorChildEntity.loader(vc1).loadByIDAsync(child.getID());
    expect(reloadedChild.getField('actorId')).toBeNull();

    // A sibling with a distinct EntityConfiguration skips the edge in both preflight and delete
    const distinctProvider = createProvider({ definitionCache: cache });
    const distinctVc = new TaggedViewerContext(distinctProvider, 'distinct');
    const distinctVcNoChildUpdate = new TaggedViewerContext(
      distinctProvider,
      'distinct-deny',
      true,
      false,
    );
    const user2 = await UserActorEntity.creator(distinctVc)
      .setField('kind', 'user')
      .setField('displayName', 'Bob')
      .createAsync();
    const child2 = await ActorChildEntity.creator(distinctVc)
      .setField('actorId', user2.getID())
      .createAsync();
    const distinctViewAsDeniedViewer = await DistinctConfigActorEntity.loader(
      distinctVcNoChildUpdate,
    ).loadByIDAsync(user2.getID());
    expect(await canViewerDeleteAsync(DistinctConfigActorEntity, distinctViewAsDeniedViewer)).toBe(
      true,
    );
    const distinctViewOfUser2 = await DistinctConfigActorEntity.loader(distinctVc).loadByIDAsync(
      user2.getID(),
    );
    await DistinctConfigActorEntity.deleter(distinctViewOfUser2).deleteAsync();
    const reloadedChild2 = await ActorChildEntity.loader(distinctVc).loadByIDAsync(child2.getID());
    expect(reloadedChild2.getField('actorId')).toBe(user2.getID());
  });

  it('handles throwing definitions, mismatched classes, recursion cycles, and adapter/policy failures cleanly', () => {
    type SimpleFields = { id: string };

    const makeConfig = (tableName: string): EntityConfiguration<SimpleFields, 'id'> =>
      new EntityConfiguration<SimpleFields, 'id'>({
        idField: 'id',
        tableName,
        schema: { id: new UUIDField({ columnName: 'id', cache: true }) },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

    const cache = new EntityCompanionDefinitionCache();
    const provider1 = createProvider({ definitionCache: cache });
    const provider2 = createProvider({ definitionCache: cache });

    // 1. Throwing definition leaves nothing cached and succeeds on retry
    let failFirst = true;
    let flakyCalls = 0;
    class FlakyEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        FlakyEntity,
        AllowAllPolicy
      > {
        flakyCalls++;
        if (failFirst) {
          failFirst = false;
          throw new Error('transient definition failure');
        }
        return {
          entityClass: FlakyEntity,
          entityConfiguration: makeConfig('flaky_table'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }

    expect(() => provider1.getCompanionForEntity(FlakyEntity)).toThrow(
      'transient definition failure',
    );
    const flakyCompanion = provider1.getCompanionForEntity(FlakyEntity);
    expect(provider2.getCompanionForEntity(FlakyEntity).entityCompanionDefinition).toBe(
      flakyCompanion.entityCompanionDefinition,
    );
    expect(flakyCalls).toBe(2);

    // 2. Wrong entityClass in returned definition fails fast, leaves nothing cached, and succeeds once fixed
    class OtherEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        OtherEntity,
        AllowAllPolicy
      > {
        return {
          entityClass: OtherEntity,
          entityConfiguration: makeConfig('other_table'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }

    let returnWrongClass = true;
    class MismatchedEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        MismatchedEntity,
        AllowAllPolicy
      > {
        return {
          entityClass: returnWrongClass ? OtherEntity : MismatchedEntity,
          entityConfiguration: makeConfig('mismatched_table'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }

    expect(() => provider1.getCompanionForEntity(MismatchedEntity)).toThrow(
      'The definition for MismatchedEntity names another class. Return the requested class as entityClass.',
    );
    returnWrongClass = false;
    expect(
      provider1.getCompanionForEntity(MismatchedEntity).entityCompanionDefinition.entityClass,
    ).toBe(MismatchedEntity);

    // 3. Direct self-recursion and cross-provider mutual recursion throw and clean up pending slots
    let selfRecurse = true;
    class SelfCycleEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        SelfCycleEntity,
        AllowAllPolicy
      > {
        if (selfRecurse) {
          provider1.getCompanionForEntity(SelfCycleEntity);
        }
        return {
          entityClass: SelfCycleEntity,
          entityConfiguration: makeConfig('self_cycle'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }
    expect(() => provider1.getCompanionForEntity(SelfCycleEntity)).toThrow(
      'Recursive definition of SelfCycleEntity. Remove the lookup cycle in defineCompanionDefinition().',
    );
    selfRecurse = false;
    expect(
      provider1.getCompanionForEntity(SelfCycleEntity).entityCompanionDefinition.entityClass,
    ).toBe(SelfCycleEntity);

    let recurseA = true;
    let recurseB = true;
    class CycleAEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        CycleAEntity,
        AllowAllPolicy
      > {
        if (recurseA) {
          provider2.getCompanionForEntity(CycleBEntity);
        }
        return {
          entityClass: CycleAEntity,
          entityConfiguration: makeConfig('cycle_a'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }
    class CycleBEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        CycleBEntity,
        AllowAllPolicy
      > {
        // Re-enter CycleAEntity through provider2 (not provider1) to prove the guard is cache-wide
        if (recurseB) {
          provider2.getCompanionForEntity(CycleAEntity);
        }
        return {
          entityClass: CycleBEntity,
          entityConfiguration: makeConfig('cycle_b'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }

    expect(() => provider1.getCompanionForEntity(CycleAEntity)).toThrow(
      'Recursive definition of CycleAEntity. Remove the lookup cycle in defineCompanionDefinition().',
    );
    recurseA = false;
    recurseB = false;
    expect(
      provider1.getCompanionForEntity(CycleAEntity).entityCompanionDefinition.entityClass,
    ).toBe(CycleAEntity);
    expect(
      provider2.getCompanionForEntity(CycleBEntity).entityCompanionDefinition.entityClass,
    ).toBe(CycleBEntity);

    // 4. Acyclic nested lookup (Outer -> Inner) preserves Inner's cached definition even if Outer throws
    let innerCalls = 0;
    class InnerEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        InnerEntity,
        AllowAllPolicy
      > {
        innerCalls++;
        return {
          entityClass: InnerEntity,
          entityConfiguration: makeConfig('inner_table'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }
    let outerShouldThrow = true;
    class OuterEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        OuterEntity,
        AllowAllPolicy
      > {
        provider2.getCompanionForEntity(InnerEntity);
        if (outerShouldThrow) {
          outerShouldThrow = false;
          throw new Error('outer failed after inner succeeded');
        }
        return {
          entityClass: OuterEntity,
          entityConfiguration: makeConfig('outer_table'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }

    expect(() => provider1.getCompanionForEntity(OuterEntity)).toThrow(
      'outer failed after inner succeeded',
    );
    expect(innerCalls).toBe(1);
    provider1.getCompanionForEntity(InnerEntity);
    expect(innerCalls).toBe(1);
    expect(provider1.getCompanionForEntity(OuterEntity).entityCompanionDefinition.entityClass).toBe(
      OuterEntity,
    );
    expect(innerCalls).toBe(1);

    // 5. Missing adapter flavor leaves a valid shared definition cached (reused by working providers)
    let adapterTestDefCalls = 0;
    class AdapterRetryEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        AdapterRetryEntity,
        AllowAllPolicy
      > {
        adapterTestDefCalls++;
        return {
          entityClass: AdapterRetryEntity,
          entityConfiguration: makeConfig('adapter_retry'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }

    const brokenCachedProvider = createProvider({ definitionCache: cache, includePostgres: false });
    expect(() => brokenCachedProvider.getCompanionForEntity(AdapterRetryEntity)).toThrow(
      'No database adapter configuration found for flavor: postgres',
    );
    expect(adapterTestDefCalls).toBe(1);

    provider1.getCompanionForEntity(AdapterRetryEntity);
    expect(adapterTestDefCalls).toBe(1);

    const brokenUncachedProvider = createProvider({ includePostgres: false });
    expect(() => brokenUncachedProvider.getCompanionForEntity(AdapterRetryEntity)).toThrow(
      'No database adapter configuration found for flavor: postgres',
    );
    expect(adapterTestDefCalls).toBe(2);
    createProvider().getCompanionForEntity(AdapterRetryEntity);
    expect(adapterTestDefCalls).toBe(3);

    // 6. A policy constructor throwing once leaves the provider's coordinator reusable on retry
    let failPolicyOnce = true;
    let policyCalls = 0;
    class FlakyPolicy extends AllowAllPolicy {
      constructor() {
        super();
        policyCalls++;
        if (failPolicyOnce) {
          failPolicyOnce = false;
          throw new Error('policy boom');
        }
      }
    }
    let flakyPolicyDefCalls = 0;
    class FlakyPolicyEntity extends Entity<SimpleFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        SimpleFields,
        'id',
        TaggedViewerContext,
        FlakyPolicyEntity,
        FlakyPolicy
      > {
        flakyPolicyDefCalls++;
        return {
          entityClass: FlakyPolicyEntity,
          entityConfiguration: makeConfig('flaky_policy_table'),
          privacyPolicyClass: FlakyPolicy,
        };
      }
    }

    const policyProvider = createProvider({ definitionCache: cache });
    expect(() => policyProvider.getCompanionForEntity(FlakyPolicyEntity)).toThrow('policy boom');
    expect(flakyPolicyDefCalls).toBe(1);
    expect(policyCalls).toBe(1);
    const coordinatorBeforeRetry = policyProvider['tableDataCoordinatorMap'].get(
      'postgres\0redis\0flaky_policy_table',
    );
    expect(coordinatorBeforeRetry).toBeDefined();

    const recoveredCompanion = policyProvider.getCompanionForEntity(FlakyPolicyEntity);
    expect(flakyPolicyDefCalls).toBe(1);
    expect(policyCalls).toBe(2);
    expect(recoveredCompanion.tableDataCoordinator).toBe(coordinatorBeforeRetry);
  });

  it('creates fresh definitions per provider for classes setting mustBeScopedToProvider while caching other classes', async () => {
    type ScopedFields = { id: string; value: string };

    const makeConfig = (tableName: string): EntityConfiguration<ScopedFields, 'id'> =>
      new EntityConfiguration<ScopedFields, 'id'>({
        idField: 'id',
        tableName,
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          value: new StringField({ columnName: 'value' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

    class StatefulCounterValidator extends EntityMutationValidator<
      ScopedFields,
      'id',
      TaggedViewerContext,
      ScopedEntity
    > {
      calls = 0;

      async executeAsync(): Promise<void> {
        this.calls++;
      }
    }

    let scopedDefCalls = 0;
    let cachedPeerDefCalls = 0;
    let dynamicScoped = true;
    let dynamicDefCalls = 0;
    let mismatchedDefCalls = 0;
    let returnMismatched = true;

    class ScopedEntity extends Entity<ScopedFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ScopedFields,
        'id',
        TaggedViewerContext,
        ScopedEntity,
        AllowAllPolicy
      > {
        scopedDefCalls++;
        return {
          entityClass: ScopedEntity,
          entityConfiguration: makeConfig('scoped_table'),
          privacyPolicyClass: AllowAllPolicy,
          mutationValidators: { beforeCreateAndUpdate: [new StatefulCounterValidator()] },
          mustBeScopedToProvider: true,
        };
      }
    }

    class CachedPeerEntity extends Entity<ScopedFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ScopedFields,
        'id',
        TaggedViewerContext,
        CachedPeerEntity,
        AllowAllPolicy
      > {
        cachedPeerDefCalls++;
        return {
          entityClass: CachedPeerEntity,
          entityConfiguration: makeConfig('cached_peer_table'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }

    class DynamicTransitionEntity extends Entity<ScopedFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ScopedFields,
        'id',
        TaggedViewerContext,
        DynamicTransitionEntity,
        AllowAllPolicy
      > {
        dynamicDefCalls++;
        return {
          entityClass: DynamicTransitionEntity,
          entityConfiguration: makeConfig('dynamic_transition_table'),
          privacyPolicyClass: AllowAllPolicy,
          mustBeScopedToProvider: dynamicScoped,
        };
      }
    }

    class MismatchedScopedEntity extends Entity<ScopedFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ScopedFields,
        'id',
        TaggedViewerContext,
        MismatchedScopedEntity,
        AllowAllPolicy
      > {
        mismatchedDefCalls++;
        return {
          entityClass: returnMismatched ? CachedPeerEntity : MismatchedScopedEntity,
          entityConfiguration: makeConfig('mismatched_scoped_table'),
          privacyPolicyClass: AllowAllPolicy,
          mustBeScopedToProvider: true,
        };
      }
    }

    const cache = new EntityCompanionDefinitionCache();
    const provider1 = createProvider({ definitionCache: cache });
    const provider2 = createProvider({ definitionCache: cache });
    const provider3 = createProvider({ definitionCache: cache });

    // Within one provider, the companion (and its scoped definition) is still reused
    const scoped1 = provider1.getCompanionForEntity(ScopedEntity);
    expect(provider1.getCompanionForEntity(ScopedEntity)).toBe(scoped1);
    expect(scopedDefCalls).toBe(1);

    // Across providers sharing the cache, ScopedEntity gets a fresh definition each time
    const scoped2 = provider2.getCompanionForEntity(ScopedEntity);
    expect(scopedDefCalls).toBe(2);
    expect(scoped1.entityCompanionDefinition).not.toBe(scoped2.entityCompanionDefinition);
    expect(scoped1.entityCompanionDefinition.entityConfiguration).not.toBe(
      scoped2.entityCompanionDefinition.entityConfiguration,
    );

    // Stateful validator mutating `this.calls` stays isolated per provider
    const vc1 = new TaggedViewerContext(provider1, 'scoped-1');
    const vc2 = new TaggedViewerContext(provider2, 'scoped-2');
    await ScopedEntity.creator(vc1).setField('value', 'v1').createAsync();
    await ScopedEntity.creator(vc2).setField('value', 'v2').createAsync();
    const v1 = scoped1.entityCompanionDefinition.mutationValidators!
      .beforeCreateAndUpdate![0] as StatefulCounterValidator;
    const v2 = scoped2.entityCompanionDefinition.mutationValidators!
      .beforeCreateAndUpdate![0] as StatefulCounterValidator;
    expect(v1).not.toBe(v2);
    expect(v1.calls).toBe(1);
    expect(v2.calls).toBe(1);

    // Other classes sharing the same providers and cache remain cached
    const peer1 = provider1.getCompanionForEntity(CachedPeerEntity);
    const peer2 = provider2.getCompanionForEntity(CachedPeerEntity);
    expect(cachedPeerDefCalls).toBe(1);
    expect(peer1.entityCompanionDefinition).toBe(peer2.entityCompanionDefinition);

    // Transitioning from mustBeScopedToProvider: true to false caches from that point forward
    const dyn1 = provider1.getCompanionForEntity(DynamicTransitionEntity);
    expect(dynamicDefCalls).toBe(1);
    dynamicScoped = false;
    const dyn2 = provider2.getCompanionForEntity(DynamicTransitionEntity);
    const dyn3 = provider3.getCompanionForEntity(DynamicTransitionEntity);
    expect(dynamicDefCalls).toBe(2);
    expect(dyn1.entityCompanionDefinition).not.toBe(dyn2.entityCompanionDefinition);
    expect(dyn2.entityCompanionDefinition).toBe(dyn3.entityCompanionDefinition);
    expect(provider1.getCompanionForEntity(DynamicTransitionEntity)).toBe(dyn1);

    // Mismatched entityClass still throws even when mustBeScopedToProvider: true, and remains retryable
    expect(() => provider1.getCompanionForEntity(MismatchedScopedEntity)).toThrow(
      'The definition for MismatchedScopedEntity names another class',
    );
    expect(mismatchedDefCalls).toBe(1);
    returnMismatched = false;
    const recovered1 = provider1.getCompanionForEntity(MismatchedScopedEntity);
    const recovered2 = provider2.getCompanionForEntity(MismatchedScopedEntity);
    expect(mismatchedDefCalls).toBe(3);
    expect(recovered1.entityCompanionDefinition).not.toBe(recovered2.entityCompanionDefinition);

    // Scoped retry after a throwing privacy policy calls defineCompanionDefinition() again
    const retryableScopedConfig = makeConfig('retryable_scoped_table');
    let retryableScopedDefCalls = 0;
    let flakyScopedPolicyCalls = 0;
    class FlakyScopedPolicy extends AllowAllPolicy {
      constructor() {
        super();
        flakyScopedPolicyCalls++;
        if (flakyScopedPolicyCalls === 1) {
          throw new Error('scoped policy boom');
        }
      }
    }
    class RetryableScopedEntity extends Entity<ScopedFields, 'id', TaggedViewerContext> {
      static defineCompanionDefinition(): EntityCompanionDefinition<
        ScopedFields,
        'id',
        TaggedViewerContext,
        RetryableScopedEntity,
        FlakyScopedPolicy
      > {
        retryableScopedDefCalls++;
        return {
          entityClass: RetryableScopedEntity,
          entityConfiguration: retryableScopedConfig,
          privacyPolicyClass: FlakyScopedPolicy,
          mustBeScopedToProvider: true,
        };
      }
    }

    expect(() => provider1.getCompanionForEntity(RetryableScopedEntity)).toThrow(
      'scoped policy boom',
    );
    expect(retryableScopedDefCalls).toBe(1);
    const retriedOnProvider1 = provider1.getCompanionForEntity(RetryableScopedEntity);
    expect(retryableScopedDefCalls).toBe(2);
    const retryVc1 = new TaggedViewerContext(provider1, 'scoped-retry-1');
    const RetryablePolyLoader = PolymorphicEntityLoader.byField('value', () => ({
      ok: RetryableScopedEntity,
    }));
    const polyLoaded = await RetryablePolyLoader.loader(retryVc1).loadByIDNullableAsync(uuidv4());
    expect(polyLoaded).toBeNull();
    const builtOnProvider2 = provider2.getCompanionForEntity(RetryableScopedEntity);
    expect(retryableScopedDefCalls).toBe(3);
    expect(retriedOnProvider1.entityCompanionDefinition).not.toBe(
      builtOnProvider2.entityCompanionDefinition,
    );

    // Subclasses defining their own `definitionCache` field do not collide with the internal cache slot
    class SubclassWithOwnDefinitionCache extends EntityCompanionProvider {
      readonly definitionCache = new Map<string, string>([['own', 'value']]);
    }
    const subclassUncached = new SubclassWithOwnDefinitionCache(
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
      ]),
    );
    const subclassCached = new SubclassWithOwnDefinitionCache(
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
      ]),
      {},
      { definitionCache: cache },
    );
    expect(subclassUncached.definitionCache.get('own')).toBe('value');
    expect(subclassCached.definitionCache.get('own')).toBe('value');
    const fromSubclassUncached = subclassUncached.getCompanionForEntity(CachedPeerEntity);
    const fromSubclassCached = subclassCached.getCompanionForEntity(CachedPeerEntity);
    expect(fromSubclassUncached.entityCompanionDefinition).not.toBe(
      peer1.entityCompanionDefinition,
    );
    expect(fromSubclassCached.entityCompanionDefinition).toBe(peer1.entityCompanionDefinition);
    expect(cachedPeerDefCalls).toBe(2);

    // Diagnostic `entityClass.name` reads happen only in failing branches so a getter cannot race publication
    let onNameRead: (() => void) | undefined;
    let getterNameDefCalls = 0;
    class GetterNameEntity extends Entity<ScopedFields, 'id', TaggedViewerContext> {
      static override get name(): string {
        const observer = onNameRead;
        onNameRead = undefined;
        observer?.();
        return 'GetterNameEntity';
      }

      static defineCompanionDefinition(): EntityCompanionDefinition<
        ScopedFields,
        'id',
        TaggedViewerContext,
        GetterNameEntity,
        AllowAllPolicy
      > {
        getterNameDefCalls++;
        return {
          entityClass: GetterNameEntity,
          entityConfiguration: makeConfig('getter_name_table'),
          privacyPolicyClass: AllowAllPolicy,
        };
      }
    }

    let companionFromObserver:
      | ReturnType<
          typeof provider2.getCompanionForEntity<
            ScopedFields,
            'id',
            TaggedViewerContext,
            GetterNameEntity,
            AllowAllPolicy,
            keyof ScopedFields
          >
        >
      | undefined;
    onNameRead = () => {
      companionFromObserver = provider2.getCompanionForEntity(GetterNameEntity);
    };
    const getterComp1 = provider1.getCompanionForEntity(GetterNameEntity);
    const getterComp3 = provider3.getCompanionForEntity(GetterNameEntity);
    expect(getterNameDefCalls).toBe(1);
    expect(companionFromObserver).toBeDefined();
    expect(getterComp1.entityCompanionDefinition).toBe(
      companionFromObserver!.entityCompanionDefinition,
    );
    expect(getterComp3.entityCompanionDefinition).toBe(getterComp1.entityCompanionDefinition);
  });
});
