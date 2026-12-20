import { describe, expect, it, jest } from '@jest/globals';
import { anything, deepEqual, instance, mock, verify, when } from 'ts-mockito';

import { GenericEntityCacheAdapter } from '../GenericEntityCacheAdapter.ts';
import type { IEntityGenericCacher } from '../IEntityGenericCacher.ts';
import { EntityCacheAdapterTransientError } from '../errors/EntityCacheAdapterError.ts';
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
          ['id.why', { status: CacheStatus.MISS }],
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

  describe('cacheManyAsync', () => {
    it('correctly caches all objects', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      when(
        mockGenericCacher.makeCacheKeyForStorage(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          anything(),
        ),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));
      await cacheAdapter.cacheManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        new Map([[new SingleFieldValueHolder('wat'), { id: 'wat' }]]),
      );

      verify(
        mockGenericCacher.cacheManyAsync(deepEqual(new Map([['id.wat', { id: 'wat' }]]))),
      ).once();
    });
  });

  describe('cacheDBMissesAsync', () => {
    it('correctly caches misses', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      when(
        mockGenericCacher.makeCacheKeyForStorage(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          anything(),
        ),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));
      await cacheAdapter.cacheDBMissesAsync(new SingleFieldHolder<BlahFields, 'id', 'id'>('id'), [
        new SingleFieldValueHolder('wat'),
      ]);

      verify(mockGenericCacher.cacheDBMissesAsync(deepEqual(['id.wat']))).once();
    });
  });

  describe('invalidateManyAsync', () => {
    it('invalidates correctly', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      when(
        mockGenericCacher.makeCacheKeysForInvalidation(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          anything(),
        ),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));
      await cacheAdapter.invalidateManyAsync(new SingleFieldHolder<BlahFields, 'id', 'id'>('id'), [
        new SingleFieldValueHolder('wat'),
      ]);

      verify(mockGenericCacher.invalidateManyAsync(deepEqual(['id.wat']))).once();
    });

    it('returns when passed empty array of fieldValues', async () => {
      const mockGenericCacher = mock<IEntityGenericCacher<BlahFields, 'id'>>();
      when(
        mockGenericCacher.makeCacheKeysForInvalidation(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          anything(),
        ),
      ).thenCall((fieldHolder, fieldValueHolder) => {
        return `${fieldHolder.fieldName}.${fieldValueHolder.fieldValue}`;
      });

      const cacheAdapter = new GenericEntityCacheAdapter(instance(mockGenericCacher));
      await cacheAdapter.invalidateManyAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [] as SingleFieldValueHolder<BlahFields, 'id'>[],
      );

      verify(mockGenericCacher.invalidateManyAsync(deepEqual([]))).once();
    });
  });

  describe('batching', () => {
    const idKey = new SingleFieldHolder<BlahFields, 'id', 'id'>('id');
    const objectMap = new Map([
      [new SingleFieldValueHolder<BlahFields, 'id'>('wat'), { id: 'wat' }],
    ]);
    const missValues = [new SingleFieldValueHolder<BlahFields, 'id'>('who')];

    function makeGenericCacher(
      overrides: Partial<IEntityGenericCacher<BlahFields, 'id'>> = {},
    ): IEntityGenericCacher<BlahFields, 'id'> {
      return {
        loadManyAsync: async () => new Map(),
        cacheManyAsync: jest.fn(async () => {}),
        cacheDBMissesAsync: jest.fn(async () => {}),
        cacheManyAndDBMissesAsync: jest.fn(async () => {}),
        invalidateManyAsync: jest.fn(async () => {}),
        makeCacheKeyForStorage: (_key, value) => `id.${String(value.serialize())}`,
        makeCacheKeysForInvalidation: (_key, value) => [
          `v1.id.${String(value.serialize())}`,
          `v2.id.${String(value.serialize())}`,
        ],
        ...overrides,
      };
    }

    it('combines writes when the cacher supports it', async () => {
      const genericCacher = makeGenericCacher({ supportsCombinedCacheWrites: true });
      const cacheAdapter = new GenericEntityCacheAdapter(genericCacher);

      await cacheAdapter.cacheManyAndDBMissesAsync(idKey, objectMap, missValues);

      expect(genericCacher.cacheManyAndDBMissesAsync).toHaveBeenCalledTimes(1);
      expect(genericCacher.cacheManyAndDBMissesAsync).toHaveBeenCalledWith(
        new Map([['id.wat', { id: 'wat' }]]),
        ['id.who'],
      );
      expect(genericCacher.cacheManyAsync).not.toHaveBeenCalled();
      expect(genericCacher.cacheDBMissesAsync).not.toHaveBeenCalled();
    });

    it('writes separately when the cacher does not support combined writes', async () => {
      const genericCacher = makeGenericCacher();
      const cacheAdapter = new GenericEntityCacheAdapter(genericCacher);

      await cacheAdapter.cacheManyAndDBMissesAsync(idKey, objectMap, missValues);

      expect(genericCacher.cacheManyAsync).toHaveBeenCalledWith(
        new Map([['id.wat', { id: 'wat' }]]),
      );
      expect(genericCacher.cacheDBMissesAsync).toHaveBeenCalledWith(['id.who']);
      expect(genericCacher.cacheManyAndDBMissesAsync).not.toHaveBeenCalled();
    });

    it('invalidates the keys of every pair in one call', async () => {
      const genericCacher = makeGenericCacher();
      const cacheAdapter = new GenericEntityCacheAdapter(genericCacher);

      await cacheAdapter.invalidateKeyValuePairsAsync([
        [idKey, new SingleFieldValueHolder('wat')],
        [idKey, new SingleFieldValueHolder('who')],
      ]);

      expect(genericCacher.invalidateManyAsync).toHaveBeenCalledTimes(1);
      expect(genericCacher.invalidateManyAsync).toHaveBeenCalledWith([
        'v1.id.wat',
        'v2.id.wat',
        'v1.id.who',
        'v2.id.who',
      ]);
    });

    it('is off for subclasses, whose overrides it would bypass', () => {
      class SubclassedCacheAdapter extends GenericEntityCacheAdapter<BlahFields, 'id'> {}
      const cacheAdapter = new SubclassedCacheAdapter(makeGenericCacher());

      expect(cacheAdapter.supportsCombinedCacheWrites).toBeUndefined();
      expect(cacheAdapter.supportsBatchedInvalidation).toBeUndefined();
    });
  });
});
