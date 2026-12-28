import { describe, expect, it } from '@jest/globals';
import { anything, capture, instance, mock, verify } from 'ts-mockito';

import { EntityConfiguration } from '../EntityConfiguration.ts';
import { StringField, UUIDField } from '../EntityFields.ts';
import { EntityInvalidationUtils } from '../EntityInvalidationUtils.ts';
import type { EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';
import type { ViewerContext } from '../ViewerContext.ts';
import type { EntityDataManager } from '../internal/EntityDataManager.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';

type TestFields = {
  id: string;
  name: string;
  team: string;
  nickname: string | null;
  bio?: string | undefined;
};

const entityConfiguration = new EntityConfiguration<TestFields, 'id'>({
  idField: 'id',
  tableName: 'test_table',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    name: new StringField({ columnName: 'name' }),
    team: new StringField({ columnName: 'team' }),
    nickname: new StringField({ columnName: 'nickname' }),
    bio: new StringField({ columnName: 'bio' }),
  },
  compositeFieldDefinitions: [
    { compositeField: ['id', 'team'], cache: true },
    { compositeField: ['name', 'team'], cache: true },
  ],
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

describe(EntityInvalidationUtils, () => {
  it('collects non-null single and composite pairs across multiple field versions in one call', async () => {
    const dataManagerMock = mock<EntityDataManager<TestFields, 'id'>>();
    const invalidationUtils = new EntityInvalidationUtils<
      TestFields,
      'id',
      ViewerContext,
      ReadonlyEntity<TestFields, 'id', ViewerContext, keyof TestFields>,
      keyof TestFields
    >(entityConfiguration, instance(dataManagerMock), new NoOpEntityMetricsAdapter());

    await invalidationUtils.invalidateFieldsAsync(
      { id: '1', name: 'old', team: 'x', nickname: null, bio: undefined },
      { id: '1', name: 'new', team: 'x', nickname: 'nick', bio: undefined },
    );

    verify(dataManagerMock.invalidateKeyValuePairsAsync(anything())).once();
    const [pairs] = capture(dataManagerMock.invalidateKeyValuePairsAsync).last();
    expect(pairs.map(([key, value]) => `${key} ${value}`)).toEqual([
      'SingleField(id) SingleFieldValue(1)',
      'SingleField(name) SingleFieldValue(old)',
      'SingleField(team) SingleFieldValue(x)',
      'CompositeField(id,team) CompositeFieldValue(id=1,team=x)',
      'CompositeField(name,team) CompositeFieldValue(name=old,team=x)',
      'SingleField(id) SingleFieldValue(1)',
      'SingleField(name) SingleFieldValue(new)',
      'SingleField(team) SingleFieldValue(x)',
      'SingleField(nickname) SingleFieldValue(nick)',
      'CompositeField(id,team) CompositeFieldValue(id=1,team=x)',
      'CompositeField(name,team) CompositeFieldValue(name=new,team=x)',
    ]);
  });

  it('forwards multiple field versions together for transactional invalidation', () => {
    const dataManagerMock = mock<EntityDataManager<TestFields, 'id'>>();
    const queryContext = instance(mock<EntityTransactionalQueryContext>());
    const invalidationUtils = new EntityInvalidationUtils<
      TestFields,
      'id',
      ViewerContext,
      ReadonlyEntity<TestFields, 'id', ViewerContext, keyof TestFields>,
      keyof TestFields
    >(entityConfiguration, instance(dataManagerMock), new NoOpEntityMetricsAdapter());

    invalidationUtils.invalidateFieldsForTransaction(
      queryContext,
      { id: '1', name: 'old', team: 'x', nickname: null },
      { id: '1', name: 'new', team: 'x', nickname: null },
    );

    verify(dataManagerMock.invalidateKeyValuePairsForTransaction(queryContext, anything())).once();
    const [, pairs] = capture(dataManagerMock.invalidateKeyValuePairsForTransaction).last();
    expect(pairs.map(([key, value]) => `${key} ${value}`)).toEqual([
      'SingleField(id) SingleFieldValue(1)',
      'SingleField(name) SingleFieldValue(old)',
      'SingleField(team) SingleFieldValue(x)',
      'CompositeField(id,team) CompositeFieldValue(id=1,team=x)',
      'CompositeField(name,team) CompositeFieldValue(name=old,team=x)',
      'SingleField(id) SingleFieldValue(1)',
      'SingleField(name) SingleFieldValue(new)',
      'SingleField(team) SingleFieldValue(x)',
      'CompositeField(id,team) CompositeFieldValue(id=1,team=x)',
      'CompositeField(name,team) CompositeFieldValue(name=new,team=x)',
    ]);
  });
});
