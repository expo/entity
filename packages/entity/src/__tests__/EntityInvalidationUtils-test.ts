import { describe, expect, it } from '@jest/globals';
import { anything, capture, instance, mock, verify } from 'ts-mockito';

import { EntityConfiguration } from '../EntityConfiguration.ts';
import { DateField, FloatField, StringField, UUIDField } from '../EntityFields.ts';
import { EntityInvalidationUtils } from '../EntityInvalidationUtils.ts';
import type { EntityTransactionalQueryContext } from '../EntityQueryContext.ts';
import type { ReadonlyEntity } from '../ReadonlyEntity.ts';
import type { ViewerContext } from '../ViewerContext.ts';
import type { EntityDataManager } from '../internal/EntityDataManager.ts';
import { NoOpEntityMetricsAdapter } from '../metrics/NoOpEntityMetricsAdapter.ts';

type TestFields = {
  id: string;
  name: string;
  team: string;
  score: number;
  updatedAt: Date;
  nickname: string | null;
  bio?: string | undefined;
};

const entityConfiguration = new EntityConfiguration<TestFields, 'id'>({
  idField: 'id',
  tableName: 'test_table',
  schema: {
    id: new UUIDField({ columnName: 'id', cache: true }),
    name: new StringField({ columnName: 'name' }),
    team: new StringField({ columnName: 'team' }),
    score: new FloatField({ columnName: 'score' }),
    updatedAt: new DateField({ columnName: 'updated_at' }),
    nickname: new StringField({ columnName: 'nickname' }),
    bio: new StringField({ columnName: 'bio' }),
  },
  compositeFieldDefinitions: [
    { compositeField: ['id', 'team'], cache: true },
    { compositeField: ['name', 'team'], cache: true },
    { compositeField: ['score', 'team'], cache: true },
  ],
  databaseAdapterFlavor: 'postgres',
  cacheAdapterFlavor: 'redis',
});

describe(EntityInvalidationUtils, () => {
  const createUtils = (): {
    dataManagerMock: EntityDataManager<TestFields, 'id'>;
    invalidationUtils: EntityInvalidationUtils<
      TestFields,
      'id',
      ViewerContext,
      ReadonlyEntity<TestFields, 'id', ViewerContext, keyof TestFields>,
      keyof TestFields
    >;
  } => {
    const dataManagerMock = mock<EntityDataManager<TestFields, 'id'>>();
    const invalidationUtils = new EntityInvalidationUtils<
      TestFields,
      'id',
      ViewerContext,
      ReadonlyEntity<TestFields, 'id', ViewerContext, keyof TestFields>,
      keyof TestFields
    >(entityConfiguration, instance(dataManagerMock), new NoOpEntityMetricsAdapter());
    return { dataManagerMock, invalidationUtils };
  };

  it('deduplicates repeated single and composite pairs across multiple field versions in one call', async () => {
    const { dataManagerMock, invalidationUtils } = createUtils();
    const t0 = new Date(1000);
    const base: TestFields = {
      id: '1',
      name: 'old',
      team: 'x',
      score: 0,
      updatedAt: t0,
      nickname: null,
      bio: undefined,
    };

    await invalidationUtils.invalidateFieldsAsync(
      base,
      { ...base, name: 'new', updatedAt: new Date(1000), nickname: 'nick' },
      { ...base, score: NaN },
      { ...base, score: NaN },
      base,
    );

    verify(dataManagerMock.invalidateKeyValuePairsAsync(anything())).once();
    const [pairs] = capture(dataManagerMock.invalidateKeyValuePairsAsync).last();
    expect(pairs.map(([key, value]) => [String(key), value.serialize()])).toEqual([
      ['SingleField(id)', '1'],
      ['SingleField(name)', 'old'],
      ['SingleField(team)', 'x'],
      ['SingleField(score)', 0],
      ['SingleField(updatedAt)', '\0D:1000'],
      ['CompositeField(id,team)', '[["id","1"],["team","x"]]'],
      ['CompositeField(name,team)', '[["name","old"],["team","x"]]'],
      ['CompositeField(score,team)', '[["score",0],["team","x"]]'],
      ['SingleField(name)', 'new'],
      ['SingleField(nickname)', 'nick'],
      ['CompositeField(name,team)', '[["name","new"],["team","x"]]'],
      ['SingleField(score)', NaN],
      ['CompositeField(score,team)', '[["score",null],["team","x"]]'],
    ]);
  });

  it('deduplicates multiple versions and omits excluded versions for transactional invalidation', () => {
    const { dataManagerMock, invalidationUtils } = createUtils();
    const queryContext = instance(mock<EntityTransactionalQueryContext>());
    const base: TestFields = {
      id: '1',
      name: 'old',
      team: 'x',
      score: 1,
      updatedAt: new Date(1000),
      nickname: null,
    };

    invalidationUtils.invalidateFieldsForTransaction(queryContext, base, { ...base, name: 'new' });

    verify(dataManagerMock.invalidateKeyValuePairsForTransaction(queryContext, anything())).once();
    const [, firstPairs] = capture(dataManagerMock.invalidateKeyValuePairsForTransaction).last();
    expect(firstPairs.map(([key, value]) => [String(key), value.serialize()])).toEqual([
      ['SingleField(id)', '1'],
      ['SingleField(name)', 'old'],
      ['SingleField(team)', 'x'],
      ['SingleField(score)', 1],
      ['SingleField(updatedAt)', '\0D:1000'],
      ['CompositeField(id,team)', '[["id","1"],["team","x"]]'],
      ['CompositeField(name,team)', '[["name","old"],["team","x"]]'],
      ['CompositeField(score,team)', '[["score",1],["team","x"]]'],
      ['SingleField(name)', 'new'],
      ['CompositeField(name,team)', '[["name","new"],["team","x"]]'],
    ]);

    const plainToken = Buffer.from([1]);
    const customToken = Object.assign(Buffer.from([1]), { toString: () => 'Ag==' });
    const proxiedToken = new Proxy(plainToken, {
      get(target, prop, receiver) {
        if (prop === 'toString') {
          return target.toString.bind(target);
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    invalidationUtils.invalidateFieldsListForTransaction(
      queryContext,
      [
        {
          ...base,
          name: 'newer',
          updatedAt: new Date(1000),
          token: customToken,
          excludedToken: proxiedToken,
        } as TestFields,
        {
          ...base,
          name: 'newer',
          updatedAt: new Date(1000),
          token: plainToken,
          excludedToken: proxiedToken,
        } as TestFields,
      ],
      [{ ...base, excludedToken: plainToken } as TestFields],
    );

    const [, excludedPairs] = capture(dataManagerMock.invalidateKeyValuePairsForTransaction).last();
    expect(excludedPairs.map(([key, value]) => [String(key), value.serialize()])).toEqual([
      ['SingleField(name)', 'newer'],
      ['SingleField(token)', '\0B:Ag=='],
      ['CompositeField(name,team)', '[["name","newer"],["team","x"]]'],
      ['SingleField(token)', '\0B:AQ=='],
    ]);
  });

  it('retains pairs instead of aborting when field value serialization throws during deduplication', async () => {
    const { dataManagerMock, invalidationUtils } = createUtils();
    const proxiedDate = new Proxy(new Date(2000), {});
    const base: TestFields = {
      id: '1',
      name: 'old',
      team: 'x',
      score: 1,
      updatedAt: new Date(1000),
      nickname: null,
    };

    await invalidationUtils.invalidateFieldsAsync(base, {
      ...base,
      id: '2',
      updatedAt: proxiedDate,
    });

    const [pairs] = capture(dataManagerMock.invalidateKeyValuePairsAsync).last();
    expect(
      pairs.some(([key, value]) => String(key) === 'SingleField(id)' && value.serialize() === '2'),
    ).toBe(true);
    expect(
      pairs.some(
        ([key, value]) =>
          String(key) === 'SingleField(updatedAt)' &&
          'fieldValue' in value &&
          value.fieldValue === proxiedDate,
      ),
    ).toBe(true);
  });

  it('reads reloadAfterCreate, canReuseReturnedID, and delegates runWithInsertedRowAsync using classEntityConfiguration', async () => {
    class NonReusableIDField extends StringField<true> {
      override readonly canReuseReturnedID = false;
    }
    const classConfig = new EntityConfiguration<TestFields, 'name'>({
      idField: 'name',
      tableName: 'test_table',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        name: new StringField({ columnName: 'name', cache: true }),
        team: new StringField({ columnName: 'team' }),
        score: new FloatField({ columnName: 'score' }),
        updatedAt: new DateField({ columnName: 'updated_at' }),
        nickname: new StringField({ columnName: 'nickname' }),
        bio: new StringField({ columnName: 'bio' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
      reloadAfterCreate: true,
    });
    const nonReusableIDConfig = new EntityConfiguration<TestFields, 'name'>({
      idField: 'name',
      tableName: 'test_table',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
        name: new NonReusableIDField({ columnName: 'name', cache: true }),
        team: new StringField({ columnName: 'team' }),
        score: new FloatField({ columnName: 'score' }),
        updatedAt: new DateField({ columnName: 'updated_at' }),
        nickname: new StringField({ columnName: 'nickname' }),
        bio: new StringField({ columnName: 'bio' }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const dataManagerMock = mock<EntityDataManager<TestFields, any>>();
    const invalidationUtils = new EntityInvalidationUtils<
      TestFields,
      'name',
      ViewerContext,
      ReadonlyEntity<TestFields, 'name', ViewerContext, keyof TestFields>,
      keyof TestFields
    >(
      entityConfiguration as unknown as EntityConfiguration<TestFields, 'name'>,
      instance(dataManagerMock),
      new NoOpEntityMetricsAdapter(),
      classConfig,
    );
    const nonReusableIDUtils = new EntityInvalidationUtils<
      TestFields,
      'name',
      ViewerContext,
      ReadonlyEntity<TestFields, 'name', ViewerContext, keyof TestFields>,
      keyof TestFields
    >(
      entityConfiguration as unknown as EntityConfiguration<TestFields, 'name'>,
      instance(dataManagerMock),
      new NoOpEntityMetricsAdapter(),
      nonReusableIDConfig,
    );
    const defaultUtils = createUtils().invalidationUtils;
    expect(defaultUtils.shouldReloadAfterCreate()).toBe(false);
    expect(invalidationUtils.shouldReloadAfterCreate()).toBe(true);
    expect(nonReusableIDUtils.shouldReloadAfterCreate()).toBe(true);

    // Coordinator field declining ID reuse or omitting the class's ID field fails closed
    const nonReusableCoordinatorUtils = new EntityInvalidationUtils<
      TestFields,
      'name',
      ViewerContext,
      ReadonlyEntity<TestFields, 'name', ViewerContext, keyof TestFields>,
      keyof TestFields
    >(
      nonReusableIDConfig,
      instance(dataManagerMock),
      new NoOpEntityMetricsAdapter(),
      new EntityConfiguration<TestFields, 'name'>({
        idField: 'name',
        tableName: 'test_table',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          name: new StringField({ columnName: 'name', cache: true }),
          team: new StringField({ columnName: 'team' }),
          score: new FloatField({ columnName: 'score' }),
          updatedAt: new DateField({ columnName: 'updated_at' }),
          nickname: new StringField({ columnName: 'nickname' }),
          bio: new StringField({ columnName: 'bio' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
    );
    expect(nonReusableCoordinatorUtils.shouldReloadAfterCreate()).toBe(true);

    const omittingCoordinatorConfig = new EntityConfiguration<{ id: string }, 'id'>({
      idField: 'id',
      tableName: 'test_table',
      schema: {
        id: new UUIDField({ columnName: 'id', cache: true }),
      },
      databaseAdapterFlavor: 'postgres',
      cacheAdapterFlavor: 'redis',
    });
    const missingCoordinatorFieldUtils = new EntityInvalidationUtils<
      TestFields,
      'name',
      ViewerContext,
      ReadonlyEntity<TestFields, 'name', ViewerContext, keyof TestFields>,
      keyof TestFields
    >(
      omittingCoordinatorConfig as unknown as EntityConfiguration<TestFields, 'name'>,
      instance(dataManagerMock),
      new NoOpEntityMetricsAdapter(),
      new EntityConfiguration<TestFields, 'name'>({
        idField: 'name',
        tableName: 'test_table',
        schema: {
          id: new UUIDField({ columnName: 'id', cache: true }),
          name: new StringField({ columnName: 'name', cache: true }),
          team: new StringField({ columnName: 'team' }),
          score: new FloatField({ columnName: 'score' }),
          updatedAt: new DateField({ columnName: 'updated_at' }),
          nickname: new StringField({ columnName: 'nickname' }),
          bio: new StringField({ columnName: 'bio' }),
        },
        databaseAdapterFlavor: 'postgres',
        cacheAdapterFlavor: 'redis',
      }),
    );
    expect(missingCoordinatorFieldUtils.shouldReloadAfterCreate()).toBe(true);

    const queryContext = instance(mock<EntityTransactionalQueryContext>());
    const row: TestFields = {
      id: '1',
      name: 'alice',
      team: 'x',
      score: 1,
      updatedAt: new Date(1000),
      nickname: null,
    };
    const fn = async (): Promise<string> => 'done';
    await invalidationUtils.runWithInsertedRowAsync(queryContext, 'alice', row, 7, fn);
    verify(
      dataManagerMock.runWithInsertedRowAsync(queryContext, 'name', 'alice', row, 7, fn),
    ).once();
    invalidationUtils.clearNonIDTransactionalDataLoaders(queryContext, true);
    verify(dataManagerMock.clearNonIDTransactionalDataLoaders(queryContext, 'name')).once();
  });
});
