import { describe, expect, it } from '@jest/globals';
import { anything, capture, instance, mock, verify } from 'ts-mockito';

import { EntityConfiguration } from '../EntityConfiguration.ts';
import { FloatField, StringField, UUIDField } from '../EntityFields.ts';
import { EntityInvalidationUtils } from '../EntityInvalidationUtils.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';
import type { ViewerContext } from '../ViewerContext.ts';
import type { EntityDataManager } from '../internal/EntityDataManager.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';

type TestFields = {
  id: string;
  name: string;
  team: string;
  nickname: string | null;
  score?: number;
};

const entityConfiguration = new EntityConfiguration<TestFields, 'id'>({
  idField: 'id',
  tableName: 'test_table',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    name: new StringField({ columnName: 'name' }),
    team: new StringField({ columnName: 'team' }),
    nickname: new StringField({ columnName: 'nickname' }),
    score: new FloatField({ columnName: 'score' }),
  },
  compositeFieldDefinitions: [
    { compositeField: ['id', 'team'], cache: true },
    { compositeField: ['name', 'team'], cache: true },
  ],
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

async function getInvalidatedPairsAsync(
  objectFieldsList: readonly TestFields[],
): Promise<readonly string[]> {
  const dataManagerMock = mock<EntityDataManager<TestFields, 'id'>>();
  const invalidationUtils = new EntityInvalidationUtils<
    TestFields,
    'id',
    ViewerContext,
    ReadonlyEntity<TestFields, 'id', ViewerContext, keyof TestFields>,
    keyof TestFields
  >(entityConfiguration, instance(dataManagerMock), new NoOpEntityMetricsAdapter());

  await invalidationUtils.invalidateFieldsListAsync(objectFieldsList);

  verify(dataManagerMock.invalidateKeyValuePairsAsync(anything())).once();
  const [pairs] = capture(dataManagerMock.invalidateKeyValuePairsAsync).last();
  return pairs.map(([key, value]) => `${key} ${value}`);
}

describe(EntityInvalidationUtils, () => {
  describe('invalidateFieldsListAsync', () => {
    it('invalidates values that the versions share once and every value that differs', async () => {
      await expect(
        getInvalidatedPairsAsync([
          { id: '1', name: 'old', team: 'x', nickname: null },
          { id: '1', name: 'new', team: 'x', nickname: 'nick' },
        ]),
      ).resolves.toEqual([
        'SingleField(id) SingleFieldValue(1)',
        'SingleField(name) SingleFieldValue(old)',
        'SingleField(team) SingleFieldValue(x)',
        'CompositeField(id,team) CompositeFieldValue(id=1,team=x)',
        'CompositeField(name,team) CompositeFieldValue(name=old,team=x)',
        'SingleField(name) SingleFieldValue(new)',
        'SingleField(nickname) SingleFieldValue(nick)',
        'CompositeField(name,team) CompositeFieldValue(name=new,team=x)',
      ]);
    });

    it('invalidates a composite value whose fields match only different earlier versions', async () => {
      const pairs = await getInvalidatedPairsAsync([
        { id: '1', name: 'a', team: 'x', nickname: null },
        { id: '1', name: 'b', team: 'y', nickname: null },
        { id: '1', name: 'a', team: 'y', nickname: null },
      ]);

      expect(pairs.at(-1)).toBe('CompositeField(name,team) CompositeFieldValue(name=a,team=y)');
    });

    it('deduplicates NaN values across versions', async () => {
      const pairs = await getInvalidatedPairsAsync([
        { id: '1', name: 'a', team: 'x', nickname: null, score: NaN },
        { id: '1', name: 'a', team: 'x', nickname: null, score: NaN },
      ]);

      expect(pairs.filter((pair) => pair.startsWith('SingleField(score)'))).toEqual([
        'SingleField(score) SingleFieldValue(NaN)',
      ]);
    });
  });
});
