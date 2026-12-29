import { describe, expect, it, jest } from '@jest/globals';
import type { Knex } from 'knex';

import { PostgresEntityQueryContextProvider } from '../PostgresEntityQueryContextProvider.ts';

describe(PostgresEntityQueryContextProvider, () => {
  it('throws before invoking the nested scope when Knex enters the callback on a completed transaction', async () => {
    const provider = new PostgresEntityQueryContextProvider({} as Knex);
    const scope = jest.fn(async () => 'ok');
    const fakeOuterTrx = {
      transaction: async (callback: (trx: { isCompleted: () => boolean }) => Promise<unknown>) =>
        await callback({ isCompleted: () => true }),
    };

    const runner = provider['createNestedTransactionRunner']<string>(fakeOuterTrx);
    await expect(runner(scope)).rejects.toThrow(
      'The transaction ended before the nested operation could start.',
    );
    expect(scope).not.toHaveBeenCalled();
  });

  it('invokes the nested scope when Knex enters the callback on an active transaction', async () => {
    const provider = new PostgresEntityQueryContextProvider({} as Knex);
    const fakeInnerTrx = { isCompleted: () => false };
    const scope = jest.fn(async (trx: unknown) => {
      expect(trx).toBe(fakeInnerTrx);
      return 'ok';
    });
    const fakeOuterTrx = {
      transaction: async (callback: (trx: { isCompleted: () => boolean }) => Promise<unknown>) =>
        await callback(fakeInnerTrx),
    };

    const runner = provider['createNestedTransactionRunner']<string>(fakeOuterTrx);
    expect(await runner(scope)).toBe('ok');
    expect(scope).toHaveBeenCalledTimes(1);
  });
});
