import { EntityConfiguration, RuleEvaluationResult, StringField, UUIDField } from '@expo/entity';
import { createUnitTestEntityCompanionProvider } from '@expo/entity-testing-utils';
import { describe, expect, test } from '@jest/globals';
import { v4 as uuidv4 } from 'uuid';

import { InMemoryDatabaseAdapterProvider } from '../adapters/InMemoryDatabaseAdapter.ts';
import { AllowIfUserOwnerPrivacyRule } from '../entities/AllowIfUserOwnerPrivacyRule.ts';
import { NoteEntity } from '../entities/NoteEntity.ts';
import { UserViewerContext } from '../viewerContexts.ts';

describe(NoteEntity, () => {
  test('demonstrate usage of business logic test utilities', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const userId = uuidv4();
    const viewerContext = new UserViewerContext(companionProvider, userId);

    const createdEntityResult = await NoteEntity.creatorWithAuthorizationResults(viewerContext)
      .setField('userID', userId)
      .setField('body', 'image')
      .setField('title', 'page')
      .createAsync();
    expect(createdEntityResult.ok).toBe(true);

    const createdEntityResultImpersonate = await NoteEntity.creatorWithAuthorizationResults(
      viewerContext,
    )
      .setField('userID', uuidv4()) // a different user
      .setField('body', 'image')
      .setField('title', 'page')
      .createAsync();
    expect(createdEntityResultImpersonate.ok).toBe(false);
  });

  test('AllowIfUserOwnerPrivacyRule skips when owner field is null even for userID "null"', async () => {
    const companionProvider = createUnitTestEntityCompanionProvider();
    const viewerContext = new UserViewerContext(companionProvider, 'null');
    const rule = new AllowIfUserOwnerPrivacyRule<any, 'id', any>('ownerId');
    const fakeEntity = {
      getField: () => null,
    };

    const evaluation = await rule.evaluateAsync(
      viewerContext,
      {} as any,
      {} as any,
      fakeEntity as any,
    );
    expect(evaluation).toBe(RuleEvaluationResult.SKIP);
  });

  test('InMemoryDatabaseAdapter isolates rows across distinct table names', async () => {
    const provider = new InMemoryDatabaseAdapterProvider();
    const makeConfig = (
      tableName: string,
    ): EntityConfiguration<{ id: string; label: string }, 'id'> =>
      new EntityConfiguration<{ id: string; label: string }, 'id'>({
        idField: 'id',
        tableName,
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          label: new StringField({ columnName: 'label' }),
        },
        databaseAdapterFlavor: 'in-memory',
        cacheAdapterFlavor: 'in-memory',
      });

    const adapterA = provider.getDatabaseAdapter(makeConfig('table_a_isolated'));
    const adapterB = provider.getDatabaseAdapter(makeConfig('table_b_isolated'));
    const sharedId = uuidv4();
    const fakeQueryContext = { getQueryInterface: () => ({}) };
    await adapterA.insertAsync(fakeQueryContext as any, { id: sharedId, label: 'from-a' });

    const fromB = await adapterB['fetchManyWhereInternalAsync'](
      {},
      'table_b_isolated',
      ['id'],
      [[sharedId]],
    );
    expect(fromB).toEqual([]);
  });
});
