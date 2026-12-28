import { describe, expect, it, jest } from '@jest/globals';

import { BenchUserEntity } from '../entities.ts';
import { summarizeOperations } from '../format.ts';
import type { Scenario } from '../runner.ts';
import { measureScenarioAsync } from '../runner.ts';
import { scenarios } from '../scenarios.ts';

const MISSING_ID = '00000000-0000-4000-8000-000000000000';

describe(measureScenarioAsync, () => {
  it('records the I/O of every scenario', async () => {
    const results = await Promise.all(
      scenarios.map((scenario) => measureScenarioAsync(scenario, null)),
    );
    expect(
      Object.fromEntries(
        results.map(({ name, redis, postgres }) => [
          name,
          [summarizeOperations(redis), summarizeOperations(postgres)],
        ]),
      ),
    ).toEqual({
      'loadByID (DataLoader hit)': ['—', '—'],
      'loadByID (local cache hit)': ['—', '—'],
      'loadByID (Redis hit)': ['MGET 1', '—'],
      'loadByID (Redis negative hit)': ['MGET 1', '—'],
      'loadByID (Redis miss)': ['MGET 1, SET 1', 'SELECT 1 (1)'],
      'loadByID (missing row)': ['MGET 1, SET 1', 'SELECT 1 (0)'],
      'loadMany (100 IDs, 50 cached)': ['MGET 100, SET 50', 'SELECT 50 (50)'],
      'loadMany (100 IDs, 50 cached, 25 missing)': ['MGET 100, SET 50', 'SELECT 50 (25)'],
      'loadByID (102 concurrent, 50 cached)': ['MGET 100, SET 50', 'SELECT 50 (50)'],
      'polymorphic loadByID (DataLoader hit)': ['—', '—'],
      '4-loader fan-out loadByID (DataLoader hit)': ['—', '—'],
      'polymorphic loadByID (Redis hit)': ['MGET 1', '—'],
      '4-loader fan-out loadByID (Redis hit)': ['MGET 1', '—'],
      'polymorphic loadByID (Redis miss)': ['MGET 1, SET 1', 'SELECT 1 (1)'],
      '4-loader fan-out loadByID (Redis miss)': ['MGET 1, SET 1', 'SELECT 1 (1)'],
      'polymorphic loadMany (100 IDs, 4 subtypes, 50 cached)': [
        'MGET 100, SET 50',
        'SELECT 50 (50)',
      ],
      '4-loader fan-out loadMany (100 IDs, 4 subtypes, 50 cached)': [
        'MGET 100, SET 50',
        'SELECT 50 (50)',
      ],
      'create (2 cached fields)': ['DEL 2', 'BEGIN, INSERT 1, SELECT 1 (1), COMMIT'],
      'update (2 cached fields)': ['DEL 2', 'BEGIN, UPDATE 1, SELECT 1 (1), COMMIT'],
      'update (cached email, populated cache)': ['DEL 3', 'BEGIN, UPDATE 1, SELECT 1 (1), COMMIT'],
      'delete (cascades to 10 rows)': [
        '10× DEL 1, DEL 2',
        'BEGIN, SELECT 1 (10), SELECT 1 (0), 11× DELETE 1, COMMIT',
      ],
      'delete (cascades to 5 rows, nulls 5)': [
        '10× DEL 1, DEL 2',
        'BEGIN, 2× SELECT 1 (5), 5× DELETE 1, 5× UPDATE 1, 5× SELECT 1 (1), DELETE 1, COMMIT',
      ],
      'secondary cache (local hit)': ['—', '—'],
      'SQL builder (IN, ANY, COALESCE)': ['—', '—'],
    });
  });

  it('rejects a scenario that does not restore state even when I/O counts stay identical', async () => {
    const missingRestoreLoad: Scenario = {
      name: 'unrestored load',
      setUpAsync: async (harness) => ({
        createInput: harness.createViewerContext,
        run: (viewerContext) =>
          BenchUserEntity.loader(viewerContext).loadByIDNullableAsync(MISSING_ID),
        verify: () => {},
      }),
    };
    await expect(measureScenarioAsync(missingRestoreLoad, null)).rejects.toThrow(
      'The state of "unrestored load" was not restored before running',
    );

    const populatedUpdate = scenarios.find(
      ({ name }) => name === 'update (cached email, populated cache)',
    )!;
    const unrestoredUpdate: Scenario = {
      name: populatedUpdate.name,
      setUpAsync: async (harness) => {
        const steps = await populatedUpdate.setUpAsync(harness);
        return { createInput: steps.createInput, run: steps.run, verify: steps.verify };
      },
    };
    await expect(measureScenarioAsync(unrestoredUpdate, null)).rejects.toThrow(
      'The state of "update (cached email, populated cache)" was not restored before running',
    );
  });

  it('fails when scenario verifiers receive corrupted map, SQL, or cache-invalidation results', async () => {
    const mixedBatch = scenarios.find(
      ({ name }) => name === 'loadMany (100 IDs, 50 cached, 25 missing)',
    )!;
    await expect(
      measureScenarioAsync(
        {
          name: mixedBatch.name,
          setUpAsync: async (harness) => {
            const steps = await mixedBatch.setUpAsync(harness);
            return {
              ...steps,
              run: async (input) => {
                const map = new Map(await steps.run(input));
                // Drop missing null entries so size no longer matches requested IDs
                for (const [id, user] of map) {
                  if (user === null) {
                    map.delete(id);
                  }
                }
                return map;
              },
            };
          },
        },
        null,
      ),
    ).rejects.toThrow();

    const sqlBuilder = scenarios.find(({ name }) => name === 'SQL builder (IN, ANY, COALESCE)')!;
    await expect(
      measureScenarioAsync(
        {
          name: sqlBuilder.name,
          setUpAsync: async (harness) => {
            const steps = await sqlBuilder.setUpAsync(harness);
            return {
              ...steps,
              run: (input) => {
                const res = steps.run(input);
                return { ...res, bindings: res.bindings.slice(0, -1) };
              },
            };
          },
        },
        null,
      ),
    ).rejects.toThrow();

    const populatedUpdate = scenarios.find(
      ({ name }) => name === 'update (cached email, populated cache)',
    )!;
    await expect(
      measureScenarioAsync(
        {
          name: populatedUpdate.name,
          setUpAsync: async (harness) => {
            const steps = await populatedUpdate.setUpAsync(harness);
            return {
              ...steps,
              run: async (input) => {
                const entity = await steps.run(input);
                harness.redis.store.set('stale-key', 'value');
                return entity;
              },
            };
          },
        },
        null,
      ),
    ).rejects.toThrow();
  });

  it('omits timing when immediate replies alter a scenario workload or cross-service order', async () => {
    const mixedCascade = scenarios.find(
      ({ name }) => name === 'delete (cascades to 5 rows, nulls 5)',
    )!;
    const result = await measureScenarioAsync(mixedCascade, 1);
    expect(result.timing).toBeNull();
    expect(result.postgres).toHaveLength(20);
  });

  it('restores state before every timed run without triggering a 1 GiB GC fallback allocation', async () => {
    let isRestored = false;
    const run = jest.fn(() => {
      const wasRestored = isRestored;
      isRestored = false;
      return wasRestored;
    });
    const originalUint8Array = globalThis.Uint8Array;
    const maxAllocatedBytes: number[] = [];
    const Uint8ArrayProxy = new Proxy(originalUint8Array, {
      construct(target, args, newTarget) {
        if (typeof args[0] === 'number') {
          maxAllocatedBytes.push(args[0]);
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    globalThis.Uint8Array = Uint8ArrayProxy;
    try {
      const { timing } = await measureScenarioAsync(
        {
          name: 'stateful',
          setUpAsync: async () => ({
            restoreState: () => {
              isRestored = true;
            },
            createInput: () => null,
            run,
            verify: () => {},
          }),
        },
        1,
      );
      expect(timing!.medianNs).toBeGreaterThan(0);
      expect(run.mock.results.every(({ value }) => value === true)).toBe(true);
      expect(maxAllocatedBytes.every((size) => size < 2 ** 30)).toBe(true);
    } finally {
      globalThis.Uint8Array = originalUint8Array;
    }
  });
});
