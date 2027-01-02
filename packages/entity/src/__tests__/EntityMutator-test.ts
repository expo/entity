import type { Result } from '@expo/results';
import { enforceAsyncResult, result } from '@expo/results';
import { describe, expect, it, jest } from '@jest/globals';
import {
  anyOfClass,
  anything,
  deepEqual,
  instance,
  mock,
  objectContaining,
  spy,
  verify,
  when,
} from 'ts-mockito';
import { v4 as uuidv4 } from 'uuid';

import { AuthorizationResultBasedEntityLoader } from '../AuthorizationResultBasedEntityLoader.ts';
import { AuthorizationResultBasedCreateMutator } from '../AuthorizationResultBasedEntityMutator.ts';
import { Entity } from '../Entity.ts';
import type { EntityCompanionDefinition } from '../EntityCompanionProvider.ts';
import { EntityCompanionProvider } from '../EntityCompanionProvider.ts';
import { EntityConfiguration } from '../EntityConfiguration.ts';
import { EntityConstructionUtils } from '../EntityConstructionUtils.ts';
import type { EntityDatabaseAdapter } from '../EntityDatabaseAdapter.ts';
import { EntityFieldDefinition } from '../EntityFieldDefinition.ts';
import {
  BufferField,
  DateField,
  IntField,
  JSONObjectField,
  StringField,
  UUIDField,
} from '../EntityFields.ts';
import { EntityLoaderFactory } from '../EntityLoaderFactory.ts';
import type {
  EntityCascadingDeletionInfo,
  EntityTriggerMutationInfo,
  EntityValidatorMutationInfo,
} from '../EntityMutationInfo.ts';
import { EntityMutationType } from '../EntityMutationInfo.ts';
import type { EntityMutationTriggerConfiguration } from '../EntityMutationTriggerConfiguration.ts';
import {
  EntityMutationTrigger,
  EntityNonTransactionalMutationTrigger,
} from '../EntityMutationTriggerConfiguration.ts';
import type { EntityMutationValidatorConfiguration } from '../EntityMutationValidatorConfiguration.ts';
import { EntityMutationValidator } from '../EntityMutationValidatorConfiguration.ts';
import { EntityMutatorFactory } from '../EntityMutatorFactory.ts';
import type { EntityPrivacyPolicyEvaluationContext } from '../EntityPrivacyPolicy.ts';
import { EntityPrivacyPolicy } from '../EntityPrivacyPolicy.ts';
import type { EntityQueryContext } from '../EntityQueryContext.ts';
import {
  EntityTransactionalQueryContext,
  TransactionalDataLoaderMode,
} from '../EntityQueryContext.ts';
import type { IEntityDatabaseAdapterProvider } from '../IEntityDatabaseAdapterProvider.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { enforceResultsAsync } from '../entityUtils.ts';
import { EntityInvalidFieldValueError } from '../errors/EntityInvalidFieldValueError.ts';
import { EntityNotFoundError } from '../errors/EntityNotFoundError.ts';
import { EntityDataManager } from '../internal/EntityDataManager.ts';
import { ReadThroughEntityCache } from '../internal/ReadThroughEntityCache.ts';
import type { IEntityMetricsAdapter } from '../metrics/IEntityMetricsAdapter.ts';
import { EntityMetricsMutationType } from '../metrics/IEntityMetricsAdapter.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import { AlwaysAllowPrivacyPolicyRule } from '../rules/AlwaysAllowPrivacyPolicyRule.ts';
import type { SimpleTestFields } from '../utils/__testfixtures__/SimpleTestEntity.ts';
import {
  SimpleTestEntity,
  simpleTestEntityConfiguration,
  SimpleTestEntityPrivacyPolicy,
} from '../utils/__testfixtures__/SimpleTestEntity.ts';
import {
  InMemoryFullCacheStubCacheAdapterProvider,
  NoCacheStubCacheAdapterProvider,
} from '../utils/__testfixtures__/StubCacheAdapter.ts';
import { StubDatabaseAdapter } from '../utils/__testfixtures__/StubDatabaseAdapter.ts';
import { StubQueryContextProvider } from '../utils/__testfixtures__/StubQueryContextProvider.ts';
import type { TestEntityPrivacyPolicy, TestFields } from '../utils/__testfixtures__/TestEntity.ts';
import { TestEntity, testEntityConfiguration } from '../utils/__testfixtures__/TestEntity.ts';

class TestMutationValidator extends EntityMutationValidator<
  TestFields,
  'customIdField',
  ViewerContext,
  TestEntity,
  keyof TestFields
> {
  async executeAsync(
    _viewerContext: ViewerContext,
    _queryContext: EntityQueryContext,
    _entity: TestEntity,
    _mutationInfo: EntityValidatorMutationInfo<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      keyof TestFields
    >,
  ): Promise<void> {}
}

class TestMutationTrigger extends EntityMutationTrigger<
  TestFields,
  'customIdField',
  ViewerContext,
  TestEntity,
  keyof TestFields
> {
  async executeAsync(
    _viewerContext: ViewerContext,
    _queryContext: EntityQueryContext,
    _entity: TestEntity,
    _mutationInfo: EntityTriggerMutationInfo<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      keyof TestFields
    >,
  ): Promise<void> {}
}

class TestNonTransactionalMutationTrigger extends EntityNonTransactionalMutationTrigger<
  TestFields,
  'customIdField',
  ViewerContext,
  TestEntity,
  keyof TestFields
> {
  async executeAsync(_viewerContext: ViewerContext, _entity: TestEntity): Promise<void> {}
}

const setUpMutationValidatorSpies = (
  mutationValidators: EntityMutationValidatorConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >,
): EntityMutationValidatorConfiguration<
  TestFields,
  'customIdField',
  ViewerContext,
  TestEntity,
  keyof TestFields
> => {
  return {
    beforeCreateAndUpdate: [spy(mutationValidators.beforeCreateAndUpdate![0]!)],
    beforeDelete: [spy(mutationValidators.beforeDelete![0]!)],
  };
};

const verifyValidatorCounts = (
  viewerContext: ViewerContext,
  mutationValidatorSpies: EntityMutationValidatorConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >,
  executed: Record<
    keyof Pick<
      EntityMutationValidatorConfiguration<
        TestFields,
        'customIdField',
        ViewerContext,
        TestEntity,
        keyof TestFields
      >,
      'beforeCreateAndUpdate' | 'beforeDelete'
    >,
    boolean
  >,
  mutationInfo: EntityValidatorMutationInfo<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >,
): void => {
  Object.keys(executed).forEach((s) => {
    const sk = s as keyof typeof executed;
    if (executed[sk]) {
      verify(
        mutationValidatorSpies[sk]![0]!.executeAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          anyOfClass(TestEntity),
          deepEqual(mutationInfo),
        ),
      ).once();
    } else {
      verify(
        mutationValidatorSpies[sk]![0]!.executeAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          anyOfClass(TestEntity),
          deepEqual(mutationInfo),
        ),
      ).never();
    }
  });
};

const setUpMutationTriggerSpies = (
  mutationTriggers: EntityMutationTriggerConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >,
): EntityMutationTriggerConfiguration<
  TestFields,
  'customIdField',
  ViewerContext,
  TestEntity,
  keyof TestFields
> => {
  return {
    beforeCreate: [spy(mutationTriggers.beforeCreate![0]!)],
    afterCreate: [spy(mutationTriggers.afterCreate![0]!)],
    beforeUpdate: [spy(mutationTriggers.beforeUpdate![0]!)],
    afterUpdate: [spy(mutationTriggers.afterUpdate![0]!)],
    beforeDelete: [spy(mutationTriggers.beforeDelete![0]!)],
    afterDelete: [spy(mutationTriggers.afterDelete![0]!)],
    beforeAll: [spy(mutationTriggers.beforeAll![0]!)],
    afterAll: [spy(mutationTriggers.afterAll![0]!)],
    afterCommit: [spy(mutationTriggers.afterCommit![0]!)],
  };
};

const verifyTriggerCounts = (
  viewerContext: ViewerContext,
  mutationTriggerSpies: EntityMutationTriggerConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >,
  executed: Record<
    keyof Pick<
      EntityMutationTriggerConfiguration<
        TestFields,
        'customIdField',
        ViewerContext,
        TestEntity,
        keyof TestFields
      >,
      | 'beforeCreate'
      | 'afterCreate'
      | 'beforeUpdate'
      | 'afterUpdate'
      | 'beforeDelete'
      | 'afterDelete'
    >,
    boolean
  >,
  mutationInfo: EntityTriggerMutationInfo<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >,
): void => {
  Object.keys(executed).forEach((s) => {
    const sk = s as keyof typeof executed;
    if (executed[sk]) {
      verify(
        mutationTriggerSpies[sk]![0]!.executeAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          anyOfClass(TestEntity),
          deepEqual(mutationInfo),
        ),
      ).once();
    } else {
      verify(
        mutationTriggerSpies[sk]![0]!.executeAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          anyOfClass(TestEntity),
          deepEqual(mutationInfo),
        ),
      ).never();
    }
  });

  verify(
    mutationTriggerSpies.beforeAll![0]!.executeAsync(
      viewerContext,
      anyOfClass(EntityTransactionalQueryContext),
      anyOfClass(TestEntity),
      deepEqual(mutationInfo),
    ),
  ).once();

  verify(
    mutationTriggerSpies.afterAll![0]!.executeAsync(
      viewerContext,
      anyOfClass(EntityTransactionalQueryContext),
      anyOfClass(TestEntity),
      deepEqual(mutationInfo),
    ),
  ).once();

  verify(
    mutationTriggerSpies.afterCommit![0]!.executeAsync(
      viewerContext,
      anyOfClass(TestEntity),
      deepEqual(mutationInfo),
    ),
  ).once();
};

const createEntityMutatorFactory = (
  existingObjects: TestFields[],
  mutationTriggerOverrides?: EntityMutationTriggerConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >,
  mutationValidatorOverrides?: EntityMutationValidatorConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >,
): {
  databaseAdapter: StubDatabaseAdapter<TestFields, 'customIdField'>;
  privacyPolicy: TestEntityPrivacyPolicy;
  entityLoaderFactory: EntityLoaderFactory<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    TestEntityPrivacyPolicy,
    keyof TestFields
  >;
  entityMutatorFactory: EntityMutatorFactory<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    TestEntityPrivacyPolicy
  >;
  metricsAdapter: IEntityMetricsAdapter;
  mutationValidators: EntityMutationValidatorConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >;
  mutationTriggers: EntityMutationTriggerConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  >;
} => {
  const mutationValidators: EntityMutationValidatorConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  > = {
    beforeCreateAndUpdate: [new TestMutationValidator()],
    beforeDelete: [new TestMutationValidator()],
    ...mutationValidatorOverrides,
  };
  const mutationTriggers: EntityMutationTriggerConfiguration<
    TestFields,
    'customIdField',
    ViewerContext,
    TestEntity,
    keyof TestFields
  > = {
    beforeCreate: [new TestMutationTrigger()],
    afterCreate: [new TestMutationTrigger()],
    beforeUpdate: [new TestMutationTrigger()],
    afterUpdate: [new TestMutationTrigger()],
    beforeDelete: [new TestMutationTrigger()],
    afterDelete: [new TestMutationTrigger()],
    beforeAll: [new TestMutationTrigger()],
    afterAll: [new TestMutationTrigger()],
    afterCommit: [new TestNonTransactionalMutationTrigger()],
    ...mutationTriggerOverrides,
  };
  const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
    testEntityConfiguration,
    StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      new Map([[testEntityConfiguration.tableName, existingObjects]]),
    ),
  );
  const customStubDatabaseAdapterProvider: IEntityDatabaseAdapterProvider = {
    getDatabaseAdapter<TFields extends Record<string, any>, TIDField extends keyof TFields>(
      _entityConfiguration: EntityConfiguration<TFields, TIDField>,
    ): EntityDatabaseAdapter<TFields, TIDField> {
      return databaseAdapter as any as EntityDatabaseAdapter<TFields, TIDField>;
    },
  };
  const metricsAdapter = new NoOpEntityMetricsAdapter();
  const cacheAdapterProvider = new NoCacheStubCacheAdapterProvider();
  const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
  const entityCache = new ReadThroughEntityCache<TestFields, 'customIdField'>(
    testEntityConfiguration,
    cacheAdapter,
  );

  const queryContextProvider = new StubQueryContextProvider();
  const companionProvider = new EntityCompanionProvider(
    metricsAdapter,
    new Map([
      [
        'postgres',
        {
          adapterProvider: customStubDatabaseAdapterProvider,
          queryContextProvider,
        },
      ],
    ]),
    new Map([
      [
        'redis',
        {
          cacheAdapterProvider,
        },
      ],
    ]),
  );

  const dataManager = new EntityDataManager(
    databaseAdapter,
    entityCache,
    queryContextProvider,
    metricsAdapter,
    TestEntity.name,
  );
  const entityLoaderFactory = new EntityLoaderFactory(
    companionProvider.getCompanionForEntity(TestEntity),
    dataManager,
    metricsAdapter,
  );
  const entityMutatorFactory = new EntityMutatorFactory(
    companionProvider,
    testEntityConfiguration,
    TestEntity,
    companionProvider.getCompanionForEntity(TestEntity).privacyPolicy,
    mutationValidators,
    mutationTriggers,
    entityLoaderFactory,
    databaseAdapter,
    metricsAdapter,
  );
  return {
    databaseAdapter,
    privacyPolicy: companionProvider.getCompanionForEntity(TestEntity).privacyPolicy,
    entityLoaderFactory,
    entityMutatorFactory,
    metricsAdapter,
    mutationValidators,
    mutationTriggers,
  };
};

describe(EntityMutatorFactory, () => {
  describe('forCreate', () => {
    it('creates entities', async () => {
      const viewerContext = mock<ViewerContext>();
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const id2 = uuidv4();
      const { entityMutatorFactory } = createEntityMutatorFactory([
        {
          customIdField: id1,
          stringField: 'huh',
          testIndexedField: '4',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
        {
          customIdField: id2,
          stringField: 'huh',
          testIndexedField: '5',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
      ]);
      const newEntity = await enforceAsyncResult(
        entityMutatorFactory
          .forCreate(viewerContext, queryContext)
          .setField('stringField', 'huh')
          .createAsync(),
      );
      expect(newEntity).toBeTruthy();
    });

    it('checks privacy', async () => {
      const viewerContext = mock<ViewerContext>();
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const id2 = uuidv4();
      const { privacyPolicy, entityMutatorFactory } = createEntityMutatorFactory([
        {
          customIdField: id1,
          stringField: 'huh',
          testIndexedField: '4',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
        {
          customIdField: id2,
          stringField: 'huh',
          testIndexedField: '5',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
      ]);

      const spiedPrivacyPolicy = spy(privacyPolicy);

      await enforceAsyncResult(
        entityMutatorFactory
          .forCreate(viewerContext, queryContext)
          .setField('stringField', 'huh')
          .createAsync(),
      );

      verify(
        spiedPrivacyPolicy.authorizeCreateAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          deepEqual({ previousValue: null, cascadingDeleteCause: null }),
          anyOfClass(TestEntity),
          anything(),
        ),
      ).once();
      verify(
        spiedPrivacyPolicy.authorizeReadAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          deepEqual({ previousValue: null, cascadingDeleteCause: null }),
          anyOfClass(TestEntity),
          anything(),
        ),
      ).once();
    });

    it.each([
      ['not-a-uuid', EntityInvalidFieldValueError],
      [null, TypeError],
    ] as const)(
      'rejects a returned row whose ID is %s without priming the transaction DataLoader',
      async (badId, expectedError) => {
        const viewerContext = mock<ViewerContext>();
        const queryContextProvider = new StubQueryContextProvider();
        const { databaseAdapter, entityLoaderFactory, entityMutatorFactory } =
          createEntityMutatorFactory([]);
        const invalidationUtils = entityLoaderFactory.invalidationUtils();
        const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
        when(
          spy(databaseAdapter).insertAsync(anyOfClass(EntityTransactionalQueryContext), anything()),
        ).thenResolve({
          customIdField: badId as unknown as string,
          stringField: 'huh',
          testIndexedField: '4',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        });

        await queryContextProvider.runInTransactionAsync(async (queryContext) => {
          await expect(
            entityMutatorFactory
              .forCreate(viewerContext, queryContext)
              .setField('stringField', 'huh')
              .createAsync(),
          ).rejects.toThrow(expectedError);
          expect(fetchSpy).not.toHaveBeenCalled();
          expect(invalidationUtils['dataManager']['transactionalDataLoaders'].size).toBe(0);
        });
      },
    );

    it('rejects before priming when the entity constructor rejects a generated ID', async () => {
      type ReservedFields = { id: string; name: string };
      const reservedConfig = new EntityConfiguration<ReservedFields, 'id'>({
        idField: 'id',
        tableName: 'reserved_id_entities',
        schema: {
          id: new StringField({ columnName: 'id', cache: true }),
          name: new StringField({ columnName: 'name' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      class ReservedPrivacyPolicy extends EntityPrivacyPolicy<
        ReservedFields,
        'id',
        ViewerContext,
        ReservedEntity
      > {
        protected override readonly createRules = [
          new AlwaysAllowPrivacyPolicyRule<ReservedFields, 'id', ViewerContext, ReservedEntity>(),
        ];
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<ReservedFields, 'id', ViewerContext, ReservedEntity>(),
        ];
      }
      class ReservedEntity extends Entity<ReservedFields, 'id', ViewerContext> {
        constructor(constructorParam: {
          viewerContext: ViewerContext;
          id: string;
          databaseFields: Readonly<ReservedFields>;
          selectedFields: Readonly<ReservedFields>;
        }) {
          super(constructorParam);
          if (constructorParam.id === 'reserved') {
            throw new Error('Reserved ID');
          }
        }
        static defineCompanionDefinition(): EntityCompanionDefinition<
          ReservedFields,
          'id',
          ViewerContext,
          ReservedEntity,
          ReservedPrivacyPolicy
        > {
          return {
            entityClass: ReservedEntity,
            entityConfiguration: reservedConfig,
            privacyPolicyClass: ReservedPrivacyPolicy,
          };
        }
      }

      const dataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
      const queryContextProvider = new StubQueryContextProvider();
      const companionProvider = new EntityCompanionProvider(
        new NoOpEntityMetricsAdapter(),
        new Map([
          [
            'postgres',
            {
              adapterProvider: {
                getDatabaseAdapter<
                  TFields extends Record<string, any>,
                  TIDField extends keyof TFields,
                >(
                  entityConfiguration: EntityConfiguration<TFields, TIDField>,
                ): EntityDatabaseAdapter<TFields, TIDField> {
                  const adapter = new StubDatabaseAdapter(entityConfiguration, dataStore);
                  jest.spyOn(adapter, 'insertAsync').mockResolvedValue({
                    id: 'reserved',
                    name: 'demo',
                  } as unknown as Readonly<TFields>);
                  return adapter;
                },
              },
              queryContextProvider,
            },
          ],
        ]),
        new Map([['redis', { cacheAdapterProvider: new NoCacheStubCacheAdapterProvider() }]]),
      );
      const viewerContext = new ViewerContext(companionProvider);
      const companion = companionProvider.getCompanionForEntity(ReservedEntity);
      const scopedSpy = jest.spyOn(
        companion.tableDataCoordinator.dataManager,
        'runWithInsertedRowAsync',
      );

      await queryContextProvider.runInTransactionAsync(async (queryContext) => {
        await expect(
          ReservedEntity.creator(viewerContext, queryContext)
            .setField('name', 'demo')
            .createAsync(),
        ).rejects.toThrow('Reserved ID');
        expect(scopedSpy).not.toHaveBeenCalled();
        expect(companion.tableDataCoordinator.dataManager['transactionalDataLoaders'].size).toBe(0);
      });
    });

    it('evicts a previously cached miss before priming the inserted row', async () => {
      const viewerContext = mock<ViewerContext>();
      const queryContextProvider = new StubQueryContextProvider();
      const knownId = uuidv4();
      const { databaseAdapter, entityLoaderFactory, entityMutatorFactory } =
        createEntityMutatorFactory([]);
      const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

      await queryContextProvider.runInTransactionAsync(async (queryContext) => {
        const loader = entityLoaderFactory.forLoad(viewerContext, queryContext, {
          previousValue: null,
          cascadingDeleteCause: null,
        });
        expect(await loader.loadByIDNullableAsync(knownId)).toBeNull();
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        const created = await enforceAsyncResult(
          entityMutatorFactory
            .forCreate(viewerContext, queryContext)
            .setField('customIdField', knownId)
            .setField('stringField', 'after-miss')
            .setField('testIndexedField', '1')
            .setField('intField', 1)
            .setField('dateField', new Date())
            .setField('nullableField', null)
            .createAsync(),
        );
        expect(created.getID()).toBe(knownId);

        const loaded = await enforceAsyncResult(loader.loadByIDAsync(knownId));
        expect(loaded.getField('stringField')).toBe('after-miss');
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      });
    });

    it.each([
      ['A-first', 'A'],
      ['B-first', 'B'],
    ] as const)(
      'validates and primes the class ID field when sibling classes share a table with different ID fields (%s)',
      async (_label, registerFirst) => {
        type SharedFields = { pk: string; code: string };
        const tableName = `shared_distinct_id_${registerFirst}`;
        const configA = new EntityConfiguration<SharedFields, 'pk'>({
          idField: 'pk',
          tableName,
          schema: {
            pk: new UUIDField({ columnName: 'pk', cache: true }),
            code: new StringField({ columnName: 'code' }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });
        const configB = new EntityConfiguration<SharedFields, 'code'>({
          idField: 'code',
          tableName,
          schema: {
            pk: new StringField({ columnName: 'pk' }),
            code: new UUIDField({ columnName: 'code', cache: true }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });

        let readAuthCalls = 0;
        class PolicyA extends EntityPrivacyPolicy<SharedFields, 'pk', ViewerContext, EntityA> {
          protected override readonly createRules = [
            new AlwaysAllowPrivacyPolicyRule<SharedFields, 'pk', ViewerContext, EntityA>(),
          ];
          protected override readonly readRules = [
            new AlwaysAllowPrivacyPolicyRule<SharedFields, 'pk', ViewerContext, EntityA>(),
          ];
        }
        class PolicyB extends EntityPrivacyPolicy<SharedFields, 'code', ViewerContext, EntityB> {
          protected override readonly createRules = [
            new AlwaysAllowPrivacyPolicyRule<SharedFields, 'code', ViewerContext, EntityB>(),
          ];
          protected override readonly readRules = [
            new AlwaysAllowPrivacyPolicyRule<SharedFields, 'code', ViewerContext, EntityB>(),
          ];
          override async authorizeReadAsync(
            ...args: Parameters<
              EntityPrivacyPolicy<
                SharedFields,
                'code',
                ViewerContext,
                EntityB
              >['authorizeReadAsync']
            >
          ): Promise<EntityB> {
            readAuthCalls++;
            return await super.authorizeReadAsync(...args);
          }
        }
        class EntityA extends Entity<SharedFields, 'pk', ViewerContext> {
          static defineCompanionDefinition(): EntityCompanionDefinition<
            SharedFields,
            'pk',
            ViewerContext,
            EntityA,
            PolicyA
          > {
            return {
              entityClass: EntityA,
              entityConfiguration: configA,
              privacyPolicyClass: PolicyA,
            };
          }
        }
        class EntityB extends Entity<SharedFields, 'code', ViewerContext> {
          static defineCompanionDefinition(): EntityCompanionDefinition<
            SharedFields,
            'code',
            ViewerContext,
            EntityB,
            PolicyB
          > {
            return {
              entityClass: EntityB,
              entityConfiguration: configB,
              privacyPolicyClass: PolicyB,
            };
          }
        }

        const dataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
        const queryContextProvider = new StubQueryContextProvider();
        let sharedAdapter: StubDatabaseAdapter<any, any> | undefined;
        const companionProvider = new EntityCompanionProvider(
          new NoOpEntityMetricsAdapter(),
          new Map([
            [
              'postgres',
              {
                adapterProvider: {
                  getDatabaseAdapter<
                    TFields extends Record<string, any>,
                    TIDField extends keyof TFields,
                  >(
                    entityConfiguration: EntityConfiguration<TFields, TIDField>,
                  ): EntityDatabaseAdapter<TFields, TIDField> {
                    sharedAdapter = new StubDatabaseAdapter(entityConfiguration, dataStore);
                    return sharedAdapter;
                  },
                },
                queryContextProvider,
              },
            ],
          ]),
          new Map([['redis', { cacheAdapterProvider: new NoCacheStubCacheAdapterProvider() }]]),
        );
        const viewerContext = new ViewerContext(companionProvider);

        // Register companions in the requested order to establish which configuration owns the coordinator
        if (registerFirst === 'A') {
          companionProvider.getCompanionForEntity(EntityA);
          companionProvider.getCompanionForEntity(EntityB);
        } else {
          companionProvider.getCompanionForEntity(EntityB);
          companionProvider.getCompanionForEntity(EntityA);
        }
        const dataManager =
          companionProvider.getCompanionForEntity(EntityB).tableDataCoordinator.dataManager;
        const fetchSpy = jest.spyOn(sharedAdapter!, 'fetchManyWhereAsync');

        // Reject invalid and null class IDs before priming and before read authorization
        for (const [badCode, expectedError] of [
          ['not-a-uuid', EntityInvalidFieldValueError],
          [null, TypeError],
        ] as const) {
          readAuthCalls = 0;
          const validPk = uuidv4();
          const insertSpy = jest
            .spyOn(sharedAdapter!, 'insertAsync')
            .mockResolvedValueOnce({ pk: validPk, code: badCode });
          await queryContextProvider.runInTransactionAsync(async (queryContext) => {
            await expect(
              EntityB.creator(viewerContext, queryContext)
                .setField('pk', validPk)
                .setField('code', uuidv4())
                .createAsync(),
            ).rejects.toThrow(expectedError);
            expect(readAuthCalls).toBe(0);
            expect(dataManager['transactionalDataLoaders'].size).toBe(0);
          });
          insertSpy.mockRestore();
        }

        // Valid class ID primes only the class's ID loader (`code`), not the coordinator's (`pk`)
        const validPk = uuidv4();
        const validCode = uuidv4();
        await queryContextProvider.runInTransactionAsync(async (queryContext) => {
          const createdB = await EntityB.creator(viewerContext, queryContext)
            .setField('pk', validPk)
            .setField('code', validCode)
            .createAsync();
          expect(createdB.getID()).toBe(validCode);
          expect(fetchSpy).toHaveBeenCalledTimes(0);

          const loadedB = await EntityB.loader(viewerContext, queryContext).loadByIDAsync(
            validCode,
          );
          expect(loadedB.getField('pk')).toBe(validPk);
          expect(fetchSpy).toHaveBeenCalledTimes(0);

          const loadedA = await EntityA.loader(viewerContext, queryContext).loadByIDAsync(validPk);
          expect(loadedA.getField('code')).toBe(validCode);
          expect(fetchSpy).toHaveBeenCalledTimes(1);
          expect(fetchSpy.mock.calls[0]![1].getDatabaseColumns(configA)).toEqual(['pk']);
        });
      },
    );

    it.each([
      TransactionalDataLoaderMode.ENABLED,
      TransactionalDataLoaderMode.ENABLED_BATCH_ONLY,
      TransactionalDataLoaderMode.DISABLED,
    ])(
      'reloads instead of priming stale data when an update, delete, or savepoint rollback intervenes during insert (%s)',
      async (transactionalDataLoaderMode) => {
        const viewerContext = mock<ViewerContext>();
        const queryContextProvider = new StubQueryContextProvider();

        // 1. Concurrent update during a delayed insert response
        {
          const knownId = uuidv4();
          const afterCreateNames: string[] = [];
          const afterCommitEvents: { type: EntityMutationType; name: string }[] = [];
          const { databaseAdapter, entityLoaderFactory, entityMutatorFactory } =
            createEntityMutatorFactory([], {
              afterCreate: [
                new (class extends TestMutationTrigger {
                  override async executeAsync(
                    _vc: ViewerContext,
                    _qc: EntityQueryContext,
                    entity: TestEntity,
                  ): Promise<void> {
                    afterCreateNames.push(entity.getField('stringField'));
                  }
                })(),
              ],
              afterCommit: [
                new (class extends EntityNonTransactionalMutationTrigger<
                  TestFields,
                  'customIdField',
                  ViewerContext,
                  TestEntity,
                  keyof TestFields
                > {
                  async executeAsync(
                    _vc: ViewerContext,
                    entity: TestEntity,
                    mutationInfo: EntityTriggerMutationInfo<
                      TestFields,
                      'customIdField',
                      ViewerContext,
                      TestEntity,
                      keyof TestFields
                    >,
                  ): Promise<void> {
                    afterCommitEvents.push({
                      type: mutationInfo.type,
                      name: entity.getField('stringField'),
                    });
                  }
                })(),
              ],
            });

          const originalInsert = databaseAdapter.insertAsync.bind(databaseAdapter);
          let releaseInsert!: () => void;
          const insertStored = new Promise<void>((resolveStored) => {
            jest.spyOn(databaseAdapter, 'insertAsync').mockImplementationOnce(async (qc, obj) => {
              const row = await originalInsert(qc, obj);
              resolveStored();
              await new Promise<void>((resolveRelease) => {
                releaseInsert = resolveRelease;
              });
              return row;
            });
          });

          await queryContextProvider.runInTransactionAsync(
            async (queryContext) => {
              const createPromise = enforceAsyncResult(
                entityMutatorFactory
                  .forCreate(viewerContext, queryContext)
                  .setField('customIdField', knownId)
                  .setField('stringField', 'old')
                  .setField('testIndexedField', '1')
                  .setField('intField', 1)
                  .setField('dateField', new Date())
                  .setField('nullableField', null)
                  .createAsync(),
              );
              try {
                await Promise.race([insertStored, createPromise]);

                const loader = entityLoaderFactory.forLoad(viewerContext, queryContext, {
                  previousValue: null,
                  cascadingDeleteCause: null,
                });
                const insertedEntity = await enforceAsyncResult(loader.loadByIDAsync(knownId));
                await enforceAsyncResult(
                  entityMutatorFactory
                    .forUpdate(insertedEntity, queryContext, null)
                    .setField('stringField', 'new')
                    .updateAsync(),
                );
                releaseInsert();

                const created = await createPromise;
                expect(created.getField('stringField')).toBe('new');
                const reloaded = await enforceAsyncResult(loader.loadByIDAsync(knownId));
                expect(reloaded.getField('stringField')).toBe('new');
              } finally {
                releaseInsert?.();
                await Promise.allSettled([createPromise]);
              }
            },
            { transactionalDataLoaderMode },
          );
          expect(afterCreateNames).toEqual(['new']);
          expect(afterCommitEvents).toEqual([
            { type: EntityMutationType.UPDATE, name: 'new' },
            { type: EntityMutationType.CREATE, name: 'new' },
          ]);
        }

        // 2. Concurrent delete during a delayed insert response
        {
          const knownId = uuidv4();
          let afterCreateCalls = 0;
          const afterCommitTypes: EntityMutationType[] = [];
          const { databaseAdapter, entityLoaderFactory, entityMutatorFactory } =
            createEntityMutatorFactory([], {
              afterCreate: [
                new (class extends TestMutationTrigger {
                  override async executeAsync(): Promise<void> {
                    afterCreateCalls++;
                  }
                })(),
              ],
              afterCommit: [
                new (class extends EntityNonTransactionalMutationTrigger<
                  TestFields,
                  'customIdField',
                  ViewerContext,
                  TestEntity,
                  keyof TestFields
                > {
                  async executeAsync(
                    _vc: ViewerContext,
                    _entity: TestEntity,
                    mutationInfo: EntityTriggerMutationInfo<
                      TestFields,
                      'customIdField',
                      ViewerContext,
                      TestEntity,
                      keyof TestFields
                    >,
                  ): Promise<void> {
                    afterCommitTypes.push(mutationInfo.type);
                  }
                })(),
              ],
            });

          const originalInsert = databaseAdapter.insertAsync.bind(databaseAdapter);
          let releaseInsert!: () => void;
          const insertStored = new Promise<void>((resolveStored) => {
            jest.spyOn(databaseAdapter, 'insertAsync').mockImplementationOnce(async (qc, obj) => {
              const row = await originalInsert(qc, obj);
              resolveStored();
              await new Promise<void>((resolveRelease) => {
                releaseInsert = resolveRelease;
              });
              return row;
            });
          });

          await queryContextProvider.runInTransactionAsync(
            async (queryContext) => {
              const createPromise = enforceAsyncResult(
                entityMutatorFactory
                  .forCreate(viewerContext, queryContext)
                  .setField('customIdField', knownId)
                  .setField('stringField', 'old')
                  .setField('testIndexedField', '1')
                  .setField('intField', 1)
                  .setField('dateField', new Date())
                  .setField('nullableField', null)
                  .createAsync(),
              );
              try {
                await Promise.race([insertStored, createPromise]);

                const loader = entityLoaderFactory.forLoad(viewerContext, queryContext, {
                  previousValue: null,
                  cascadingDeleteCause: null,
                });
                const insertedEntity = await enforceAsyncResult(loader.loadByIDAsync(knownId));
                await enforceAsyncResult(
                  entityMutatorFactory.forDelete(insertedEntity, queryContext, null).deleteAsync(),
                );
                releaseInsert();

                await expect(createPromise).rejects.toThrow(EntityNotFoundError);
                expect(await loader.loadByIDNullableAsync(knownId)).toBeNull();
              } finally {
                releaseInsert?.();
                await Promise.allSettled([createPromise]);
              }
            },
            { transactionalDataLoaderMode },
          );
          expect(afterCreateCalls).toBe(0);
          expect(afterCommitTypes).toEqual([EntityMutationType.DELETE]);
        }

        // 3. Double-delayed competing delete (insert response settles while delete is still in flight)
        {
          const knownId = uuidv4();
          let afterCreateCalls = 0;
          const afterCommitTypes: EntityMutationType[] = [];
          const { databaseAdapter, entityLoaderFactory, entityMutatorFactory } =
            createEntityMutatorFactory([], {
              afterCreate: [
                new (class extends TestMutationTrigger {
                  override async executeAsync(): Promise<void> {
                    afterCreateCalls++;
                  }
                })(),
              ],
              afterCommit: [
                new (class extends EntityNonTransactionalMutationTrigger<
                  TestFields,
                  'customIdField',
                  ViewerContext,
                  TestEntity,
                  keyof TestFields
                > {
                  async executeAsync(
                    _vc: ViewerContext,
                    _entity: TestEntity,
                    mutationInfo: EntityTriggerMutationInfo<
                      TestFields,
                      'customIdField',
                      ViewerContext,
                      TestEntity,
                      keyof TestFields
                    >,
                  ): Promise<void> {
                    afterCommitTypes.push(mutationInfo.type);
                  }
                })(),
              ],
            });

          const originalInsert = databaseAdapter.insertAsync.bind(databaseAdapter);
          const originalDelete = databaseAdapter.deleteAsync.bind(databaseAdapter);
          let releaseInsert!: () => void;
          let releaseDelete!: () => void;
          const insertStored = new Promise<void>((resolveStored) => {
            jest.spyOn(databaseAdapter, 'insertAsync').mockImplementationOnce(async (qc, obj) => {
              const row = await originalInsert(qc, obj);
              resolveStored();
              await new Promise<void>((resolveRelease) => {
                releaseInsert = resolveRelease;
              });
              return row;
            });
          });
          const deleteExecuted = new Promise<void>((resolveDeleted) => {
            jest
              .spyOn(databaseAdapter, 'deleteAsync')
              .mockImplementationOnce(async (qc, idField, id, cols) => {
                const deleted = await originalDelete(qc, idField, id, cols);
                resolveDeleted();
                await new Promise<void>((resolveRelease) => {
                  releaseDelete = resolveRelease;
                });
                return deleted;
              });
          });

          await queryContextProvider.runInTransactionAsync(
            async (queryContext) => {
              const createPromise = enforceAsyncResult(
                entityMutatorFactory
                  .forCreate(viewerContext, queryContext)
                  .setField('customIdField', knownId)
                  .setField('stringField', 'old')
                  .setField('testIndexedField', '1')
                  .setField('intField', 1)
                  .setField('dateField', new Date())
                  .setField('nullableField', null)
                  .createAsync(),
              );
              let deletePromise: Promise<void> | undefined;
              try {
                await Promise.race([insertStored, createPromise]);

                const loader = entityLoaderFactory.forLoad(viewerContext, queryContext, {
                  previousValue: null,
                  cascadingDeleteCause: null,
                });
                const insertedEntity = await enforceAsyncResult(loader.loadByIDAsync(knownId));
                deletePromise = enforceAsyncResult(
                  entityMutatorFactory.forDelete(insertedEntity, queryContext, null).deleteAsync(),
                );
                await Promise.race([deleteExecuted, deletePromise]);

                // Release insert BEFORE delete returns or invalidates
                releaseInsert();
                await expect(createPromise).rejects.toThrow(EntityNotFoundError);
                releaseDelete();
                await deletePromise;
                expect(await loader.loadByIDNullableAsync(knownId)).toBeNull();
              } finally {
                releaseInsert?.();
                releaseDelete?.();
                await Promise.allSettled([createPromise, deletePromise]);
              }
            },
            { transactionalDataLoaderMode },
          );
          expect(afterCreateCalls).toBe(0);
          expect(afterCommitTypes).toEqual([EntityMutationType.DELETE]);
        }

        // 3b. Direct databaseAdapter.deleteAsync held in flight before manual invalidation
        {
          const knownId = uuidv4();
          let afterCreateCalls = 0;
          let afterCommitCalls = 0;
          const { databaseAdapter, entityLoaderFactory, entityMutatorFactory } =
            createEntityMutatorFactory([], {
              afterCreate: [
                new (class extends TestMutationTrigger {
                  override async executeAsync(): Promise<void> {
                    afterCreateCalls++;
                  }
                })(),
              ],
              afterCommit: [
                new (class extends TestNonTransactionalMutationTrigger {
                  override async executeAsync(): Promise<void> {
                    afterCommitCalls++;
                  }
                })(),
              ],
            });

          const originalInsert = databaseAdapter.insertAsync.bind(databaseAdapter);
          const originalDeleteInternal = (databaseAdapter as any).deleteInternalAsync.bind(
            databaseAdapter,
          );
          let releaseInsert!: () => void;
          let releaseDelete!: () => void;
          const insertStored = new Promise<void>((resolveStored) => {
            jest.spyOn(databaseAdapter, 'insertAsync').mockImplementationOnce(async (qc, obj) => {
              const row = await originalInsert(qc, obj);
              resolveStored();
              await new Promise<void>((resolveRelease) => {
                releaseInsert = resolveRelease;
              });
              return row;
            });
          });
          const deleteExecuted = new Promise<void>((resolveDeleted) => {
            jest
              .spyOn(databaseAdapter as any, 'deleteInternalAsync')
              .mockImplementationOnce(async (qi, table, idCol, id, cols) => {
                const deleted = await originalDeleteInternal(qi, table, idCol, id, cols);
                resolveDeleted();
                await new Promise<void>((resolveRelease) => {
                  releaseDelete = resolveRelease;
                });
                return deleted;
              });
          });

          await queryContextProvider.runInTransactionAsync(
            async (queryContext) => {
              const createPromise = enforceAsyncResult(
                entityMutatorFactory
                  .forCreate(viewerContext, queryContext)
                  .setField('customIdField', knownId)
                  .setField('stringField', 'old')
                  .setField('testIndexedField', '1')
                  .setField('intField', 1)
                  .setField('dateField', new Date())
                  .setField('nullableField', null)
                  .createAsync(),
              );
              let directDeletePromise: Promise<void> | undefined;
              try {
                await Promise.race([insertStored, createPromise]);

                const loader = entityLoaderFactory.forLoad(viewerContext, queryContext, {
                  previousValue: null,
                  cascadingDeleteCause: null,
                });
                const insertedEntity = await enforceAsyncResult(loader.loadByIDAsync(knownId));
                directDeletePromise = databaseAdapter
                  .deleteAsync(queryContext, 'customIdField', knownId)
                  .then(() => {
                    entityLoaderFactory
                      .invalidationUtils()
                      .invalidateEntityForTransaction(queryContext, insertedEntity);
                  });
                await Promise.race([deleteExecuted, directDeletePromise]);

                releaseInsert();
                await expect(createPromise).rejects.toThrow(EntityNotFoundError);
                releaseDelete();
                await directDeletePromise;
                expect(await loader.loadByIDNullableAsync(knownId)).toBeNull();
              } finally {
                releaseInsert?.();
                releaseDelete?.();
                await Promise.allSettled([createPromise, directDeletePromise]);
              }
            },
            { transactionalDataLoaderMode },
          );
          expect(afterCreateCalls).toBe(0);
          expect(afterCommitCalls).toBe(0);
        }

        // 4. Double-delayed competing update started BEFORE create (hadOverlapAtStart) and after create
        {
          const knownId = uuidv4();
          const existingId = uuidv4();
          const afterCreateNames: string[] = [];
          const { databaseAdapter, entityLoaderFactory, entityMutatorFactory } =
            createEntityMutatorFactory(
              [
                {
                  customIdField: existingId,
                  stringField: 'seed',
                  testIndexedField: '0',
                  intField: 0,
                  dateField: new Date(),
                  nullableField: null,
                },
              ],
              {
                afterCreate: [
                  new (class extends TestMutationTrigger {
                    override async executeAsync(
                      _vc: ViewerContext,
                      _qc: EntityQueryContext,
                      entity: TestEntity,
                    ): Promise<void> {
                      afterCreateNames.push(entity.getField('stringField'));
                    }
                  })(),
                ],
              },
            );

          const originalUpdate = databaseAdapter.updateAsync.bind(databaseAdapter);
          const originalInsert = databaseAdapter.insertAsync.bind(databaseAdapter);
          let releaseUpdate!: () => void;
          const updateInFlight = new Promise<void>((resolveUpdate) => {
            jest
              .spyOn(databaseAdapter, 'updateAsync')
              .mockImplementationOnce(async (qc, idField, id, obj, cols) => {
                const res = await originalUpdate(qc, idField, id, obj, cols);
                resolveUpdate();
                await new Promise<void>((resolveRelease) => {
                  releaseUpdate = resolveRelease;
                });
                return res;
              });
          });
          // Simulate DB mutating the inserted row while the earlier update is still in flight
          jest.spyOn(databaseAdapter, 'insertAsync').mockImplementationOnce(async (qc, obj) => {
            const row = await originalInsert(qc, obj);
            const stored = databaseAdapter
              .getObjectCollectionForTable(testEntityConfiguration.tableName)
              .find((r) => r['custom_id'] === knownId);
            if (stored) {
              stored['string_field'] = 'changed-in-db';
            }
            return row;
          });

          await queryContextProvider.runInTransactionAsync(
            async (queryContext) => {
              const loader = entityLoaderFactory.forLoad(viewerContext, queryContext, {
                previousValue: null,
                cascadingDeleteCause: null,
              });
              const seedEntity = await enforceAsyncResult(loader.loadByIDAsync(existingId));
              const updatePromise = enforceAsyncResult(
                entityMutatorFactory
                  .forUpdate(seedEntity, queryContext, null)
                  .setField('stringField', 'seed-updated')
                  .updateAsync(),
              );
              try {
                await Promise.race([updateInFlight, updatePromise]);

                // Create starts and settles while the earlier update is still in flight
                const created = await enforceAsyncResult(
                  entityMutatorFactory
                    .forCreate(viewerContext, queryContext)
                    .setField('customIdField', knownId)
                    .setField('stringField', 'old')
                    .setField('testIndexedField', '1')
                    .setField('intField', 1)
                    .setField('dateField', new Date())
                    .setField('nullableField', null)
                    .createAsync(),
                );
                expect(created.getField('stringField')).toBe('changed-in-db');
                releaseUpdate();
                await updatePromise;
              } finally {
                releaseUpdate?.();
                await Promise.allSettled([updatePromise]);
              }
            },
            { transactionalDataLoaderMode },
          );
          expect(afterCreateNames).toEqual(['changed-in-db']);
        }

        // 5. Savepoint opened BEFORE parent insert, testing both response orders (savepoint rejects first and insert settles before delayed savepoint rejection)
        for (const releaseOrder of ['rollback-first', 'insert-first'] as const) {
          const knownId = uuidv4();
          let afterCommitCalls = 0;
          let releaseRollback!: () => void;
          const rollbackGate = new Promise<void>((resolve) => {
            releaseRollback = resolve;
          });
          let signalRollbackUndone!: () => void;
          const rollbackUndone = new Promise<void>((resolve) => {
            signalRollbackUndone = resolve;
          });

          const dataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
          const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
            testEntityConfiguration,
            dataStore,
          );
          class DelayedRollbackQueryContextProvider extends StubQueryContextProvider {
            protected override createNestedTransactionRunner<T>(): (
              transactionScope: (queryInterface: any) => Promise<T>,
            ) => Promise<T> {
              return async (transactionScope) => {
                try {
                  return await transactionScope({});
                } catch (e) {
                  // Simulate savepoint rollback undoing the parent's insert in DB before rejecting
                  databaseAdapter.getObjectCollectionForTable(
                    testEntityConfiguration.tableName,
                  ).length = 0;
                  signalRollbackUndone();
                  if (releaseOrder === 'insert-first') {
                    await rollbackGate;
                  }
                  throw e;
                }
              };
            }
          }
          const customQueryContextProvider = new DelayedRollbackQueryContextProvider();
          const metricsAdapter = new NoOpEntityMetricsAdapter();
          const cacheAdapterProvider = new NoCacheStubCacheAdapterProvider();
          const companionProvider = new EntityCompanionProvider(
            metricsAdapter,
            new Map([
              [
                'postgres',
                {
                  adapterProvider: { getDatabaseAdapter: () => databaseAdapter as any },
                  queryContextProvider: customQueryContextProvider,
                },
              ],
            ]),
            new Map([['redis', { cacheAdapterProvider }]]),
          );
          const companion = companionProvider.getCompanionForEntity(TestEntity);
          const dataManager = companion.tableDataCoordinator.dataManager;
          const entityLoaderFactory = companion.getLoaderFactory();
          const entityMutatorFactory = new EntityMutatorFactory(
            companionProvider,
            testEntityConfiguration,
            TestEntity,
            companion.privacyPolicy,
            {},
            {
              afterCommit: [
                new (class extends TestNonTransactionalMutationTrigger {
                  override async executeAsync(): Promise<void> {
                    afterCommitCalls++;
                  }
                })(),
              ],
            },
            entityLoaderFactory,
            databaseAdapter,
            metricsAdapter,
          );

          const originalInsert = databaseAdapter.insertAsync.bind(databaseAdapter);
          let releaseInsert!: () => void;
          const insertStored = new Promise<void>((resolveStored) => {
            jest.spyOn(databaseAdapter, 'insertAsync').mockImplementationOnce(async (qc, obj) => {
              const row = await originalInsert(qc, obj);
              resolveStored();
              await new Promise<void>((resolveRelease) => {
                releaseInsert = resolveRelease;
              });
              return row;
            });
          });

          await customQueryContextProvider.runInTransactionAsync(
            async (parentQueryContext) => {
              let triggerRollback!: () => void;
              let signalSavepointOpen!: () => void;
              const savepointOpen = new Promise<void>((resolve) => {
                signalSavepointOpen = resolve;
              });
              const nestedPromise = parentQueryContext.runInNestedTransactionAsync(async () => {
                signalSavepointOpen();
                await new Promise<void>((resolve) => {
                  triggerRollback = resolve;
                });
                throw new Error('rollback savepoint');
              });
              let createPromise: Promise<TestEntity> | undefined;
              try {
                await Promise.race([savepointOpen, nestedPromise]);

                // Issue parent insert while savepoint is open and no transactional DataLoaders exist
                createPromise = enforceAsyncResult(
                  entityMutatorFactory
                    .forCreate(viewerContext, parentQueryContext)
                    .setField('customIdField', knownId)
                    .setField('stringField', 'rolled-back')
                    .setField('testIndexedField', '1')
                    .setField('intField', 1)
                    .setField('dateField', new Date())
                    .setField('nullableField', null)
                    .createAsync(),
                );
                await Promise.race([insertStored, createPromise]);
                expect(dataManager['transactionalDataLoaders'].size).toBe(0);

                triggerRollback();
                await Promise.race([rollbackUndone, nestedPromise]);

                if (releaseOrder === 'rollback-first') {
                  await expect(nestedPromise).rejects.toThrow('rollback savepoint');
                  releaseInsert();
                  await expect(createPromise).rejects.toThrow(EntityNotFoundError);
                } else {
                  // Release insert BEFORE savepoint rejects and runs clearTransactionalDataLoadersInTree
                  releaseInsert();
                  await expect(createPromise).rejects.toThrow(EntityNotFoundError);
                  releaseRollback();
                  await expect(nestedPromise).rejects.toThrow('rollback savepoint');
                }

                const loader = entityLoaderFactory.forLoad(viewerContext, parentQueryContext, {
                  previousValue: null,
                  cascadingDeleteCause: null,
                });
                expect(await loader.loadByIDNullableAsync(knownId)).toBeNull();
              } finally {
                triggerRollback?.();
                releaseInsert?.();
                releaseRollback?.();
                await Promise.allSettled([nestedPromise, createPromise]);
              }
            },
            { transactionalDataLoaderMode },
          );
          expect(afterCommitCalls).toBe(0);
        }
      },
    );

    it('primes sequential creates inside nested and doubly-nested transactions without fetching', async () => {
      const viewerContext = mock<ViewerContext>();
      const queryContextProvider = new StubQueryContextProvider();
      const { databaseAdapter, entityLoaderFactory, entityMutatorFactory } =
        createEntityMutatorFactory([]);
      const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

      await queryContextProvider.runInTransactionAsync(async (outerQueryContext) => {
        await outerQueryContext.runInNestedTransactionAsync(async (childQueryContext) => {
          const childCreated = await enforceAsyncResult(
            entityMutatorFactory
              .forCreate(viewerContext, childQueryContext)
              .setField('stringField', 'child')
              .createAsync(),
          );
          const childLoader = entityLoaderFactory.forLoad(viewerContext, childQueryContext, {
            previousValue: null,
            cascadingDeleteCause: null,
          });
          expect(
            (await enforceAsyncResult(childLoader.loadByIDAsync(childCreated.getID()))).getField(
              'stringField',
            ),
          ).toBe('child');
          expect(fetchSpy).not.toHaveBeenCalled();

          await childQueryContext.runInNestedTransactionAsync(async (grandchildQueryContext) => {
            const grandchildCreated = await enforceAsyncResult(
              entityMutatorFactory
                .forCreate(viewerContext, grandchildQueryContext)
                .setField('stringField', 'grandchild')
                .createAsync(),
            );
            const grandchildLoader = entityLoaderFactory.forLoad(
              viewerContext,
              grandchildQueryContext,
              {
                previousValue: null,
                cascadingDeleteCause: null,
              },
            );
            expect(
              (
                await enforceAsyncResult(grandchildLoader.loadByIDAsync(grandchildCreated.getID()))
              ).getField('stringField'),
            ).toBe('grandchild');
            expect(fetchSpy).not.toHaveBeenCalled();
          });
        });
      });
    });

    it('honors custom EntityConstructionUtils overrides and custom EntityLoaderFactory.forLoad implementations', async () => {
      const viewerContext = mock<ViewerContext>();

      class RollbackStubQueryContextProvider extends StubQueryContextProvider {
        constructor(private readonly onRollback: () => void) {
          super();
        }
        protected override createTransactionRunner<T>(): (
          transactionScope: (queryInterface: any) => Promise<T>,
        ) => Promise<T> {
          return async (transactionScope) => {
            try {
              return await transactionScope({});
            } catch (e) {
              this.onRollback();
              throw e;
            }
          };
        }
      }

      const buildCustomizedMutator = (
        createCustomLoaderFactory: (
          companion: ReturnType<EntityCompanionProvider['getCompanionForEntity']>,
          dataManager: EntityDataManager<TestFields, 'customIdField'>,
          metricsAdapter: IEntityMetricsAdapter,
        ) => EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        >,
      ): {
        databaseAdapter: StubDatabaseAdapter<TestFields, 'customIdField'>;
        queryContextProvider: RollbackStubQueryContextProvider;
        entityMutatorFactory: EntityMutatorFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy
        >;
        customLoaderFactory: EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        >;
        afterHookCounts: { afterCreate: number; afterAll: number; afterCommit: number };
      } => {
        const dataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
        const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
          testEntityConfiguration,
          dataStore,
        );
        const queryContextProvider = new RollbackStubQueryContextProvider(() => {
          dataStore.clear();
        });
        const metricsAdapter = new NoOpEntityMetricsAdapter();
        const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
        const companionProvider = new EntityCompanionProvider(
          metricsAdapter,
          new Map([
            [
              'postgres',
              {
                adapterProvider: {
                  getDatabaseAdapter: () => databaseAdapter as any,
                },
                queryContextProvider,
              },
            ],
          ]),
          new Map([['redis', { cacheAdapterProvider }]]),
        );
        const companion = companionProvider.getCompanionForEntity(TestEntity);
        const dataManager = companion.tableDataCoordinator.dataManager;
        const customLoaderFactory = createCustomLoaderFactory(
          companion as any,
          dataManager,
          metricsAdapter,
        );
        const afterHookCounts = { afterCreate: 0, afterAll: 0, afterCommit: 0 };
        const entityMutatorFactory = new EntityMutatorFactory(
          companionProvider,
          testEntityConfiguration,
          TestEntity,
          companion.privacyPolicy,
          {},
          {
            afterCreate: [
              new (class extends TestMutationTrigger {
                override async executeAsync(): Promise<void> {
                  afterHookCounts.afterCreate++;
                }
              })(),
            ],
            afterAll: [
              new (class extends TestMutationTrigger {
                override async executeAsync(): Promise<void> {
                  afterHookCounts.afterAll++;
                }
              })(),
            ],
            afterCommit: [
              new (class extends TestNonTransactionalMutationTrigger {
                override async executeAsync(): Promise<void> {
                  afterHookCounts.afterCommit++;
                }
              })(),
            ],
          },
          customLoaderFactory,
          databaseAdapter,
          metricsAdapter,
        );
        return {
          databaseAdapter,
          queryContextProvider,
          entityMutatorFactory,
          customLoaderFactory,
          afterHookCounts,
        };
      };

      // 1. Array-level construction override rejects reserved rows and rolls back without fetching
      {
        const arrayError = new Error('blocked by array override');
        class ArrayOverrideLoaderFactory extends EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        > {
          override constructionUtils(
            vc: ViewerContext,
            qc: EntityQueryContext,
            evalContext: EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >,
          ): EntityConstructionUtils<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            const base = super.constructionUtils(vc, qc, evalContext);
            jest
              .spyOn(base, 'constructAndAuthorizeEntitiesArrayAsync')
              .mockImplementation(async (rows) => {
                if (rows.some((r) => r.stringField === 'reserved')) {
                  return rows.map(() => result(arrayError));
                }
                return await EntityConstructionUtils.prototype.constructAndAuthorizeEntitiesArrayAsync.call(
                  base,
                  rows,
                );
              });
            return base;
          }
        }
        const { databaseAdapter, queryContextProvider, entityMutatorFactory, afterHookCounts } =
          buildCustomizedMutator(
            (companion, dataManager, metricsAdapter) =>
              new ArrayOverrideLoaderFactory(companion as any, dataManager, metricsAdapter),
          );
        const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

        await expect(
          entityMutatorFactory
            .forCreate(viewerContext, queryContextProvider.getQueryContext())
            .setField('stringField', 'reserved')
            .createAsync(),
        ).rejects.toBe(arrayError);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(afterHookCounts).toEqual({ afterCreate: 0, afterAll: 0, afterCommit: 0 });
        expect(
          databaseAdapter.getObjectCollectionForTable(testEntityConfiguration.tableName),
        ).toHaveLength(0);
      }

      // 2. Map-level construction override rejects rows (and handles empty array as EntityNotFoundError)
      {
        const mapError = new Error('blocked by map override');
        let returnEmpty = false;
        class MapOverrideLoaderFactory extends EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        > {
          override constructionUtils(
            vc: ViewerContext,
            qc: EntityQueryContext,
            evalContext: EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >,
          ): EntityConstructionUtils<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            const base = super.constructionUtils(vc, qc, evalContext);
            jest
              .spyOn(base, 'constructAndAuthorizeEntitiesAsync')
              .mockImplementation(async (map) => {
                const out = new Map<any, readonly Result<TestEntity>[]>();
                for (const [key, rows] of map) {
                  out.set(key, returnEmpty ? [] : rows.map(() => result(mapError)));
                }
                return out;
              });
            return base;
          }
        }
        const { databaseAdapter, queryContextProvider, entityMutatorFactory, afterHookCounts } =
          buildCustomizedMutator(
            (companion, dataManager, metricsAdapter) =>
              new MapOverrideLoaderFactory(companion as any, dataManager, metricsAdapter),
          );
        const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

        await expect(
          entityMutatorFactory
            .forCreate(viewerContext, queryContextProvider.getQueryContext())
            .setField('stringField', 'anything')
            .createAsync(),
        ).rejects.toBe(mapError);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(afterHookCounts).toEqual({ afterCreate: 0, afterAll: 0, afterCommit: 0 });
        expect(
          databaseAdapter.getObjectCollectionForTable(testEntityConfiguration.tableName),
        ).toHaveLength(0);

        returnEmpty = true;
        await expect(
          entityMutatorFactory
            .forCreate(viewerContext, queryContextProvider.getQueryContext())
            .setField('stringField', 'anything')
            .createAsync(),
        ).rejects.toThrow(EntityNotFoundError);
      }

      // 3. Custom constructEntity whose getID() differs from the returned row falls back to loadByIDAsync
      {
        const mismatchedId = uuidv4();
        class MismatchedIDLoaderFactory extends EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        > {
          override constructionUtils(
            vc: ViewerContext,
            qc: EntityQueryContext,
            evalContext: EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >,
          ): EntityConstructionUtils<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            const base = super.constructionUtils(vc, qc, evalContext);
            const originalConstruct = base.constructEntity.bind(base);
            jest.spyOn(base, 'constructEntity').mockImplementation((fieldsObject) => {
              const constructed = originalConstruct(fieldsObject);
              jest.spyOn(constructed, 'getID').mockReturnValue(mismatchedId);
              return constructed;
            });
            return base;
          }
        }
        const { databaseAdapter, queryContextProvider, entityMutatorFactory } =
          buildCustomizedMutator(
            (companion, dataManager, metricsAdapter) =>
              new MismatchedIDLoaderFactory(companion as any, dataManager, metricsAdapter),
          );
        const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

        await expect(
          entityMutatorFactory
            .forCreate(viewerContext, queryContextProvider.getQueryContext())
            .setField('stringField', 'mismatch')
            .createAsync(),
        ).rejects.toThrow(EntityNotFoundError);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      }

      // 4. Custom EntityLoaderFactory.forLoad overrides loadByIDAsync (rejecting cleanly, or
      //    reloading fresh when an async loadByIDAsync overlaps a competing write)
      {
        const customLoadError = new Error('blocked by custom loadByIDAsync');
        class CustomForLoadFactory extends EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        > {
          override forLoad(
            vc: ViewerContext,
            qc: EntityQueryContext,
            evalContext: EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >,
          ): AuthorizationResultBasedEntityLoader<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            const loader = super.forLoad(vc, qc, evalContext);
            jest.spyOn(loader, 'loadByIDAsync').mockResolvedValue(result(customLoadError));
            return loader;
          }
        }
        const { databaseAdapter, queryContextProvider, entityMutatorFactory, afterHookCounts } =
          buildCustomizedMutator(
            (companion, dataManager, metricsAdapter) =>
              new CustomForLoadFactory(companion as any, dataManager, metricsAdapter),
          );
        const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

        await expect(
          entityMutatorFactory
            .forCreate(viewerContext, queryContextProvider.getQueryContext())
            .setField('stringField', 'custom-load')
            .createAsync(),
        ).rejects.toBe(customLoadError);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(afterHookCounts).toEqual({ afterCreate: 0, afterAll: 0, afterCommit: 0 });
      }
      {
        // Late reload inside a custom async loadByIDAsync invalidates newly observed cached keys
        // in both transactional DataLoaders and external cache while preserving the reloaded ID
        class AsyncWriteBeforeSuperLoadFactory extends EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        > {
          constructor(
            companion: any,
            dataManager: EntityDataManager<TestFields, 'customIdField'>,
            metricsAdapter: NoOpEntityMetricsAdapter,
            private readonly databaseAdapter: EntityDatabaseAdapter<TestFields, 'customIdField'>,
          ) {
            super(companion, dataManager, metricsAdapter);
          }

          override forLoad(
            vc: ViewerContext,
            qc: EntityQueryContext,
            evalContext: EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >,
          ): AuthorizationResultBasedEntityLoader<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            const loader = super.forLoad(vc, qc, evalContext);
            const originalLoadByID = loader.loadByIDAsync.bind(loader);
            jest.spyOn(loader, 'loadByIDAsync').mockImplementation(async (id) => {
              await this.databaseAdapter.updateAsync(qc, 'customIdField', id, {
                testIndexedField: 'updated-before-super-load',
              });
              return await originalLoadByID(id);
            });
            return loader;
          }
        }
        const { databaseAdapter, queryContextProvider, entityMutatorFactory, customLoaderFactory } =
          buildCustomizedMutator(
            (companion, dataManager, metricsAdapter) =>
              new AsyncWriteBeforeSuperLoadFactory(
                companion as any,
                dataManager,
                metricsAdapter,
                companion.tableDataCoordinator.databaseAdapter as unknown as EntityDatabaseAdapter<
                  TestFields,
                  'customIdField'
                >,
              ),
          );
        const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

        // Prime external cache miss for the post-update indexed key before create
        const nonTxLoader = customLoaderFactory.forLoad(
          viewerContext,
          queryContextProvider.getQueryContext(),
          { previousValue: null, cascadingDeleteCause: null },
        );
        expect(
          await nonTxLoader.loadByFieldEqualingAsync(
            'testIndexedField',
            'updated-before-super-load',
          ),
        ).toBeNull();
        fetchSpy.mockClear();

        let createdId!: string;
        await queryContextProvider.runInTransactionAsync(async (queryContext) => {
          const txLoader = customLoaderFactory.forLoad(viewerContext, queryContext, {
            previousValue: null,
            cascadingDeleteCause: null,
          });
          // Prime transactional miss for the post-update indexed key
          expect(
            await txLoader.loadByFieldEqualingAsync(
              'testIndexedField',
              'updated-before-super-load',
            ),
          ).toBeNull();
          expect(fetchSpy).toHaveBeenCalledTimes(1);

          const created = await enforceAsyncResult(
            entityMutatorFactory
              .forCreate(viewerContext, queryContext)
              .setField('stringField', 'initial')
              .setField('testIndexedField', 'before-super-load')
              .createAsync(),
          );
          createdId = created.getID();
          expect(created.getField('testIndexedField')).toBe('updated-before-super-load');
          expect(fetchSpy).toHaveBeenCalledTimes(2);

          // Reloaded ID stays warm in tx; newly observed indexed key was evicted in tx
          const byID = await enforceAsyncResult(
            AuthorizationResultBasedEntityLoader.prototype.loadByIDAsync.call(txLoader, createdId),
          );
          expect(byID.getField('testIndexedField')).toBe('updated-before-super-load');
          expect(fetchSpy).toHaveBeenCalledTimes(2);

          const byIndexedInTx = await txLoader.loadByFieldEqualingAsync(
            'testIndexedField',
            'updated-before-super-load',
          );
          expect(byIndexedInTx?.enforceValue().getID()).toBe(createdId);
          expect(fetchSpy).toHaveBeenCalledTimes(3);
        });

        // Newly observed indexed key was also invalidated in external cache post-commit
        const byIndexedAfterCommit = await nonTxLoader.loadByFieldEqualingAsync(
          'testIndexedField',
          'updated-before-super-load',
        );
        expect(byIndexedAfterCommit?.enforceValue().getID()).toBe(createdId);
      }

      // 4a-bis. Two-read custom loadByIDAsync (first consumes the returned row, then updates and
      //         reloads from DB) still invalidates newly observed keys in tx and external cache
      {
        class TwoReadOverrideFactory extends EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        > {
          constructor(
            companion: any,
            dataManager: EntityDataManager<TestFields, 'customIdField'>,
            metricsAdapter: NoOpEntityMetricsAdapter,
            private readonly databaseAdapter: EntityDatabaseAdapter<TestFields, 'customIdField'>,
          ) {
            super(companion, dataManager, metricsAdapter);
          }

          override forLoad(
            vc: ViewerContext,
            qc: EntityQueryContext,
            evalContext: EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >,
          ): AuthorizationResultBasedEntityLoader<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            const loader = super.forLoad(vc, qc, evalContext);
            const originalLoadByID = loader.loadByIDAsync.bind(loader);
            jest.spyOn(loader, 'loadByIDAsync').mockImplementation(async (id) => {
              const firstEntity = (await originalLoadByID(id)).enforceValue();
              await this.databaseAdapter.updateAsync(qc, 'customIdField', id, {
                testIndexedField: 'after-second-read',
              });
              if (qc.isInTransaction()) {
                this.invalidationUtils().invalidateEntityForTransaction(qc, firstEntity);
              }
              return await originalLoadByID(id);
            });
            return loader;
          }
        }
        const { databaseAdapter, queryContextProvider, entityMutatorFactory, customLoaderFactory } =
          buildCustomizedMutator(
            (companion, dataManager, metricsAdapter) =>
              new TwoReadOverrideFactory(
                companion as any,
                dataManager,
                metricsAdapter,
                companion.tableDataCoordinator.databaseAdapter as unknown as EntityDatabaseAdapter<
                  TestFields,
                  'customIdField'
                >,
              ),
          );
        const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
        const nonTxLoader = customLoaderFactory.forLoad(
          viewerContext,
          queryContextProvider.getQueryContext(),
          { previousValue: null, cascadingDeleteCause: null },
        );
        expect(
          await nonTxLoader.loadByFieldEqualingAsync('testIndexedField', 'after-second-read'),
        ).toBeNull();
        fetchSpy.mockClear();

        let createdId!: string;
        await queryContextProvider.runInTransactionAsync(async (queryContext) => {
          const txLoader = customLoaderFactory.forLoad(viewerContext, queryContext, {
            previousValue: null,
            cascadingDeleteCause: null,
          });
          expect(
            await txLoader.loadByFieldEqualingAsync('testIndexedField', 'after-second-read'),
          ).toBeNull();
          expect(fetchSpy).toHaveBeenCalledTimes(1);

          const created = await enforceAsyncResult(
            entityMutatorFactory
              .forCreate(viewerContext, queryContext)
              .setField('stringField', 'two-read')
              .setField('testIndexedField', 'before-second-read')
              .createAsync(),
          );
          createdId = created.getID();
          expect(created.getField('testIndexedField')).toBe('after-second-read');
          // First loadByIDAsync consumed the scoped row (0 fetches); second fetched from DB (1 fetch)
          expect(fetchSpy).toHaveBeenCalledTimes(2);

          const byID = await enforceAsyncResult(
            AuthorizationResultBasedEntityLoader.prototype.loadByIDAsync.call(txLoader, createdId),
          );
          expect(byID.getField('testIndexedField')).toBe('after-second-read');
          expect(fetchSpy).toHaveBeenCalledTimes(2);

          const byIndexedInTx = await txLoader.loadByFieldEqualingAsync(
            'testIndexedField',
            'after-second-read',
          );
          expect(byIndexedInTx?.enforceValue().getID()).toBe(createdId);
          expect(fetchSpy).toHaveBeenCalledTimes(3);
        });

        const byIndexedAfterCommit = await nonTxLoader.loadByFieldEqualingAsync(
          'testIndexedField',
          'after-second-read',
        );
        expect(byIndexedAfterCommit?.enforceValue().getID()).toBe(createdId);
      }

      // 4b. Write started inside post-insert constructEntity and awaited in custom loadByIDAsync
      //     still invalidates the scoped row across all TransactionalDataLoaderMode values
      for (const transactionalDataLoaderMode of [
        TransactionalDataLoaderMode.ENABLED,
        TransactionalDataLoaderMode.ENABLED_BATCH_ONLY,
        TransactionalDataLoaderMode.DISABLED,
      ]) {
        let pendingDelete: Promise<unknown> | undefined;
        class ConstructStartsDeleteFactory extends EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        > {
          constructor(
            companion: any,
            dataManager: EntityDataManager<TestFields, 'customIdField'>,
            metricsAdapter: NoOpEntityMetricsAdapter,
            private readonly databaseAdapter: EntityDatabaseAdapter<TestFields, 'customIdField'>,
          ) {
            super(companion, dataManager, metricsAdapter);
          }

          override constructionUtils(
            vc: ViewerContext,
            qc: EntityQueryContext,
            evalContext: EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >,
          ): EntityConstructionUtils<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            const base = super.constructionUtils(vc, qc, evalContext);
            const originalConstruct = base.constructEntity.bind(base);
            jest.spyOn(base, 'constructEntity').mockImplementation((fields) => {
              const entity = originalConstruct(fields);
              if (fields.customIdField !== '00000000-0000-0000-0000-000000000000') {
                pendingDelete = this.databaseAdapter.deleteAsync(
                  qc,
                  'customIdField',
                  fields.customIdField,
                );
              }
              return entity;
            });
            return base;
          }

          override forLoad(
            vc: ViewerContext,
            qc: EntityQueryContext,
            evalContext: EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >,
          ): AuthorizationResultBasedEntityLoader<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            const loader = super.forLoad(vc, qc, evalContext);
            const originalLoadByID = loader.loadByIDAsync.bind(loader);
            jest.spyOn(loader, 'loadByIDAsync').mockImplementation(async (id) => {
              await pendingDelete;
              return await originalLoadByID(id);
            });
            return loader;
          }
        }
        const { databaseAdapter, queryContextProvider, entityMutatorFactory, afterHookCounts } =
          buildCustomizedMutator(
            (companion, dataManager, metricsAdapter) =>
              new ConstructStartsDeleteFactory(
                companion as any,
                dataManager,
                metricsAdapter,
                companion.tableDataCoordinator.databaseAdapter as unknown as EntityDatabaseAdapter<
                  TestFields,
                  'customIdField'
                >,
              ),
          );
        const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

        await queryContextProvider.runInTransactionAsync(
          async (queryContext) => {
            await expect(
              entityMutatorFactory
                .forCreate(viewerContext, queryContext)
                .setField('stringField', 'deleted-in-construct')
                .createAsync(),
            ).rejects.toThrow(EntityNotFoundError);
          },
          { transactionalDataLoaderMode },
        );
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(afterHookCounts).toEqual({ afterCreate: 0, afterAll: 0, afterCommit: 0 });
      }

      // 4c. Rejected or forced reload in ENABLED clears a warm ID entry refilled during a paused
      //     loadByIDAsync before a delayed delete completes invalidation
      for (const variant of ['reuse', 'reloadAfterCreate', 'pre-existing-overlap'] as const) {
        const knownId = uuidv4();
        const otherId = uuidv4();
        let releaseLoad!: () => void;
        const loadGate = new Promise<void>((resolve) => {
          releaseLoad = resolve;
        });
        let signalLoadPaused!: () => void;
        const loadPaused = new Promise<void>((resolve) => {
          signalLoadPaused = resolve;
        });

        class PausingLoadFactory extends EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        > {
          override invalidationUtils(): ReturnType<
            EntityLoaderFactory<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              TestEntityPrivacyPolicy,
              keyof TestFields
            >['invalidationUtils']
          > {
            const utils = super.invalidationUtils();
            if (variant === 'reloadAfterCreate') {
              jest.spyOn(utils, 'shouldReloadAfterCreate').mockReturnValue(true);
            }
            return utils;
          }

          override forLoad(
            vc: ViewerContext,
            qc: EntityQueryContext,
            evalContext: EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >,
          ): AuthorizationResultBasedEntityLoader<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            const loader = super.forLoad(vc, qc, evalContext);
            const originalLoadByID = loader.loadByIDAsync.bind(loader);
            jest.spyOn(loader, 'loadByIDAsync').mockImplementation(async (id) => {
              if (id === knownId) {
                signalLoadPaused();
                await loadGate;
              }
              return await originalLoadByID(id);
            });
            return loader;
          }
        }
        const {
          databaseAdapter,
          queryContextProvider,
          entityMutatorFactory,
          customLoaderFactory,
          afterHookCounts,
        } = buildCustomizedMutator(
          (companion, dataManager, metricsAdapter) =>
            new PausingLoadFactory(companion as any, dataManager, metricsAdapter),
        );
        const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
        const originalDelete = databaseAdapter.deleteAsync.bind(databaseAdapter);
        let releaseDelete!: () => void;
        const deleteGate = new Promise<void>((resolve) => {
          releaseDelete = resolve;
        });
        const deleteExecuted = new Promise<void>((resolveDeleted) => {
          jest
            .spyOn(databaseAdapter, 'deleteAsync')
            .mockImplementationOnce(async (qc, idField, id, cols) => {
              const deleted = await originalDelete(qc, idField, id, cols);
              resolveDeleted();
              await deleteGate;
              return deleted;
            });
        });

        await queryContextProvider.runInTransactionAsync(async (queryContext) => {
          const heldOverlapWrite = variant === 'pre-existing-overlap';
          if (heldOverlapWrite) {
            queryContext.beginTreeWrite();
          }
          const createPromise = enforceAsyncResult(
            entityMutatorFactory
              .forCreate(viewerContext, queryContext)
              .setField('customIdField', knownId)
              .setField('stringField', 'warmed-then-deleted')
              .createAsync(),
          );
          let deletePromise: Promise<void> | undefined;
          try {
            await Promise.race([loadPaused, createPromise]);

            // Multi-ID load skips the single-ID scope and warms knownId in the ENABLED ID DataLoader
            const plainLoader = EntityLoaderFactory.prototype.forLoad.call(
              customLoaderFactory,
              viewerContext,
              queryContext,
              { previousValue: null, cascadingDeleteCause: null },
            );
            const multiLoaded = await plainLoader.loadManyByIDsAsync([knownId, otherId]);
            const insertedEntity = multiLoaded.get(knownId)!.enforceValue();
            expect(fetchSpy).toHaveBeenCalledTimes(1);

            // Start a delete whose DB deletion lands before its invalidation runs
            deletePromise = enforceAsyncResult(
              entityMutatorFactory.forDelete(insertedEntity, queryContext, null).deleteAsync(),
            );
            await Promise.race([deleteExecuted, deletePromise]);

            // Resuming create clears the warm ID entry and queries DB fresh before delete settles
            releaseLoad();
            await expect(createPromise).rejects.toThrow(EntityNotFoundError);
            expect(fetchSpy).toHaveBeenCalledTimes(2);
            expect(afterHookCounts).toEqual({ afterCreate: 0, afterAll: 0, afterCommit: 0 });
          } finally {
            releaseLoad();
            releaseDelete();
            if (heldOverlapWrite) {
              queryContext.endTreeWrite();
            }
            await Promise.allSettled([createPromise, deletePromise]);
          }
        });
      }

      // 5. Throwing forLoad fails before hooks or insert, leaving no row in a caller transaction
      {
        const factoryError = new Error('forLoad failed');
        class ThrowingForLoadFactory extends EntityLoaderFactory<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        > {
          override forLoad(): AuthorizationResultBasedEntityLoader<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            TestEntityPrivacyPolicy,
            keyof TestFields
          > {
            throw factoryError;
          }
        }
        const { databaseAdapter, queryContextProvider, entityMutatorFactory } =
          buildCustomizedMutator(
            (companion, dataManager, metricsAdapter) =>
              new ThrowingForLoadFactory(companion as any, dataManager, metricsAdapter),
          );
        const insertSpy = jest.spyOn(databaseAdapter, 'insertAsync');

        await queryContextProvider.runInTransactionAsync(async (queryContext) => {
          await expect(
            entityMutatorFactory
              .forCreate(viewerContext, queryContext)
              .setField('stringField', 'never-inserted')
              .createAsync(),
          ).rejects.toBe(factoryError);
        });
        expect(insertSpy).not.toHaveBeenCalled();
        expect(
          databaseAdapter.getObjectCollectionForTable(testEntityConfiguration.tableName),
        ).toHaveLength(0);
      }
    });

    it('reloads and invalidates post-insert changes when reloadAfterCreate is true without filling external cache on normal creates', async () => {
      type TriggeredFields = { id: string; slug: string };
      const sharedTable = 'reload_after_create_test';
      const defaultConfig = new EntityConfiguration<TriggeredFields, 'id'>({
        idField: 'id',
        tableName: sharedTable,
        schema: {
          id: new StringField({ columnName: 'id', cache: true }),
          slug: new StringField({ columnName: 'slug', cache: true }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      const reloadingConfig = new EntityConfiguration<TriggeredFields, 'id'>({
        idField: 'id',
        tableName: sharedTable,
        schema: {
          id: new StringField({ columnName: 'id', cache: true }),
          slug: new StringField({ columnName: 'slug', cache: true }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
        reloadAfterCreate: true,
      });
      const compositeSiblingConfig = new EntityConfiguration<TriggeredFields, 'id'>({
        idField: 'id',
        tableName: sharedTable,
        schema: {
          id: new StringField({ columnName: 'id', cache: true }),
          slug: new StringField({ columnName: 'slug', cache: true }),
        },
        compositeFieldDefinitions: [{ compositeField: ['id', 'slug'], cache: false }],
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });

      class TriggeredPrivacyPolicy extends EntityPrivacyPolicy<
        TriggeredFields,
        'id',
        ViewerContext,
        any
      > {
        protected override readonly createRules = [
          new AlwaysAllowPrivacyPolicyRule<TriggeredFields, 'id', ViewerContext, any>(),
        ];
        protected override readonly readRules = [
          new AlwaysAllowPrivacyPolicyRule<TriggeredFields, 'id', ViewerContext, any>(),
        ];
      }
      class DefaultCreateEntity extends Entity<TriggeredFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          TriggeredFields,
          'id',
          ViewerContext,
          DefaultCreateEntity,
          TriggeredPrivacyPolicy
        > {
          return {
            entityClass: DefaultCreateEntity,
            entityConfiguration: defaultConfig,
            privacyPolicyClass: TriggeredPrivacyPolicy,
          };
        }
      }
      class ReloadingCreateEntity extends Entity<TriggeredFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          TriggeredFields,
          'id',
          ViewerContext,
          ReloadingCreateEntity,
          TriggeredPrivacyPolicy
        > {
          return {
            entityClass: ReloadingCreateEntity,
            entityConfiguration: reloadingConfig,
            privacyPolicyClass: TriggeredPrivacyPolicy,
          };
        }
      }
      class CompositeSiblingEntity extends Entity<TriggeredFields, 'id', ViewerContext> {
        static defineCompanionDefinition(): EntityCompanionDefinition<
          TriggeredFields,
          'id',
          ViewerContext,
          CompositeSiblingEntity,
          TriggeredPrivacyPolicy
        > {
          return {
            entityClass: CompositeSiblingEntity,
            entityConfiguration: compositeSiblingConfig,
            privacyPolicyClass: TriggeredPrivacyPolicy,
          };
        }
      }

      const dataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
      const queryContextProvider = new StubQueryContextProvider();
      let adapterRef!: StubDatabaseAdapter<TriggeredFields, 'id'>;
      const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
      const companionProvider = new EntityCompanionProvider(
        new NoOpEntityMetricsAdapter(),
        new Map([
          [
            'postgres',
            {
              adapterProvider: {
                getDatabaseAdapter<
                  TFields extends Record<string, any>,
                  TIDField extends keyof TFields,
                >(
                  entityConfiguration: EntityConfiguration<TFields, TIDField>,
                ): EntityDatabaseAdapter<TFields, TIDField> {
                  const adapter = new StubDatabaseAdapter(entityConfiguration, dataStore);
                  adapterRef = adapter as unknown as StubDatabaseAdapter<TriggeredFields, 'id'>;
                  const originalInsert = adapter.insertAsync.bind(adapter);
                  jest.spyOn(adapter, 'insertAsync').mockImplementation(async (qc, object) => {
                    const inserted = await originalInsert(qc, object);
                    if ((inserted as unknown as TriggeredFields).slug === 'before-trigger') {
                      // Simulate an AFTER INSERT trigger updating slug after INSERT RETURNING
                      const rows = dataStore.get(sharedTable)!;
                      const idx = rows.findIndex(
                        (r) => r['id'] === (inserted as unknown as TriggeredFields).id,
                      );
                      rows[idx] = { ...rows[idx]!, slug: 'after-trigger' };
                    }
                    return inserted;
                  });
                  return adapter;
                },
              },
              queryContextProvider,
            },
          ],
        ]),
        new Map([['redis', { cacheAdapterProvider }]]),
      );
      const viewerContext = new ViewerContext(companionProvider);

      // Register DefaultCreateEntity first so the table coordinator has reloadAfterCreate = false,
      // proving ReloadingCreateEntity still honors its own classEntityConfiguration.reloadAfterCreate
      const defaultCompanion = companionProvider.getCompanionForEntity(DefaultCreateEntity);
      const cacheWriteSpy = jest.spyOn(
        defaultCompanion.tableDataCoordinator.cacheAdapter,
        'cacheHitsAndMissesAsync',
      );
      const fetchSpy = jest.spyOn(adapterRef, 'fetchManyWhereAsync');

      // 1. Default entity uses returned row, never fills external cache, and isolates concurrent
      //    separate transactions on one ViewerContext
      const [c1, c2] = await Promise.all([
        DefaultCreateEntity.creator(viewerContext).setField('slug', 'fast-1').createAsync(),
        DefaultCreateEntity.creator(viewerContext).setField('slug', 'fast-2').createAsync(),
      ]);
      expect(c1.getField('slug')).toBe('fast-1');
      expect(c2.getField('slug')).toBe('fast-2');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(cacheWriteSpy).not.toHaveBeenCalled();

      // 2. Reloading entity observes AFTER trigger change, preserves its reloaded ID entry in tx,
      //    evicts the trigger-written slug from tx DataLoaders, and invalidates it in external cache
      expect(
        await ReloadingCreateEntity.loader(viewerContext).loadByFieldEqualingAsync(
          'slug',
          'after-trigger',
        ),
      ).toBeNull();
      fetchSpy.mockClear();

      await queryContextProvider.runInTransactionAsync(async (queryContext) => {
        const loader = ReloadingCreateEntity.loader(viewerContext, queryContext);
        const siblingLoader = CompositeSiblingEntity.loader(viewerContext, queryContext);
        const knownId = 'triggered-row-id';
        expect(await loader.loadByFieldEqualingAsync('slug', 'after-trigger')).toBeNull();
        expect(
          await siblingLoader.loadByCompositeFieldEqualingAsync(['id', 'slug'], {
            id: knownId,
            slug: 'after-trigger',
          }),
        ).toBeNull();
        expect(fetchSpy).toHaveBeenCalledTimes(2);

        const created = await ReloadingCreateEntity.creator(viewerContext, queryContext)
          .setField('id', knownId)
          .setField('slug', 'before-trigger')
          .createAsync();
        expect(created.getField('slug')).toBe('after-trigger');
        expect(fetchSpy).toHaveBeenCalledTimes(3);

        // Reloaded ID entry stayed intact in the transactional DataLoader
        const byID = await loader.loadByIDAsync(created.getID());
        expect(byID.getField('slug')).toBe('after-trigger');
        expect(fetchSpy).toHaveBeenCalledTimes(3);

        // Trigger-modified slug and sibling class composite loader were evicted in tx
        const bySlugInTx = await loader.loadByFieldEqualingAsync('slug', 'after-trigger');
        expect(bySlugInTx?.getID()).toBe(created.getID());
        const byCompositeInTx = await siblingLoader.loadByCompositeFieldEqualingAsync(
          ['id', 'slug'],
          { id: knownId, slug: 'after-trigger' },
        );
        expect(byCompositeInTx?.getID()).toBe(knownId);
        expect(fetchSpy).toHaveBeenCalledTimes(5);
      });

      // Trigger-modified slug was also invalidated in external cache post-commit
      const bySlugAfterCommit = await ReloadingCreateEntity.loader(
        viewerContext,
      ).loadByFieldEqualingAsync('slug', 'after-trigger');
      expect(bySlugAfterCommit?.getField('slug')).toBe('after-trigger');

      // 3. Direct EntityDatabaseAdapter.insertAsync on another table with a cross-table side effect
      //    advances the tree generation so an overlapping create reloads across all modes
      const otherConfig = new EntityConfiguration<{ id: string; parentId: string }, 'id'>({
        idField: 'id',
        tableName: 'other_trigger_table',
        schema: {
          id: new StringField({ columnName: 'id', cache: false }),
          parentId: new StringField({ columnName: 'parent_id', cache: false }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      });
      const otherAdapter = new StubDatabaseAdapter(otherConfig, dataStore);
      for (const transactionalDataLoaderMode of [
        TransactionalDataLoaderMode.ENABLED,
        TransactionalDataLoaderMode.ENABLED_BATCH_ONLY,
        TransactionalDataLoaderMode.DISABLED,
      ]) {
        const orderId = `order-${transactionalDataLoaderMode}`;
        const originalInsert = adapterRef.insertAsync.bind(adapterRef);
        const originalOtherInsert = otherAdapter['insertInternalAsync'].bind(otherAdapter);
        let releaseOrderInsert!: () => void;
        let releaseOtherInsert!: () => void;
        const orderStored = new Promise<void>((resolve) => {
          jest.spyOn(adapterRef, 'insertAsync').mockImplementationOnce(async (qc, obj) => {
            const row = await originalInsert(qc, obj);
            resolve();
            await new Promise<void>((done) => {
              releaseOrderInsert = done;
            });
            return row;
          });
        });
        const otherTriggered = new Promise<void>((resolve) => {
          jest
            .spyOn(otherAdapter as any, 'insertInternalAsync')
            .mockImplementationOnce(async (qi: any, tableName: any, obj: any) => {
              const rows = await originalOtherInsert(qi, tableName, obj);
              const orderRows = dataStore.get(sharedTable)!;
              const idx = orderRows.findIndex((r) => r['id'] === orderId);
              orderRows[idx] = { ...orderRows[idx]!, slug: 'updated-by-other-insert' };
              resolve();
              await new Promise<void>((done) => {
                releaseOtherInsert = done;
              });
              return rows;
            });
        });

        await queryContextProvider.runInTransactionAsync(
          async (queryContext) => {
            const createPromise = DefaultCreateEntity.creator(viewerContext, queryContext)
              .setField('id', orderId)
              .setField('slug', 'initial-order')
              .createAsync();
            let otherInsertPromise: Promise<unknown> | undefined;
            try {
              await Promise.race([orderStored, createPromise]);
              otherInsertPromise = otherAdapter.insertAsync(queryContext, {
                parentId: orderId,
              });
              await Promise.race([otherTriggered, otherInsertPromise]);

              // Release order insert BEFORE otherAdapter.insertAsync returns
              releaseOrderInsert();
              const createdOrder = await createPromise;
              expect(createdOrder.getField('slug')).toBe('updated-by-other-insert');
            } finally {
              releaseOrderInsert?.();
              releaseOtherInsert?.();
              await Promise.allSettled([createPromise, otherInsertPromise]);
            }
          },
          { transactionalDataLoaderMode },
        );
      }

      // 3b. Reentrant direct insertAsync on adapter B launched synchronously from adapter A's
      //     insertAsync wrapper cannot consume adapter A's create tracking exemption, so a later
      //     create on C still sees B's active write across all TransactionalDataLoaderMode values
      for (const transactionalDataLoaderMode of [
        TransactionalDataLoaderMode.ENABLED,
        TransactionalDataLoaderMode.ENABLED_BATCH_ONLY,
        TransactionalDataLoaderMode.DISABLED,
      ]) {
        const cId = `reentrant-c-${transactionalDataLoaderMode}`;
        let releaseBStart!: () => void;
        const bStartGate = new Promise<void>((resolve) => {
          releaseBStart = resolve;
        });
        let releaseBEnd!: () => void;
        const bEndGate = new Promise<void>((resolve) => {
          releaseBEnd = resolve;
        });
        let signalBMutatedC!: () => void;
        const bMutatedC = new Promise<void>((resolve) => {
          signalBMutatedC = resolve;
        });
        let releaseCInsert!: () => void;
        const cInsertGate = new Promise<void>((resolve) => {
          releaseCInsert = resolve;
        });
        let signalCStored!: () => void;
        const cStored = new Promise<void>((resolve) => {
          signalCStored = resolve;
        });
        let bPromise: Promise<unknown> | undefined;

        const originalOtherInsert = otherAdapter['insertInternalAsync'].bind(otherAdapter);
        jest
          .spyOn(otherAdapter as any, 'insertInternalAsync')
          .mockImplementationOnce(async (qi: any, tableName: any, obj: any) => {
            await bStartGate;
            const rows = await originalOtherInsert(qi, tableName, obj);
            const cRows = dataStore.get(sharedTable)!;
            const idx = cRows.findIndex((r) => r['id'] === cId);
            cRows[idx] = { ...cRows[idx]!, slug: 'mutated-by-reentrant-b' };
            signalBMutatedC();
            await bEndGate;
            return rows;
          });

        const protoInsert = Object.getPrototypeOf(Object.getPrototypeOf(adapterRef)).insertAsync;
        jest
          .spyOn(adapterRef, 'insertAsync')
          .mockImplementationOnce((qc, obj) => {
            // Synchronously start direct insert on adapter B before forwarding A's insert
            bPromise = otherAdapter.insertAsync(qc, { parentId: 'from-a' });
            return protoInsert.call(adapterRef, qc, obj);
          })
          .mockImplementationOnce(async (qc, obj) => {
            const row = await protoInsert.call(adapterRef, qc, obj);
            signalCStored();
            await cInsertGate;
            return row;
          });

        await queryContextProvider.runInTransactionAsync(
          async (queryContext) => {
            let cPromise: Promise<DefaultCreateEntity> | undefined;
            try {
              // 1. A finishes while B is still held before its DB operation
              await DefaultCreateEntity.creator(viewerContext, queryContext)
                .setField('slug', 'a-initial')
                .createAsync();

              // 2. C starts while B is still pending; activeWriteCount must still be > 0
              fetchSpy.mockClear();
              cPromise = DefaultCreateEntity.creator(viewerContext, queryContext)
                .setField('id', cId)
                .setField('slug', 'c-initial')
                .createAsync();
              await Promise.race([cStored, cPromise]);

              // 3. Let B mutate C's row, then release C before B returns
              releaseBStart();
              await Promise.race([bMutatedC, bPromise!]);
              releaseCInsert();
              const createdC = await cPromise;
              expect(createdC.getField('slug')).toBe('mutated-by-reentrant-b');
              expect(fetchSpy).toHaveBeenCalledTimes(1);

              // Drain B, then confirm a subsequent isolated create still needs 0 fetches
              releaseBEnd();
              await bPromise;
              fetchSpy.mockClear();
              const isolated = await DefaultCreateEntity.creator(viewerContext, queryContext)
                .setField('slug', 'isolated-after-b')
                .createAsync();
              expect(isolated.getField('slug')).toBe('isolated-after-b');
              expect(fetchSpy).not.toHaveBeenCalled();
            } finally {
              releaseBStart();
              releaseBEnd();
              releaseCInsert();
              await Promise.allSettled([bPromise, cPromise]);
            }
          },
          { transactionalDataLoaderMode },
        );
      }

      // 4. Shared tree state propagates writes independently of savepoints (grandchild create
      //    during open root write reloads even though no other savepoint exists outside its
      //    ancestry), and a root create after grandchild rollback uses the fast path with 0 fetches
      fetchSpy.mockClear();
      await queryContextProvider.runInTransactionAsync(async (rootQc) => {
        // Grandchild create with an active root write (no active savepoint outside grandchild's
        // ancestry) forces reload solely via shared treeState.activeWriteCount
        rootQc.beginTreeWrite();
        try {
          await rootQc.runInNestedTransactionAsync(async (childQc) => {
            await childQc.runInNestedTransactionAsync(async (grandchildQc) => {
              expect(grandchildQc.hasActiveOtherSavepoint()).toBe(false);
              const genBeforeGrandchildWrite = rootQc.getTreeInvalidationGeneration();
              const createdInGrandchild = await DefaultCreateEntity.creator(
                viewerContext,
                grandchildQc,
              )
                .setField('slug', 'grandchild-under-root-write')
                .createAsync();
              expect(rootQc.getTreeInvalidationGeneration()).toBeGreaterThan(
                genBeforeGrandchildWrite,
              );
              expect(createdInGrandchild.getField('slug')).toBe('grandchild-under-root-write');
              expect(fetchSpy).toHaveBeenCalledTimes(1);
            });
          });
        } finally {
          rootQc.endTreeWrite();
        }

        // Grandchild write held open during a root create advances root generation immediately and
        // rolls back cleanly, after which a sequential root create needs 0 fetches
        fetchSpy.mockClear();
        let releaseGrandchild!: () => void;
        const grandchildGate = new Promise<void>((resolve) => {
          releaseGrandchild = resolve;
        });
        let markGrandchildOpen!: () => void;
        const grandchildOpen = new Promise<void>((resolve) => {
          markGrandchildOpen = resolve;
        });
        const genBeforeNested = rootQc.getTreeInvalidationGeneration();
        const nestedPromise = rootQc.runInNestedTransactionAsync(async (childQc) => {
          await childQc.runInNestedTransactionAsync(async (grandchildQc) => {
            const genBeforeWrite = rootQc.getTreeInvalidationGeneration();
            grandchildQc.beginTreeWrite();
            expect(rootQc.getTreeInvalidationGeneration()).toBe(genBeforeWrite + 1);
            try {
              markGrandchildOpen();
              await grandchildGate;
              throw new Error('rollback grandchild');
            } finally {
              grandchildQc.endTreeWrite();
            }
          });
        });
        try {
          await Promise.race([grandchildOpen, nestedPromise]);
          expect(rootQc.getTreeInvalidationGeneration()).toBeGreaterThan(genBeforeNested);
          const duringOverlap = await DefaultCreateEntity.creator(viewerContext, rootQc)
            .setField('slug', 'during-grandchild')
            .createAsync();
          expect(duringOverlap.getField('slug')).toBe('during-grandchild');
          expect(fetchSpy).toHaveBeenCalledTimes(1);

          releaseGrandchild();
          await expect(nestedPromise).rejects.toThrow('rollback grandchild');

          const afterRollback = await DefaultCreateEntity.creator(viewerContext, rootQc)
            .setField('slug', 'after-grandchild')
            .createAsync();
          expect(afterRollback.getField('slug')).toBe('after-grandchild');
          expect(fetchSpy).toHaveBeenCalledTimes(1);
        } finally {
          releaseGrandchild();
          await Promise.allSettled([nestedPromise]);
        }
      });
    });

    it('reloads Date and reference-keyed object IDs while priming Buffer IDs without a fetch', async () => {
      // 1. Date ID falls back to reload so sub-millisecond mismatches reject instead of priming
      {
        type DateIDFields = { id: Date; label: string };
        const dateConfig = new EntityConfiguration<DateIDFields, 'id'>({
          idField: 'id',
          tableName: 'date_id_mutator_test',
          schema: {
            id: new DateField({ columnName: 'id', cache: false }),
            label: new StringField({ columnName: 'label' }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });
        class DatePolicy extends EntityPrivacyPolicy<
          DateIDFields,
          'id',
          ViewerContext,
          DateIDEntity
        > {
          protected override readonly createRules = [
            new AlwaysAllowPrivacyPolicyRule<DateIDFields, 'id', ViewerContext, DateIDEntity>(),
          ];
          protected override readonly readRules = [
            new AlwaysAllowPrivacyPolicyRule<DateIDFields, 'id', ViewerContext, DateIDEntity>(),
          ];
        }
        class DateIDEntity extends Entity<DateIDFields, 'id', ViewerContext> {
          static defineCompanionDefinition(): EntityCompanionDefinition<
            DateIDFields,
            'id',
            ViewerContext,
            DateIDEntity,
            DatePolicy
          > {
            return {
              entityClass: DateIDEntity,
              entityConfiguration: dateConfig,
              privacyPolicyClass: DatePolicy,
            };
          }
        }

        const dataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
        const queryContextProvider = new StubQueryContextProvider();
        const adapter = new StubDatabaseAdapter(dateConfig, dataStore);
        const insertedDate = new Date('2025-07-01T00:00:00.123Z');
        // Return a row without storing a matching ms timestamp to simulate PG microsecond mismatch
        jest
          .spyOn(adapter, 'insertAsync')
          .mockResolvedValue({ id: insertedDate, label: 'microsecond-default' });
        const fetchSpy = jest.spyOn(adapter, 'fetchManyWhereAsync');

        const companionProvider = new EntityCompanionProvider(
          new NoOpEntityMetricsAdapter(),
          new Map([
            [
              'postgres',
              {
                adapterProvider: { getDatabaseAdapter: () => adapter as any },
                queryContextProvider,
              },
            ],
          ]),
          new Map([['redis', { cacheAdapterProvider: new NoCacheStubCacheAdapterProvider() }]]),
        );
        const viewerContext = new ViewerContext(companionProvider);

        await expect(
          DateIDEntity.creator(viewerContext)
            .setField('label', 'microsecond-default')
            .createAsync(),
        ).rejects.toThrow(EntityNotFoundError);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      }

      // 2. Reference-keyed object ID falls back to reload and fails when decoded as a fresh object
      {
        type ObjectIDFields = { id: { k: string }; label: string };
        const objectConfig = new EntityConfiguration<ObjectIDFields, 'id'>({
          idField: 'id',
          tableName: 'object_id_mutator_test',
          schema: {
            id: new JSONObjectField({ columnName: 'id', cache: false }),
            label: new StringField({ columnName: 'label' }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });
        class ObjectPolicy extends EntityPrivacyPolicy<
          ObjectIDFields,
          'id',
          ViewerContext,
          ObjectIDEntity
        > {
          protected override readonly createRules = [
            new AlwaysAllowPrivacyPolicyRule<ObjectIDFields, 'id', ViewerContext, ObjectIDEntity>(),
          ];
          protected override readonly readRules = [
            new AlwaysAllowPrivacyPolicyRule<ObjectIDFields, 'id', ViewerContext, ObjectIDEntity>(),
          ];
        }
        class ObjectIDEntity extends Entity<ObjectIDFields, 'id', ViewerContext> {
          static defineCompanionDefinition(): EntityCompanionDefinition<
            ObjectIDFields,
            'id',
            ViewerContext,
            ObjectIDEntity,
            ObjectPolicy
          > {
            return {
              entityClass: ObjectIDEntity,
              entityConfiguration: objectConfig,
              privacyPolicyClass: ObjectPolicy,
            };
          }
        }

        const dataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
        const queryContextProvider = new StubQueryContextProvider();
        const adapter = new StubDatabaseAdapter(objectConfig, dataStore);
        jest.spyOn(adapter, 'insertAsync').mockResolvedValue({ id: { k: 'a' }, label: 'obj' });
        // Simulate JSONB driver returning a freshly decoded object on SELECT
        jest
          .spyOn(adapter as any, 'fetchManyWhereInternalAsync')
          .mockResolvedValue([{ id: { k: 'a' }, label: 'obj' }]);
        const fetchSpy = jest.spyOn(adapter, 'fetchManyWhereAsync');

        const companionProvider = new EntityCompanionProvider(
          new NoOpEntityMetricsAdapter(),
          new Map([
            [
              'postgres',
              {
                adapterProvider: { getDatabaseAdapter: () => adapter as any },
                queryContextProvider,
              },
            ],
          ]),
          new Map([['redis', { cacheAdapterProvider: new NoCacheStubCacheAdapterProvider() }]]),
        );
        const viewerContext = new ViewerContext(companionProvider);

        await expect(
          ObjectIDEntity.creator(viewerContext)
            .setField('id', { k: 'a' })
            .setField('label', 'obj')
            .createAsync(),
        ).rejects.toThrow('Unexpected object field value during database result transformation');
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      }

      // 3. Value-keyed Buffer ID takes the fast path without fetching and hits primed loads by equal Buffer
      {
        type BufferIDFields = { id: Buffer; label: string };
        const bufferConfig = new EntityConfiguration<BufferIDFields, 'id'>({
          idField: 'id',
          tableName: 'buffer_id_mutator_test',
          schema: {
            id: new BufferField({ columnName: 'id', cache: false }),
            label: new StringField({ columnName: 'label' }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });
        class BufferPolicy extends EntityPrivacyPolicy<
          BufferIDFields,
          'id',
          ViewerContext,
          BufferIDEntity
        > {
          protected override readonly createRules = [
            new AlwaysAllowPrivacyPolicyRule<BufferIDFields, 'id', ViewerContext, BufferIDEntity>(),
          ];
          protected override readonly readRules = [
            new AlwaysAllowPrivacyPolicyRule<BufferIDFields, 'id', ViewerContext, BufferIDEntity>(),
          ];
        }
        class BufferIDEntity extends Entity<BufferIDFields, 'id', ViewerContext> {
          static defineCompanionDefinition(): EntityCompanionDefinition<
            BufferIDFields,
            'id',
            ViewerContext,
            BufferIDEntity,
            BufferPolicy
          > {
            return {
              entityClass: BufferIDEntity,
              entityConfiguration: bufferConfig,
              privacyPolicyClass: BufferPolicy,
            };
          }
        }

        const dataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
        const queryContextProvider = new StubQueryContextProvider();
        const adapter = new StubDatabaseAdapter(bufferConfig, dataStore);
        const insertedBuffer = Buffer.from([1, 2, 3, 4]);
        jest
          .spyOn(adapter, 'insertAsync')
          .mockResolvedValue({ id: insertedBuffer, label: 'buf-ok' });
        const fetchSpy = jest.spyOn(adapter, 'fetchManyWhereAsync');

        const companionProvider = new EntityCompanionProvider(
          new NoOpEntityMetricsAdapter(),
          new Map([
            [
              'postgres',
              {
                adapterProvider: { getDatabaseAdapter: () => adapter as any },
                queryContextProvider,
              },
            ],
          ]),
          new Map([['redis', { cacheAdapterProvider: new NoCacheStubCacheAdapterProvider() }]]),
        );
        const viewerContext = new ViewerContext(companionProvider);

        await queryContextProvider.runInTransactionAsync(async (queryContext) => {
          const created = await BufferIDEntity.creator(viewerContext, queryContext)
            .setField('id', insertedBuffer)
            .setField('label', 'buf-ok')
            .createAsync();
          expect(created.getField('label')).toBe('buf-ok');
          expect(fetchSpy).not.toHaveBeenCalled();

          const loaded = await BufferIDEntity.loader(viewerContext, queryContext).loadByIDAsync(
            Buffer.from([1, 2, 3, 4]),
          );
          expect(loaded.getField('label')).toBe('buf-ok');
          expect(fetchSpy).not.toHaveBeenCalled();
        });
      }

      // 4. Unsafe integers and callable function IDs fall back to reload, while safe integers prime without fetching
      {
        type IntIDFields = { id: number; label: string };
        const intConfig = new EntityConfiguration<IntIDFields, 'id'>({
          idField: 'id',
          tableName: 'int_id_mutator_test',
          schema: {
            id: new IntField({ columnName: 'id', cache: false }),
            label: new StringField({ columnName: 'label' }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });
        class IntPolicy extends EntityPrivacyPolicy<IntIDFields, 'id', ViewerContext, IntIDEntity> {
          protected override readonly createRules = [
            new AlwaysAllowPrivacyPolicyRule<IntIDFields, 'id', ViewerContext, IntIDEntity>(),
          ];
          protected override readonly readRules = [
            new AlwaysAllowPrivacyPolicyRule<IntIDFields, 'id', ViewerContext, IntIDEntity>(),
          ];
        }
        class IntIDEntity extends Entity<IntIDFields, 'id', ViewerContext> {
          static defineCompanionDefinition(): EntityCompanionDefinition<
            IntIDFields,
            'id',
            ViewerContext,
            IntIDEntity,
            IntPolicy
          > {
            return {
              entityClass: IntIDEntity,
              entityConfiguration: intConfig,
              privacyPolicyClass: IntPolicy,
            };
          }
        }
        const intDataStore = new Map<string, Readonly<{ [key: string]: any }>[]>();
        const intQueryContextProvider = new StubQueryContextProvider();
        const intAdapter = new StubDatabaseAdapter(intConfig, intDataStore);
        const intFetchSpy = jest.spyOn(intAdapter, 'fetchManyWhereAsync');
        const intCompanionProvider = new EntityCompanionProvider(
          new NoOpEntityMetricsAdapter(),
          new Map([
            [
              'postgres',
              {
                adapterProvider: { getDatabaseAdapter: () => intAdapter as any },
                queryContextProvider: intQueryContextProvider,
              },
            ],
          ]),
          new Map([['redis', { cacheAdapterProvider: new NoCacheStubCacheAdapterProvider() }]]),
        );
        const intViewerContext = new ViewerContext(intCompanionProvider);

        // Safe integer primes without fetching
        jest.spyOn(intAdapter, 'insertAsync').mockResolvedValueOnce({ id: 42, label: 'safe-int' });
        await intQueryContextProvider.runInTransactionAsync(async (queryContext) => {
          const created = await IntIDEntity.creator(intViewerContext, queryContext)
            .setField('id', 42)
            .setField('label', 'safe-int')
            .createAsync();
          expect(created.getID()).toBe(42);
          expect(intFetchSpy).not.toHaveBeenCalled();
        });

        // Unsafe integer (e.g. 9007199254740993 rounded to 9007199254740992) reloads and rejects on miss
        jest
          .spyOn(intAdapter, 'insertAsync')
          .mockResolvedValueOnce({ id: 9007199254740992, label: 'unsafe-int' });
        await expect(
          IntIDEntity.creator(intViewerContext).setField('label', 'unsafe-int').createAsync(),
        ).rejects.toThrow(EntityNotFoundError);
        expect(intFetchSpy).toHaveBeenCalledTimes(1);

        // Callable function ID falls back to reload and fails when decoded as a fresh function
        class CallableField extends EntityFieldDefinition<() => string, true> {
          protected validateInputValueInternal(value: () => string): boolean {
            return typeof value === 'function';
          }
        }
        type FnIDFields = { id: () => string; label: string };
        const fnConfig = new EntityConfiguration<FnIDFields, 'id'>({
          idField: 'id',
          tableName: 'fn_id_mutator_test',
          schema: {
            id: new CallableField({ columnName: 'id', cache: false }),
            label: new StringField({ columnName: 'label' }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });
        class FnPolicy extends EntityPrivacyPolicy<FnIDFields, 'id', ViewerContext, FnIDEntity> {
          protected override readonly createRules = [
            new AlwaysAllowPrivacyPolicyRule<FnIDFields, 'id', ViewerContext, FnIDEntity>(),
          ];
          protected override readonly readRules = [
            new AlwaysAllowPrivacyPolicyRule<FnIDFields, 'id', ViewerContext, FnIDEntity>(),
          ];
        }
        class FnIDEntity extends Entity<FnIDFields, 'id', ViewerContext> {
          static defineCompanionDefinition(): EntityCompanionDefinition<
            FnIDFields,
            'id',
            ViewerContext,
            FnIDEntity,
            FnPolicy
          > {
            return {
              entityClass: FnIDEntity,
              entityConfiguration: fnConfig,
              privacyPolicyClass: FnPolicy,
            };
          }
        }
        const fnAdapter = new StubDatabaseAdapter(fnConfig, new Map());
        jest.spyOn(fnAdapter, 'insertAsync').mockResolvedValueOnce({ id: () => 'k', label: 'fn' });
        jest
          .spyOn(fnAdapter as any, 'fetchManyWhereInternalAsync')
          .mockResolvedValueOnce([{ id: () => 'k', label: 'fn' }]);
        const fnFetchSpy = jest.spyOn(fnAdapter, 'fetchManyWhereAsync');
        const fnViewerContext = new ViewerContext(
          new EntityCompanionProvider(
            new NoOpEntityMetricsAdapter(),
            new Map([
              [
                'postgres',
                {
                  adapterProvider: { getDatabaseAdapter: () => fnAdapter as any },
                  queryContextProvider: new StubQueryContextProvider(),
                },
              ],
            ]),
            new Map([['redis', { cacheAdapterProvider: new NoCacheStubCacheAdapterProvider() }]]),
          ),
        );
        await expect(
          FnIDEntity.creator(fnViewerContext)
            .setField('id', () => 'k')
            .setField('label', 'fn')
            .createAsync(),
        ).rejects.toThrow('Unexpected object field value during database result transformation');
        expect(fnFetchSpy).toHaveBeenCalledTimes(1);
      }
    });

    it('executes triggers', async () => {
      const viewerContext = mock<ViewerContext>();
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const id2 = uuidv4();
      const { mutationTriggers, entityMutatorFactory } = createEntityMutatorFactory([
        {
          customIdField: id1,
          stringField: 'huh',
          testIndexedField: '4',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
        {
          customIdField: id2,
          stringField: 'huh',
          testIndexedField: '5',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
      ]);

      const triggerSpies = setUpMutationTriggerSpies(mutationTriggers);

      await enforceAsyncResult(
        entityMutatorFactory
          .forCreate(viewerContext, queryContext)
          .setField('stringField', 'huh')
          .createAsync(),
      );

      verifyTriggerCounts(
        viewerContext,
        triggerSpies,
        {
          beforeCreate: true,
          afterCreate: true,
          beforeUpdate: false,
          afterUpdate: false,
          beforeDelete: false,
          afterDelete: false,
        },
        { type: EntityMutationType.CREATE },
      );
    });

    it('executes validators', async () => {
      const viewerContext = mock<ViewerContext>();
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const id2 = uuidv4();
      const { mutationValidators, entityMutatorFactory } = createEntityMutatorFactory([
        {
          customIdField: id1,
          stringField: 'huh',
          testIndexedField: '4',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
        {
          customIdField: id2,
          stringField: 'huh',
          testIndexedField: '5',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
      ]);

      const validatorSpies = setUpMutationValidatorSpies(mutationValidators);

      await enforceAsyncResult(
        entityMutatorFactory
          .forCreate(viewerContext, queryContext)
          .setField('stringField', 'huh')
          .createAsync(),
      );

      verifyValidatorCounts(
        viewerContext,
        validatorSpies,
        {
          beforeCreateAndUpdate: true,
          beforeDelete: false,
        },
        { type: EntityMutationType.CREATE },
      );
    });
  });

  describe('forUpdate', () => {
    it('updates entities', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const id2 = uuidv4();
      const { entityMutatorFactory, entityLoaderFactory } = createEntityMutatorFactory([
        {
          customIdField: id1,
          stringField: 'huh',
          testIndexedField: '3',
          intField: 3,
          dateField: new Date(),
          nullableField: null,
        },
        {
          customIdField: id2,
          stringField: 'huh',
          testIndexedField: '4',
          intField: 3,
          dateField: new Date(),
          nullableField: null,
        },
      ]);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id2),
      );

      const updatedEntity = await enforceAsyncResult(
        entityMutatorFactory
          .forUpdate(existingEntity, queryContext, /* cascadingDeleteCause */ null)
          .setField('stringField', 'huh2')
          .updateAsync(),
      );

      expect(updatedEntity).toBeTruthy();
      expect(updatedEntity.getAllFields()).not.toMatchObject(existingEntity.getAllFields());
      expect(updatedEntity.getField('stringField')).toEqual('huh2');

      const reloadedEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id2),
      );
      expect(reloadedEntity.getAllFields()).toMatchObject(updatedEntity.getAllFields());
    });

    it('checks privacy', async () => {
      const viewerContext = mock<ViewerContext>();
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const id2 = uuidv4();
      const { privacyPolicy, entityMutatorFactory, entityLoaderFactory } =
        createEntityMutatorFactory([
          {
            customIdField: id1,
            stringField: 'huh',
            testIndexedField: '3',
            intField: 3,
            dateField: new Date(),
            nullableField: null,
          },
          {
            customIdField: id2,
            stringField: 'huh',
            testIndexedField: '4',
            intField: 3,
            dateField: new Date(),
            nullableField: null,
          },
        ]);

      const spiedPrivacyPolicy = spy(privacyPolicy);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, { previousValue: null, cascadingDeleteCause: null })
          .loadByIDAsync(id2),
      );

      await enforceAsyncResult(
        entityMutatorFactory
          .forUpdate(existingEntity, queryContext, /* cascadingDeleteCause */ null)
          .setField('stringField', 'huh2')
          .updateAsync(),
      );

      verify(
        spiedPrivacyPolicy.authorizeUpdateAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          deepEqual({ previousValue: existingEntity, cascadingDeleteCause: null }),
          anyOfClass(TestEntity),
          anything(),
        ),
      ).once();

      verify(
        spiedPrivacyPolicy.authorizeReadAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          deepEqual({ previousValue: existingEntity, cascadingDeleteCause: null }),
          anyOfClass(TestEntity),
          anything(),
        ),
      ).once();
    });

    it('executes triggers', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const id2 = uuidv4();
      const { mutationTriggers, entityMutatorFactory, entityLoaderFactory } =
        createEntityMutatorFactory([
          {
            customIdField: id1,
            stringField: 'huh',
            testIndexedField: '3',
            intField: 3,
            dateField: new Date(),
            nullableField: null,
          },
          {
            customIdField: id2,
            stringField: 'huh',
            testIndexedField: '4',
            intField: 3,
            dateField: new Date(),
            nullableField: null,
          },
        ]);

      const triggerSpies = setUpMutationTriggerSpies(mutationTriggers);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id2),
      );

      await enforceAsyncResult(
        entityMutatorFactory
          .forUpdate(existingEntity, queryContext, /* cascadingDeleteCause */ null)
          .setField('stringField', 'huh2')
          .updateAsync(),
      );

      verifyTriggerCounts(
        viewerContext,
        triggerSpies,
        {
          beforeCreate: false,
          afterCreate: false,
          beforeUpdate: true,
          afterUpdate: true,
          beforeDelete: false,
          afterDelete: false,
        },
        {
          type: EntityMutationType.UPDATE,
          previousValue: existingEntity,
          cascadingDeleteCause: null,
        },
      );
    });

    it('executes validators', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const id2 = uuidv4();
      const { mutationValidators, entityMutatorFactory, entityLoaderFactory } =
        createEntityMutatorFactory([
          {
            customIdField: id1,
            stringField: 'huh',
            testIndexedField: '3',
            intField: 3,
            dateField: new Date(),
            nullableField: null,
          },
          {
            customIdField: id2,
            stringField: 'huh',
            testIndexedField: '4',
            intField: 3,
            dateField: new Date(),
            nullableField: null,
          },
        ]);

      const validatorSpies = setUpMutationValidatorSpies(mutationValidators);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id2),
      );

      await enforceAsyncResult(
        entityMutatorFactory
          .forUpdate(existingEntity, queryContext, /* cascadingDeleteCause */ null)
          .setField('stringField', 'huh2')
          .updateAsync(),
      );

      verifyValidatorCounts(
        viewerContext,
        validatorSpies,
        {
          beforeCreateAndUpdate: true,
          beforeDelete: false,
        },
        {
          type: EntityMutationType.UPDATE,
          previousValue: existingEntity,
          cascadingDeleteCause: null,
        },
      );
    });

    it('passes manaully-specified cascading delete cause to privacy policy and validators and triggers', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const id2 = uuidv4();
      const {
        privacyPolicy,
        mutationTriggers,
        mutationValidators,
        entityMutatorFactory,
        entityLoaderFactory,
      } = createEntityMutatorFactory([
        {
          customIdField: id1,
          stringField: 'huh',
          testIndexedField: '3',
          intField: 3,
          dateField: new Date(),
          nullableField: null,
        },
        {
          customIdField: id2,
          stringField: 'huh',
          testIndexedField: '4',
          intField: 3,
          dateField: new Date(),
          nullableField: null,
        },
      ]);

      const spiedPrivacyPolicy = spy(privacyPolicy);
      const triggerSpies = setUpMutationTriggerSpies(mutationTriggers);
      const validatorSpies = setUpMutationValidatorSpies(mutationValidators);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id2),
      );

      const cascadingDeleteCause: EntityCascadingDeletionInfo = {
        entity: 'blah' as any,
        cascadingDeleteCause: null,
      };

      await enforceAsyncResult(
        entityMutatorFactory
          .forUpdate(existingEntity, queryContext, cascadingDeleteCause)
          .setField('stringField', 'huh2')
          .updateAsync(),
      );

      verify(
        spiedPrivacyPolicy.authorizeUpdateAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          deepEqual({ previousValue: existingEntity, cascadingDeleteCause }),
          anyOfClass(TestEntity),
          anything(),
        ),
      ).once();

      verify(
        spiedPrivacyPolicy.authorizeReadAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          deepEqual({ previousValue: existingEntity, cascadingDeleteCause }),
          anyOfClass(TestEntity),
          anything(),
        ),
      ).once();

      verifyValidatorCounts(
        viewerContext,
        validatorSpies,
        {
          beforeCreateAndUpdate: true,
          beforeDelete: false,
        },
        {
          type: EntityMutationType.UPDATE,
          previousValue: existingEntity,
          cascadingDeleteCause,
        },
      );

      verifyTriggerCounts(
        viewerContext,
        triggerSpies,
        {
          beforeCreate: false,
          afterCreate: false,
          beforeUpdate: true,
          afterUpdate: true,
          beforeDelete: false,
          afterDelete: false,
        },
        {
          type: EntityMutationType.UPDATE,
          previousValue: existingEntity,
          cascadingDeleteCause,
        },
      );
    });

    it('throws when id field is updated', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const { entityMutatorFactory, entityLoaderFactory } = createEntityMutatorFactory([
        {
          customIdField: id1,
          stringField: 'huh',
          testIndexedField: '4',
          intField: 3,
          dateField: new Date(),
          nullableField: null,
        },
      ]);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id1),
      );

      await expect(
        enforceAsyncResult(
          entityMutatorFactory
            .forUpdate(existingEntity, queryContext, /* cascadingDeleteCause */ null)
            .setField('customIdField', uuidv4())
            .updateAsync(),
        ),
      ).rejects.toThrow('id field updates not supported: (entityClass = TestEntity)');

      const reloadedEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id1),
      );
      expect(reloadedEntity.getAllFields()).toMatchObject(existingEntity.getAllFields());
    });
  });

  describe('forDelete', () => {
    it('deletes entities', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const { entityMutatorFactory, entityLoaderFactory } = createEntityMutatorFactory([
        {
          customIdField: id1,
          stringField: 'huh',
          testIndexedField: '3',
          intField: 3,
          dateField: new Date(),
          nullableField: null,
        },
      ]);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id1),
      );
      expect(existingEntity).toBeTruthy();

      await enforceAsyncResult(
        entityMutatorFactory
          .forDelete(existingEntity, queryContext, /* cascadingDeleteCause */ null)
          .deleteAsync(),
      );

      await expect(
        enforceAsyncResult(
          entityLoaderFactory
            .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
            .loadByIDAsync(id1),
        ),
      ).rejects.toBeInstanceOf(Error);
    });

    it('checks privacy', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const { privacyPolicy, entityMutatorFactory, entityLoaderFactory } =
        createEntityMutatorFactory([
          {
            customIdField: id1,
            stringField: 'huh',
            testIndexedField: '3',
            intField: 3,
            dateField: new Date(),
            nullableField: null,
          },
        ]);

      const spiedPrivacyPolicy = spy(privacyPolicy);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id1),
      );

      await enforceAsyncResult(
        entityMutatorFactory
          .forDelete(existingEntity, queryContext, /* cascadingDeleteCause */ null)
          .deleteAsync(),
      );

      verify(
        spiedPrivacyPolicy.authorizeDeleteAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          anything(),
          anyOfClass(TestEntity),
          anything(),
        ),
      ).once();
    });

    it('executes triggers', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const { mutationTriggers, entityMutatorFactory, entityLoaderFactory } =
        createEntityMutatorFactory([
          {
            customIdField: id1,
            stringField: 'huh',
            testIndexedField: '3',
            intField: 3,
            dateField: new Date(),
            nullableField: null,
          },
        ]);

      const triggerSpies = setUpMutationTriggerSpies(mutationTriggers);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id1),
      );

      await enforceAsyncResult(
        entityMutatorFactory
          .forDelete(existingEntity, queryContext, /* cascadingDeleteCause */ null)
          .deleteAsync(),
      );

      verifyTriggerCounts(
        viewerContext,
        triggerSpies,
        {
          beforeCreate: false,
          afterCreate: false,
          beforeUpdate: false,
          afterUpdate: false,
          beforeDelete: true,
          afterDelete: true,
        },
        { type: EntityMutationType.DELETE, cascadingDeleteCause: null },
      );
    });

    it('executes validators', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const { mutationValidators, entityMutatorFactory, entityLoaderFactory } =
        createEntityMutatorFactory([
          {
            customIdField: id1,
            stringField: 'huh',
            testIndexedField: '3',
            intField: 3,
            dateField: new Date(),
            nullableField: null,
          },
        ]);

      const validatorSpies = setUpMutationValidatorSpies(mutationValidators);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id1),
      );

      await enforceAsyncResult(
        entityMutatorFactory
          .forDelete(existingEntity, queryContext, /* cascadingDeleteCause */ null)
          .deleteAsync(),
      );

      verifyValidatorCounts(
        viewerContext,
        validatorSpies,
        {
          beforeCreateAndUpdate: false,
          beforeDelete: true,
        },
        {
          type: EntityMutationType.DELETE,
          cascadingDeleteCause: null,
        },
      );
    });

    it('passes manaully-specified cascading delete cause to privacy policy and triggers', async () => {
      const viewerContext = mock<ViewerContext>();
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity,
              keyof TestFields
            >
          >(),
        );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      const id1 = uuidv4();
      const {
        mutationTriggers,
        mutationValidators,
        privacyPolicy,
        entityMutatorFactory,
        entityLoaderFactory,
      } = createEntityMutatorFactory([
        {
          customIdField: id1,
          stringField: 'huh',
          testIndexedField: '3',
          intField: 3,
          dateField: new Date(),
          nullableField: null,
        },
      ]);

      const spiedPrivacyPolicy = spy(privacyPolicy);
      const triggerSpies = setUpMutationTriggerSpies(mutationTriggers);
      const validatorSpies = setUpMutationValidatorSpies(mutationValidators);

      const existingEntity = await enforceAsyncResult(
        entityLoaderFactory
          .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
          .loadByIDAsync(id1),
      );

      const cascadingDeleteCause: EntityCascadingDeletionInfo = {
        entity: 'blah' as any,
        cascadingDeleteCause: null,
      };

      await enforceAsyncResult(
        entityMutatorFactory
          .forDelete(existingEntity, queryContext, cascadingDeleteCause)
          .deleteAsync(),
      );

      verify(
        spiedPrivacyPolicy.authorizeDeleteAsync(
          viewerContext,
          anyOfClass(EntityTransactionalQueryContext),
          deepEqual({ previousValue: null, cascadingDeleteCause }),
          anyOfClass(TestEntity),
          anything(),
        ),
      ).once();

      verifyValidatorCounts(
        viewerContext,
        validatorSpies,
        {
          beforeCreateAndUpdate: false,
          beforeDelete: true,
        },
        {
          type: EntityMutationType.DELETE,
          cascadingDeleteCause,
        },
      );

      verifyTriggerCounts(
        viewerContext,
        triggerSpies,
        {
          beforeCreate: false,
          afterCreate: false,
          beforeUpdate: false,
          afterUpdate: false,
          beforeDelete: true,
          afterDelete: true,
        },
        { type: EntityMutationType.DELETE, cascadingDeleteCause },
      );
    });
  });

  it('invalidates cache for fields upon create', async () => {
    const viewerContext = mock<ViewerContext>();
    const privacyPolicyEvaluationContext =
      instance(
        mock<
          EntityPrivacyPolicyEvaluationContext<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity,
            keyof TestFields
          >
        >(),
      );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    const id1 = uuidv4();
    const { entityMutatorFactory, entityLoaderFactory } = createEntityMutatorFactory([
      {
        customIdField: id1,
        stringField: 'huh',
        testIndexedField: '3',
        intField: 3,
        dateField: new Date(),
        nullableField: null,
      },
    ]);

    const entites1 = await enforceResultsAsync(
      entityLoaderFactory
        .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
        .loadManyByFieldEqualingAsync('stringField', 'huh'),
    );
    expect(entites1).toHaveLength(1);
    const entitiesLoadedByComposite1 = await enforceResultsAsync(
      entityLoaderFactory
        .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
        .loadManyByCompositeFieldEqualingAsync(['stringField', 'intField'], {
          stringField: 'huh',
          intField: 3,
        }),
    );
    expect(entitiesLoadedByComposite1).toHaveLength(1);

    await enforceAsyncResult(
      entityMutatorFactory
        .forCreate(viewerContext, queryContext)
        .setField('stringField', 'huh')
        .setField('intField', 3)
        .createAsync(),
    );

    const entities2 = await enforceResultsAsync(
      entityLoaderFactory
        .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
        .loadManyByFieldEqualingAsync('stringField', 'huh'),
    );
    expect(entities2).toHaveLength(2);
    const entitiesLoadedByComposite2 = await enforceResultsAsync(
      entityLoaderFactory
        .forLoad(viewerContext, queryContext, privacyPolicyEvaluationContext)
        .loadManyByCompositeFieldEqualingAsync(['stringField', 'intField'], {
          stringField: 'huh',
          intField: 3,
        }),
    );
    expect(entitiesLoadedByComposite2).toHaveLength(2);
  });

  it('throws error when field not valid', async () => {
    const viewerContext = mock<ViewerContext>();
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const id1 = uuidv4();
    const { entityMutatorFactory } = createEntityMutatorFactory([
      {
        customIdField: id1,
        stringField: 'huh',
        testIndexedField: '3',
        intField: 3,
        dateField: new Date(),
        nullableField: null,
      },
    ]);

    await expect(
      entityMutatorFactory
        .forCreate(viewerContext, queryContext)
        .setField('stringField', 10 as any)
        .createAsync(),
    ).rejects.toThrow('Entity field not valid: TestEntity (stringField = 10)');

    const createdEntity = await enforceAsyncResult(
      entityMutatorFactory
        .forCreate(viewerContext, queryContext)
        .setField('stringField', 'hello')
        .createAsync(),
    );

    await expect(
      entityMutatorFactory
        .forUpdate(createdEntity, queryContext, /* cascadingDeleteCause */ null)
        .setField('stringField', 10 as any)
        .updateAsync(),
    ).rejects.toThrow('Entity field not valid: TestEntity (stringField = 10)');
  });

  it('returns error result when not authorized to create', async () => {
    const entityCompanionProvider = instance(mock(EntityCompanionProvider));
    const viewerContext = instance(mock(ViewerContext));
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const privacyPolicyMock = mock(SimpleTestEntityPrivacyPolicy);
    const databaseAdapter = instance(mock<EntityDatabaseAdapter<SimpleTestFields, 'id'>>());
    const metricsAdapter = instance(mock<IEntityMetricsAdapter>());

    const id1 = uuidv4();
    const fakeEntity = new SimpleTestEntity({
      viewerContext,
      id: id1,
      selectedFields: {
        id: id1,
      },
      databaseFields: {
        id: id1,
      },
    });

    const entityLoaderMock = mock<
      AuthorizationResultBasedEntityLoader<
        SimpleTestFields,
        'id',
        ViewerContext,
        SimpleTestEntity,
        SimpleTestEntityPrivacyPolicy,
        keyof SimpleTestFields
      >
    >(AuthorizationResultBasedEntityLoader);
    const entityConstructionUtilsMock =
      mock<
        EntityConstructionUtils<
          SimpleTestFields,
          'id',
          ViewerContext,
          SimpleTestEntity,
          SimpleTestEntityPrivacyPolicy,
          keyof SimpleTestFields
        >
      >(EntityConstructionUtils);
    when(entityConstructionUtilsMock.constructEntity(anything())).thenReturn(fakeEntity);
    const entityLoader = instance(entityLoaderMock);

    const entityLoaderFactoryMock =
      mock<
        EntityLoaderFactory<
          SimpleTestFields,
          'id',
          ViewerContext,
          SimpleTestEntity,
          SimpleTestEntityPrivacyPolicy,
          keyof SimpleTestFields
        >
      >(EntityLoaderFactory);
    when(
      entityLoaderFactoryMock.forLoad(
        viewerContext,
        anyOfClass(EntityTransactionalQueryContext),
        anything(),
      ),
    ).thenReturn(entityLoader);
    when(
      entityLoaderFactoryMock.constructionUtils(
        viewerContext,
        anyOfClass(EntityTransactionalQueryContext),
        anything(),
      ),
    ).thenReturn(instance(entityConstructionUtilsMock));
    const entityLoaderFactory = instance(entityLoaderFactoryMock);

    const rejectionError = new Error();

    when(
      privacyPolicyMock.authorizeCreateAsync(
        viewerContext,
        anyOfClass(EntityTransactionalQueryContext),
        anything(),
        anyOfClass(SimpleTestEntity),
        anything(),
      ),
    ).thenReject(rejectionError);
    when(
      privacyPolicyMock.authorizeUpdateAsync(
        viewerContext,
        anyOfClass(EntityTransactionalQueryContext),
        anything(),
        anyOfClass(SimpleTestEntity),
        anything(),
      ),
    ).thenReject(rejectionError);
    when(
      privacyPolicyMock.authorizeDeleteAsync(
        viewerContext,
        anyOfClass(EntityTransactionalQueryContext),
        anything(),
        anyOfClass(SimpleTestEntity),
        anything(),
      ),
    ).thenReject(rejectionError);

    const entityMutatorFactory = new EntityMutatorFactory(
      entityCompanionProvider,
      simpleTestEntityConfiguration,
      SimpleTestEntity,
      instance(privacyPolicyMock),
      {},
      {},
      entityLoaderFactory,
      databaseAdapter,
      metricsAdapter,
    );

    const entityCreateResult = await entityMutatorFactory
      .forCreate(viewerContext, queryContext)
      .createAsync();
    expect(entityCreateResult.ok).toBe(false);
    expect(entityCreateResult.reason).toEqual(rejectionError);
    expect(entityCreateResult.value).toBe(undefined);

    const entityUpdateResult = await entityMutatorFactory
      .forUpdate(fakeEntity, queryContext, /* cascadingDeleteCause */ null)
      .updateAsync();
    expect(entityUpdateResult.ok).toBe(false);
    expect(entityUpdateResult.reason).toEqual(rejectionError);
    expect(entityUpdateResult.value).toBe(undefined);

    const entityDeleteResult = await entityMutatorFactory
      .forDelete(fakeEntity, queryContext, /* cascadingDeleteCause */ null)
      .deleteAsync();
    expect(entityDeleteResult.ok).toBe(false);
    expect(entityDeleteResult.reason).toEqual(rejectionError);
    expect(entityDeleteResult.value).toBe(undefined);
  });

  it('throws error when db adapter throws', async () => {
    const entityCompanionProviderMock = mock(EntityCompanionProvider);
    when(entityCompanionProviderMock.getCompanionForEntity(SimpleTestEntity)).thenReturn({
      entityCompanionDefinition: SimpleTestEntity.defineCompanionDefinition(),
    } as any);

    const entityCompanionProvider = instance(entityCompanionProviderMock);

    const viewerContext = instance(mock(ViewerContext));
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const privacyPolicy = instance(mock(SimpleTestEntityPrivacyPolicy));
    const databaseAdapterMock = mock<EntityDatabaseAdapter<SimpleTestFields, 'id'>>();
    const metricsAdapter = instance(mock<IEntityMetricsAdapter>());

    const id1 = uuidv4();
    const fakeEntity = new SimpleTestEntity({
      viewerContext,
      id: id1,
      selectedFields: {
        id: id1,
      },
      databaseFields: {
        id: id1,
      },
    });

    const entityLoaderMock = mock<
      AuthorizationResultBasedEntityLoader<
        SimpleTestFields,
        'id',
        ViewerContext,
        SimpleTestEntity,
        SimpleTestEntityPrivacyPolicy,
        keyof SimpleTestFields
      >
    >(AuthorizationResultBasedEntityLoader);
    const entityConstructionUtilsMock =
      mock<
        EntityConstructionUtils<
          SimpleTestFields,
          'id',
          ViewerContext,
          SimpleTestEntity,
          SimpleTestEntityPrivacyPolicy,
          keyof SimpleTestFields
        >
      >(EntityConstructionUtils);
    when(entityConstructionUtilsMock.constructEntity(anything())).thenReturn(fakeEntity);
    const entityLoader = instance(entityLoaderMock);

    const entityLoaderFactoryMock =
      mock<
        EntityLoaderFactory<
          SimpleTestFields,
          'id',
          ViewerContext,
          SimpleTestEntity,
          SimpleTestEntityPrivacyPolicy,
          keyof SimpleTestFields
        >
      >(EntityLoaderFactory);
    when(
      entityLoaderFactoryMock.forLoad(
        viewerContext,
        anyOfClass(EntityTransactionalQueryContext),
        anything(),
      ),
    ).thenReturn(entityLoader);
    when(
      entityLoaderFactoryMock.constructionUtils(
        viewerContext,
        anyOfClass(EntityTransactionalQueryContext),
        anything(),
      ),
    ).thenReturn(instance(entityConstructionUtilsMock));
    const entityLoaderFactory = instance(entityLoaderFactoryMock);

    const rejectionError = new Error();

    when(
      databaseAdapterMock.insertAsync(anyOfClass(EntityTransactionalQueryContext), anything()),
    ).thenReject(rejectionError);
    when(
      databaseAdapterMock.updateAsync(
        anyOfClass(EntityTransactionalQueryContext),
        anything(),
        anything(),
        anything(),
        anything(),
      ),
    ).thenReject(rejectionError);
    when(
      databaseAdapterMock.deleteAsync(
        anyOfClass(EntityTransactionalQueryContext),
        anything(),
        anything(),
        anything(),
      ),
    ).thenReject(rejectionError);

    const entityMutatorFactory = new EntityMutatorFactory(
      entityCompanionProvider,
      simpleTestEntityConfiguration,
      SimpleTestEntity,
      privacyPolicy,
      {},
      {},
      entityLoaderFactory,
      instance(databaseAdapterMock),
      metricsAdapter,
    );

    await expect(
      entityMutatorFactory.forCreate(viewerContext, queryContext).createAsync(),
    ).rejects.toEqual(rejectionError);
    await expect(
      entityMutatorFactory
        .forUpdate(fakeEntity, queryContext, /* cascadingDeleteCause */ null)
        .updateAsync(),
    ).rejects.toEqual(rejectionError);
    await expect(
      entityMutatorFactory
        .forDelete(fakeEntity, queryContext, /* cascadingDeleteCause */ null)
        .deleteAsync(),
    ).rejects.toEqual(rejectionError);
  });

  it('records metrics appropriately', async () => {
    const viewerContext = mock<ViewerContext>();
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const { entityMutatorFactory, metricsAdapter } = createEntityMutatorFactory([]);
    const spiedMetricsAdapter = spy(metricsAdapter);

    const newEntity = await enforceAsyncResult(
      entityMutatorFactory
        .forCreate(viewerContext, queryContext)
        .setField('stringField', 'huh')
        .createAsync(),
    );

    await enforceAsyncResult(
      entityMutatorFactory
        .forUpdate(newEntity, queryContext, /* cascadingDeleteCause */ null)
        .setField('stringField', 'wat')
        .updateAsync(),
    );

    await enforceAsyncResult(
      entityMutatorFactory
        .forDelete(newEntity, queryContext, /* cascadingDeleteCause */ null)
        .deleteAsync(),
    );

    verify(
      spiedMetricsAdapter.logMutatorMutationEvent(
        objectContaining({
          type: EntityMetricsMutationType.CREATE,
          entityClassName: TestEntity.name,
        }),
      ),
    ).once();
    verify(
      spiedMetricsAdapter.logMutatorMutationEvent(
        objectContaining({
          type: EntityMetricsMutationType.UPDATE,
          entityClassName: TestEntity.name,
        }),
      ),
    ).once();
    verify(
      spiedMetricsAdapter.logMutatorMutationEvent(
        objectContaining({
          type: EntityMetricsMutationType.DELETE,
          entityClassName: TestEntity.name,
        }),
      ),
    ).once();
    verify(spiedMetricsAdapter.logMutatorMutationEvent(anything())).thrice();
  });

  it('preserves cache invalidation errors and surfaces transactional cleanup errors in invalidateOnCommit', async () => {
    const viewerContext = mock<ViewerContext>();
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const { entityMutatorFactory, entityLoaderFactory } = createEntityMutatorFactory([]);
    const invalidationUtils = entityLoaderFactory.invalidationUtils();
    jest.spyOn(entityLoaderFactory, 'invalidationUtils').mockReturnValue(invalidationUtils);

    const cacheError = new Error('cache invalidation failed');
    const txCleanupError = new Error('transactional cleanup failed');

    const cacheSpy = jest
      .spyOn(invalidationUtils, 'invalidateFieldsAsync')
      .mockImplementationOnce(async () => {
        throw cacheError;
      });
    let txCalls = 0;
    const txSpy = jest
      .spyOn(invalidationUtils, 'invalidateFieldsForTransaction')
      .mockImplementation(() => {
        txCalls += 1;
        if (txCalls === 2) {
          throw txCleanupError;
        }
      });

    await expect(
      entityMutatorFactory
        .forCreate(viewerContext, queryContext)
        .setField('stringField', 'a')
        .createAsync(),
    ).rejects.toBe(cacheError);
    expect(txSpy).toHaveBeenCalledTimes(2);

    cacheSpy.mockImplementationOnce(async () => {});
    txCalls = 0;
    await expect(
      entityMutatorFactory
        .forCreate(viewerContext, queryContext)
        .setField('stringField', 'b')
        .createAsync(),
    ).rejects.toBe(txCleanupError);
    expect(txSpy).toHaveBeenCalledTimes(4);
  });

  it('settles sibling beforeCreate triggers with nested invalidation failures before outer commit', async () => {
    const queryContextProvider = new StubQueryContextProvider();
    const events: string[] = [];
    let releaseAStarted!: () => void;
    const aStarted = new Promise<void>((resolve) => {
      releaseAStarted = resolve;
    });
    let releaseAFail!: () => void;
    const aFailGate = new Promise<void>((resolve) => {
      releaseAFail = resolve;
    });
    let aAttempts = 0;
    let bAttempts = 0;
    let aSettled = false;
    const aError = new Error('trigger A nested invalidation failed');
    const bError = new Error('trigger B nested invalidation failed');

    class NestedWriteTrigger extends EntityMutationTrigger<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      keyof TestFields
    > {
      constructor(private readonly which: 'a' | 'b') {
        super();
      }

      async executeAsync(
        _vc: ViewerContext,
        queryContext: EntityTransactionalQueryContext,
      ): Promise<void> {
        try {
          await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
            innerQueryContext.appendPostCommitInvalidationCallback(async () => {
              if (this.which === 'a') {
                aAttempts += 1;
                events.push(`a:inv:${aAttempts}`);
                if (aAttempts === 1) {
                  releaseAStarted();
                  await aFailGate;
                  throw aError;
                }
              } else {
                bAttempts += 1;
                events.push(`b:inv:${bAttempts}`);
                if (bAttempts === 1) {
                  await aStarted;
                  setImmediate(() => {
                    releaseAFail();
                  });
                  throw bError;
                }
              }
            });
            innerQueryContext.appendPostCommitCallback(async () => {
              events.push(`${this.which}:post`);
            });
          });
        } finally {
          if (this.which === 'a') {
            aSettled = true;
          }
        }
      }
    }

    const { entityMutatorFactory } = createEntityMutatorFactory([], {
      beforeCreate: [new NestedWriteTrigger('a'), new NestedWriteTrigger('b')],
    });
    const viewerContext = instance(mock<ViewerContext>());

    await queryContextProvider.runInTransactionAsync(async (outerQueryContext) => {
      await expect(
        entityMutatorFactory
          .forCreate(viewerContext, outerQueryContext)
          .setField('stringField', 'outer')
          .createAsync(),
      ).rejects.toBe(aError);
      // Both sibling triggers must settle before createAsync rejects with the first trigger's error
      expect(aSettled).toBe(true);
      expect(aAttempts).toBe(1);
      expect(bAttempts).toBe(1);
    });

    expect(aAttempts).toBe(2);
    expect(bAttempts).toBe(2);
    expect(events.filter((e) => e === 'a:post')).toHaveLength(1);
    expect(events.filter((e) => e === 'b:post')).toHaveLength(1);
    const lastInvalidationIndex = Math.max(events.indexOf('a:inv:2'), events.indexOf('b:inv:2'));
    const firstPostCommitIndex = Math.min(events.indexOf('a:post'), events.indexOf('b:post'));
    expect(lastInvalidationIndex).toBeLessThan(firstPostCommitIndex);
  });

  it('stops starting later triggers on a synchronous throw while settling earlier started triggers', async () => {
    const queryContextProvider = new StubQueryContextProvider();
    let releasePending!: () => void;
    const pendingGate = new Promise<void>((resolve) => {
      releasePending = resolve;
    });
    let firstSettled = false;
    const syncError = new Error('trigger 2 threw synchronously');
    const laterTriggerSpy = jest.fn(async (): Promise<void> => {});

    class PendingTrigger extends EntityMutationTrigger<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      keyof TestFields
    > {
      async executeAsync(): Promise<void> {
        await pendingGate;
        firstSettled = true;
      }
    }

    class SyncThrowTrigger extends EntityMutationTrigger<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      keyof TestFields
    > {
      executeAsync(): Promise<void> {
        setImmediate(() => {
          releasePending();
        });
        throw syncError;
      }
    }

    class LaterTrigger extends EntityMutationTrigger<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      keyof TestFields
    > {
      executeAsync(): Promise<void> {
        return laterTriggerSpy();
      }
    }

    const { entityMutatorFactory } = createEntityMutatorFactory([], {
      beforeCreate: [new PendingTrigger(), new SyncThrowTrigger(), new LaterTrigger()],
    });
    const viewerContext = instance(mock<ViewerContext>());

    await queryContextProvider.runInTransactionAsync(async (outerQueryContext) => {
      await expect(
        entityMutatorFactory
          .forCreate(viewerContext, outerQueryContext)
          .setField('stringField', 'outer')
          .createAsync(),
      ).rejects.toBe(syncError);
      expect(firstSettled).toBe(true);
      expect(laterTriggerSpy).not.toHaveBeenCalled();
    });
  });

  it('settles all afterCommit triggers before rejecting with the first error in registration order', async () => {
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const firstError = new Error('first afterCommit trigger rejected after a turn');
    const secondError = new Error('second afterCommit trigger threw synchronously');
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let releaseThird!: () => void;
    const thirdGate = new Promise<void>((resolve) => {
      releaseThird = resolve;
    });

    const { entityMutatorFactory } = createEntityMutatorFactory([], {
      afterCommit: [
        {
          async executeAsync(): Promise<void> {
            events.push('first-start');
            await firstGate;
            events.push('first-reject');
            throw firstError;
          },
        },
        {
          executeAsync(): Promise<void> {
            events.push('second-sync-throw');
            throw secondError;
          },
        },
        {
          async executeAsync(): Promise<void> {
            events.push('third-start');
            releaseFirst();
            await thirdGate;
            events.push('third-done');
          },
        },
      ],
    });
    const viewerContext = instance(mock<ViewerContext>());

    const createPromise = entityMutatorFactory
      .forCreate(viewerContext, queryContext)
      .setField('stringField', 'hello')
      .createAsync();

    // Let trigger 1 start, trigger 2 throw synchronously, trigger 3 start and release trigger 1
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(['first-start', 'second-sync-throw', 'third-start', 'first-reject']);

    releaseThird();
    await expect(createPromise).rejects.toBe(firstError);
    expect(events).toEqual([
      'first-start',
      'second-sync-throw',
      'third-start',
      'first-reject',
      'third-done',
    ]);
  });

  it('skips scheduling post-commit callbacks without afterCommit triggers and preserves base helpers', async () => {
    const queryContextProvider = new StubQueryContextProvider();
    const viewerContext = instance(mock<ViewerContext>());
    for (const afterCommit of [undefined, []] as const) {
      const { entityMutatorFactory } = createEntityMutatorFactory([], {
        afterCommit: afterCommit as any,
      });
      await queryContextProvider.runInTransactionAsync(async (txContext) => {
        const appendPostCommitSpy = jest.spyOn(txContext, 'appendPostCommitCallback');
        const created = (
          await entityMutatorFactory
            .forCreate(viewerContext, txContext)
            .setField('stringField', 'v1')
            .createAsync()
        ).enforceValue();
        const updated = (
          await entityMutatorFactory
            .forUpdate(created, txContext, null)
            .setField('stringField', 'v2')
            .updateAsync()
        ).enforceValue();
        (
          await entityMutatorFactory.forDelete(updated, txContext, null).deleteAsync()
        ).enforceValue();
        expect(appendPostCommitSpy).not.toHaveBeenCalled();
      });
    }

    const { entityMutatorFactory, entityLoaderFactory } = createEntityMutatorFactory([]);
    const invalidationUtils = entityLoaderFactory.invalidationUtils();
    jest.spyOn(entityLoaderFactory, 'invalidationUtils').mockReturnValue(invalidationUtils);
    const txSpy = jest.spyOn(invalidationUtils, 'invalidateFieldsForTransaction');
    const commitSpy = jest.spyOn(invalidationUtils, 'invalidateFieldsPostCommitAsync');
    const initialVersion = { customIdField: 'id-1', stringField: 'v1' } as TestFields;
    const appendedVersion = { customIdField: 'id-1', stringField: 'v2' } as TestFields;

    const scheduledSnapshots: (readonly Readonly<Partial<TestFields>>[])[] = [];
    class TestSubclassCreateMutator extends AuthorizationResultBasedCreateMutator<
      TestFields,
      'customIdField',
      ViewerContext,
      TestEntity,
      TestEntityPrivacyPolicy,
      keyof TestFields
    > {
      public callInvalidateOnCommit(
        txContext: EntityTransactionalQueryContext,
        ...versions: readonly Readonly<TestFields>[]
      ): void {
        this.invalidateOnCommit(txContext, ...versions);
      }

      public callInvalidateFieldsListOnCommit(
        txContext: EntityTransactionalQueryContext,
        versions: readonly Readonly<TestFields>[],
      ): void {
        this.invalidateFieldsListOnCommit(txContext, versions);
      }

      protected override schedulePostCommitInvalidation(
        txContext: EntityTransactionalQueryContext,
        versions: readonly Readonly<Partial<TestFields>>[],
      ): ReturnType<
        AuthorizationResultBasedCreateMutator<
          TestFields,
          'customIdField',
          ViewerContext,
          TestEntity,
          TestEntityPrivacyPolicy,
          keyof TestFields
        >['schedulePostCommitInvalidation']
      > {
        scheduledSnapshots.push(versions);
        return super.schedulePostCommitInvalidation(txContext, versions);
      }
    }

    let endedTxContext!: EntityTransactionalQueryContext;
    await queryContextProvider.runInTransactionAsync(async (txContext) => {
      endedTxContext = txContext;
      const baseMutator = entityMutatorFactory.forCreate(viewerContext, txContext);
      const subclassMutator = new TestSubclassCreateMutator(
        baseMutator['companionProvider'],
        baseMutator['viewerContext'],
        baseMutator['queryContext'],
        baseMutator['entityConfiguration'],
        baseMutator['entityClass'],
        baseMutator['privacyPolicy'],
        baseMutator['mutationValidators'],
        baseMutator['mutationTriggers'],
        baseMutator['entityLoaderFactory'],
        baseMutator['databaseAdapter'],
        baseMutator['metricsAdapter'],
      );
      subclassMutator.callInvalidateOnCommit(txContext, initialVersion);
      expect(txSpy).toHaveBeenCalledWith(txContext, initialVersion);

      const mutableVersion = { ...initialVersion };
      const callerVersions: TestFields[] = [mutableVersion];
      subclassMutator.callInvalidateFieldsListOnCommit(txContext, callerVersions);
      // Mutating either the list or its entries after scheduling must not change the snapshot
      mutableVersion.stringField = 'mutated';
      callerVersions.push(appendedVersion);
      expect(txSpy).toHaveBeenNthCalledWith(2, txContext, initialVersion);

      // A real createAsync() routes publication through schedulePostCommitInvalidation once
      const created = (
        await subclassMutator.setField('stringField', 'via-subclass').createAsync()
      ).enforceValue();
      expect(scheduledSnapshots).toHaveLength(3);
      expect(scheduledSnapshots[2]?.[0]?.customIdField).toBe(created.getID());
    });
    expect(commitSpy).toHaveBeenCalledTimes(3);
    expect(commitSpy).toHaveBeenNthCalledWith(1, expect.anything(), initialVersion);
    expect(commitSpy).toHaveBeenNthCalledWith(2, expect.anything(), initialVersion);

    // Writing on a closed transaction fails before issuing SQL
    const closedMutator = entityMutatorFactory
      .forCreate(viewerContext, endedTxContext)
      .setField('stringField', 'after-end');
    const insertSpy = jest.spyOn(closedMutator['databaseAdapter'], 'insertAsync');
    await expect(closedMutator.createAsync()).rejects.toThrow(
      'Cannot schedule a post-commit callback',
    );
    expect(insertSpy).not.toHaveBeenCalled();

    const mutator = entityMutatorFactory.forCreate(
      viewerContext,
      queryContextProvider.getQueryContext(),
    );
    await expect(
      mutator['executeNonTransactionalMutationTriggersAsync'](undefined, {} as TestEntity, {
        type: EntityMutationType.CREATE,
      }),
    ).resolves.toBeUndefined();
  });

  it('drains started validators and preserves chronological first rejection on async and sync throws', async () => {
    const queryContextProvider = new StubQueryContextProvider();
    const viewerContext = instance(mock<ViewerContext>());

    // 1. Faster validator at index 1 wins chronologically over slower validator at index 0 while
    // draining index 0 before rejecting
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let slowSettled = false;
    const fastError = new Error('fast validator failed first');
    const slowError = new Error('slow validator failed later');
    const { entityMutatorFactory: asyncFactory } = createEntityMutatorFactory(
      [],
      {},
      {
        beforeCreateAndUpdate: [
          {
            async executeAsync(): Promise<void> {
              await slowGate;
              slowSettled = true;
              throw slowError;
            },
          },
          {
            async executeAsync(): Promise<void> {
              throw fastError;
            },
          },
        ],
      },
    );
    const asyncPromise = asyncFactory
      .forCreate(viewerContext, queryContextProvider.getQueryContext())
      .setField('stringField', 'hello')
      .createAsync();
    await new Promise((resolve) => setImmediate(resolve));
    expect(slowSettled).toBe(false);
    releaseSlow();
    await expect(asyncPromise).rejects.toBe(fastError);
    expect(slowSettled).toBe(true);

    // 2. Synchronous throw stops starting later validators and drains already-started ones
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstSettled = false;
    const thirdSpy = jest.fn(async (): Promise<void> => {});
    const syncError = new Error('validator threw synchronously');
    const { entityMutatorFactory: syncFactory } = createEntityMutatorFactory(
      [],
      {},
      {
        beforeCreateAndUpdate: [
          {
            async executeAsync(): Promise<void> {
              await firstGate;
              firstSettled = true;
            },
          },
          {
            executeAsync(): Promise<void> {
              throw syncError;
            },
          },
          { executeAsync: thirdSpy },
        ],
      },
    );
    const syncPromise = syncFactory
      .forCreate(viewerContext, queryContextProvider.getQueryContext())
      .setField('stringField', 'hello')
      .createAsync();
    await new Promise((resolve) => setImmediate(resolve));
    expect(firstSettled).toBe(false);
    releaseFirst();
    await expect(syncPromise).rejects.toBe(syncError);
    expect(firstSettled).toBe(true);
    expect(thirdSpy).not.toHaveBeenCalled();
  });
});
