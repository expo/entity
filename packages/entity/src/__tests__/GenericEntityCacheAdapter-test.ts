import { describe, expect, it, jest } from '@jest/globals';
import { anything, deepEqual, instance, mock, verify, when } from 'ts-mockito';

import { GenericEntityCacheAdapter } from '../GenericEntityCacheAdapter.ts';
import type { IEntityGenericCacher } from '../IEntityGenericCacher.ts';
import { EntityCacheAdapterTransientError } from '../errors/EntityCacheAdapterError.ts';
import type { CacheLoadResult } from '../internal/ReadThroughEntityCache.ts';
import { CacheStatus } from '../internal/ReadThroughEntityCache.ts';
import {
  SingleFieldHolder,
  SingleFieldValueHolder,
  SingleFieldValueHolderMap,
} from '../internal/SingleFieldHolder.ts';
import { deepEqualEntityAware } from '../utils/__testfixtures__/TSMockitoExtensions.ts';

type BlahFields = {
  id: string;
};

describe(GenericEntityCacheAdapter, () => {
  describe('loadManyAsync', () => {
    it('returns appropriate cache results', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      when(
        mockGenericCacher.makeCacheKeyForStorage(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          anything(),
        ),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });
      when(mockGenericCacher.loadManyAsync(deepEqual(['id.wat', 'id.who', 'id.why']))).thenResolve(
        new Map([
          ['id.wat', { status: CacheStatus.HIT, item: { id: 'wat' } }],
          ['id.who', { status: CacheStatus.NEGATIVE }],
          ['id.why', { status: CacheStatus.MISS, fillToken: undefined }],
        ]),
      );

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));

      const results = await cacheAdapter.loadManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [
          new SingleFieldValueHolder('wat'),
          new SingleFieldValueHolder('who'),
          new SingleFieldValueHolder('why'),
        ],
      );
      expect(results.get(new SingleFieldValueHolder('wat'))).toMatchObject({
        status: CacheStatus.HIT,
        item: { id: 'wat' },
      });
      expect(results.get(new SingleFieldValueHolder('who'))).toMatchObject({
        status: CacheStatus.NEGATIVE,
      });
      expect(results.get(new SingleFieldValueHolder('why'))).toMatchObject({
        status: CacheStatus.MISS,
        fillToken: undefined,
      });
      expect(results.size).toBe(3);

      verify(mockGenericCacher.loadManyAsync(anything())).once();
    });

    it('returns empty map when passed empty array of load values', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      when(mockGenericCacher.loadManyAsync(deepEqual([]))).thenResolve(new Map([]));

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));
      const results = await cacheAdapter.loadManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [] as SingleFieldValueHolder<BlahFields, 'id'>[],
      );
      expect(results).toEqual(new SingleFieldValueHolderMap(new Map()));
    });

    it('rethrows EntityCacheAdapterTransientError from underlying cacher', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      when(
        mockGenericCacher.makeCacheKeyForStorage(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          anything(),
        ),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });
      const expectedError = new EntityCacheAdapterTransientError('Transient error');
      when(mockGenericCacher.loadManyAsync(deepEqual(['id.wat']))).thenReject(expectedError);

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));
      await expect(
        cacheAdapter.loadManyAsync(new SingleFieldHolder<BlahFields, 'id', 'id'>('id'), [
          new SingleFieldValueHolder('wat'),
        ]),
      ).rejects.toThrow(expectedError);

      verify(mockGenericCacher.loadManyAsync(anything())).once();
    });
  });

  describe('cacheHitsAndMissesAsync', () => {
    it('returns the load values whose cache keys the cacher skipped', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
      when(
        mockGenericCacher.makeCacheKeyForStorage(deepEqualEntityAware(idKey), anything()),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });
      when(
        mockGenericCacher.cacheHitsAndMissesAsync(anything(), anything(), anything()),
      ).thenResolve({
        skippedCacheKeys: ['id.who'],
      });
      const wat = new SingleFieldValueHolder<BlahFields, 'id'>('wat');
      const who = new SingleFieldValueHolder<BlahFields, 'id'>('who');

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));

      await expect(
        cacheAdapter.cacheHitsAndMissesAsync(
          idKey,
          new Map([[wat, { id: 'wat' }]]),
          [who],
          undefined,
        ),
      ).resolves.toEqual({ skippedValues: [who] });
    });

    it('reads nothing as skipped from a cacher that returns something else', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
      when(
        mockGenericCacher.makeCacheKeyForStorage(deepEqualEntityAware(idKey), anything()),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });
      // what a cacher that returns its Redis transaction's reply would give back
      when(
        mockGenericCacher.cacheHitsAndMissesAsync(anything(), anything(), anything()),
      ).thenResolve([[null, 'OK']] as any);

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));

      await expect(
        cacheAdapter.cacheHitsAndMissesAsync(
          idKey,
          new Map(),
          [new SingleFieldValueHolder<BlahFields, 'id'>('who')],
          undefined,
        ),
      ).resolves.toEqual({ skippedValues: [] });
    });

    it('caches objects and misses in one cacher call', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
      when(
        mockGenericCacher.makeCacheKeyForStorage(deepEqualEntityAware(idKey), anything()),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));
      await cacheAdapter.cacheHitsAndMissesAsync(
        idKey,
        new Map([[new SingleFieldValueHolder('wat'), { id: 'wat' }]]),
        [new SingleFieldValueHolder('who')],
        undefined,
      );

      verify(
        mockGenericCacher.cacheHitsAndMissesAsync(
          deepEqual(new Map([['id.wat', { id: 'wat' }]])),
          deepEqual(['id.who']),
          undefined,
        ),
      ).once();
    });

    it('passes the fill tokens of misses by cache key', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
      when(
        mockGenericCacher.makeCacheKeyForStorage(deepEqualEntityAware(idKey), anything()),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));
      const wat = new SingleFieldValueHolder<BlahFields, 'id'>('wat');
      const who = new SingleFieldValueHolder<BlahFields, 'id'>('who');
      await cacheAdapter.cacheHitsAndMissesAsync(
        idKey,
        new Map([[wat, { id: 'wat' }]]),
        [who],
        new Map<SingleFieldValueHolder<BlahFields, 'id'>, CacheLoadResult<BlahFields>>([
          [wat, { status: CacheStatus.MISS, fillToken: 'wat-token' }],
          [who, { status: CacheStatus.MISS, fillToken: undefined }],
        ]),
      );

      verify(
        mockGenericCacher.cacheHitsAndMissesAsync(
          deepEqual(new Map([['id.wat', { id: 'wat' }]])),
          deepEqual(['id.who']),
          deepEqual(new Map([['id.wat', 'wat-token']])),
        ),
      ).once();
    });
  });

  describe('invalidateKeyValuePairsAsync', () => {
    const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');

    function makeGenericCacher(
      overrides: Partial<IEntityGenericCacher<BlahFields, 'id'>> = {},
    ): IEntityGenericCacher<BlahFields, 'id'> {
      return {
        loadManyAsync: async () => new Map(),
        cacheHitsAndMissesAsync: jest.fn(async () => ({ skippedCacheKeys: [] })),
        invalidateManyAsync: jest.fn(async () => {}),
        makeCacheKeyForStorage: (_key, value) => `id.${String(value.serialize())}`,
        makeCacheKeysForInvalidation: (_key, value) => [
          `v1.id.${String(value.serialize())}`,
          `v2.id.${String(value.serialize())}`,
        ],
        ...overrides,
      };
    }

    it('invalidates the deduplicated keys of every pair in one call', async () => {
      const genericCacher = makeGenericCacher();
      const cacheAdapter = new GenericEntityCacheAdapter(genericCacher);

      await cacheAdapter.invalidateKeyValuePairsAsync([
        [idKey, new SingleFieldValueHolder('wat')],
        [idKey, new SingleFieldValueHolder('who')],
        [idKey, new SingleFieldValueHolder('wat')],
      ]);

      expect(genericCacher.invalidateManyAsync).toHaveBeenCalledTimes(1);
      expect(genericCacher.invalidateManyAsync).toHaveBeenCalledWith([
        'v1.id.wat',
        'v2.id.wat',
        'v1.id.who',
        'v2.id.who',
      ]);
    });

    it('skips invalidateManyAsync when passed an empty pair list', async () => {
      const genericCacher = makeGenericCacher();
      const cacheAdapter = new GenericEntityCacheAdapter(genericCacher);

      await cacheAdapter.invalidateKeyValuePairsAsync([]);

      expect(genericCacher.invalidateManyAsync).not.toHaveBeenCalled();
    });

    it('still invalidates valid keys when key generation fails for one pair and preserves the first error', async () => {
      const genericCacher = makeGenericCacher({
        makeCacheKeysForInvalidation: (_key, value) => {
          if (value.serialize() === 'bad') {
            throw new Error('bad key');
          }
          return [`v1.id.${String(value.serialize())}`];
        },
        invalidateManyAsync: jest.fn(async () => {
          throw new Error('cacher failed');
        }),
      });
      const cacheAdapter = new GenericEntityCacheAdapter(genericCacher);

      await expect(
        cacheAdapter.invalidateKeyValuePairsAsync([
          [idKey, new SingleFieldValueHolder('bad')],
          [idKey, new SingleFieldValueHolder('good')],
        ]),
      ).rejects.toThrow('bad key');

      expect(genericCacher.invalidateManyAsync).toHaveBeenCalledTimes(1);
      expect(genericCacher.invalidateManyAsync).toHaveBeenCalledWith(['v1.id.good']);
    });
  });
});
