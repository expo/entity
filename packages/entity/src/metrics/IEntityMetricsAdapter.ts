import type {
  EntityAuthorizationAction,
  EntityPrivacyPolicyEvaluationMode,
} from '../EntityPrivacyPolicy.ts';
import type { EntityLoadMethodType } from '../internal/EntityLoadInterfaces.ts';

/**
 * The type of the load method being called.
 */
export enum EntityMetricsLoadType {
  /**
   * Standard EntityLoader load (the methods from EnforcingEntityLoader or AuthorizationResultBasedEntityLoader).
   */
  LOAD_MANY,
  /**
   * Knex loader load using loadManyByFieldEqualityConjunctionAsync.
   */
  LOAD_MANY_EQUALITY_CONJUNCTION,
  /**
   * Knex loader load using loadManyBySQL.
   */
  LOAD_MANY_SQL,
  /**
   * Internal data manager load via database adapter method loadOneEqualingAsync.
   */
  LOAD_ONE,
  /**
   * Knex loader load using loadPageAsync.
   */
  LOAD_PAGE,
}

/**
 * The type of the count method being called.
 */
export enum EntityMetricsCountType {
  /**
   * Knex loader count using countBySQLFragmentAsync.
   */
  COUNT_SQL,
  /**
   * Knex loader count using countByFieldEqualityConjunctionAsync.
   */
  COUNT_EQUALITY_CONJUNCTION,
}

/**
 * Event about a single call to an EntityLoader method.
 */
export interface EntityMetricsLoadEvent {
  /**
   * EntityMetricsLoadType for this load.
   */
  readonly type: EntityMetricsLoadType;

  /**
   * Whether this load is within a transaction.
   */
  readonly isInTransaction: boolean;

  /**
   * Class name of the Entity being loaded.
   */
  readonly entityClassName: string;

  /**
   * Total duration of this load, including fetch and construction of entities.
   */
  readonly duration: number;

  /**
   * Number of entities returned for this load.
   */
  readonly count: number;
}

/**
 * Event about a single call to an EntityLoader count method. Counts return a
 * number rather than entities, so they are reported separately from loads.
 */
export interface EntityMetricsCountEvent {
  /**
   * EntityMetricsCountType for this count.
   */
  readonly type: EntityMetricsCountType;

  /**
   * Whether this count is within a transaction.
   */
  readonly isInTransaction: boolean;

  /**
   * Class name of the Entity being counted.
   */
  readonly entityClassName: string;

  /**
   * Total duration of this count query.
   */
  readonly duration: number;

  /**
   * The number returned by the count query. No entities are loaded for a count.
   */
  readonly count: number;
}

/**
 * The type of mutation being performed.
 */
export enum EntityMetricsMutationType {
  CREATE,
  UPDATE,
  DELETE,
}

export interface EntityMetricsMutationEvent {
  /**
   * EntityMetricsMutationType for this mutation.
   */
  readonly type: EntityMetricsMutationType;

  /**
   * Whether this mutation is within a transaction.
   */
  readonly isInTransaction: boolean;

  /**
   * Class name of the Entity being mutated.
   */
  readonly entityClassName: string;

  /**
   * Total duration of this mutation.
   */
  readonly duration: number;
}

/**
 * Type used to delineate dataloader, cache, and database load counts in EntityDataManager.
 */
export enum IncrementLoadCountEventType {
  /**
   * Type for when a dataloader load is initiated via the standard load methods
   * since all loads go through a dataloader.
   */
  DATALOADER,

  /**
   * Type for when a cache load is initiated due to a dataloader miss.
   */
  CACHE,

  /**
   * Type for when a database load is initiated due to a dataloader and cache miss, when an entity query doesn't support caching, or during a transaction.
   */
  DATABASE,
}

/**
 * Event used to record dataloader, cache, and database load counts in EntityDataManager.
 */
export interface IncrementLoadCountEvent {
  /**
   * Type of this event.
   */
  readonly type: IncrementLoadCountEventType;

  /**
   * Whether this load is within a transaction.
   */
  readonly isInTransaction: boolean;

  /**
   * Load method type for this event.
   */
  readonly loadType: EntityLoadMethodType;

  /**
   * Number of field values being loaded for this call.
   */
  readonly fieldValueCount: number;

  /**
   * Class name of the Entity being loaded.
   */
  readonly entityClassName: string;
}

export enum EntityMetricsAuthorizationResult {
  DENY,
  ALLOW,
}

/**
 * Event used to record a singe EntityPrivacyPolicy authorization.
 */
export interface EntityMetricsAuthorizationEvent {
  /**
   * Class name of the Entity being authorized.
   */
  readonly entityClassName: string;

  /**
   * The action being authorized.
   */
  readonly action: EntityAuthorizationAction;

  /**
   * The result of the authorization.
   */
  readonly evaluationResult: EntityMetricsAuthorizationResult;

  /**
   * The evaluation mode of the privacy policy.
   */
  readonly privacyPolicyEvaluationMode: EntityPrivacyPolicyEvaluationMode;
}

/**
 * An interface for gathering metrics about the Entity framework. Information about
 * entity load and mutation operations is piped to an instance of this adapter.
 *
 * Method implementations of this interface must not throw exceptions since they are called
 * in critical paths of entity loading and mutation, and thrown exceptions would cause entity
 * operations to fail at points not tested by unit tests of the adapter implementation.
 */
export interface IEntityMetricsAdapter {
  /**
   * Called when a EntityPrivacyPolicy authorization succeeds or fails.
   * @param authorizationEvent - info about the authorization event
   */
  logAuthorizationEvent(authorizationEvent: EntityMetricsAuthorizationEvent): void;

  /**
   * Called when any load occurs.
   * @param loadEvent - info about the load event
   */
  logDataManagerLoadEvent(loadEvent: EntityMetricsLoadEvent): void;

  /**
   * Called when any count occurs. Counts return a number rather than entities,
   * so they are reported separately from loads.
   * @param countEvent - info about the count event
   */
  logDataManagerCountEvent(countEvent: EntityMetricsCountEvent): void;

  /**
   * Called when any mutation occurs.
   * @param mutationEvent - info about the mutation event
   */
  logMutatorMutationEvent(mutationEvent: EntityMetricsMutationEvent): void;

  /**
   * Called when a dataloader, cache, or database load is initiated via the standard
   * load methods (not equality conjunction or raw). Most commonly used for logging
   * a waterfall to determine dataloader and cache hit rates and ratios.
   * @param incrementLoadCountEvent - count of field values being loaded for a field
   */
  incrementDataManagerLoadCount(incrementLoadCountEvent: IncrementLoadCountEvent): void;
}
