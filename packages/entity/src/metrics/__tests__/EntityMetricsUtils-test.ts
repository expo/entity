import { describe, expect, it } from '@jest/globals';
import { anyNumber, deepEqual, instance, mock, verify, when } from 'ts-mockito';

import type { EntityQueryContext } from '../../EntityQueryContext.ts';
import type { ISerializable } from '../../utils/collections/SerializableKeyMap.ts';
import { SerializableKeyMap } from '../../utils/collections/SerializableKeyMap.ts';
import {
  timeAndLogCountEventAsync,
  timeAndLogLoadEventAsync,
  timeAndLogLoadMapEventAsync,
  timeAndLogMutationEventAsync,
} from '../EntityMetricsUtils.ts';
import type { IEntityMetricsAdapter } from '../IEntityMetricsAdapter.ts';
import {
  EntityMetricsCountType,
  EntityMetricsLoadType,
  EntityMetricsMutationType,
} from '../IEntityMetricsAdapter.ts';

describe(timeAndLogLoadEventAsync, () => {
  it('returns the result from the wrapped promise and logs', async () => {
    const metricsAdapterMock = mock<IEntityMetricsAdapter>();
    const metricsAdapter = instance(metricsAdapterMock);

    const queryContextMock = mock<EntityQueryContext>();
    when(queryContextMock.isInTransaction()).thenReturn(false);
    const queryContext = instance(queryContextMock);

    const expectedResult = [{ id: 1 }, { id: 2 }];

    const result = await timeAndLogLoadEventAsync(
      metricsAdapter,
      EntityMetricsLoadType.LOAD_MANY,
      'TestEntity',
      queryContext,
    )(Promise.resolve(expectedResult));

    expect(result).toBe(expectedResult);

    verify(
      metricsAdapterMock.logDataManagerLoadEvent(
        deepEqual({
          type: EntityMetricsLoadType.LOAD_MANY,
          isInTransaction: false,
          entityClassName: 'TestEntity',
          duration: anyNumber(),
          count: expectedResult.length,
        }),
      ),
    ).once();
  });
});

class NonDeserializableKeyMap<V> extends SerializableKeyMap<string, ISerializable<string>, V> {
  protected override deserializeKey(): never {
    throw new Error('Counting loaded rows should not deserialize map keys');
  }
}

describe(timeAndLogLoadMapEventAsync, () => {
  it('returns the result from the wrapped promise and logs the summed row count without deserializing map keys', async () => {
    const metricsAdapterMock = mock<IEntityMetricsAdapter>();
    const metricsAdapter = instance(metricsAdapterMock);

    const queryContextMock = mock<EntityQueryContext>();
    when(queryContextMock.isInTransaction()).thenReturn(false);
    const queryContext = instance(queryContextMock);

    const key1 = { serialize: () => 'key1' };
    const key2 = { serialize: () => 'key2' };
    const expectedResult = new NonDeserializableKeyMap([
      [key1, [{ id: 1 }, { id: 2 }]],
      [key2, [{ id: 3 }]],
    ]);

    const result = await timeAndLogLoadMapEventAsync(
      metricsAdapter,
      EntityMetricsLoadType.LOAD_MANY,
      'TestEntity',
      queryContext,
    )(Promise.resolve(expectedResult));

    expect(result).toBe(expectedResult);

    verify(
      metricsAdapterMock.logDataManagerLoadEvent(
        deepEqual({
          type: EntityMetricsLoadType.LOAD_MANY,
          isInTransaction: false,
          entityClassName: 'TestEntity',
          duration: anyNumber(),
          count: 3,
        }),
      ),
    ).once();
  });
});

describe(timeAndLogCountEventAsync, () => {
  it('returns the count from the wrapped promise and logs', async () => {
    const metricsAdapterMock = mock<IEntityMetricsAdapter>();
    const metricsAdapter = instance(metricsAdapterMock);

    const queryContextMock = mock<EntityQueryContext>();
    when(queryContextMock.isInTransaction()).thenReturn(false);
    const queryContext = instance(queryContextMock);

    const result = await timeAndLogCountEventAsync(
      metricsAdapter,
      EntityMetricsCountType.COUNT_SQL,
      'TestEntity',
      queryContext,
    )(Promise.resolve(42));

    expect(result).toBe(42);

    verify(
      metricsAdapterMock.logDataManagerCountEvent(
        deepEqual({
          type: EntityMetricsCountType.COUNT_SQL,
          isInTransaction: false,
          entityClassName: 'TestEntity',
          duration: anyNumber(),
          count: 42,
        }),
      ),
    ).once();
  });
});

describe(timeAndLogMutationEventAsync, () => {
  it('returns the result from the wrapped promise and logs', async () => {
    const metricsAdapterMock = mock<IEntityMetricsAdapter>();
    const metricsAdapter = instance(metricsAdapterMock);

    const queryContextMock = mock<EntityQueryContext>();
    when(queryContextMock.isInTransaction()).thenReturn(true);
    const queryContext = instance(queryContextMock);

    const expectedResult = { id: 1, name: 'created' };

    const result = await timeAndLogMutationEventAsync(
      metricsAdapter,
      EntityMetricsMutationType.CREATE,
      'TestEntity',
      queryContext,
    )(Promise.resolve(expectedResult));

    expect(result).toBe(expectedResult);

    verify(
      metricsAdapterMock.logMutatorMutationEvent(
        deepEqual({
          type: EntityMetricsMutationType.CREATE,
          isInTransaction: true,
          entityClassName: 'TestEntity',
          duration: anyNumber(),
        }),
      ),
    ).once();
  });
});
