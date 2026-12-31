import {
  EntityConfiguration,
  EntityDatabaseAdapterEmptyUpdateResultError,
  SingleFieldHolder,
  SingleFieldValueHolder,
  StringField,
  UUIDField,
} from '@expo/entity';
import { StubQueryContextProvider } from '@expo/entity-testing-utils';
import { describe, expect, test } from '@jest/globals';
import { v4 as uuidv4 } from 'uuid';

import { InMemoryDatabaseAdapterProvider } from '../adapters/InMemoryDatabaseAdapter.ts';

type LabelFields = {
  id: string;
  label: string;
};

const createConfiguration = (tableName: string): EntityConfiguration<LabelFields, 'id'> =>
  new EntityConfiguration<LabelFields, 'id'>({
    idField: 'id',
    tableName,
    schema: {
      id: new UUIDField({ columnName: 'id', cache: true }),
      label: new StringField({ columnName: 'label' }),
    },
    databaseAdapterFlavor: 'postgres',
    cacheAdapterFlavor: 'redis',
  });

describe(InMemoryDatabaseAdapterProvider, () => {
  test('operations on an empty table do not reach rows in another table', async () => {
    const provider = new InMemoryDatabaseAdapterProvider();
    const populatedAdapter = provider.getDatabaseAdapter(createConfiguration('populated'));
    const emptyAdapter = provider.getDatabaseAdapter(createConfiguration('empty'));
    const queryContext = new StubQueryContextProvider().getQueryContext();
    const idKey = new SingleFieldHolder<LabelFields, 'id', 'id'>('id');
    const id = uuidv4();
    const idValue = new SingleFieldValueHolder<LabelFields, 'id'>(id);

    await populatedAdapter.insertAsync(queryContext, { id, label: 'original' });
    try {
      expect(await emptyAdapter.fetchOneWhereAsync(queryContext, idKey, idValue)).toBeNull();
      await expect(
        emptyAdapter.updateAsync(queryContext, 'id', id, { label: 'updated' }),
      ).rejects.toThrow(EntityDatabaseAdapterEmptyUpdateResultError);
      await emptyAdapter.deleteAsync(queryContext, 'id', id);

      const freshPopulatedAdapter = new InMemoryDatabaseAdapterProvider().getDatabaseAdapter(
        createConfiguration('populated'),
      );
      expect(await freshPopulatedAdapter.fetchOneWhereAsync(queryContext, idKey, idValue)).toEqual({
        id,
        label: 'original',
      });
      await expect(
        freshPopulatedAdapter.updateAsync(queryContext, 'id', id, { label: 'second' }, ['label']),
      ).resolves.toEqual({ label: 'original' });
      await expect(
        freshPopulatedAdapter.deleteAsync(queryContext, 'id', id, ['label']),
      ).resolves.toEqual({ label: 'second' });
    } finally {
      await populatedAdapter.deleteAsync(queryContext, 'id', id);
    }
  });
});
