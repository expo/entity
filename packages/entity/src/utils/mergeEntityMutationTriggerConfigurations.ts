import type { EntityMutationTriggerConfiguration } from '../EntityMutationTriggerConfiguration.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';
import type { ViewerContext } from '../ViewerContext.ts';

const TRIGGER_KEYS: readonly (keyof EntityMutationTriggerConfiguration<any, any, any, any>)[] = [
  'beforeCreate',
  'afterCreate',
  'beforeUpdate',
  'afterUpdate',
  'beforeDelete',
  'afterDelete',
  'beforeAll',
  'afterAll',
  'afterCommit',
];

export function mergeEntityMutationTriggerConfigurations<
  TFields extends Record<string, any>,
  TIDField extends keyof NonNullable<Pick<TFields, TSelectedFields>>,
  TViewerContext extends ViewerContext,
  TEntity extends ReadonlyEntity<TFields, TIDField, TViewerContext, TSelectedFields>,
  TSelectedFields extends keyof TFields,
>(
  ...mutationTriggerConfigurations: EntityMutationTriggerConfiguration<
    TFields,
    TIDField,
    TViewerContext,
    TEntity,
    TSelectedFields
  >[]
): EntityMutationTriggerConfiguration<TFields, TIDField, TViewerContext, TEntity, TSelectedFields> {
  const merged: Record<string, unknown[]> = {};
  for (const key of TRIGGER_KEYS) {
    for (const configuration of mutationTriggerConfigurations) {
      const triggers = configuration[key];
      if (!triggers) {
        continue;
      }
      for (const trigger of triggers) {
        if (trigger) {
          (merged[key] ??= []).push(trigger);
        }
      }
    }
  }
  return merged;
}
