import { describe, expect, it, jest } from '@jest/globals';
import { anything, instance, mock, verify, when } from 'ts-mockito';

import { EntityConfiguration } from '../../EntityConfiguration.ts';
import { StringField, UUIDField } from '../../EntityFields.ts';
import type { IEntityCacheAdapter } from '../../IEntityCacheAdapter.ts';
import {
  deepEqualEntityAware,
  isEqualWithEntityAware,
} from '../../utils/__testfixtures__/TSMockitoExtensions.ts';
import { CacheStatus, ReadThroughEntityCache } from '../ReadThroughEntityCache.ts';
import {
  SingleFieldHolder,
  SingleFieldValueHolder,
  SingleFieldValueHolderMap,
} from '../SingleFieldHolder.ts';

type BlahFields = {
  id: string;
};

const makeEntityConfiguration = (cacheIdField: boolean): EntityConfiguration<BlahFields, 'id'> =>
  new EntityConfiguration<BlahFields, 'id'>({
    idField: 'id',
    tableName: 'blah',
    schema: {
      id: new UUIDField({ columnName: 'id', cache: cacheIdField }),
    },
    databaseAdapterFlavor: 'postgres',
    cacheAdapterFlavor: 'redis',
  });

const createIdFetcher =
  (ids: string[]) =>
  async <N extends keyof BlahFields>(
    fetcherFieldValues: readonly SingleFieldValueHolder<BlahFields, N>[],
  ): Promise<
    ReadonlyMap<SingleFieldValueHolder<BlahFields, N>, readonly Readonly<BlahFields>[]>
  > => {
    const results = new SingleFieldValueHolderMap<BlahFields, N, readonly Readonly<BlahFields>[]>();
    fetcherFieldValues.forEach((v) => {
      if (ids.includes(v.fieldValue)) {
        results.set(v, [{ id: v.fieldValue }]);
      } else {
        results.set(v, []);
      }
    });
    return results;
  };

const createFetcherNonUnique =
  (ids: string[]) =>
  async <N extends keyof BlahFields>(
    fetcherFieldValues: readonly SingleFieldValueHolder<BlahFields, N>[],
  ): Promise<
    ReadonlyMap<SingleFieldValueHolder<BlahFields, N>, readonly Readonly<BlahFields>[]>
  > => {
    const results = new SingleFieldValueHolderMap<BlahFields, N, readonly Readonly<BlahFields>[]>();
    fetcherFieldValues.forEach((v) => {
      if (ids.includes(v.fieldValue)) {
        results.set(v, [{ id: v.fieldValue }, { id: v.fieldValue + '2' }]);
      } else {
        results.set(v, []);
      }
    });
    return results;
  };

describe(ReadThroughEntityCache, () => {
  describe('readManyThroughAsync', () => {
    it('fetches from DB upon cache miss and caches the result', async () => {
      const cacheAdapterMock = mock<IEntityCacheAdapter<BlahFields, 'id'>>();
      const cacheAdapter = instance(cacheAdapterMock);
      const entityCache = new ReadThroughEntityCache(makeEntityConfiguration(true), cacheAdapter);
      const fetcher = createIdFetcher(['wat', 'who']);

      when(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([
            new SingleFieldValueHolder('wat'),
            new SingleFieldValueHolder('who'),
          ]),
        ),
      ).thenResolve(
        new SingleFieldValueHolderMap(
          new Map([
            [new SingleFieldValueHolder('wat'), { status: CacheStatus.MISS }],
            [new SingleFieldValueHolder('who'), { status: CacheStatus.MISS }],
          ]),
        ),
      );

      const result = await entityCache.readManyThroughAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [
          new SingleFieldValueHolder<BlahFields, 'id'>('wat'),
          new SingleFieldValueHolder<BlahFields, 'id'>('who'),
        ],
        fetcher,
      );

      verify(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([
            new SingleFieldValueHolder('wat'),
            new SingleFieldValueHolder('who'),
          ]),
        ),
      ).once();
      verify(
        cacheAdapterMock.cacheManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware(
            new SingleFieldValueHolderMap(
              new Map([
                [new SingleFieldValueHolder('wat'), { id: 'wat' }],
                [new SingleFieldValueHolder('who'), { id: 'who' }],
              ]),
            ),
          ),
        ),
      ).once();
      verify(
        cacheAdapterMock.cacheDBMissesAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([] as SingleFieldValueHolder<BlahFields, 'id'>[]),
        ),
      ).once();
      expect(result).toEqual(
        new SingleFieldValueHolderMap(
          new Map([
            [new SingleFieldValueHolder('wat'), [{ id: 'wat' }]],
            [new SingleFieldValueHolder('who'), [{ id: 'who' }]],
          ]),
        ),
      );
    });

    it('does not fetch from the DB or cache results when all cache fetches are hits', async () => {
      const cacheAdapterMock = mock<IEntityCacheAdapter<BlahFields, 'id'>>();
      const cacheAdapter = instance(cacheAdapterMock);
      const entityCache = new ReadThroughEntityCache(makeEntityConfiguration(true), cacheAdapter);
      const fetcher = createIdFetcher(['wat', 'who']);

      when(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([
            new SingleFieldValueHolder('wat'),
            new SingleFieldValueHolder('who'),
          ]),
        ),
      ).thenResolve(
        new Map([
          [new SingleFieldValueHolder('wat'), { status: CacheStatus.HIT, item: { id: 'wat' } }],
          [new SingleFieldValueHolder('who'), { status: CacheStatus.HIT, item: { id: 'who' } }],
        ]),
      );

      const result = await entityCache.readManyThroughAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [
          new SingleFieldValueHolder<BlahFields, 'id'>('wat'),
          new SingleFieldValueHolder<BlahFields, 'id'>('who'),
        ],
        fetcher,
      );

      verify(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([
            new SingleFieldValueHolder('wat'),
            new SingleFieldValueHolder('who'),
          ]),
        ),
      ).once();
      verify(
        cacheAdapterMock.cacheManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware(
            new SingleFieldValueHolderMap(
              new Map([
                [new SingleFieldValueHolder('wat'), { id: 'wat' }],
                [new SingleFieldValueHolder('who'), { id: 'who' }],
              ]),
            ),
          ),
        ),
      ).never();
      verify(
        cacheAdapterMock.cacheDBMissesAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([] as SingleFieldValueHolder<BlahFields, 'id'>[]),
        ),
      ).never();
      expect(result).toEqual(
        new SingleFieldValueHolderMap(
          new Map([
            [new SingleFieldValueHolder('wat'), [{ id: 'wat' }]],
            [new SingleFieldValueHolder('who'), [{ id: 'who' }]],
          ]),
        ),
      );
    });

    it('negatively caches db misses', async () => {
      const cacheAdapterMock = mock<IEntityCacheAdapter<BlahFields, 'id'>>();
      const cacheAdapter = instance(cacheAdapterMock);
      const entityCache = new ReadThroughEntityCache(makeEntityConfiguration(true), cacheAdapter);

      // simulate db miss
      const fetcher = createIdFetcher(['wat', 'who']);

      when(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([new SingleFieldValueHolder('why')]),
        ),
      ).thenResolve(
        new SingleFieldValueHolderMap(
          new Map([[new SingleFieldValueHolder('why'), { status: CacheStatus.MISS }]]),
        ),
      );

      const result = await entityCache.readManyThroughAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [new SingleFieldValueHolder<BlahFields, 'id'>('why')],
        fetcher,
      );

      verify(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([new SingleFieldValueHolder('why')]),
        ),
      ).once();
      verify(
        cacheAdapterMock.cacheManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware(new SingleFieldValueHolderMap(new Map())),
        ),
      ).once();
      verify(
        cacheAdapterMock.cacheDBMissesAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([new SingleFieldValueHolder('why')]),
        ),
      ).once();
      expect(result).toEqual(new SingleFieldValueHolderMap(new Map()));
    });

    it('does not return or fetch negatively cached results from DB', async () => {
      const cacheAdapterMock = mock<IEntityCacheAdapter<BlahFields, 'id'>>();
      const cacheAdapter = instance(cacheAdapterMock);
      const entityCache = new ReadThroughEntityCache(makeEntityConfiguration(true), cacheAdapter);
      const fetcher = createIdFetcher([]);

      when(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([new SingleFieldValueHolder('why')]),
        ),
      ).thenResolve(
        new SingleFieldValueHolderMap(
          new Map([[new SingleFieldValueHolder('why'), { status: CacheStatus.NEGATIVE }]]),
        ),
      );

      const result = await entityCache.readManyThroughAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [new SingleFieldValueHolder<BlahFields, 'id'>('why')],
        fetcher,
      );
      verify(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([new SingleFieldValueHolder('why')]),
        ),
      ).once();
      verify(
        cacheAdapterMock.cacheManyAsync(
          new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
          anything(),
        ),
      ).never();
      verify(
        cacheAdapterMock.cacheDBMissesAsync(
          new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
          anything(),
        ),
      ).never();
      expect(result).toEqual(new SingleFieldValueHolderMap(new Map()));
    });

    it('does a mix and match of hit, miss, and negative', async () => {
      const cacheAdapterMock = mock<IEntityCacheAdapter<BlahFields, 'id'>>();
      const cacheAdapter = instance(cacheAdapterMock);
      const entityCache = new ReadThroughEntityCache(makeEntityConfiguration(true), cacheAdapter);
      const fetcher = createIdFetcher(['wat', 'who', 'why']);

      when(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([
            new SingleFieldValueHolder('wat'),
            new SingleFieldValueHolder('who'),
            new SingleFieldValueHolder('why'),
            new SingleFieldValueHolder('how'),
          ]),
        ),
      ).thenResolve(
        new SingleFieldValueHolderMap(
          new Map([
            [new SingleFieldValueHolder('wat'), { status: CacheStatus.MISS }],
            [new SingleFieldValueHolder('who'), { status: CacheStatus.NEGATIVE }],
            [new SingleFieldValueHolder('why'), { status: CacheStatus.HIT, item: { id: 'why' } }],
            [new SingleFieldValueHolder('how'), { status: CacheStatus.MISS }],
          ]),
        ),
      );

      const result = await entityCache.readManyThroughAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [
          new SingleFieldValueHolder<BlahFields, 'id'>('wat'),
          new SingleFieldValueHolder<BlahFields, 'id'>('who'),
          new SingleFieldValueHolder<BlahFields, 'id'>('why'),
          new SingleFieldValueHolder<BlahFields, 'id'>('how'),
        ],
        fetcher,
      );
      verify(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([
            new SingleFieldValueHolder('wat'),
            new SingleFieldValueHolder('who'),
            new SingleFieldValueHolder('why'),
            new SingleFieldValueHolder('how'),
          ]),
        ),
      ).once();
      verify(
        cacheAdapterMock.cacheManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware(
            new SingleFieldValueHolderMap(
              new Map([[new SingleFieldValueHolder('wat'), { id: 'wat' }]]),
            ),
          ),
        ),
      ).once();
      verify(
        cacheAdapterMock.cacheDBMissesAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([new SingleFieldValueHolder('how')]),
        ),
      ).once();
      expect(
        isEqualWithEntityAware(
          result,
          new SingleFieldValueHolderMap(
            new Map([
              [new SingleFieldValueHolder('wat'), [{ id: 'wat' }]],
              [new SingleFieldValueHolder('why'), [{ id: 'why' }]],
            ]),
          ),
        ),
      ).toBe(true);
    });

    it('does not call into cache for field that is not cacheable', async () => {
      const cacheAdapterMock = mock<IEntityCacheAdapter<BlahFields, 'id'>>();
      const cacheAdapter = instance(cacheAdapterMock);
      const entityCache = new ReadThroughEntityCache(makeEntityConfiguration(false), cacheAdapter);
      const fetcher = createIdFetcher(['wat']);
      const result = await entityCache.readManyThroughAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [new SingleFieldValueHolder<BlahFields, 'id'>('wat')],
        fetcher,
      );
      verify(
        cacheAdapterMock.loadManyAsync(
          new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
          anything(),
        ),
      ).never();
      expect(result).toEqual(
        new SingleFieldValueHolderMap(
          new Map([[new SingleFieldValueHolder('wat'), [{ id: 'wat' }]]]),
        ),
      );
    });

    it('does not cache when DB returns multiple objects for what is supposed to be unique and returns empty', async () => {
      const consoleSpy = jest.spyOn(console, 'warn');

      const cacheAdapterMock = mock<IEntityCacheAdapter<BlahFields, 'id'>>();
      const cacheAdapter = instance(cacheAdapterMock);
      const entityCache = new ReadThroughEntityCache(makeEntityConfiguration(true), cacheAdapter);
      const fetcher = createFetcherNonUnique(['wat', 'who']);

      when(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([
            new SingleFieldValueHolder('wat'),
            new SingleFieldValueHolder('who'),
          ]),
        ),
      ).thenResolve(
        new SingleFieldValueHolderMap(
          new Map([
            [new SingleFieldValueHolder('wat'), { status: CacheStatus.MISS }],
            [new SingleFieldValueHolder('who'), { status: CacheStatus.MISS }],
          ]),
        ),
      );

      const result = await entityCache.readManyThroughAsync(
        new SingleFieldHolder<BlahFields, 'id', 'id'>('id'),
        [
          new SingleFieldValueHolder<BlahFields, 'id'>('wat'),
          new SingleFieldValueHolder<BlahFields, 'id'>('who'),
        ],
        fetcher,
      );

      verify(
        cacheAdapterMock.loadManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([
            new SingleFieldValueHolder('wat'),
            new SingleFieldValueHolder('who'),
          ]),
        ),
      ).once();
      verify(
        cacheAdapterMock.cacheManyAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware(
            new Map([
              [new SingleFieldValueHolder('wat'), { id: 'wat' }],
              [new SingleFieldValueHolder('who'), { id: 'who' }],
            ]),
          ),
        ),
      ).never();
      verify(
        cacheAdapterMock.cacheDBMissesAsync(
          deepEqualEntityAware(new SingleFieldHolder<BlahFields, 'id', 'id'>('id')),
          deepEqualEntityAware([] as SingleFieldValueHolder<BlahFields, 'id'>[]),
        ),
      ).once();
      expect(result).toEqual(new SingleFieldValueHolderMap(new Map()));

      expect(consoleSpy).toHaveBeenCalledWith(
        'unique key SingleField(id) in table blah returned multiple rows for SingleFieldValue(wat)',
      );
      expect(consoleSpy).toHaveBeenCalledWith(
        'unique key SingleField(id) in table blah returned multiple rows for SingleFieldValue(who)',
      );
    });
  });

  describe('invalidateKeyValuePairsAsync', () => {
    type PairFields = { id: string; email: string; bio: string };
    const entityConfiguration = new EntityConfiguration<PairFields, 'id'>({
      idField: 'id',
      tableName: 'pairs',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        email: new StringField({ columnName: 'email', cache: true }),
        bio: new StringField({ columnName: 'bio', cache: false }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const idKey = new SingleFieldHolder<PairFields, 'id', 'id'>('id');
    const idValue = new SingleFieldValueHolder<PairFields, 'id'>('1');
    const emailKey = new SingleFieldHolder<PairFields, 'id', 'email'>('email');
    const emailValue = new SingleFieldValueHolder<PairFields, 'email'>('a@example.com');
    const bioKey = new SingleFieldHolder<PairFields, 'id', 'bio'>('bio');
    const bioValue = new SingleFieldValueHolder<PairFields, 'bio'>('text');

    it('invalidates all cacheable pairs in one call and skips non-cacheable pairs', async () => {
      const cacheAdapterMock = mock<IEntityCacheAdapter<PairFields, 'id'>>();
      const entityCache = new ReadThroughEntityCache(
        entityConfiguration,
        instance(cacheAdapterMock),
      );

      await entityCache.invalidateKeyValuePairsAsync([
        [idKey, idValue],
        [emailKey, emailValue],
        [bioKey, bioValue],
      ]);

      verify(cacheAdapterMock.invalidateKeyValuePairsAsync(anything())).once();
      verify(
        cacheAdapterMock.invalidateKeyValuePairsAsync(
          deepEqualEntityAware([
            [idKey, idValue],
            [emailKey, emailValue],
          ]),
        ),
      ).once();
    });

    it('skips the cache adapter when no pairs are cacheable', async () => {
      const cacheAdapterMock = mock<IEntityCacheAdapter<PairFields, 'id'>>();
      const entityCache = new ReadThroughEntityCache(
        entityConfiguration,
        instance(cacheAdapterMock),
      );

      await entityCache.invalidateKeyValuePairsAsync([[bioKey, bioValue]]);

      verify(cacheAdapterMock.invalidateKeyValuePairsAsync(anything())).never();
    });

    it('still invalidates valid cacheable pairs when checking another pair throws and preserves the first error', async () => {
      const cacheAdapterMock = mock<IEntityCacheAdapter<PairFields, 'id'>>();
      const adapterError = new Error('adapter failed');
      when(cacheAdapterMock.invalidateKeyValuePairsAsync(anything())).thenReject(adapterError);
      const entityCache = new ReadThroughEntityCache(
        entityConfiguration,
        instance(cacheAdapterMock),
      );

      const checkError = new Error('unrecognized composite key');
      const throwingKey = new SingleFieldHolder<PairFields, 'id', 'id'>('id');
      jest.spyOn(throwingKey, 'isCacheable').mockImplementation(() => {
        throw checkError;
      });

      await expect(
        entityCache.invalidateKeyValuePairsAsync([
          [throwingKey, idValue],
          [emailKey, emailValue],
        ]),
      ).rejects.toBe(checkError);

      verify(
        cacheAdapterMock.invalidateKeyValuePairsAsync(
          deepEqualEntityAware([[emailKey, emailValue]]),
        ),
      ).once();
    });
  });
});
