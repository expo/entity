import {
  CacheStatus,
  EntityConfiguration,
  SingleFieldHolder,
  SingleFieldValueHolder,
  UUIDField,
} from '@expo/entity';
import { describe, expect, it } from '@jest/globals';

import { LocalMemoryCacheAdapterProvider } from '../LocalMemoryCacheAdapterProvider.ts';

type UserFields = { id: string };

function createUserConfiguration(
  databaseAdapterFlavor: string,
): EntityConfiguration<UserFields, 'id'> {
  return new EntityConfiguration<UserFields, 'id'>({
    idField: 'id',
    tableName: 'users',
    schema: { id: new UUIDField({ columnName: 'id', cache: true }) },
    databaseAdapterFlavor,
    cacheAdapterFlavor: 'local-memory',
  });
}

describe(LocalMemoryCacheAdapterProvider, () => {
  it('shares a cache adapter only between configurations with the same database adapter flavor and table', async () => {
    const provider = LocalMemoryCacheAdapterProvider.createProviderWithCacheCreator(
      () => new Map(),
    );
    const primaryAdapter = provider.getCacheAdapter(createUserConfiguration('primary'));
    const analyticsAdapter = provider.getCacheAdapter(createUserConfiguration('analytics'));
    expect(provider.getCacheAdapter(createUserConfiguration('primary'))).toBe(primaryAdapter);

    const key = new SingleFieldHolder<UserFields, 'id', 'id'>('id');
    const value = new SingleFieldValueHolder<UserFields, 'id'>('user-1');
    await primaryAdapter.cacheHitsAndMissesAsync(
      key,
      new Map([[value, { id: 'user-1' }]]),
      [],
      undefined,
    );

    const primaryResults = await primaryAdapter.loadManyAsync(key, [value]);
    expect(primaryResults.get(value)).toEqual({ status: CacheStatus.HIT, item: { id: 'user-1' } });
    const analyticsResults = await analyticsAdapter.loadManyAsync(key, [value]);
    expect(analyticsResults.get(value)).toEqual({ status: CacheStatus.MISS });
  });
});
