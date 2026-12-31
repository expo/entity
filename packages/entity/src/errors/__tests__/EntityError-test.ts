import { describe, expect, it } from '@jest/globals';
import { instance, mock } from 'ts-mockito';

import { ViewerContext } from '../../ViewerContext.ts';
import { SimpleTestEntity } from '../../utils/__testfixtures__/SimpleTestEntity.ts';
import { EntityCacheAdapterTransientError } from '../EntityCacheAdapterError.ts';
import { EntityErrorCode, EntityErrorState } from '../EntityError.ts';
import { EntityInvalidFieldValueError } from '../EntityInvalidFieldValueError.ts';
import {
  EntityNotAuthorizedDenialType,
  EntityNotAuthorizedError,
} from '../EntityNotAuthorizedError.ts';
import { EntityNotFoundError } from '../EntityNotFoundError.ts';

describe('EntityError subclasses', () => {
  it('EntityNotFoundError has correct state and code', () => {
    const error = new EntityNotFoundError('not found');
    expect(error.state).toBe(EntityErrorState.PERMANENT);
    expect(error.code).toBe(EntityErrorCode.ERR_ENTITY_NOT_FOUND);

    const optionsError = new EntityNotFoundError({
      entityClass: SimpleTestEntity,
      fieldName: 'id',
      fieldValue: '1',
    });
    expect(optionsError.message).toBe('Entity not found: SimpleTestEntity (id = 1)');

    const polymorphicError = new EntityNotFoundError({
      entityClasses: new Set([SimpleTestEntity]),
      fieldName: 'id',
      fieldValue: '1',
    });
    expect(polymorphicError.message).toBe('Entity not found: SimpleTestEntity (id = 1)');
    expect(
      () =>
        new EntityNotFoundError({
          entityClasses: new Set<typeof SimpleTestEntity>(),
          fieldName: 'id',
          fieldValue: '1',
        }),
    ).toThrow('Entity class set must not be empty');

    const checkNotFoundTypes = (): unknown[] => {
      // @ts-expect-error - unknown field is rejected for single-class EntityNotFoundError
      const badFieldSingle = new EntityNotFoundError({
        entityClass: SimpleTestEntity,
        fieldName: 'nonexistent',
        fieldValue: '1',
      });
      // @ts-expect-error - unknown field is rejected for polymorphic EntityNotFoundError
      const badFieldPoly = new EntityNotFoundError({
        entityClasses: new Set([SimpleTestEntity]),
        fieldName: 'nonexistent',
        fieldValue: '1',
      });
      // @ts-expect-error - non-entity constructor is rejected for polymorphic EntityNotFoundError
      const badClassPoly = new EntityNotFoundError({
        entityClasses: new Set([Date]),
        fieldName: 'id',
        fieldValue: '1',
      });
      return [badFieldSingle, badFieldPoly, badClassPoly];
    };
    expect(typeof checkNotFoundTypes).toBe('function');
  });

  it('EntityNotAuthorizedError has correct state and code', () => {
    const viewerContext = instance(mock(ViewerContext));
    const data = { id: '1' };
    const testEntity = new SimpleTestEntity({
      viewerContext,
      id: 'what',
      databaseFields: data,
      selectedFields: data,
    });
    const error = new EntityNotAuthorizedError(testEntity, viewerContext, 0, {
      type: EntityNotAuthorizedDenialType.ALL_RULES_SKIPPED,
      skippedRules: [],
    });
    expect(error.state).toBe(EntityErrorState.PERMANENT);
    expect(error.code).toBe(EntityErrorCode.ERR_ENTITY_NOT_AUTHORIZED);
  });

  it('EntityInvalidFieldValueError has correct state and code', () => {
    const error = new EntityInvalidFieldValueError(SimpleTestEntity, 'id', 'badValue');
    expect(error.state).toBe(EntityErrorState.PERMANENT);
    expect(error.code).toBe(EntityErrorCode.ERR_ENTITY_INVALID_FIELD_VALUE);
    expect(error.fieldName).toBe('id');
    expect(error.fieldValue).toBe('badValue');

    const polymorphicError = new EntityInvalidFieldValueError(
      new Set([SimpleTestEntity]),
      'id',
      'badValue',
    );
    expect(polymorphicError.message).toBe(
      'Entity field not valid: SimpleTestEntity (id = badValue)',
    );
    expect(
      () => new EntityInvalidFieldValueError(new Set<typeof SimpleTestEntity>(), 'id', 'badValue'),
    ).toThrow('Entity class set must not be empty');
  });

  it('EntityCacheAdapterTransientError has correct state and code', () => {
    const error = new EntityCacheAdapterTransientError('cache error');
    expect(error.state).toBe(EntityErrorState.TRANSIENT);
    expect(error.code).toBe(EntityErrorCode.ERR_ENTITY_CACHE_ADAPTER_TRANSIENT);
  });
});
