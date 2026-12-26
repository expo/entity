import type { EntityQueryContext } from '../EntityQueryContext.ts';
import type { IEntityLoadValue } from '../internal/EntityLoadInterfaces.ts';
import type {
  EntityMetricsCountType,
  EntityMetricsLoadType,
  EntityMetricsMutationType,
  IEntityMetricsAdapter,
} from './IEntityMetricsAdapter.ts';

export const timeAndLogLoadEventAsync =
  (
    metricsAdapter: IEntityMetricsAdapter,
    loadType: EntityMetricsLoadType,
    entityClassName: string,
    queryContext: EntityQueryContext,
  ) =>
  async <TFields>(promise: Promise<readonly Readonly<TFields>[]>) => {
    const startTime = Date.now();
    const result = await promise;
    const endTime = Date.now();

    metricsAdapter.logDataManagerLoadEvent({
      type: loadType,
      isInTransaction: queryContext.isInTransaction(),
      entityClassName,
      duration: endTime - startTime,
      count: result.length,
    });

    return result;
  };

export const timeAndLogLoadOneEventAsync =
  (
    metricsAdapter: IEntityMetricsAdapter,
    loadType: EntityMetricsLoadType,
    entityClassName: string,
    queryContext: EntityQueryContext,
  ) =>
  async <TFields>(promise: Promise<Readonly<TFields> | null>) => {
    const startTime = Date.now();
    const result = await promise;
    const endTime = Date.now();

    metricsAdapter.logDataManagerLoadEvent({
      type: loadType,
      isInTransaction: queryContext.isInTransaction(),
      entityClassName,
      duration: endTime - startTime,
      count: result ? 1 : 0,
    });

    return result;
  };

export const timeAndLogLoadMapEventAsync =
  (
    metricsAdapter: IEntityMetricsAdapter,
    loadType: EntityMetricsLoadType,
    entityClassName: string,
    queryContext: EntityQueryContext,
  ) =>
  async <
    TFields extends Record<string, any>,
    TSerializedLoadValue,
    TLoadValue extends IEntityLoadValue<TSerializedLoadValue>,
  >(
    promise: Promise<ReadonlyMap<TLoadValue, readonly Readonly<TFields>[]>>,
  ) => {
    const startTime = Date.now();
    const result = await promise;
    const endTime = Date.now();

    // Iterate values instead of entries so that a SerializableKeyMap does not deserialize every key
    let count = 0;
    for (const values of result.values()) {
      count += values.length;
    }

    metricsAdapter.logDataManagerLoadEvent({
      type: loadType,
      isInTransaction: queryContext.isInTransaction(),
      entityClassName,
      duration: endTime - startTime,
      count,
    });

    return result;
  };

export const timeAndLogCountEventAsync =
  (
    metricsAdapter: IEntityMetricsAdapter,
    countType: EntityMetricsCountType,
    entityClassName: string,
    queryContext: EntityQueryContext,
  ) =>
  async (promise: Promise<number>) => {
    const startTime = Date.now();
    const result = await promise;
    const endTime = Date.now();

    metricsAdapter.logDataManagerCountEvent({
      type: countType,
      isInTransaction: queryContext.isInTransaction(),
      entityClassName,
      duration: endTime - startTime,
      count: result,
    });

    return result;
  };

export const timeAndLogMutationEventAsync =
  (
    metricsAdapter: IEntityMetricsAdapter,
    mutationType: EntityMetricsMutationType,
    entityClassName: string,
    queryContext: EntityQueryContext,
  ) =>
  async <T>(promise: Promise<T>) => {
    const startTime = Date.now();
    const result = await promise;
    const endTime = Date.now();

    metricsAdapter.logMutatorMutationEvent({
      type: mutationType,
      isInTransaction: queryContext.isInTransaction(),
      entityClassName,
      duration: endTime - startTime,
    });

    return result;
  };
