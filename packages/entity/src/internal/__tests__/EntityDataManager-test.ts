import { describe, expect, it, jest } from '@jest/globals';
import DataLoader from 'dataloader';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setImmediate } from 'node:timers/promises';
import {
  anyNumber,
  anything,
  deepEqual,
  instance,
  mock,
  resetCalls,
  verify,
  when,
} from 'ts-mockito';

import { EntityConfiguration } from '../../EntityConfiguration.ts';
import type { EntityDatabaseAdapter } from '../../EntityDatabaseAdapter.ts';
import { BufferField, DateField, FloatField, StringField } from '../../EntityFields.ts';
import type { EntityQueryContext } from '../../EntityQueryContext.ts';
import {
  EntityTransactionalQueryContext,
  TransactionalDataLoaderMode,
} from '../../EntityQueryContext.ts';
import type { IEntityMetricsAdapter } from '../../metrics/IEntityMetricsAdapter.ts';
import {
  EntityMetricsLoadType,
  IncrementLoadCountEventType,
} from '../../metrics/IEntityMetricsAdapter.ts';
import { NoOpEntityMetricsAdapter } from '../../metrics/NoOpEntityMetricsAdapter.ts';
import {
  InMemoryFullCacheStubCacheAdapterProvider,
  NoCacheStubCacheAdapterProvider,
} from '../../utils/__testfixtures__/StubCacheAdapter.ts';
import { StubDatabaseAdapter } from '../../utils/__testfixtures__/StubDatabaseAdapter.ts';
import { StubQueryContextProvider } from '../../utils/__testfixtures__/StubQueryContextProvider.ts';
import type { TestFields } from '../../utils/__testfixtures__/TestEntity.ts';
import { TestEntity, testEntityConfiguration } from '../../utils/__testfixtures__/TestEntity.ts';
import { CompositeFieldHolder, CompositeFieldValueHolder } from '../CompositeFieldHolder.ts';
import { EntityDataManager } from '../EntityDataManager.ts';
import { EntityLoadMethodType } from '../EntityLoadInterfaces.ts';
import { ReadThroughEntityCache } from '../ReadThroughEntityCache.ts';
import { SingleFieldHolder, SingleFieldValueHolder } from '../SingleFieldHolder.ts';

const getObjects = (): Map<string, TestFields[]> =>
  new Map([
    [
      testEntityConfiguration.tableName,
      [
        {
          customIdField: '1',
          testIndexedField: 'unique1',
          stringField: 'hello',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
        {
          customIdField: '2',
          testIndexedField: 'unique2',
          stringField: 'hello',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
        {
          customIdField: '3',
          testIndexedField: 'unique3',
          stringField: 'world',
          intField: 1,
          dateField: new Date(),
          nullableField: null,
        },
      ],
    ],
  ]);

describe(EntityDataManager, () => {
  it('loads from db with a no-cache adapter', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new NoCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    const entityDatas = await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>('customIdField'),
      [new SingleFieldValueHolder('2')],
    );
    expect(entityDatas.get(new SingleFieldValueHolder('2'))).toHaveLength(1);

    expect(dbSpy).toHaveBeenCalled();
    expect(cacheSpy).toHaveBeenCalled();
    dbSpy.mockClear();
    cacheSpy.mockClear();

    const entityDatas2 = await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
      [new SingleFieldValueHolder('unique2'), new SingleFieldValueHolder('unique3')],
    );
    expect(entityDatas2.get(new SingleFieldValueHolder('unique2'))).toHaveLength(1);
    expect(entityDatas2.get(new SingleFieldValueHolder('unique3'))).toHaveLength(1);

    expect(dbSpy).toHaveBeenCalled();
    expect(cacheSpy).toHaveBeenCalled();
    dbSpy.mockClear();
    cacheSpy.mockClear();
  });

  it('loads from a caching adapter', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    const entityDatas = await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>('customIdField'),
      [new SingleFieldValueHolder('1')],
    );
    expect(entityDatas.get(new SingleFieldValueHolder('1'))).toHaveLength(1);

    expect(dbSpy).toHaveBeenCalled();
    expect(cacheSpy).toHaveBeenCalled();
    dbSpy.mockClear();
    cacheSpy.mockClear();

    const entityDatas2 = await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
      [new SingleFieldValueHolder('unique2'), new SingleFieldValueHolder('unique3')],
    );
    expect(entityDatas2.get(new SingleFieldValueHolder('unique2'))).toHaveLength(1);
    expect(entityDatas2.get(new SingleFieldValueHolder('unique3'))).toHaveLength(1);

    expect(dbSpy).toHaveBeenCalled();
    expect(cacheSpy).toHaveBeenCalled();
    dbSpy.mockClear();
    cacheSpy.mockClear();
  });

  it('loads from a caching adapter with a cache hit', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();
    // use second data manager to ensure that cache is hit instead of data loader
    const entityDataManager2 = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
      [new SingleFieldValueHolder('unique2')],
    );
    await entityDataManager2.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
      [new SingleFieldValueHolder('unique2')],
    );

    expect(dbSpy).toHaveBeenCalledTimes(1);
    expect(cacheSpy).toHaveBeenCalledTimes(2);

    dbSpy.mockReset();
    cacheSpy.mockReset();
  });

  it('loads from data loader for same query', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
      [new SingleFieldValueHolder('unique2')],
    );
    await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
      [new SingleFieldValueHolder('unique2')],
    );

    expect(dbSpy).toHaveBeenCalledTimes(1);
    expect(cacheSpy).toHaveBeenCalledTimes(1);

    dbSpy.mockReset();
    cacheSpy.mockReset();
  });

  it('loads and in-memory caches (dataloader) non-unique, non-cacheable loads', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    const entityData = await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
      [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
    );
    const entityData2 = await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
      [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
    );

    expect(dbSpy).toHaveBeenCalledTimes(1);
    expect(cacheSpy).toHaveBeenCalledTimes(1);

    expect(entityData).toEqual(entityData2);
    expect(entityData.get(new SingleFieldValueHolder('hello'))).toHaveLength(2);
    expect(entityData.get(new SingleFieldValueHolder('world'))).toHaveLength(1);

    dbSpy.mockReset();
    cacheSpy.mockReset();
  });

  it('loads and in-memory batches (dataloader) loads in transaction when enabled with TransactionalDataLoaderMode.ENABLED_BATCH_ONLY and does not read from cache for transactions and nested transactions', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    const [entityData, entityData2, entityData3, entityData4] =
      await new StubQueryContextProvider().runInTransactionAsync(async (queryContext) => {
        const [entityData, entityData2] = await Promise.all([
          entityDataManager.loadManyEqualingAsync(
            queryContext,
            new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
            [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
          ),
          entityDataManager.loadManyEqualingAsync(
            queryContext,
            new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
            [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
          ),
        ]);
        const [entityData3, entityData4] = await queryContext.runInNestedTransactionAsync(
          async (innerQueryContext) => {
            const entityData3 = await entityDataManager.loadManyEqualingAsync(
              innerQueryContext,
              new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
              [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
            );

            const entityData4 = await queryContext.runInNestedTransactionAsync(
              async (innerInnerQueryContext) => {
                return await entityDataManager.loadManyEqualingAsync(
                  innerInnerQueryContext,
                  new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
                  [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
                );
              },
            );

            return [entityData3, entityData4];
          },
        );
        return [entityData, entityData2, entityData3, entityData4];
      });

    // entityData, entityData3 (new nested transaction), and entityData4 (new nested transaction) loads should all need to call the database
    // entityData and entityData2 should be batched to one db load call
    expect(dbSpy).toHaveBeenCalledTimes(3);
    expect(cacheSpy).toHaveBeenCalledTimes(0);

    expect(entityData).toEqual(entityData2);
    expect(entityData2).toEqual(entityData3);
    expect(entityData3).toEqual(entityData4);
    expect(entityData.get(new SingleFieldValueHolder('hello'))).toHaveLength(2);
    expect(entityData.get(new SingleFieldValueHolder('world'))).toHaveLength(1);

    dbSpy.mockReset();
    cacheSpy.mockReset();
  });

  it('loads and in-memory caches (dataloader) loads in transaction when enabled with TransactionalDataLoaderMode.ENABLED and does not read from cache for transactions and nested transactions', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    const [entityData, entityData2, entityData3, entityData4] =
      await new StubQueryContextProvider().runInTransactionAsync(async (queryContext) => {
        const entityData = await entityDataManager.loadManyEqualingAsync(
          queryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
          [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
        );
        const entityData2 = await entityDataManager.loadManyEqualingAsync(
          queryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
          [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
        );
        const [entityData3, entityData4] = await queryContext.runInNestedTransactionAsync(
          async (innerQueryContext) => {
            const entityData3 = await entityDataManager.loadManyEqualingAsync(
              innerQueryContext,
              new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
              [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
            );

            const entityData4 = await queryContext.runInNestedTransactionAsync(
              async (innerInnerQueryContext) => {
                return await entityDataManager.loadManyEqualingAsync(
                  innerInnerQueryContext,
                  new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
                  [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
                );
              },
            );

            return [entityData3, entityData4];
          },
        );
        return [entityData, entityData2, entityData3, entityData4];
      });

    // entityData, entityData3 (new nested transaction), and entityData4 (new nested transaction) loads should all need to call the database
    // entityData2 load should be cached in the dataloader
    expect(dbSpy).toHaveBeenCalledTimes(3);
    expect(cacheSpy).toHaveBeenCalledTimes(0);

    expect(entityData).toEqual(entityData2);
    expect(entityData2).toEqual(entityData3);
    expect(entityData3).toEqual(entityData4);
    expect(entityData.get(new SingleFieldValueHolder('hello'))).toHaveLength(2);
    expect(entityData.get(new SingleFieldValueHolder('world'))).toHaveLength(1);

    dbSpy.mockReset();
    cacheSpy.mockReset();
  });

  it('loads and does not in-memory cache (dataloader) loads in transaction when disabled', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    const [entityData, entityData2, entityData3, entityData4] =
      await new StubQueryContextProvider().runInTransactionAsync(
        async (queryContext) => {
          const entityData = await entityDataManager.loadManyEqualingAsync(
            queryContext,
            new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
            [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
          );
          const entityData2 = await entityDataManager.loadManyEqualingAsync(
            queryContext,
            new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
            [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
          );
          const [entityData3, entityData4] = await queryContext.runInNestedTransactionAsync(
            async (innerQueryContext) => {
              const entityData3 = await entityDataManager.loadManyEqualingAsync(
                innerQueryContext,
                new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>('stringField'),
                [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
              );

              const entityData4 = await queryContext.runInNestedTransactionAsync(
                async (innerInnerQueryContext) => {
                  return await entityDataManager.loadManyEqualingAsync(
                    innerInnerQueryContext,
                    new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>(
                      'stringField',
                    ),
                    [new SingleFieldValueHolder('hello'), new SingleFieldValueHolder('world')],
                  );
                },
              );

              return [entityData3, entityData4];
            },
          );
          return [entityData, entityData2, entityData3, entityData4];
        },
        {
          transactionalDataLoaderMode: TransactionalDataLoaderMode.DISABLED,
        },
      );

    // entityData, entityData2, entityData3 (new nested transaction), and entityData4 (new nested transaction) loads should all need to call the database
    expect(dbSpy).toHaveBeenCalledTimes(4);
    expect(cacheSpy).toHaveBeenCalledTimes(0);

    expect(entityData).toEqual(entityData2);
    expect(entityData2).toEqual(entityData3);
    expect(entityData3).toEqual(entityData4);
    expect(entityData.get(new SingleFieldValueHolder('hello'))).toHaveLength(2);
    expect(entityData.get(new SingleFieldValueHolder('world'))).toHaveLength(1);

    dbSpy.mockReset();
    cacheSpy.mockReset();
  });

  it('invalidates objects', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    const objectInQuestion = objects.get(testEntityConfiguration.tableName)![1]!;

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
      [new SingleFieldValueHolder(objectInQuestion['testIndexedField'])],
    );
    await entityDataManager.invalidateKeyValuePairsAsync([
      [
        new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
        new SingleFieldValueHolder(objectInQuestion['testIndexedField']),
      ],
    ]);
    await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
      [new SingleFieldValueHolder(objectInQuestion['testIndexedField'])],
    );

    expect(dbSpy).toHaveBeenCalledTimes(2);
    expect(cacheSpy).toHaveBeenCalledTimes(2);

    dbSpy.mockReset();
    cacheSpy.mockReset();
  });

  it('deduplicates values invalidated between two loads in the same DataLoader batch', async () => {
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      StubDatabaseAdapter.convertFieldObjectsToDataStore(testEntityConfiguration, getObjects()),
    );
    const entityCache = new ReadThroughEntityCache(
      testEntityConfiguration,
      new InMemoryFullCacheStubCacheAdapterProvider().getCacheAdapter(testEntityConfiguration),
    );
    const queryContextProvider = new StubQueryContextProvider();
    const metricsAdapterMock = mock<IEntityMetricsAdapter>();
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      queryContextProvider,
      instance(metricsAdapterMock),
      TestEntity.name,
    );
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');
    const databaseSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

    const key = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
      'customIdField',
    );
    const hitValue = new SingleFieldValueHolder<TestFields, 'customIdField'>('1');
    const missValue = new SingleFieldValueHolder<TestFields, 'customIdField'>('missing');
    const loadAsync = async (
      queryContext: EntityQueryContext = queryContextProvider.getQueryContext(),
    ): Promise<
      readonly [
        readonly Readonly<TestFields>[] | undefined,
        readonly Readonly<TestFields>[] | undefined,
      ]
    > => {
      const results = await entityDataManager.loadManyEqualingAsync(queryContext, key, [
        hitValue,
        missValue,
      ]);
      return [results.get(hitValue), results.get(missValue)];
    };

    const [before, after] = await Promise.all([
      loadAsync(),
      entityDataManager
        .invalidateKeyValuePairsAsync([
          [key, hitValue],
          [key, missValue],
        ])
        .then(() => loadAsync()),
    ]);

    expect(before[0]).toMatchObject([{ customIdField: '1' }]);
    expect(after[0]).toMatchObject([{ customIdField: '1' }]);
    expect(before[1]).toEqual([]);
    expect(after[1]).toEqual([]);

    // Both loads share one batch, deduplicated before reaching ReadThroughEntityCache and metrics
    expect(cacheSpy).toHaveBeenCalledTimes(1);
    expect(cacheSpy.mock.calls[0]![1]).toEqual([hitValue, missValue]);
    expect(databaseSpy).toHaveBeenCalledTimes(1);
    expect(databaseSpy.mock.calls[0]![2]).toEqual([hitValue, missValue]);
    verify(
      metricsAdapterMock.incrementDataManagerLoadCount(
        deepEqual({
          type: IncrementLoadCountEventType.CACHE,
          isInTransaction: false,
          fieldValueCount: 2,
          entityClassName: TestEntity.name,
          loadType: EntityLoadMethodType.SINGLE,
        }),
      ),
    ).once();

    // Transactional DataLoader batches deduplicate the same invalidation interleaving
    await queryContextProvider.runInTransactionAsync(async (txQueryContext) => {
      const firstLoad = loadAsync(txQueryContext);
      entityDataManager.invalidateKeyValuePairsForTransaction(txQueryContext, [
        [key, hitValue],
        [key, missValue],
      ]);
      const secondLoad = loadAsync(txQueryContext);
      const [txBefore, txAfter] = await Promise.all([firstLoad, secondLoad]);

      expect(txBefore[0]).toMatchObject([{ customIdField: '1' }]);
      expect(txAfter[0]).toMatchObject([{ customIdField: '1' }]);
      expect(txBefore[1]).toEqual([]);
      expect(txAfter[1]).toEqual([]);
    });

    expect(databaseSpy).toHaveBeenCalledTimes(2);
    expect(databaseSpy.mock.calls[1]![2]).toEqual([hitValue, missValue]);
    verify(
      metricsAdapterMock.incrementDataManagerLoadCount(
        deepEqual({
          type: IncrementLoadCountEventType.DATABASE,
          isInTransaction: true,
          fieldValueCount: 2,
          entityClassName: TestEntity.name,
          loadType: EntityLoadMethodType.SINGLE,
        }),
      ),
    ).once();
  });

  it('invalidates all fields for an object', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    const objectInQuestion = objects.get(testEntityConfiguration.tableName)![1]!;

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
      [new SingleFieldValueHolder(objectInQuestion['testIndexedField'])],
    );
    await entityDataManager.invalidateKeyValuePairsAsync([
      [
        new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
        new SingleFieldValueHolder(objectInQuestion['testIndexedField']),
      ],
    ]);
    await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>('customIdField'),
      [new SingleFieldValueHolder(objectInQuestion['customIdField'])],
    );

    expect(dbSpy).toHaveBeenCalledTimes(2);
    expect(cacheSpy).toHaveBeenCalledTimes(2);

    dbSpy.mockReset();
    cacheSpy.mockReset();
  });

  it('invalidates transactions and nested transactions correctly', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );

    await new StubQueryContextProvider().runInTransactionAsync(async (queryContext) => {
      const objectInQuestion = objects.get(testEntityConfiguration.tableName)![1]!;

      const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
      const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

      await entityDataManager.loadManyEqualingAsync(
        queryContext,
        new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
        [new SingleFieldValueHolder(objectInQuestion['testIndexedField'])],
      );
      entityDataManager.invalidateKeyValuePairsForTransaction(queryContext, [
        [
          new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
            'testIndexedField',
          ),
          new SingleFieldValueHolder(objectInQuestion['testIndexedField']),
        ],
      ]);
      await entityDataManager.loadManyEqualingAsync(
        queryContext,
        new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
        [new SingleFieldValueHolder(objectInQuestion['testIndexedField'])],
      );

      expect(dbSpy).toHaveBeenCalledTimes(2);
      expect(cacheSpy).toHaveBeenCalledTimes(0);

      dbSpy.mockClear();
      cacheSpy.mockClear();

      await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
        await entityDataManager.loadManyEqualingAsync(
          innerQueryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
            'testIndexedField',
          ),
          [new SingleFieldValueHolder(objectInQuestion['testIndexedField'])],
        );
        entityDataManager.invalidateKeyValuePairsForTransaction(innerQueryContext, [
          [
            new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
              'testIndexedField',
            ),
            new SingleFieldValueHolder(objectInQuestion['testIndexedField']),
          ],
        ]);
        await entityDataManager.loadManyEqualingAsync(
          innerQueryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
            'testIndexedField',
          ),
          [new SingleFieldValueHolder(objectInQuestion['testIndexedField'])],
        );

        expect(dbSpy).toHaveBeenCalledTimes(2);
        expect(cacheSpy).toHaveBeenCalledTimes(0);

        dbSpy.mockClear();
        cacheSpy.mockClear();
      });
    });
  });

  it.each([
    [TransactionalDataLoaderMode.ENABLED, 0, 1],
    [TransactionalDataLoaderMode.ENABLED_BATCH_ONLY, 1, 0],
    [TransactionalDataLoaderMode.DISABLED, 1, 0],
  ])(
    'serves a scoped inserted row once without touching external caches and caches later ID loads only in ENABLED (%s)',
    async (
      transactionalDataLoaderMode,
      expectedSecondLoadFetchCount,
      expectedLoaderMapCountAfterConsume,
    ) => {
      const objects = getObjects();
      const row = objects.get(testEntityConfiguration.tableName)![0]!;
      const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
        testEntityConfiguration,
        StubDatabaseAdapter.convertFieldObjectsToDataStore(testEntityConfiguration, objects),
      );
      const cacheAdapter = new InMemoryFullCacheStubCacheAdapterProvider().getCacheAdapter(
        testEntityConfiguration,
      );
      const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
      const entityDataManager = new EntityDataManager(
        databaseAdapter,
        entityCache,
        new StubQueryContextProvider(),
        new NoOpEntityMetricsAdapter(),
        TestEntity.name,
      );
      const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
      const cacheReadSpy = jest.spyOn(entityCache, 'readManyThroughAsync');
      const cacheWriteSpy = jest.spyOn(cacheAdapter, 'cacheHitsAndMissesAsync');
      const key = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
        'customIdField',
      );
      const value = new SingleFieldValueHolder<TestFields, 'customIdField'>(row.customIdField);

      await new StubQueryContextProvider().runInTransactionAsync(
        async (queryContext) => {
          const firstLoaded = await entityDataManager.runWithInsertedRowAsync(
            queryContext,
            'customIdField',
            row.customIdField,
            row,
            queryContext.getTreeInvalidationGeneration(),
            async () => await entityDataManager.loadManyEqualingAsync(queryContext, key, [value]),
          );
          expect(firstLoaded.get(value)).toEqual([row]);
          expect(fetchSpy).toHaveBeenCalledTimes(0);
          expect(entityDataManager['transactionalDataLoaders'].size).toBe(
            expectedLoaderMapCountAfterConsume,
          );

          const secondLoaded = await entityDataManager.loadManyEqualingAsync(queryContext, key, [
            value,
          ]);
          expect(secondLoaded.get(value)).toEqual([row]);
        },
        { transactionalDataLoaderMode },
      );
      expect(fetchSpy).toHaveBeenCalledTimes(expectedSecondLoadFetchCount);
      expect(cacheReadSpy).not.toHaveBeenCalled();
      expect(cacheWriteSpy).not.toHaveBeenCalled();
    },
  );

  it('scopes inserted rows by async call chain, manager, transaction, field, value, generation, savepoint, and lifetime', async () => {
    const objects = getObjects();
    const rows = objects.get(testEntityConfiguration.tableName)!;
    const row1 = rows[0]!;
    const row2 = rows[1]!;
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      StubDatabaseAdapter.convertFieldObjectsToDataStore(testEntityConfiguration, objects),
    );
    const queryContextProvider = new StubQueryContextProvider();
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      new ReadThroughEntityCache(
        testEntityConfiguration,
        new NoCacheStubCacheAdapterProvider().getCacheAdapter(testEntityConfiguration),
      ),
      queryContextProvider,
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const otherDataManager = new EntityDataManager(
      databaseAdapter,
      new ReadThroughEntityCache(
        testEntityConfiguration,
        new NoCacheStubCacheAdapterProvider().getCacheAdapter(testEntityConfiguration),
      ),
      queryContextProvider,
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const fetchSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const idKey = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
      'customIdField',
    );
    const stringKey = new SingleFieldHolder<TestFields, 'customIdField', 'stringField'>(
      'stringField',
    );
    const compositeKey = new CompositeFieldHolder<TestFields, 'customIdField'>([
      'customIdField',
      'stringField',
    ]);
    const id1 = new SingleFieldValueHolder<TestFields, 'customIdField'>(row1.customIdField);
    const id2 = new SingleFieldValueHolder<TestFields, 'customIdField'>(row2.customIdField);
    const syntheticRow1: TestFields = { ...row1, stringField: 'synthetic-1' };
    const syntheticRow2: TestFields = { ...row1, stringField: 'synthetic-2' };

    // 1. Mismatched row[idField] and forced reload (row = undefined) reload from DB
    await queryContextProvider.runInTransactionAsync(async (queryContext) => {
      const loaded = await entityDataManager.runWithInsertedRowAsync(
        queryContext,
        'customIdField',
        row2.customIdField,
        syntheticRow1,
        queryContext.getTreeInvalidationGeneration(),
        async () => await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [id2]),
      );
      expect(loaded.get(id2)).toEqual([row2]);

      // Forced reload (row = undefined) clears a warmed ID entry in ENABLED before querying DB
      databaseAdapter.getObjectCollectionForTable(testEntityConfiguration.tableName)[1] = {
        ...databaseAdapter.getObjectCollectionForTable(testEntityConfiguration.tableName)[1]!,
        string_field: 'fresh-forced-reload',
      };
      const forcedReload = await entityDataManager.runWithInsertedRowAsync(
        queryContext,
        'customIdField',
        row2.customIdField,
        undefined,
        queryContext.getTreeInvalidationGeneration(),
        async () => await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [id2]),
      );
      expect(forcedReload.get(id2)?.[0]?.stringField).toBe('fresh-forced-reload');
      databaseAdapter.getObjectCollectionForTable(testEntityConfiguration.tableName)[1] = {
        ...databaseAdapter.getObjectCollectionForTable(testEntityConfiguration.tableName)[1]!,
        string_field: row2.stringField,
      };
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // 2. Non-transactional, other-manager, multi-value, composite, non-ID, and mismatched-ID loads
    //    ignore the scoped row while preserving it for the matching single-ID transactional load
    fetchSpy.mockClear();
    await queryContextProvider.runInTransactionAsync(
      async (queryContext) => {
        const result = await entityDataManager.runWithInsertedRowAsync(
          queryContext,
          'customIdField',
          row1.customIdField,
          syntheticRow1,
          queryContext.getTreeInvalidationGeneration(),
          async () => {
            const nonTxLoaded = await entityDataManager.loadManyEqualingAsync(
              queryContextProvider.getQueryContext(),
              idKey,
              [id1],
            );
            expect(nonTxLoaded.get(id1)).toEqual([row1]);

            const otherManagerLoaded = await otherDataManager.loadManyEqualingAsync(
              queryContext,
              idKey,
              [id1],
            );
            expect(otherManagerLoaded.get(id1)).toEqual([row1]);

            const multiLoaded = await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [
              id1,
              id2,
            ]);
            expect(multiLoaded.get(id2)).toEqual([row2]);

            const compositeLoaded = await entityDataManager.loadManyEqualingAsync(
              queryContext,
              compositeKey,
              [
                new CompositeFieldValueHolder({
                  customIdField: row1.customIdField,
                  stringField: row1.stringField,
                }),
              ],
            );
            expect(compositeLoaded.size).toBe(1);

            const nonIdLoaded = await entityDataManager.loadManyEqualingAsync(
              queryContext,
              stringKey,
              [new SingleFieldValueHolder(row1.stringField)],
            );
            expect(nonIdLoaded.size).toBe(1);

            const wrongIdLoaded = await entityDataManager.loadManyEqualingAsync(
              queryContext,
              idKey,
              [id2],
            );
            expect(wrongIdLoaded.get(id2)).toEqual([row2]);

            // Matching single-ID load still consumes the scoped inserted row
            const matched = await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [
              id1,
            ]);
            expect(matched.get(id1)).toEqual([syntheticRow1]);
            return matched;
          },
        );
        expect(result.get(id1)).toEqual([syntheticRow1]);
      },
      { transactionalDataLoaderMode: TransactionalDataLoaderMode.ENABLED_BATCH_ONLY },
    );
    expect(fetchSpy).toHaveBeenCalledTimes(6);

    // 3. Parallel reader on the EXACT SAME transaction outside the scoped async chain hits DB
    //    instead of consuming the create's row (in both ENABLED_BATCH_ONLY and DISABLED), and
    //    concurrent separate transactions sharing one EntityDataManager also stay isolated
    for (const transactionalDataLoaderMode of [
      TransactionalDataLoaderMode.ENABLED_BATCH_ONLY,
      TransactionalDataLoaderMode.DISABLED,
    ]) {
      fetchSpy.mockClear();
      await queryContextProvider.runInTransactionAsync(
        async (queryContext) => {
          let releaseScoped!: () => void;
          const scopedPaused = new Promise<void>((resolve) => {
            releaseScoped = resolve;
          });
          let markScopedEntered!: () => void;
          const scopedEntered = new Promise<void>((resolve) => {
            markScopedEntered = resolve;
          });
          const scopedPromise = entityDataManager.runWithInsertedRowAsync(
            queryContext,
            'customIdField',
            row1.customIdField,
            syntheticRow1,
            queryContext.getTreeInvalidationGeneration(),
            async () => {
              markScopedEntered();
              await scopedPaused;
              return (
                await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [id1])
              ).get(id1);
            },
          );
          try {
            await Promise.race([scopedEntered, scopedPromise]);
            // Parallel read outside the scoped async call chain reads from DB, not syntheticRow1
            const parallelRead = (
              await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [id1])
            ).get(id1);
            expect(parallelRead).toEqual([row1]);
            expect(fetchSpy).toHaveBeenCalledTimes(1);

            releaseScoped();
            const scopedResult = await scopedPromise;
            expect(scopedResult).toEqual([syntheticRow1]);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
          } finally {
            releaseScoped();
            await Promise.allSettled([scopedPromise]);
          }
        },
        { transactionalDataLoaderMode },
      );
    }

    fetchSpy.mockClear();
    let releaseTx1!: () => void;
    const tx1Ready = new Promise<void>((resolve) => {
      releaseTx1 = resolve;
    });
    let tx1Inside!: () => void;
    const tx1Entered = new Promise<void>((resolve) => {
      tx1Inside = resolve;
    });
    const tx1Promise = queryContextProvider.runInTransactionAsync(async (tx1) => {
      return await entityDataManager.runWithInsertedRowAsync(
        tx1,
        'customIdField',
        row1.customIdField,
        syntheticRow1,
        tx1.getTreeInvalidationGeneration(),
        async () => {
          tx1Inside();
          await tx1Ready;
          return (await entityDataManager.loadManyEqualingAsync(tx1, idKey, [id1])).get(id1);
        },
      );
    });
    const tx2Promise = (async () => {
      await Promise.race([tx1Entered, tx1Promise]);
      return await queryContextProvider.runInTransactionAsync(async (tx2) => {
        return await entityDataManager.runWithInsertedRowAsync(
          tx2,
          'customIdField',
          row1.customIdField,
          syntheticRow2,
          tx2.getTreeInvalidationGeneration(),
          async () => {
            const res = (await entityDataManager.loadManyEqualingAsync(tx2, idKey, [id1])).get(id1);
            releaseTx1();
            return res;
          },
        );
      });
    })();
    try {
      const [tx1Result, tx2Result] = await Promise.all([tx1Promise, tx2Promise]);
      expect(tx1Result).toEqual([syntheticRow1]);
      expect(tx2Result).toEqual([syntheticRow2]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      releaseTx1();
      await Promise.allSettled([tx1Promise, tx2Promise]);
    }

    // 4. Generation change or active other savepoint rejects the scoped row, clears any warmed
    //    ID entry in ENABLED so the fallback queries DB fresh, detaches the ALS holder payload
    //    on consume/reject/throw so retained snapshots hold no row/manager/tx references, and
    //    handles live non-ID loaders without an ID loader
    fetchSpy.mockClear();
    const capturedHolders: { payload: unknown }[] = [];
    const originalRun = AsyncLocalStorage.prototype.run;
    const captureSpy = jest.spyOn(AsyncLocalStorage.prototype, 'run').mockImplementation(function (
      this: AsyncLocalStorage<any>,
      store: any,
      callback: any,
      ...args: any[]
    ) {
      if (store && typeof store === 'object' && store.payload?.dataManager === entityDataManager) {
        capturedHolders.push(store);
      }
      return originalRun.call(this, store, callback, ...args);
    });
    try {
      await queryContextProvider.runInTransactionAsync(async (queryContext) => {
        // Warm only a non-ID loader first so transactionalDataLoaders.get(txId) exists without idKey
        await entityDataManager.loadManyEqualingAsync(queryContext, stringKey, [
          new SingleFieldValueHolder(row1.stringField),
        ]);
        const afterInvalidation = await entityDataManager.runWithInsertedRowAsync(
          queryContext,
          'customIdField',
          row1.customIdField,
          syntheticRow1,
          queryContext.getTreeInvalidationGeneration(),
          async () => {
            queryContext.bumpTreeInvalidationGeneration();
            return (await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [id1])).get(
              id1,
            );
          },
        );
        expect(afterInvalidation).toEqual([row1]);

        // Now id1 IS cached in the ENABLED ID DataLoader; a generation bump before reload clears
        // that warmed entry so the reload fetches fresh DB state instead of returning stale cache
        const warmedReload = await entityDataManager.runWithInsertedRowAsync(
          queryContext,
          'customIdField',
          row1.customIdField,
          syntheticRow1,
          queryContext.getTreeInvalidationGeneration(),
          async () => {
            databaseAdapter.getObjectCollectionForTable(testEntityConfiguration.tableName)[0] = {
              ...databaseAdapter.getObjectCollectionForTable(testEntityConfiguration.tableName)[0]!,
              string_field: 'fresh-after-clear',
            };
            queryContext.bumpTreeInvalidationGeneration();
            return (await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [id1])).get(
              id1,
            );
          },
        );
        expect(warmedReload?.[0]?.stringField).toBe('fresh-after-clear');

        await queryContext.runInNestedTransactionAsync(async () => {
          const duringOtherSavepoint = await entityDataManager.runWithInsertedRowAsync(
            queryContext,
            'customIdField',
            row2.customIdField,
            { ...row2, stringField: 'stale-savepoint' },
            queryContext.getTreeInvalidationGeneration(),
            async () =>
              (await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [id2])).get(id2),
          );
          expect(duringOtherSavepoint).toEqual([row2]);
        });

        // Retained AsyncLocalStorage snapshot sees detached payload immediately upon consumption
        // (before awaiting or leaving the callback) and cannot match even with another scope active
        let runInSnapshot!: <R>(fn: () => R) => R;
        await entityDataManager.runWithInsertedRowAsync(
          queryContext,
          'customIdField',
          row1.customIdField,
          syntheticRow1,
          queryContext.getTreeInvalidationGeneration(),
          async () => {
            const currentHolder = capturedHolders[capturedHolders.length - 1]!;
            expect(currentHolder.payload).toBeDefined();
            runInSnapshot = AsyncLocalStorage.snapshot();
            const loadPromise = entityDataManager.loadManyEqualingAsync(queryContext, idKey, [id1]);
            // Immediate detach on consumption occurs synchronously before the callback awaits/exits
            expect(currentHolder.payload).toBeUndefined();
            await loadPromise;
          },
        );
        await entityDataManager.runWithInsertedRowAsync(
          queryContext,
          'customIdField',
          row2.customIdField,
          { ...row2, stringField: 'other-active-scope' },
          queryContext.getTreeInvalidationGeneration(),
          async () => {
            const fromSnapshot = await runInSnapshot(async () =>
              (await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [id1])).get(id1),
            );
            expect(fromSnapshot?.[0]?.stringField).toBe('fresh-after-clear');
          },
        );

        // Forced reload with a NaN ID uses SameValueZero key matching to clear a warmed deleted
        // NaN entry in ENABLED, and never reuses a NaN row even if one is passed directly
        type FloatIDFields = { id: number; label: string };
        const floatConfig = new EntityConfiguration<FloatIDFields, 'id'>({
          idField: 'id',
          tableName: 'float_nan_id_test',
          schema: {
            id: new FloatField({ columnName: 'id', cache: false }),
            label: new StringField({ columnName: 'label' }),
          },
          databaseAdapterFlavor: 'postgres',
          cacheAdapterFlavor: 'redis',
        });
        const floatStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
          floatConfig,
          new Map<string, FloatIDFields[]>([[floatConfig.tableName, [{ id: NaN, label: 'old' }]]]),
        );
        const floatAdapter = new StubDatabaseAdapter<FloatIDFields, 'id'>(floatConfig, floatStore);
        const floatDataManager = new EntityDataManager(
          floatAdapter,
          new ReadThroughEntityCache(
            floatConfig,
            new NoCacheStubCacheAdapterProvider().getCacheAdapter(floatConfig),
          ),
          queryContextProvider,
          new NoOpEntityMetricsAdapter(),
          'FloatNaNEntity',
        );
        const floatFetchSpy = jest.spyOn(floatAdapter, 'fetchManyWhereAsync');
        const floatIdKey = new SingleFieldHolder<FloatIDFields, 'id', 'id'>('id');
        const nanVal = new SingleFieldValueHolder<FloatIDFields, 'id'>(NaN);

        // Warm NaN in ENABLED, delete row from backing store without invalidating, then force reload
        const warmedNaN = await floatDataManager.loadManyEqualingAsync(queryContext, floatIdKey, [
          nanVal,
        ]);
        expect(warmedNaN.get(nanVal)).toEqual([{ id: NaN, label: 'old' }]);
        floatAdapter.getObjectCollectionForTable(floatConfig.tableName).length = 0;

        const reloadedUndefinedRow = await floatDataManager.runWithInsertedRowAsync(
          queryContext,
          'id',
          NaN,
          undefined,
          queryContext.getTreeInvalidationGeneration(),
          async () =>
            (await floatDataManager.loadManyEqualingAsync(queryContext, floatIdKey, [nanVal])).get(
              nanVal,
            ),
        );
        expect(reloadedUndefinedRow).toEqual([]);
        expect(floatFetchSpy).toHaveBeenCalledTimes(2);

        // Even if a non-undefined row with id = NaN is supplied, NaN is never reused and reloads DB
        floatAdapter
          .getObjectCollectionForTable(floatConfig.tableName)
          .push({ id: NaN, label: 'from-db' });
        const reloadedDirectNaNRow = await floatDataManager.runWithInsertedRowAsync(
          queryContext,
          'id',
          NaN,
          { id: NaN, label: 'should-not-reuse' },
          queryContext.getTreeInvalidationGeneration(),
          async () =>
            (await floatDataManager.loadManyEqualingAsync(queryContext, floatIdKey, [nanVal])).get(
              nanVal,
            ),
        );
        expect(reloadedDirectNaNRow).toEqual([{ id: NaN, label: 'from-db' }]);
        expect(floatFetchSpy).toHaveBeenCalledTimes(3);

        await expect(
          entityDataManager.runWithInsertedRowAsync(
            queryContext,
            'customIdField',
            row1.customIdField,
            syntheticRow1,
            queryContext.getTreeInvalidationGeneration(),
            async () => {
              throw new Error('aborted load');
            },
          ),
        ).rejects.toThrow('aborted load');
      });
      expect(capturedHolders.length).toBeGreaterThanOrEqual(5);
      for (const holder of capturedHolders) {
        expect(holder.payload).toBeUndefined();
      }
      expect(fetchSpy).toHaveBeenCalledTimes(4);
    } finally {
      captureSpy.mockRestore();
    }
  });

  it.each([
    TransactionalDataLoaderMode.ENABLED,
    TransactionalDataLoaderMode.ENABLED_BATCH_ONLY,
    TransactionalDataLoaderMode.DISABLED,
  ])(
    'advances the transaction-tree invalidation generation even with no live loaders (%s)',
    async (transactionalDataLoaderMode) => {
      const objects = getObjects();
      const row = objects.get(testEntityConfiguration.tableName)![0]!;
      const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
        testEntityConfiguration,
        StubDatabaseAdapter.convertFieldObjectsToDataStore(testEntityConfiguration, objects),
      );
      const entityDataManager = new EntityDataManager(
        databaseAdapter,
        new ReadThroughEntityCache(
          testEntityConfiguration,
          new NoCacheStubCacheAdapterProvider().getCacheAdapter(testEntityConfiguration),
        ),
        new StubQueryContextProvider(),
        new NoOpEntityMetricsAdapter(),
        TestEntity.name,
      );
      const key = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
        'customIdField',
      );
      const value = new SingleFieldValueHolder<TestFields, 'customIdField'>(row.customIdField);

      await new StubQueryContextProvider().runInTransactionAsync(
        async (queryContext) => {
          expect(entityDataManager['transactionalDataLoaders'].size).toBe(0);
          expect(queryContext.getTreeInvalidationGeneration()).toBe(0);

          entityDataManager.invalidateKeyValuePairsForTransaction(queryContext, [[key, value]]);
          expect(queryContext.getTreeInvalidationGeneration()).toBe(1);

          entityDataManager.clearNonIDTransactionalDataLoaders(queryContext, 'customIdField');
          expect(queryContext.getTreeInvalidationGeneration()).toBe(2);

          await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
            expect(innerQueryContext.getTreeInvalidationGeneration()).toBe(3);
            entityDataManager.invalidateKeyValuePairsForTransaction(innerQueryContext, [
              [key, value],
            ]);
            expect(queryContext.getTreeInvalidationGeneration()).toBe(4);
          });

          EntityTransactionalQueryContext.clearTransactionalDataLoadersInTree(queryContext);
          expect(queryContext.getTreeInvalidationGeneration()).toBe(5);
        },
        { transactionalDataLoaderMode },
      );
    },
  );

  it('does not use transactional dataloader when disabled', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );

    await new StubQueryContextProvider().runInTransactionAsync(
      async (queryContext) => {
        const objectInQuestion = objects.get(testEntityConfiguration.tableName)![1]!;

        const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
        const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

        await entityDataManager.loadManyEqualingAsync(
          queryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
            'testIndexedField',
          ),
          [new SingleFieldValueHolder(objectInQuestion['testIndexedField'])],
        );
        entityDataManager.invalidateKeyValuePairsForTransaction(queryContext, [
          [
            new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
              'testIndexedField',
            ),
            new SingleFieldValueHolder(objectInQuestion['testIndexedField']),
          ],
        ]);
        await entityDataManager.loadManyEqualingAsync(
          queryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
            'testIndexedField',
          ),
          [new SingleFieldValueHolder(objectInQuestion['testIndexedField'])],
        );

        expect(dbSpy).toHaveBeenCalledTimes(2);
        expect(cacheSpy).toHaveBeenCalledTimes(0);

        dbSpy.mockClear();
        cacheSpy.mockClear();
      },
      { transactionalDataLoaderMode: TransactionalDataLoaderMode.DISABLED },
    );

    expect(entityDataManager['transactionalDataLoaders'].size).toBe(0);
  });

  it('releases transactional dataloader state when transactions end', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const provider = new StubQueryContextProvider();
    const objectInQuestion = objects.get(testEntityConfiguration.tableName)![1]!;

    await provider.runInTransactionAsync(async (queryContext) => {
      await entityDataManager.loadManyEqualingAsync(
        queryContext,
        new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>('customIdField'),
        [new SingleFieldValueHolder(objectInQuestion['customIdField'])],
      );
      await queryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
        await entityDataManager.loadManyEqualingAsync(
          innerQueryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>('customIdField'),
          [new SingleFieldValueHolder(objectInQuestion['customIdField'])],
        );
        expect(entityDataManager['transactionalDataLoaders'].size).toBe(2);
      });
      expect(entityDataManager['transactionalDataLoaders'].size).toBe(1);
    });
    expect(entityDataManager['transactionalDataLoaders'].size).toBe(0);

    await expect(
      provider.runInTransactionAsync(async (queryContext) => {
        await entityDataManager.loadManyEqualingAsync(
          queryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>('customIdField'),
          [new SingleFieldValueHolder(objectInQuestion['customIdField'])],
        );
        throw new Error('transaction failure');
      }),
    ).rejects.toThrow('transaction failure');
    expect(entityDataManager['transactionalDataLoaders'].size).toBe(0);
  });

  it('does not recreate transactional dataloader entries for ended nested transactions after transient invalidation failure', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const entityDataManager = createEntityDataManagerWithoutCache(databaseAdapter);
    const provider = new StubQueryContextProvider();
    const objectInQuestion = objects.get(testEntityConfiguration.tableName)![1]!;
    const idPair: [
      SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>,
      SingleFieldValueHolder<TestFields, 'customIdField'>,
    ] = [
      new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>('customIdField'),
      new SingleFieldValueHolder(objectInQuestion['customIdField']),
    ];

    let attempts = 0;
    await provider.runInTransactionAsync(async (outerQueryContext) => {
      await entityDataManager.loadManyEqualingAsync(outerQueryContext, idPair[0], [idPair[1]]);

      await expect(
        outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
          await entityDataManager.loadManyEqualingAsync(innerQueryContext, idPair[0], [idPair[1]]);
          innerQueryContext.appendPostCommitInvalidationCallback(async () => {
            attempts += 1;
            try {
              if (attempts === 1) {
                throw new Error('transient nested invalidation error');
              }
            } finally {
              entityDataManager.invalidateKeyValuePairsForTransaction(innerQueryContext, [idPair]);
            }
          });
        }),
      ).rejects.toThrow('transient nested invalidation error');

      expect(attempts).toBe(1);
      expect(Array.from(entityDataManager['transactionalDataLoaders'].keys())).toEqual([
        outerQueryContext.transactionId,
      ]);
    });

    expect(attempts).toBe(2);
    expect(entityDataManager['transactionalDataLoaders'].size).toBe(0);
  });

  it('does not load from cache when in transaction', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(entityCache, 'readManyThroughAsync');

    const entityDatas = await new StubQueryContextProvider().runInTransactionAsync(
      async (queryContext) => {
        return await entityDataManager.loadManyEqualingAsync(
          queryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>('customIdField'),
          [new SingleFieldValueHolder('1')],
        );
      },
      {},
    );

    expect(entityDatas.get(new SingleFieldValueHolder('1'))).toHaveLength(1);

    expect(dbSpy).toHaveBeenCalled();
    expect(cacheSpy).not.toHaveBeenCalled();

    dbSpy.mockReset();
    cacheSpy.mockReset();
  });

  it('handles DB errors as expected', async () => {
    const databaseAdapterMock = mock<EntityDatabaseAdapter<TestFields, 'customIdField'>>();
    when(databaseAdapterMock.fetchManyWhereAsync(anything(), anything(), anything())).thenReject(
      new Error('DB query failed'),
    );

    const databaseAdapter = instance(databaseAdapterMock);
    const cacheAdapterProvider = new NoCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    await expect(
      entityDataManager.loadManyEqualingAsync(
        queryContext,
        new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>('customIdField'),
        [new SingleFieldValueHolder('2')],
      ),
    ).rejects.toThrow();
  });

  it('rejects a multi-value load with any failure reason once all of its loads settle', async () => {
    const earlierFetch = Promise.withResolvers<ReadonlyMap<any, any>>();
    const databaseAdapterMock = mock<EntityDatabaseAdapter<TestFields, 'customIdField'>>();
    when(databaseAdapterMock.fetchManyWhereAsync(anything(), anything(), anything()))
      .thenReturn(earlierFetch.promise)
      .thenCall(jest.fn<() => Promise<never>>().mockRejectedValue('not an Error'));
    const entityDataManager = createEntityDataManagerWithoutCache(instance(databaseAdapterMock));
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const key = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
      'customIdField',
    );

    const earlierLoad = entityDataManager.loadManyEqualingAsync(queryContext, key, [
      new SingleFieldValueHolder('1'),
    ]);
    // Let the earlier fetch start so that the multi-value load waits for it but fetches '2' separately
    await setImmediate();

    const onSettled = jest.fn();
    const multiValueLoad = entityDataManager
      .loadManyEqualingAsync(queryContext, key, [
        new SingleFieldValueHolder('1'),
        new SingleFieldValueHolder('2'),
      ])
      .finally(onSettled);
    // Let the fetch of '2' fail and everything that reacts to its failure run
    await setImmediate();
    verify(databaseAdapterMock.fetchManyWhereAsync(anything(), anything(), anything())).twice();
    expect(onSettled).not.toHaveBeenCalled();

    earlierFetch.resolve(new Map());
    await earlierLoad;
    await expect(multiValueLoad).rejects.toBe('not an Error');
  });

  it('fetches nothing for a multi-value load when a value cannot be serialized', async () => {
    const databaseAdapterMock = mock<EntityDatabaseAdapter<TestFields, 'customIdField'>>();
    const entityDataManager = createEntityDataManagerWithoutCache(instance(databaseAdapterMock));

    await expect(
      entityDataManager.loadManyEqualingAsync(
        new StubQueryContextProvider().getQueryContext(),
        new CompositeFieldHolder<TestFields, 'customIdField'>(['stringField', 'intField']),
        [
          new CompositeFieldValueHolder({ stringField: 'hello', intField: 1 }),
          new CompositeFieldValueHolder({ stringField: 'hello', intField: 1n as any }),
        ],
      ),
    ).rejects.toThrow('BigInt');
    await setImmediate();
    verify(databaseAdapterMock.fetchManyWhereAsync(anything(), anything(), anything())).never();
  });

  describe('metrics', () => {
    it('records metrics appropriately outside of transactions', async () => {
      const metricsAdapterMock = mock<IEntityMetricsAdapter>();
      const metricsAdapter = instance(metricsAdapterMock);

      const objects = getObjects();
      const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
        testEntityConfiguration,
        objects,
      );
      const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
        testEntityConfiguration,
        dataStore,
      );
      const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
      const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
      const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
      const entityDataManager = new EntityDataManager(
        databaseAdapter,
        entityCache,
        new StubQueryContextProvider(),
        metricsAdapter,
        TestEntity.name,
      );
      const queryContext = new StubQueryContextProvider().getQueryContext();

      // make call to loadManyByFieldEqualingAsync to populate cache and dataloader, ensure metrics are recorded
      // for dataloader, cache, and database
      await entityDataManager.loadManyEqualingAsync(
        queryContext,
        new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
        [new SingleFieldValueHolder('unique1')],
      );
      verify(
        metricsAdapterMock.logDataManagerLoadEvent(
          deepEqual({
            type: EntityMetricsLoadType.LOAD_MANY,
            isInTransaction: false,
            entityClassName: TestEntity.name,
            duration: anyNumber(),
            count: 1,
          }),
        ),
      ).once();
      verify(metricsAdapterMock.incrementDataManagerLoadCount(anything())).thrice();
      verify(
        metricsAdapterMock.incrementDataManagerLoadCount(
          deepEqual({
            type: IncrementLoadCountEventType.DATALOADER,
            isInTransaction: false,
            fieldValueCount: 1,
            entityClassName: TestEntity.name,
            loadType: EntityLoadMethodType.SINGLE,
          }),
        ),
      ).once();
      verify(
        metricsAdapterMock.incrementDataManagerLoadCount(
          deepEqual({
            type: IncrementLoadCountEventType.CACHE,
            isInTransaction: false,
            fieldValueCount: 1,
            entityClassName: TestEntity.name,
            loadType: EntityLoadMethodType.SINGLE,
          }),
        ),
      ).once();
      verify(
        metricsAdapterMock.incrementDataManagerLoadCount(
          deepEqual({
            type: IncrementLoadCountEventType.DATABASE,
            isInTransaction: false,
            fieldValueCount: 1,
            entityClassName: TestEntity.name,
            loadType: EntityLoadMethodType.SINGLE,
          }),
        ),
      ).once();

      resetCalls(metricsAdapterMock);

      // make second call to loadManyByFieldEqualingAsync, ensure metrics are only recorded for dataloader since
      // entity is in local dataloader
      await entityDataManager.loadManyEqualingAsync(
        queryContext,
        new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
        [new SingleFieldValueHolder('unique1')],
      );
      verify(metricsAdapterMock.incrementDataManagerLoadCount(anything())).once();
      verify(
        metricsAdapterMock.incrementDataManagerLoadCount(
          deepEqual({
            type: IncrementLoadCountEventType.DATALOADER,
            isInTransaction: false,
            fieldValueCount: 1,
            entityClassName: TestEntity.name,
            loadType: EntityLoadMethodType.SINGLE,
          }),
        ),
      ).once();

      resetCalls(metricsAdapterMock);

      // make third call in new data manager but query two keys, ensure only one of the keys is fetched
      // from the database and the other is fetched from the cache
      const entityCache2 = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
      const entityDataManager2 = new EntityDataManager(
        databaseAdapter,
        entityCache2,
        new StubQueryContextProvider(),
        metricsAdapter,
        TestEntity.name,
      );
      await entityDataManager2.loadManyEqualingAsync(
        queryContext,
        new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>('testIndexedField'),
        [new SingleFieldValueHolder('unique1'), new SingleFieldValueHolder('unique2')],
      );
      verify(metricsAdapterMock.incrementDataManagerLoadCount(anything())).thrice();
      verify(
        metricsAdapterMock.incrementDataManagerLoadCount(
          deepEqual({
            type: IncrementLoadCountEventType.DATALOADER,
            isInTransaction: false,
            fieldValueCount: 2,
            entityClassName: TestEntity.name,
            loadType: EntityLoadMethodType.SINGLE,
          }),
        ),
      ).once();
      verify(
        metricsAdapterMock.incrementDataManagerLoadCount(
          deepEqual({
            type: IncrementLoadCountEventType.CACHE,
            isInTransaction: false,
            fieldValueCount: 2,
            entityClassName: TestEntity.name,
            loadType: EntityLoadMethodType.SINGLE,
          }),
        ),
      ).once();
      verify(
        metricsAdapterMock.incrementDataManagerLoadCount(
          deepEqual({
            type: IncrementLoadCountEventType.DATABASE,
            isInTransaction: false,
            fieldValueCount: 1,
            entityClassName: TestEntity.name,
            loadType: EntityLoadMethodType.SINGLE,
          }),
        ),
      ).once();
    });

    it('records metrics appropriately inside of transactions', async () => {
      const metricsAdapterMock = mock<IEntityMetricsAdapter>();
      const metricsAdapter = instance(metricsAdapterMock);

      const objects = getObjects();
      const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
        testEntityConfiguration,
        objects,
      );
      const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
        testEntityConfiguration,
        dataStore,
      );
      const cacheAdapterProvider = new InMemoryFullCacheStubCacheAdapterProvider();
      const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
      const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
      const entityDataManager = new EntityDataManager(
        databaseAdapter,
        entityCache,
        new StubQueryContextProvider(),
        metricsAdapter,
        TestEntity.name,
      );

      await new StubQueryContextProvider().runInTransactionAsync(async (queryContext) => {
        // make call to loadManyByFieldEqualingAsync to populate cache and dataloader, ensure metrics are recorded
        // for dataloader, cache, and database
        await entityDataManager.loadManyEqualingAsync(
          queryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
            'testIndexedField',
          ),
          [new SingleFieldValueHolder('unique1')],
        );
        verify(
          metricsAdapterMock.logDataManagerLoadEvent(
            deepEqual({
              type: EntityMetricsLoadType.LOAD_MANY,
              isInTransaction: true,
              entityClassName: TestEntity.name,
              duration: anyNumber(),
              count: 1,
            }),
          ),
        ).once();
        verify(metricsAdapterMock.incrementDataManagerLoadCount(anything())).twice();
        verify(
          metricsAdapterMock.incrementDataManagerLoadCount(
            deepEqual({
              type: IncrementLoadCountEventType.DATALOADER,
              isInTransaction: true,
              fieldValueCount: 1,
              entityClassName: TestEntity.name,
              loadType: EntityLoadMethodType.SINGLE,
            }),
          ),
        ).once();
        verify(
          metricsAdapterMock.incrementDataManagerLoadCount(
            deepEqual({
              type: IncrementLoadCountEventType.DATABASE,
              isInTransaction: true,
              fieldValueCount: 1,
              entityClassName: TestEntity.name,
              loadType: EntityLoadMethodType.SINGLE,
            }),
          ),
        ).once();

        resetCalls(metricsAdapterMock);

        // make second call to loadManyByFieldEqualingAsync, ensure metrics are only recorded for dataloader since
        // entity is in local dataloader
        await entityDataManager.loadManyEqualingAsync(
          queryContext,
          new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
            'testIndexedField',
          ),
          [new SingleFieldValueHolder('unique1')],
        );
        verify(metricsAdapterMock.incrementDataManagerLoadCount(anything())).once();
        verify(
          metricsAdapterMock.incrementDataManagerLoadCount(
            deepEqual({
              type: IncrementLoadCountEventType.DATALOADER,
              isInTransaction: true,
              fieldValueCount: 1,
              entityClassName: TestEntity.name,
              loadType: EntityLoadMethodType.SINGLE,
            }),
          ),
        ).once();
      });
    });
  });

  it('throws when a single value load-by value is null or undefined', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new NoCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    await expect(
      entityDataManager.loadManyEqualingAsync(
        queryContext,
        new SingleFieldHolder<TestFields, 'customIdField', 'nullableField'>('nullableField'),
        [new SingleFieldValueHolder(null)],
      ),
    ).rejects.toThrow('Invalid load: TestEntity (nullableField = null)');

    await expect(
      entityDataManager.loadManyEqualingAsync(
        queryContext,
        new SingleFieldHolder<TestFields, 'customIdField', 'nullableField'>('nullableField'),
        [new SingleFieldValueHolder(undefined)],
      ),
    ).rejects.toThrow('Invalid load: TestEntity (nullableField = undefined)');
  });

  it('matches database rows to equal Date and Buffer values in different instances', async () => {
    type DateBufferFields = { id: string; createdAt: Date; token: Buffer };
    const configuration = new EntityConfiguration<DateBufferFields, 'id'>({
      idField: 'id',
      tableName: 'date_buffer_test',
      schema: {
        id: new StringField({ columnName: 'id', cache: true }),
        createdAt: new DateField({ columnName: 'created_at' }),
        token: new BufferField({ columnName: 'token' }),
      },
      compositeFieldDefinitions: [{ compositeField: ['createdAt', 'token'], cache: false }],
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const timestamp = new Date('2025-01-01T00:00:00.000Z');
    const token = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    const objects = new Map<string, DateBufferFields[]>([
      [
        configuration.tableName,
        [
          {
            id: '1',
            createdAt: new Date(timestamp),
            token: Buffer.from(token),
          },
        ],
      ],
    ]);
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(configuration, objects);
    const databaseAdapter = new StubDatabaseAdapter<DateBufferFields, 'id'>(
      configuration,
      dataStore,
    );
    const cacheAdapter = new NoCacheStubCacheAdapterProvider().getCacheAdapter(configuration);
    const queryContextProvider = new StubQueryContextProvider();
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      new ReadThroughEntityCache(configuration, cacheAdapter),
      queryContextProvider,
      new NoOpEntityMetricsAdapter(),
      'DateBufferEntity',
    );
    const queryContext = queryContextProvider.getQueryContext();

    const result = await entityDataManager.loadManyEqualingAsync(
      queryContext,
      new SingleFieldHolder<DateBufferFields, 'id', 'createdAt'>('createdAt'),
      [new SingleFieldValueHolder(new Date(timestamp))],
    );
    expect(result.get(new SingleFieldValueHolder(new Date(timestamp)))).toMatchObject([
      { id: '1' },
    ]);

    const compositeKey = new CompositeFieldHolder<DateBufferFields, 'id'>(['createdAt', 'token']);
    const compositeResult = await entityDataManager.loadManyEqualingAsync(
      queryContext,
      compositeKey,
      [
        new CompositeFieldValueHolder({
          createdAt: new Date(timestamp),
          token: Buffer.from(token),
        }),
      ],
    );
    expect(
      compositeResult.get(
        new CompositeFieldValueHolder({
          createdAt: new Date(timestamp),
          token: Buffer.from(token),
        }),
      ),
    ).toMatchObject([{ id: '1' }]);
  });

  it('throws when a composite value load-by value is null or undefined', async () => {
    const objects = getObjects();
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      objects,
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapterProvider = new NoCacheStubCacheAdapterProvider();
    const cacheAdapter = cacheAdapterProvider.getCacheAdapter(testEntityConfiguration);
    const entityCache = new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter);
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      entityCache,
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();

    await expect(
      entityDataManager.loadManyEqualingAsync(
        queryContext,
        new CompositeFieldHolder<TestFields, 'customIdField'>([
          'nullableField',
          'testIndexedField',
        ]),
        [
          new CompositeFieldValueHolder({
            nullableField: null,
            testIndexedField: 'unique1',
          }),
        ],
      ),
    ).rejects.toThrow(
      'Invalid load: TestEntity (nullableField,testIndexedField = CompositeFieldValue(nullableField=null,testIndexedField=unique1))',
    );

    await expect(
      entityDataManager.loadManyEqualingAsync(
        queryContext,
        new CompositeFieldHolder<TestFields, 'customIdField'>([
          'nullableField',
          'testIndexedField',
        ]),
        [
          new CompositeFieldValueHolder({
            nullableField: undefined,
            testIndexedField: 'unique1',
          }),
        ],
      ),
    ).rejects.toThrow(
      'Invalid load: TestEntity (nullableField,testIndexedField = CompositeFieldValue(nullableField=undefined,testIndexedField=unique1))',
    );
  });

  it('reloads invalidated objects even when cache invalidation fails', async () => {
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      StubDatabaseAdapter.convertFieldObjectsToDataStore(testEntityConfiguration, getObjects()),
    );
    const cacheAdapter = new NoCacheStubCacheAdapterProvider().getCacheAdapter(
      testEntityConfiguration,
    );
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter),
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const key = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
      'customIdField',
    );
    const value = new SingleFieldValueHolder<TestFields, 'customIdField'>('1');
    const databaseSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    jest
      .spyOn(cacheAdapter, 'invalidateKeyValuePairsAsync')
      .mockRejectedValue(new Error('cache failed'));

    await entityDataManager.loadManyEqualingAsync(queryContext, key, [value]);
    await expect(entityDataManager.invalidateKeyValuePairsAsync([[key, value]])).rejects.toThrow(
      'cache failed',
    );
    await entityDataManager.loadManyEqualingAsync(queryContext, key, [value]);

    expect(databaseSpy).toHaveBeenCalledTimes(2);
  });

  it('clears loaders created while cache invalidation is in flight without instantiating idle ones', async () => {
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      StubDatabaseAdapter.convertFieldObjectsToDataStore(testEntityConfiguration, getObjects()),
    );
    const cacheAdapter = new NoCacheStubCacheAdapterProvider().getCacheAdapter(
      testEntityConfiguration,
    );
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter),
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const idKey = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
      'customIdField',
    );
    const indexedKey = new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
      'testIndexedField',
    );
    const idValue = new SingleFieldValueHolder<TestFields, 'customIdField'>('1');
    const indexedValue = new SingleFieldValueHolder<TestFields, 'testIndexedField'>('unique1');
    const databaseSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

    jest.spyOn(cacheAdapter, 'invalidateKeyValuePairsAsync').mockImplementation(async () => {
      await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [idValue]);
    });

    await entityDataManager.invalidateKeyValuePairsAsync([
      [idKey, idValue],
      [indexedKey, indexedValue],
    ]);

    expect(entityDataManager['dataLoaders'].size).toBe(1);
    await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [idValue]);
    expect(databaseSpy).toHaveBeenCalledTimes(2);
  });

  it('clears existing transactional dataloaders across a transaction tree without instantiating idle ones', async () => {
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      StubDatabaseAdapter.convertFieldObjectsToDataStore(testEntityConfiguration, getObjects()),
    );
    const queryContextProvider = new StubQueryContextProvider();
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      new ReadThroughEntityCache(
        testEntityConfiguration,
        new NoCacheStubCacheAdapterProvider().getCacheAdapter(testEntityConfiguration),
      ),
      queryContextProvider,
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const idKey = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
      'customIdField',
    );
    const indexedKey = new SingleFieldHolder<TestFields, 'customIdField', 'testIndexedField'>(
      'testIndexedField',
    );
    const idValue = new SingleFieldValueHolder<TestFields, 'customIdField'>('1');
    const indexedValue = new SingleFieldValueHolder<TestFields, 'testIndexedField'>('unique1');
    const databaseSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

    await queryContextProvider.runInTransactionAsync(async (outerQueryContext) => {
      await entityDataManager.loadManyEqualingAsync(outerQueryContext, idKey, [idValue]);

      await outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
        await entityDataManager.loadManyEqualingAsync(innerQueryContext, idKey, [idValue]);
        expect(databaseSpy).toHaveBeenCalledTimes(2);

        entityDataManager.invalidateKeyValuePairsForTransaction(innerQueryContext, [
          [idKey, idValue],
          [indexedKey, indexedValue],
        ]);

        // Unloaded indexedKey loader is not created in either context
        expect(
          entityDataManager['transactionalDataLoaders'].get(outerQueryContext.transactionId)?.size,
        ).toBe(1);
        expect(
          entityDataManager['transactionalDataLoaders'].get(innerQueryContext.transactionId)?.size,
        ).toBe(1);

        await entityDataManager.loadManyEqualingAsync(innerQueryContext, idKey, [idValue]);
        expect(databaseSpy).toHaveBeenCalledTimes(3);
      });

      await entityDataManager.loadManyEqualingAsync(outerQueryContext, idKey, [idValue]);
      expect(databaseSpy).toHaveBeenCalledTimes(4);
    });
  });

  it('does not recreate a transactional DataLoader entry for an ended nested transaction on outer commit', async () => {
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      StubDatabaseAdapter.convertFieldObjectsToDataStore(testEntityConfiguration, getObjects()),
    );
    const queryContextProvider = new StubQueryContextProvider();
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      new ReadThroughEntityCache(
        testEntityConfiguration,
        new NoCacheStubCacheAdapterProvider().getCacheAdapter(testEntityConfiguration),
      ),
      queryContextProvider,
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const idKey = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
      'customIdField',
    );
    const idValue = new SingleFieldValueHolder<TestFields, 'customIdField'>('1');

    let nestedTransactionId = '';
    await queryContextProvider.runInTransactionAsync(async (outerQueryContext) => {
      await outerQueryContext.runInNestedTransactionAsync(async (innerQueryContext) => {
        nestedTransactionId = innerQueryContext.transactionId;
        await entityDataManager.loadManyEqualingAsync(innerQueryContext, idKey, [idValue]);
        innerQueryContext.appendPostCommitInvalidationCallback(async () => {
          entityDataManager.invalidateKeyValuePairsForTransaction(innerQueryContext, [
            [idKey, idValue],
          ]);
        });
      });

      expect(entityDataManager['transactionalDataLoaders'].has(nestedTransactionId)).toBe(false);
    });

    expect(entityDataManager['transactionalDataLoaders'].has(nestedTransactionId)).toBe(false);
    expect(entityDataManager['transactionalDataLoaders'].size).toBe(0);
  });

  it('continues clearing remaining loaders when serializing one pair throws without masking a cache error', async () => {
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      StubDatabaseAdapter.convertFieldObjectsToDataStore(testEntityConfiguration, getObjects()),
    );
    const cacheAdapter = new NoCacheStubCacheAdapterProvider().getCacheAdapter(
      testEntityConfiguration,
    );
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter),
      new StubQueryContextProvider(),
      new NoOpEntityMetricsAdapter(),
      TestEntity.name,
    );
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const compositeKey = new CompositeFieldHolder<TestFields, 'customIdField'>([
      'stringField',
      'intField',
    ]);
    const idKey = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
      'customIdField',
    );
    const compositeValue = new CompositeFieldValueHolder<TestFields, ['stringField', 'intField']>({
      stringField: 'aaa',
      intField: 1,
    });
    const idValue = new SingleFieldValueHolder<TestFields, 'customIdField'>('1');
    const unserializableCompositeValue = new CompositeFieldValueHolder<
      TestFields,
      ['stringField', 'intField']
    >({
      stringField: 1n as unknown as string,
      intField: 1,
    });
    const databaseSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');

    await entityDataManager.loadManyEqualingAsync(queryContext, compositeKey, [compositeValue]);
    await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [idValue]);
    expect(databaseSpy).toHaveBeenCalledTimes(2);

    await expect(
      entityDataManager.invalidateKeyValuePairsAsync([
        [compositeKey, unserializableCompositeValue],
        [idKey, idValue],
      ]),
    ).rejects.toThrow(TypeError);

    // The valid ID loader after the failing composite pair must still have been cleared
    await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [idValue]);
    expect(databaseSpy).toHaveBeenCalledTimes(3);

    // An earlier cache invalidation error must not be masked by a DataLoader serialization throw
    jest
      .spyOn(cacheAdapter, 'invalidateKeyValuePairsAsync')
      .mockRejectedValue(new Error('cache failed'));
    await expect(
      entityDataManager.invalidateKeyValuePairsAsync([
        [compositeKey, unserializableCompositeValue],
        [idKey, idValue],
      ]),
    ).rejects.toThrow('cache failed');
  });

  it('runWithoutCacheReadsAsync bypasses caches with temporary batch-only loaders while keeping warm DataLoader entries intact', async () => {
    const dataStore = StubDatabaseAdapter.convertFieldObjectsToDataStore(
      testEntityConfiguration,
      getObjects(),
    );
    const databaseAdapter = new StubDatabaseAdapter<TestFields, 'customIdField'>(
      testEntityConfiguration,
      dataStore,
    );
    const cacheAdapter = new InMemoryFullCacheStubCacheAdapterProvider().getCacheAdapter(
      testEntityConfiguration,
    );
    const metricsAdapterMock = mock<IEntityMetricsAdapter>();
    const queryContextProvider = new StubQueryContextProvider();
    const entityDataManager = new EntityDataManager(
      databaseAdapter,
      new ReadThroughEntityCache(testEntityConfiguration, cacheAdapter),
      queryContextProvider,
      instance(metricsAdapterMock),
      TestEntity.name,
    );
    const queryContext = queryContextProvider.getQueryContext();
    const idKey = new SingleFieldHolder<TestFields, 'customIdField', 'customIdField'>(
      'customIdField',
    );
    const warmValue = new SingleFieldValueHolder<TestFields, 'customIdField'>('1');
    const missingValue = new SingleFieldValueHolder<TestFields, 'customIdField'>('99');
    const overlappingValue = new SingleFieldValueHolder<TestFields, 'customIdField'>('100');

    // Warm a positive entry ('1') and a negative miss ('99') in both DataLoader and shared cache
    expect(
      (await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [warmValue])).get(
        warmValue,
      ),
    ).toHaveLength(1);
    expect(
      (await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [missingValue])).get(
        missingValue,
      ),
    ).toEqual([]);

    // Insert '99' directly in the data store without invalidating caches
    await databaseAdapter.insertAsync(queryContext, {
      customIdField: '99',
      testIndexedField: 'unique99',
      stringField: 'created',
      intField: 99,
      dateField: new Date(),
      nullableField: null,
    });

    const dbSpy = jest.spyOn(databaseAdapter, 'fetchManyWhereAsync');
    const cacheSpy = jest.spyOn(cacheAdapter, 'loadManyAsync');
    resetCalls(metricsAdapterMock);

    // 1. Batches same-tick loads, including a load joining a DataLoader batch opened outside recovery
    const externalBatcher = new DataLoader<
      SingleFieldValueHolder<TestFields, 'customIdField'>,
      readonly Readonly<TestFields>[]
    >(
      async (batchValues) => {
        const resultMap = await entityDataManager.loadManyEqualingAsync(
          queryContext,
          idKey,
          batchValues,
        );
        return batchValues.map((value) => resultMap.get(value) ?? []);
      },
      { cache: false },
    );
    const externalSiblingLoad = externalBatcher.load(warmValue);

    const [recoveredA, recoveredB, externalBatchResult, externalSiblingResult] =
      await entityDataManager.runWithoutCacheReadsAsync(async () => {
        return await Promise.all([
          entityDataManager.loadManyEqualingAsync(queryContext, idKey, [missingValue]),
          entityDataManager.loadManyEqualingAsync(queryContext, idKey, [warmValue]),
          externalBatcher.load(missingValue),
          externalSiblingLoad,
        ]);
      });

    expect(recoveredA.get(missingValue)).toMatchObject([{ customIdField: '99' }]);
    expect(recoveredB.get(warmValue)).toMatchObject([{ customIdField: '1' }]);
    expect(externalBatchResult).toMatchObject([{ customIdField: '99' }]);
    expect(externalSiblingResult).toMatchObject([{ customIdField: '1' }]);
    expect(cacheSpy).not.toHaveBeenCalled();
    expect(dbSpy).toHaveBeenCalledTimes(1);
    expect(dbSpy.mock.calls[0]![2]).toEqual([missingValue, warmValue]);
    verify(
      metricsAdapterMock.incrementDataManagerLoadCount(
        deepEqual({
          type: IncrementLoadCountEventType.CACHE,
          isInTransaction: false,
          fieldValueCount: anyNumber(),
          entityClassName: TestEntity.name,
          loadType: EntityLoadMethodType.SINGLE,
        }),
      ),
    ).never();
    verify(
      metricsAdapterMock.incrementDataManagerLoadCount(
        deepEqual({
          type: IncrementLoadCountEventType.DATABASE,
          isInTransaction: false,
          fieldValueCount: 2,
          entityClassName: TestEntity.name,
          loadType: EntityLoadMethodType.SINGLE,
        }),
      ),
    ).once();

    // 2. Existing warm positive entry in dataLoaders stays cached after exit (no DB or cache call)
    expect(
      (await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [warmValue])).get(
        warmValue,
      ),
    ).toMatchObject([{ customIdField: '1' }]);
    expect(cacheSpy).not.toHaveBeenCalled();
    expect(dbSpy).toHaveBeenCalledTimes(1);

    // 3. Overlapping scopes do not memoize an earlier miss for a later overlapping scope, and
    // exiting the second scope leaves the first scope's bypass active until it also exits
    let releaseFirstScope!: () => void;
    const firstScopeHeld = new Promise<void>((resolve) => {
      releaseFirstScope = resolve;
    });
    let firstScopeReadMissing!: () => void;
    let rejectFirstScopeReadMissing!: (e: unknown) => void;
    const waitFirstScopeReadMissing = new Promise<void>((resolve, reject) => {
      firstScopeReadMissing = resolve;
      rejectFirstScopeReadMissing = reject;
    });

    const firstScopePromise = entityDataManager.runWithoutCacheReadsAsync(async () => {
      try {
        const firstResult = await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [
          overlappingValue,
        ]);
        expect(firstResult.get(overlappingValue)).toEqual([]);
        firstScopeReadMissing();
      } catch (e) {
        rejectFirstScopeReadMissing(e);
        throw e;
      }
      await firstScopeHeld;
      // After the second scope has exited, this scope must still bypass the stale miss for '99'
      const afterSecondExit = await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [
        missingValue,
      ]);
      expect(afterSecondExit.get(missingValue)).toMatchObject([{ customIdField: '99' }]);
    });

    await waitFirstScopeReadMissing;
    await databaseAdapter.insertAsync(queryContext, {
      customIdField: '100',
      testIndexedField: 'unique100',
      stringField: 'created100',
      intField: 100,
      dateField: new Date(),
      nullableField: null,
    });

    const secondScopeResult = await entityDataManager.runWithoutCacheReadsAsync(async () => {
      return await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [overlappingValue]);
    });
    expect(secondScopeResult.get(overlappingValue)).toMatchObject([{ customIdField: '100' }]);
    releaseFirstScope();
    await firstScopePromise;

    // 4. Synchronous throws and async rejections restore normal cached reads
    await expect(
      entityDataManager.runWithoutCacheReadsAsync(() => {
        throw new Error('sync failure');
      }),
    ).rejects.toThrow('sync failure');
    await expect(
      entityDataManager.runWithoutCacheReadsAsync(async () => {
        throw new Error('async failure');
      }),
    ).rejects.toThrow('async failure');

    // Back on normal cached path: stale negative miss for '99' is still read from DataLoader
    // without touching the database (proving bypass ended cleanly)
    const dbCallsBeforeNormalLoad = dbSpy.mock.calls.length;
    expect(
      (await entityDataManager.loadManyEqualingAsync(queryContext, idKey, [missingValue])).get(
        missingValue,
      ),
    ).toEqual([]);
    expect(dbSpy).toHaveBeenCalledTimes(dbCallsBeforeNormalLoad);
  });
});

function createEntityDataManagerWithoutCache(
  databaseAdapter: EntityDatabaseAdapter<TestFields, 'customIdField'>,
): EntityDataManager<TestFields, 'customIdField'> {
  return new EntityDataManager(
    databaseAdapter,
    new ReadThroughEntityCache(
      testEntityConfiguration,
      new NoCacheStubCacheAdapterProvider().getCacheAdapter(testEntityConfiguration),
    ),
    new StubQueryContextProvider(),
    new NoOpEntityMetricsAdapter(),
    TestEntity.name,
  );
}
