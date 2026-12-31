import type { FieldTransformerMap } from '@expo/entity';
import { EntityQueryContext } from '@expo/entity';
import { describe, expect, it } from '@jest/globals';
import { instance, mock } from 'ts-mockito';

import type {
  TableFieldMultiValueEqualityCondition,
  TableFieldSingleValueEqualityCondition,
  TableQuerySelectionModifiers,
} from '../BasePostgresEntityDatabaseAdapter.ts';
import { BasePostgresEntityDatabaseAdapter } from '../BasePostgresEntityDatabaseAdapter.ts';
import { sql } from '../SQLOperator.ts';
import type { TestFields } from './fixtures/TestEntity.ts';
import { testEntityConfiguration } from './fixtures/TestEntity.ts';

class TestEntityDatabaseAdapter extends BasePostgresEntityDatabaseAdapter<
  TestFields,
  'customIdField'
> {
  private readonly fetchResults: object[];
  private readonly fetchOneResult: object | null;
  private readonly insertResults: object[];
  private readonly updateResults: { updatedRowCount: number };
  private readonly fetchEqualityConditionResults: object[];
  private readonly fetchSQLFragmentResults: object[];
  private readonly deleteCount: number;
  public lastEqualityConditionQuerySelectionModifiers:
    | TableQuerySelectionModifiers<TestFields>
    | undefined;
  public lastSQLFragmentQuerySelectionModifiers:
    | TableQuerySelectionModifiers<TestFields>
    | undefined;

  constructor({
    fetchResults = [],
    fetchOneResult = null,
    insertResults = [],
    updateResults = { updatedRowCount: 0 },
    fetchEqualityConditionResults = [],
    fetchSQLFragmentResults = [],
    deleteCount = 0,
  }: {
    fetchResults?: object[];
    fetchOneResult?: object | null;
    insertResults?: object[];
    updateResults?: { updatedRowCount: number };
    fetchEqualityConditionResults?: object[];
    fetchSQLFragmentResults?: object[];
    deleteCount?: number;
  }) {
    super(testEntityConfiguration);
    this.fetchResults = fetchResults;
    this.fetchOneResult = fetchOneResult;
    this.insertResults = insertResults;
    this.updateResults = updateResults;
    this.fetchEqualityConditionResults = fetchEqualityConditionResults;
    this.fetchSQLFragmentResults = fetchSQLFragmentResults;
    this.deleteCount = deleteCount;
  }

  protected getFieldTransformerMap(): FieldTransformerMap {
    return new Map();
  }

  protected async fetchManyWhereInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _tableColumns: readonly string[],
    _tableTuples: (readonly any[])[],
  ): Promise<object[]> {
    return this.fetchResults;
  }

  protected async fetchOneWhereInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _tableColumns: readonly string[],
    _tableTuple: readonly any[],
  ): Promise<object | null> {
    return this.fetchOneResult;
  }

  protected async fetchManyBySQLFragmentInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _sqlFragment: any,
    querySelectionModifiers: TableQuerySelectionModifiers<TestFields>,
  ): Promise<object[]> {
    this.lastSQLFragmentQuerySelectionModifiers = querySelectionModifiers;
    return this.fetchSQLFragmentResults;
  }

  protected async fetchManyByFieldEqualityConjunctionInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _tableFieldSingleValueEqualityOperands: TableFieldSingleValueEqualityCondition[],
    _tableFieldMultiValueEqualityOperands: TableFieldMultiValueEqualityCondition[],
    querySelectionModifiers: TableQuerySelectionModifiers<TestFields>,
  ): Promise<object[]> {
    this.lastEqualityConditionQuerySelectionModifiers = querySelectionModifiers;
    return this.fetchEqualityConditionResults;
  }

  protected async countByFieldEqualityConjunctionInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _tableFieldSingleValueEqualityOperands: TableFieldSingleValueEqualityCondition[],
    _tableFieldMultiValueEqualityOperands: TableFieldMultiValueEqualityCondition[],
  ): Promise<number> {
    return 0;
  }

  protected async countBySQLFragmentInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _sqlFragment: any,
  ): Promise<number> {
    return 0;
  }

  protected async insertInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _object: object,
  ): Promise<object[]> {
    return this.insertResults;
  }

  protected async updateInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _tableIdField: string,
    _id: any,
    _object: object,
  ): Promise<{ updatedRowCount: number }> {
    return this.updateResults;
  }

  protected async deleteInternalAsync(
    _queryInterface: any,
    _tableName: string,
    _tableIdField: string,
    _id: any,
  ): Promise<{ deletedRowCount: number }> {
    return { deletedRowCount: this.deleteCount };
  }
}

describe(BasePostgresEntityDatabaseAdapter, () => {
  describe('get paginationMaxPageSize', () => {
    it('returns the default paginationMaxPageSize (undefined)', () => {
      const adapter = new TestEntityDatabaseAdapter({});
      expect(adapter.paginationMaxPageSize).toBe(undefined);
    });
  });

  describe('fetchManyByFieldEqualityConjunction', () => {
    it('transforms object', async () => {
      const queryContext = instance(mock(EntityQueryContext));
      const adapter = new TestEntityDatabaseAdapter({
        fetchEqualityConditionResults: [{ string_field: 'hello' }],
      });
      const results = await adapter.fetchManyByFieldEqualityConjunctionAsync(queryContext, [], {});
      expect(results).toEqual([{ stringField: 'hello' }]);
    });

    it('converts query selection modifiers including row locking modifiers', async () => {
      const queryContext = instance(mock(EntityQueryContext));
      const adapter = new TestEntityDatabaseAdapter({});
      await adapter.fetchManyByFieldEqualityConjunctionAsync(queryContext, [], {
        limit: 2,
        offset: 1,
        forUpdate: true,
        skipLocked: true,
      });
      expect(adapter.lastEqualityConditionQuerySelectionModifiers).toEqual({
        orderBy: undefined,
        limit: 2,
        offset: 1,
        forUpdate: true,
        forShare: undefined,
        skipLocked: true,
      });

      await adapter.fetchManyByFieldEqualityConjunctionAsync(queryContext, [], { forShare: true });
      expect(adapter.lastEqualityConditionQuerySelectionModifiers).toEqual({
        orderBy: undefined,
        limit: undefined,
        offset: undefined,
        forUpdate: undefined,
        forShare: true,
        skipLocked: undefined,
      });

      await adapter.fetchManyByFieldEqualityConjunctionAsync(queryContext, [], {});
      expect(adapter.lastEqualityConditionQuerySelectionModifiers).toEqual({
        orderBy: undefined,
        limit: undefined,
        offset: undefined,
        forUpdate: undefined,
        forShare: undefined,
        skipLocked: undefined,
      });
    });
  });

  describe('fetchManyBySQLFragmentAsync', () => {
    it('converts query selection modifiers including row locking modifiers', async () => {
      const queryContext = instance(mock(EntityQueryContext));
      const adapter = new TestEntityDatabaseAdapter({});
      await adapter.fetchManyBySQLFragmentAsync(queryContext, sql`TRUE`, {
        forShare: true,
        skipLocked: true,
      });
      expect(adapter.lastSQLFragmentQuerySelectionModifiers).toEqual({
        orderBy: undefined,
        limit: undefined,
        offset: undefined,
        forUpdate: undefined,
        forShare: true,
        skipLocked: true,
      });
    });
  });
});
