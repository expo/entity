import { ViewerContext } from '@expo/entity';
import { describe, expect, it, jest } from '@jest/globals';

import type { IRedis, IRedisTransaction } from '../GenericRedisCacher.ts';
import { RedisCacheInvalidationStrategy } from '../GenericRedisCacher.ts';
import { RedisCacheAdapterProvider } from '../RedisCacheAdapterProvider.ts';
import { RedisTestEntity } from '../__testfixtures__/RedisTestEntity.ts';
import { createRedisIntegrationTestEntityCompanionProvider } from '../__testfixtures__/createRedisIntegrationTestEntityCompanionProvider.ts';

function setUpRedis(): {
  viewerContext: ViewerContext;
  del: jest.Mock<IRedis['del']>;
  set: jest.Mock<IRedisTransaction['set']>;
  exec: jest.Mock<IRedisTransaction['exec']>;
} {
  const del = jest.fn<IRedis['del']>(async () => {});
  const set = jest.fn<IRedisTransaction['set']>().mockReturnThis();
  const exec = jest.fn<IRedisTransaction['exec']>(async () => {});
  const viewerContext = new ViewerContext(
    createRedisIntegrationTestEntityCompanionProvider({
      redisClient: {
        mget: async (...keys) => keys.map(() => null),
        multi: () => ({ set, exec }),
        del,
      },
      cacheKeyDelimiter: ':',
      cacheKeyPrefix: 'test',
      ttlSecondsPositive: 60,
      ttlSecondsNegative: 10,
      invalidationConfig: {
        invalidationStrategy: RedisCacheInvalidationStrategy.CURRENT_CACHE_KEY_VERSION,
      },
    }),
  );
  return { viewerContext, del, set, exec };
}

describe(RedisCacheAdapterProvider, () => {
  it('invalidates each distinct key of a mutation in one command', async () => {
    const { viewerContext, del } = setUpRedis();
    const singleKey = (column: string, value: string): string =>
      `test:single:redis_test_entities:v4.0:${column}:${value}`;
    const compositeKey = (id: string, name: string): string =>
      `test:composite:redis_test_entities:v4.0:id:name:${id}:${name}`;

    const entity = await RedisTestEntity.creator(viewerContext)
      .setField('name', 'old')
      .setField('dateField', null)
      .setField('bufferField', null)
      .createAsync();
    const id = entity.getID();
    const oldKeys = [singleKey('id', id), singleKey('name', 'old'), compositeKey(id, 'old')];
    expect(del.mock.calls).toEqual([oldKeys]);

    del.mockClear();
    await RedisTestEntity.updater(entity).setField('name', 'new').updateAsync();
    expect(del.mock.calls).toEqual([
      [...oldKeys, singleKey('name', 'new'), compositeKey(id, 'new')],
    ]);
  });

  it('writes database hits and misses in one Redis transaction on mixed reads', async () => {
    const { viewerContext, set, exec } = setUpRedis();
    const entity = await RedisTestEntity.creator(viewerContext)
      .setField('name', 'found')
      .setField('dateField', null)
      .setField('bufferField', null)
      .createAsync();

    set.mockClear();
    exec.mockClear();
    const results = await RedisTestEntity.loader(viewerContext).loadManyByFieldEqualingManyAsync(
      'name',
      ['found', 'missing'],
    );
    expect(results.get('found')).toHaveLength(1);
    expect(results.get('found')![0]!.getID()).toBe(entity.getID());
    expect(results.get('missing')).toEqual([]);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledTimes(2);
  });
});
