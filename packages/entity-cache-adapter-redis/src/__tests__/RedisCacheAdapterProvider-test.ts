import { ViewerContext } from '@expo/entity';
import { describe, expect, it, jest } from '@jest/globals';
import { v4 as uuidv4 } from 'uuid';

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

  it('caches found and missing rows in one transaction', async () => {
    const { viewerContext, set, exec } = setUpRedis();
    const entity = await RedisTestEntity.creator(viewerContext)
      .setField('name', 'found')
      .createAsync();

    await RedisTestEntity.loaderWithAuthorizationResults(viewerContext).loadManyByIDsAsync([
      entity.getID(),
      uuidv4(),
    ]);

    expect(set).toHaveBeenCalledTimes(2);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
