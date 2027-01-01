import { enforceAsyncResult } from '@expo/results';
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
import { EntityCompanionProvider } from '../EntityCompanionProvider.ts';
import type { EntityConfiguration } from '../EntityConfiguration.ts';
import { EntityConstructionUtils } from '../EntityConstructionUtils.ts';
import type { EntityDatabaseAdapter } from '../EntityDatabaseAdapter.ts';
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
import type { EntityQueryContext } from '../EntityQueryContext.ts';
import { EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import type { IEntityDatabaseAdapterProvider } from '../IEntityDatabaseAdapterProvider.ts';
import { ViewerContext } from '../ViewerContext.ts';
import { enforceResultsAsync } from '../entityUtils.ts';
import { EntityDataManager } from '../internal/EntityDataManager.ts';
import { ReadThroughEntityCache } from '../internal/ReadThroughEntityCache.ts';
import type { IEntityMetricsAdapter } from '../metrics/IEntityMetricsAdapter.ts';
import { EntityMetricsMutationType } from '../metrics/IEntityMetricsAdapter.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';
import type { SimpleTestFields } from '../utils/__testfixtures__/SimpleTestEntity.ts';
import {
  SimpleTestEntity,
  simpleTestEntityConfiguration,
  SimpleTestEntityPrivacyPolicy,
} from '../utils/__testfixtures__/SimpleTestEntity.ts';
import { NoCacheStubCacheAdapterProvider } from '../utils/__testfixtures__/StubCacheAdapter.ts';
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
