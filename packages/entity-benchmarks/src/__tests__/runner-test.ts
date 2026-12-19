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
      'loadByID (Redis miss)': ['MGET 1, SET 1', 'SELECT 1'],
      'loadByID (missing row)': ['MGET 1, SET 1', 'SELECT 0'],
      'loadMany (100 IDs, 50 cached)': ['MGET 100, SET 50', 'SELECT 50'],
      'loadMany (100 IDs, 50 cached, 25 missing)': ['MGET 100, 2× SET 25', 'SELECT 25'],
      'create (2 cached fields)': ['2× DEL 1', 'BEGIN, INSERT 1, SELECT 1, COMMIT'],
      'update (2 cached fields)': ['4× DEL 1', 'BEGIN, UPDATE 1, SELECT 1, COMMIT'],
      'delete (cascades to 10 rows)': [
        '12× DEL 1',
        'BEGIN, SELECT 10, SELECT 0, 11× DELETE 1, COMMIT',
      ],
      'delete (cascades to 5 rows, nulls 5)': [
        '17× DEL 1',
        'BEGIN, 2× SELECT 5, 6× DELETE 1, 5× UPDATE 1, 5× SELECT 1, COMMIT',
      ],
      'secondary cache (local hit)': ['—', '—'],
      'SQL builder (IN, ANY, COALESCE)': ['—', '—'],
    });
  });

  it('rejects a scenario that does not restore the state it changes', async () => {
    const scenario: Scenario = {
      name: 'unrestored load',
      setUpAsync: async (harness) => ({
        createInput: harness.createViewerContext,
        run: (viewerContext) =>
          BenchUserEntity.loader(viewerContext).loadByIDNullableAsync(MISSING_ID),
        verify: () => {},
      }),
    };
    await expect(measureScenarioAsync(scenario, null)).rejects.toThrow(
      'The I/O of "unrestored load" differs between runs',
    );
  });

  it('restores state before every timed run', async () => {
    let isRestored = false;
    const run = jest.fn(() => {
      const wasRestored = isRestored;
      isRestored = false;
      return wasRestored;
    });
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
  });
});
