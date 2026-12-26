import { EntityCompanionProvider, ViewerContext } from '@expo/entity';
import { describe, expect, it } from '@jest/globals';

import { TestEntity } from '../__testfixtures__/TestEntity.ts';
import { createUnitTestPostgresEntityCompanionProvider } from '../createUnitTestPostgresEntityCompanionProvider.ts';

describe(createUnitTestPostgresEntityCompanionProvider, () => {
  it('creates a new EntityCompanionProvider', async () => {
    const companionProvider = createUnitTestPostgresEntityCompanionProvider();
    expect(companionProvider).toBeInstanceOf(EntityCompanionProvider);
    const viewerContext = new ViewerContext(companionProvider);
    await expect(TestEntity.creator(viewerContext).createAsync()).resolves.toBeInstanceOf(
      TestEntity,
    );
  });

  it('loads an entity by a Date field through the unit test Postgres provider', async () => {
    const companionProvider = createUnitTestPostgresEntityCompanionProvider();
    const viewerContext = new ViewerContext(companionProvider);
    const date = new Date('2025-02-03T04:05:06.789Z');

    const created = await TestEntity.creator(viewerContext)
      .setField('testIndexedField', 'h1')
      .setField('stringField', 'hello')
      .setField('intField', 5)
      .setField('dateField', date)
      .setField('nullableField', null)
      .createAsync();

    const loaded = await TestEntity.loader(viewerContext).loadManyByFieldEqualingAsync(
      'dateField',
      new Date(date),
    );
    expect(loaded.map((entity) => entity.getID())).toEqual([created.getID()]);
  });
});
