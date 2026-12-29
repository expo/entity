import { describe, expect, it, jest } from '@jest/globals';
import DataLoader from 'dataloader';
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
import { BufferField, DateField, StringField } from '../../EntityFields.ts';
import type { EntityQueryContext } from '../../EntityQueryContext.ts';
import { TransactionalDataLoaderMode } from '../../EntityQueryContext.ts';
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
