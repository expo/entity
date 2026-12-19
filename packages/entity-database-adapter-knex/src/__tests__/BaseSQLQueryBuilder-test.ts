import { describe, expect, it } from '@jest/globals';

import type { EntityLoaderQuerySelectionModifiers } from '../AuthorizationResultBasedKnexEntityLoader.ts';
import { OrderByOrdering } from '../BasePostgresEntityDatabaseAdapter.ts';
import { BaseSQLQueryBuilder } from '../BaseSQLQueryBuilder.ts';
import { sql } from '../SQLOperator.ts';
import type { TestFields } from './fixtures/TestEntity.ts';

type Modifiers = EntityLoaderQuerySelectionModifiers<TestFields>;

class ModifiersQueryBuilder extends BaseSQLQueryBuilder<TestFields, keyof TestFields, Modifiers> {
  protected async executeInternalAsync(): Promise<readonly Modifiers[]> {
    return [this.getModifiers()];
  }
}

describe(BaseSQLQueryBuilder, () => {
  it('adds chained modifiers to the initial ones without changing the object passed in', async () => {
    const initialOrderBy = { fieldName: 'stringField', order: OrderByOrdering.ASCENDING } as const;
    const initialModifiers: Modifiers = { offset: 2, orderBy: [initialOrderBy] };

    const [modifiers] = await new ModifiersQueryBuilder(sql`TRUE`, initialModifiers)
      .limit(10)
      .orderBy('intField', OrderByOrdering.DESCENDING)
      .executeAsync();

    expect(modifiers).toEqual({
      offset: 2,
      limit: 10,
      orderBy: [initialOrderBy, { fieldName: 'intField', order: OrderByOrdering.DESCENDING }],
    });
    expect(initialModifiers).toEqual({ offset: 2, orderBy: [initialOrderBy] });
  });
});
