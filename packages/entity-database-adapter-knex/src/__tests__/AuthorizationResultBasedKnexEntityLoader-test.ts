import type {
  EntityPrivacyPolicyEvaluationContext,
  EntityQueryContext,
  IEntityMetricsAdapter,
} from '@expo/entity';
import {
  enforceResultsAsync,
  EntityConstructionUtils,
  EntityNotFoundError,
  ViewerContext,
} from '@expo/entity';
import { describe, expect, it } from '@jest/globals';
import { anyOfClass, anything, deepEqual, instance, mock, spy, verify, when } from 'ts-mockito';
import { v4 as uuidv4 } from 'uuid';

import { AuthorizationResultBasedKnexEntityLoader } from '../AuthorizationResultBasedKnexEntityLoader.ts';
import { OrderByOrdering } from '../BasePostgresEntityDatabaseAdapter.ts';
import { PaginationStrategy } from '../PaginationStrategy.ts';
import { sql } from '../SQLOperator.ts';
import type { PostgresDateIDTestEntityFields } from '../__testfixtures__/PostgresDateIDTestEntity.ts';
import {
  PostgresDateIDTestEntity,
  postgresDateIDTestEntityConfiguration,
  PostgresDateIDTestEntityPrivacyPolicy,
} from '../__testfixtures__/PostgresDateIDTestEntity.ts';
import { EntityKnexDataManager } from '../internal/EntityKnexDataManager.ts';
import type { TestFields } from './fixtures/TestEntity.ts';
import {
  TestEntity,
  testEntityConfiguration,
  TestEntityPrivacyPolicy,
} from './fixtures/TestEntity.ts';
import type { TestPaginationFields } from './fixtures/TestPaginationEntity.ts';
import {
  TestPaginationEntity,
  testPaginationEntityConfiguration,
  TestPaginationPrivacyPolicy,
} from './fixtures/TestPaginationEntity.ts';

describe(AuthorizationResultBasedKnexEntityLoader, () => {
  it('loads entities with loadManyByFieldEqualityConjunction', async () => {
    const privacyPolicy = new TestEntityPrivacyPolicy();
    const spiedPrivacyPolicy = spy(privacyPolicy);
    const viewerContext = instance(mock(ViewerContext));
    const privacyPolicyEvaluationContext =
      instance(
        mock<
          EntityPrivacyPolicyEvaluationContext<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity
          >
        >(),
      );
    const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
    const queryContext = instance(mock<EntityQueryContext>());

    const knexDataManagerMock =
      mock<EntityKnexDataManager<TestFields, 'customIdField'>>(EntityKnexDataManager);

    const id1 = uuidv4();
    const id2 = uuidv4();
    when(
      knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
        queryContext,
        anything(),
        anything(),
      ),
    ).thenResolve([
      {
        customIdField: id1,
        stringField: 'huh',
        intField: 4,
        testIndexedField: '4',
        dateField: new Date(),
        nullableField: null,
      },
      {
        customIdField: id2,
        stringField: 'huh',
        intField: 4,
        testIndexedField: '5',
        dateField: new Date(),
        nullableField: null,
      },
    ]);

    const constructionUtils = new EntityConstructionUtils(
      viewerContext,
      queryContext,
      privacyPolicyEvaluationContext,
      testEntityConfiguration,
      TestEntity,
      /* entitySelectedFields */ undefined,
      privacyPolicy,
      metricsAdapter,
    );
    const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
      queryContext,
      testEntityConfiguration,
      TestEntity,
      instance(knexDataManagerMock),
      metricsAdapter,
      constructionUtils,
    );
    const entityResults = await enforceResultsAsync(
      knexEntityLoader.loadManyByFieldEqualityConjunctionAsync([
        {
          fieldName: 'stringField',
          fieldValue: 'huh',
        },
        {
          fieldName: 'intField',
          fieldValues: [4],
        },
      ]),
    );
    expect(entityResults).toHaveLength(2);
    verify(
      spiedPrivacyPolicy.authorizeReadAsync(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        anyOfClass(TestEntity),
        anything(),
      ),
    ).twice();

    await expect(
      knexEntityLoader.loadManyByFieldEqualityConjunctionAsync([
        { fieldName: 'customIdField', fieldValue: 'not-a-uuid' },
      ]),
    ).rejects.toThrow('Entity field not valid: TestEntity (customIdField = not-a-uuid)');
  });

  it('loads entities with loadFirstByFieldEqualityConjunction', async () => {
    const privacyPolicy = new TestEntityPrivacyPolicy();
    const spiedPrivacyPolicy = spy(privacyPolicy);
    const viewerContext = instance(mock(ViewerContext));
    const privacyPolicyEvaluationContext =
      instance(
        mock<
          EntityPrivacyPolicyEvaluationContext<
            TestFields,
            'customIdField',
            ViewerContext,
            TestEntity
          >
        >(),
      );
    const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
    const queryContext = instance(mock<EntityQueryContext>());

    const knexDataManagerMock =
      mock<EntityKnexDataManager<TestFields, 'customIdField'>>(EntityKnexDataManager);
    when(
      knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
        queryContext,
        anything(),
        anything(),
      ),
    ).thenResolve([
      {
        customIdField: 'id',
        stringField: 'huh',
        intField: 4,
        testIndexedField: '5',
        dateField: new Date(),
        nullableField: null,
      },
    ]);

    const constructionUtils = new EntityConstructionUtils(
      viewerContext,
      queryContext,
      privacyPolicyEvaluationContext,
      testEntityConfiguration,
      TestEntity,
      /* entitySelectedFields */ undefined,
      privacyPolicy,
      metricsAdapter,
    );
    const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
      queryContext,
      testEntityConfiguration,
      TestEntity,
      instance(knexDataManagerMock),
      metricsAdapter,
      constructionUtils,
    );
    const result = await knexEntityLoader.loadFirstByFieldEqualityConjunctionAsync(
      [
        {
          fieldName: 'stringField',
          fieldValue: 'huh',
        },
        {
          fieldName: 'intField',
          fieldValue: 4,
        },
      ],
      { orderBy: [{ fieldName: 'testIndexedField', order: OrderByOrdering.DESCENDING }] },
    );
    expect(result).not.toBeNull();
    expect(result!.ok).toBe(true);

    const resultEntity = result?.enforceValue();
    expect(resultEntity).toBeInstanceOf(TestEntity);
    expect(resultEntity!.getField('testIndexedField')).toEqual('5');

    verify(
      spiedPrivacyPolicy.authorizeReadAsync(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        anyOfClass(TestEntity),
        anything(),
      ),
    ).once();
  });

  describe('loads entities with loadManyBySQL', () => {
    it('returns entities with authorization results', async () => {
      const privacyPolicy = new TestEntityPrivacyPolicy();
      const spiedPrivacyPolicy = spy(privacyPolicy);
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestFields, 'customIdField'>>(EntityKnexDataManager);

      const id1 = uuidv4();
      const id2 = uuidv4();
      when(
        knexDataManagerMock.loadManyBySQLFragmentAsync(queryContext, anything(), anything()),
      ).thenResolve([
        {
          customIdField: id1,
          stringField: 'test1',
          intField: 1,
          testIndexedField: '1',
          dateField: new Date(),
          nullableField: null,
        },
        {
          customIdField: id2,
          stringField: 'test2',
          intField: 2,
          testIndexedField: '2',
          dateField: new Date(),
          nullableField: null,
        },
      ]);

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testEntityConfiguration,
        TestEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testEntityConfiguration,
        TestEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const queryBuilder = knexEntityLoader.loadManyBySQL(sql`intField > ${0}`);
      const results = await queryBuilder.executeAsync();

      expect(results).toHaveLength(2);
      expect(results[0]!.ok).toBe(true);
      expect(results[1]!.ok).toBe(true);

      const entity1 = results[0]!.enforceValue();
      const entity2 = results[1]!.enforceValue();
      expect(entity1.getField('stringField')).toEqual('test1');
      expect(entity2.getField('stringField')).toEqual('test2');

      verify(
        spiedPrivacyPolicy.authorizeReadAsync(
          viewerContext,
          queryContext,
          privacyPolicyEvaluationContext,
          anyOfClass(TestEntity),
          anything(),
        ),
      ).twice();
    });

    it('supports chaining query builder methods', async () => {
      const privacyPolicy = new TestEntityPrivacyPolicy();
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestFields, 'customIdField'>>(EntityKnexDataManager);

      when(
        knexDataManagerMock.loadManyBySQLFragmentAsync(queryContext, anything(), anything()),
      ).thenCall(async (_context, _fragment, modifiers) => {
        // Verify the modifiers are passed correctly
        expect(modifiers?.limit).toEqual(5);
        expect(modifiers?.orderBy).toEqual([
          { fieldName: 'intField', order: OrderByOrdering.DESCENDING },
        ]);
        return [
          {
            customIdField: uuidv4(),
            stringField: 'result',
            intField: 10,
            testIndexedField: '1',
            dateField: new Date(),
            nullableField: null,
          },
        ];
      });

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testEntityConfiguration,
        TestEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testEntityConfiguration,
        TestEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const results = await knexEntityLoader
        .loadManyBySQL(sql`status = ${'active'}`)
        .orderBy('intField', OrderByOrdering.DESCENDING)
        .limit(5)
        .executeAsync();

      expect(results).toHaveLength(1);
      expect(results[0]!.ok).toBe(true);
    });
  });

  describe('loads entities with loadPageAsync', () => {
    it('returns paginated entities with forward pagination', async () => {
      const privacyPolicy = new TestEntityPrivacyPolicy();
      const spiedPrivacyPolicy = spy(privacyPolicy);
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestFields, 'customIdField'>>(EntityKnexDataManager);

      const id1 = uuidv4();
      const id2 = uuidv4();
      when(knexDataManagerMock.loadPageAsync(queryContext, anything())).thenResolve({
        edges: [
          {
            cursor: 'cursor1',
            node: {
              customIdField: id1,
              stringField: 'page1',
              intField: 1,
              testIndexedField: '1',
              dateField: new Date(),
              nullableField: null,
            },
          },
          {
            cursor: 'cursor2',
            node: {
              customIdField: id2,
              stringField: 'page2',
              intField: 2,
              testIndexedField: '2',
              dateField: new Date(),
              nullableField: null,
            },
          },
        ],
        pageInfo: {
          hasNextPage: true,
          hasPreviousPage: false,
          startCursor: 'cursor1',
          endCursor: 'cursor2',
        },
      });

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testEntityConfiguration,
        TestEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testEntityConfiguration,
        TestEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const connection = await knexEntityLoader.loadPageAsync({
        first: 10,
        where: sql`intField > ${0}`,
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'intField', order: OrderByOrdering.ASCENDING }],
        },
      });

      expect(connection.edges).toHaveLength(2);
      expect(connection.edges[0]!.cursor).toEqual('cursor1');
      expect(connection.edges[0]!.node.getField('stringField')).toEqual('page1');
      expect(connection.edges[1]!.cursor).toEqual('cursor2');
      expect(connection.edges[1]!.node.getField('stringField')).toEqual('page2');

      expect(connection.pageInfo).toEqual({
        hasNextPage: true,
        hasPreviousPage: false,
        startCursor: 'cursor1',
        endCursor: 'cursor2',
      });

      verify(
        spiedPrivacyPolicy.authorizeReadAsync(
          viewerContext,
          queryContext,
          privacyPolicyEvaluationContext,
          anyOfClass(TestEntity),
          anything(),
        ),
      ).twice();
    });

    it('filters out entities that fail authorization', async () => {
      const privacyPolicy = new TestPaginationPrivacyPolicy();
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestPaginationFields,
              'id',
              ViewerContext,
              TestPaginationEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestPaginationFields, 'id'>>(EntityKnexDataManager);

      const id1 = uuidv4();
      const id2 = uuidv4();
      const id3 = uuidv4();
      when(knexDataManagerMock.loadPageAsync(queryContext, anything())).thenResolve({
        edges: [
          {
            cursor: 'cursor1',
            node: {
              id: id1,
              name: 'Entity 1',
              status: 'active',
              createdAt: new Date('2024-01-01'),
              score: 100,
            },
          },
          {
            cursor: 'cursor2',
            node: {
              id: id2,
              name: 'Entity 2',
              status: 'unauthorized', // This will fail authorization
              createdAt: new Date('2024-01-02'),
              score: 200,
            },
          },
          {
            cursor: 'cursor3',
            node: {
              id: id3,
              name: 'Entity 3',
              status: 'active',
              createdAt: new Date('2024-01-03'),
              score: 300,
            },
          },
        ],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: false,
          startCursor: 'cursor1',
          endCursor: 'cursor3',
        },
      });

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const connection = await knexEntityLoader.loadPageAsync({
        first: 10,
        where: sql`score > ${0}`,
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'createdAt', order: OrderByOrdering.ASCENDING }],
        },
      });

      // Should only have 2 entities (unauthorized one filtered out)
      expect(connection.edges).toHaveLength(2);
      expect(connection.edges[0]!.node.getField('name')).toEqual('Entity 1');
      expect(connection.edges[1]!.node.getField('name')).toEqual('Entity 3');

      // Cursors should be maintained from successful entities only
      expect(connection.edges[0]!.cursor).toEqual('cursor1');
      expect(connection.edges[1]!.cursor).toEqual('cursor3');

      expect(connection.pageInfo).toEqual({
        hasNextPage: false,
        hasPreviousPage: false,
        startCursor: 'cursor1',
        endCursor: 'cursor3',
      });
    });

    it('supports backward pagination with last/before', async () => {
      const privacyPolicy = new TestEntityPrivacyPolicy();
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestFields, 'customIdField'>>(EntityKnexDataManager);

      when(knexDataManagerMock.loadPageAsync(queryContext, anything())).thenResolve({
        edges: [
          {
            cursor: 'cursor5',
            node: {
              customIdField: uuidv4(),
              stringField: 'item5',
              intField: 5,
              testIndexedField: '5',
              dateField: new Date(),
              nullableField: null,
            },
          },
        ],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: true,
          startCursor: 'cursor5',
          endCursor: 'cursor5',
        },
      });

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testEntityConfiguration,
        TestEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testEntityConfiguration,
        TestEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const connection = await knexEntityLoader.loadPageAsync({
        last: 5,
        before: 'someCursor',
        pagination: {
          strategy: PaginationStrategy.STANDARD,
          orderBy: [{ fieldName: 'intField', order: OrderByOrdering.ASCENDING }],
        },
      });

      expect(connection.edges).toHaveLength(1);
      expect(connection.pageInfo.hasPreviousPage).toBe(true);
      expect(connection.pageInfo.hasNextPage).toBe(false);
    });
  });

  describe('loads entities with loadPageAsync (search)', () => {
    it('performs ILIKE search and filters unauthorized entities', async () => {
      const privacyPolicy = new TestPaginationPrivacyPolicy();
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestPaginationFields,
              'id',
              ViewerContext,
              TestPaginationEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestPaginationFields, 'id'>>(EntityKnexDataManager);

      const id1 = uuidv4();
      const id2 = uuidv4();
      const id3 = uuidv4();

      // Mock data manager to return 3 entities from search
      when(knexDataManagerMock.loadPageAsync(queryContext, anything())).thenResolve({
        edges: [
          {
            cursor: 'cursor1',
            node: {
              id: id1,
              name: 'Alice Johnson',
              status: 'active',
              createdAt: new Date(),
              score: 1,
            },
          },
          {
            cursor: 'cursor2',
            node: {
              id: id2,
              name: 'Bob Johnson',
              status: 'unauthorized', // This will fail authorization per TestPaginationPrivacyPolicy
              createdAt: new Date(),
              score: 2,
            },
          },
          {
            cursor: 'cursor3',
            node: {
              id: id3,
              name: 'Charlie Johnson',
              status: 'active',
              createdAt: new Date(),
              score: 3,
            },
          },
        ],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: false,
          startCursor: 'cursor1',
          endCursor: 'cursor3',
        },
      });

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const connection = await knexEntityLoader.loadPageAsync({
        first: 10,
        pagination: {
          strategy: PaginationStrategy.ILIKE_SEARCH,
          term: 'Johnson',
          fields: ['name'],
        },
      });

      // Should only have 2 edges (Bob was filtered out)
      expect(connection.edges).toHaveLength(2);
      expect(connection.edges[0]?.node.getField('id')).toBe(id1);
      expect(connection.edges[0]?.node.getField('name')).toBe('Alice Johnson');
      expect(connection.edges[1]?.node.getField('id')).toBe(id3);
      expect(connection.edges[1]?.node.getField('name')).toBe('Charlie Johnson');

      // Cursors should be updated to reflect only authorized entities
      expect(connection.pageInfo.startCursor).toBe('cursor1');
      expect(connection.pageInfo.endCursor).toBe('cursor3');
    });

    it('performs TRIGRAM search with cursor pagination', async () => {
      const privacyPolicy = new TestPaginationPrivacyPolicy();
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestPaginationFields,
              'id',
              ViewerContext,
              TestPaginationEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestPaginationFields, 'id'>>(EntityKnexDataManager);

      const id1 = uuidv4();
      const id2 = uuidv4();

      // Mock first page of TRIGRAM search results
      when(knexDataManagerMock.loadPageAsync(queryContext, anything())).thenResolve({
        edges: [
          {
            cursor: 'cursor1',
            node: {
              id: id1,
              name: 'Johnson', // Exact match
              status: 'active',
              createdAt: new Date(),
              score: 1,
            },
          },
          {
            cursor: 'cursor2',
            node: {
              id: id2,
              name: 'Jonson', // Similar match
              status: 'active',
              createdAt: new Date(),
              score: 2,
            },
          },
        ],
        pageInfo: {
          hasNextPage: true,
          hasPreviousPage: false,
          startCursor: 'cursor1',
          endCursor: 'cursor2',
        },
      });

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const connection = await knexEntityLoader.loadPageAsync({
        first: 2,
        after: 'someCursor',
        pagination: {
          strategy: PaginationStrategy.TRIGRAM_SEARCH,
          term: 'Johnson',
          fields: ['name'],
          threshold: 0.3,
          extraOrderByFields: ['score'],
        },
      });

      expect(connection.edges).toHaveLength(2);
      expect(connection.edges[0]?.node.getField('name')).toBe('Johnson');
      expect(connection.edges[1]?.node.getField('name')).toBe('Jonson');
      expect(connection.pageInfo.hasNextPage).toBe(true);
    });

    it('handles backward pagination with search', async () => {
      const privacyPolicy = new TestPaginationPrivacyPolicy();
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestPaginationFields,
              'id',
              ViewerContext,
              TestPaginationEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestPaginationFields, 'id'>>(EntityKnexDataManager);

      const id1 = uuidv4();
      const id2 = uuidv4();

      // Mock backward pagination results
      when(knexDataManagerMock.loadPageAsync(queryContext, anything())).thenResolve({
        edges: [
          {
            cursor: 'cursor1',
            node: {
              id: id1,
              name: 'Charlie Smith',
              status: 'active',
              createdAt: new Date(),
              score: 3,
            },
          },
          {
            cursor: 'cursor2',
            node: {
              id: id2,
              name: 'David Smith',
              status: 'active',
              createdAt: new Date(),
              score: 4,
            },
          },
        ],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: true,
          startCursor: 'cursor1',
          endCursor: 'cursor2',
        },
      });

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const connection = await knexEntityLoader.loadPageAsync({
        last: 2,
        before: 'someCursor',
        pagination: {
          strategy: PaginationStrategy.ILIKE_SEARCH,
          term: 'Smith',
          fields: ['name'],
        },
      });

      expect(connection.edges).toHaveLength(2);
      expect(connection.pageInfo.hasPreviousPage).toBe(true);
      expect(connection.pageInfo.hasNextPage).toBe(false);
    });

    it('handles empty search results', async () => {
      const privacyPolicy = new TestPaginationPrivacyPolicy();
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestPaginationFields,
              'id',
              ViewerContext,
              TestPaginationEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestPaginationFields, 'id'>>(EntityKnexDataManager);

      // Mock empty search results
      when(knexDataManagerMock.loadPageAsync(queryContext, anything())).thenResolve({
        edges: [],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: false,
          startCursor: null,
          endCursor: null,
        },
      });

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const connection = await knexEntityLoader.loadPageAsync({
        first: 10,
        pagination: {
          strategy: PaginationStrategy.ILIKE_SEARCH,
          term: 'NonexistentTerm',
          fields: ['name'],
        },
      });

      expect(connection.edges).toHaveLength(0);
      expect(connection.pageInfo.startCursor).toBeNull();
      expect(connection.pageInfo.endCursor).toBeNull();
    });

    it('handles all entities failing authorization', async () => {
      const privacyPolicy = new TestPaginationPrivacyPolicy();
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestPaginationFields,
              'id',
              ViewerContext,
              TestPaginationEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());

      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestPaginationFields, 'id'>>(EntityKnexDataManager);

      const id1 = uuidv4();
      const id2 = uuidv4();

      // Mock search results
      when(knexDataManagerMock.loadPageAsync(queryContext, anything())).thenResolve({
        edges: [
          {
            cursor: 'cursor1',
            node: {
              id: id1,
              name: 'Alice',
              status: 'unauthorized', // This will fail authorization
              createdAt: new Date(),
              score: 1,
            },
          },
          {
            cursor: 'cursor2',
            node: {
              id: id2,
              name: 'Bob',
              status: 'unauthorized', // This will fail authorization
              createdAt: new Date(),
              score: 2,
            },
          },
        ],
        pageInfo: {
          hasNextPage: false,
          hasPreviousPage: false,
          startCursor: 'cursor1',
          endCursor: 'cursor2',
        },
      });

      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );

      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testPaginationEntityConfiguration,
        TestPaginationEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const connection = await knexEntityLoader.loadPageAsync({
        first: 10,
        pagination: {
          strategy: PaginationStrategy.ILIKE_SEARCH,
          term: 'test',
          fields: ['name'],
        },
      });

      // All entities filtered out due to failed authorization
      expect(connection.edges).toHaveLength(0);
      expect(connection.pageInfo.startCursor).toBeNull();
      expect(connection.pageInfo.endCursor).toBeNull();
    });
  });

  describe('FromDatabase load methods', () => {
    const makeFieldObject = (id: string, testIndexedField: string): TestFields => ({
      customIdField: id,
      stringField: 'huh',
      intField: 4,
      testIndexedField,
      dateField: new Date(),
      nullableField: null,
    });

    const setup = (): {
      knexEntityLoader: AuthorizationResultBasedKnexEntityLoader<
        TestFields,
        'customIdField',
        ViewerContext,
        TestEntity,
        TestEntityPrivacyPolicy,
        keyof TestFields
      >;
      knexDataManagerMock: EntityKnexDataManager<TestFields, 'customIdField'>;
      queryContext: EntityQueryContext;
    } => {
      const privacyPolicy = new TestEntityPrivacyPolicy();
      const viewerContext = instance(mock(ViewerContext));
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              TestFields,
              'customIdField',
              ViewerContext,
              TestEntity
            >
          >(),
        );
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const queryContext = instance(mock<EntityQueryContext>());
      const knexDataManagerMock =
        mock<EntityKnexDataManager<TestFields, 'customIdField'>>(EntityKnexDataManager);
      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        testEntityConfiguration,
        TestEntity,
        /* entitySelectedFields */ undefined,
        privacyPolicy,
        metricsAdapter,
      );
      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        testEntityConfiguration,
        TestEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );
      return { knexEntityLoader, knexDataManagerMock, queryContext };
    };

    it('loads entities with loadManyByIDsNullableFromDatabaseAsync', async () => {
      const { knexEntityLoader, knexDataManagerMock, queryContext } = setup();
      const id1 = uuidv4();
      const id2 = uuidv4();
      const missingId = uuidv4();
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          anything(),
          anything(),
        ),
      ).thenResolve([makeFieldObject(id1, '1'), makeFieldObject(id2, '2')]);

      const results = await knexEntityLoader.loadManyByIDsNullableFromDatabaseAsync(
        [id1, id2, missingId],
        { forUpdate: true },
      );
      expect(results.size).toBe(3);
      expect(results.get(id1)!.enforceValue().getID()).toBe(id1);
      expect(results.get(id2)!.enforceValue().getID()).toBe(id2);
      expect(results.get(missingId)).toBeNull();

      verify(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          deepEqual([{ fieldName: 'customIdField', fieldValues: [id1, id2, missingId] }]),
          deepEqual({ forUpdate: true }),
        ),
      ).once();
    });

    it('returns an empty map and does not query for an empty list of IDs', async () => {
      const { knexEntityLoader, knexDataManagerMock } = setup();
      const results = await knexEntityLoader.loadManyByIDsNullableFromDatabaseAsync([], {
        forUpdate: true,
      });
      expect(results.size).toBe(0);
      verify(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          anything(),
          anything(),
          anything(),
        ),
      ).never();
    });

    it('returns EntityNotFoundError results for missing IDs with loadManyByIDsFromDatabaseAsync', async () => {
      const { knexEntityLoader, knexDataManagerMock, queryContext } = setup();
      const id1 = uuidv4();
      const missingId = uuidv4();
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          anything(),
          anything(),
        ),
      ).thenResolve([makeFieldObject(id1, '1')]);

      const results = await knexEntityLoader.loadManyByIDsFromDatabaseAsync([id1, missingId], {
        forShare: true,
      });
      expect(results.size).toBe(2);
      expect(results.get(id1)!.ok).toBe(true);
      const missingResult = results.get(missingId)!;
      expect(missingResult.ok).toBe(false);
      expect(missingResult.enforceError()).toBeInstanceOf(EntityNotFoundError);
    });

    it('loads an entity with loadByIDFromDatabaseAsync', async () => {
      const { knexEntityLoader, knexDataManagerMock, queryContext } = setup();
      const id1 = uuidv4();
      const missingId = uuidv4();
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          deepEqual([{ fieldName: 'customIdField', fieldValues: [id1] }]),
          anything(),
        ),
      ).thenResolve([makeFieldObject(id1, '1')]);
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          deepEqual([{ fieldName: 'customIdField', fieldValues: [missingId] }]),
          anything(),
        ),
      ).thenResolve([]);

      const found = await knexEntityLoader.loadByIDFromDatabaseAsync(id1, { forUpdate: true });
      expect(found.enforceValue().getID()).toBe(id1);

      const missing = await knexEntityLoader.loadByIDFromDatabaseAsync(missingId, {
        forUpdate: true,
      });
      expect(missing.ok).toBe(false);
      expect(missing.enforceError()).toBeInstanceOf(EntityNotFoundError);
    });

    it('loads an entity or null with loadByIDNullableFromDatabaseAsync', async () => {
      const { knexEntityLoader, knexDataManagerMock, queryContext } = setup();
      const id1 = uuidv4();
      const missingId = uuidv4();
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          deepEqual([{ fieldName: 'customIdField', fieldValues: [id1] }]),
          anything(),
        ),
      ).thenResolve([makeFieldObject(id1, '1')]);
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          deepEqual([{ fieldName: 'customIdField', fieldValues: [missingId] }]),
          anything(),
        ),
      ).thenResolve([]);

      const found = await knexEntityLoader.loadByIDNullableFromDatabaseAsync(id1, {
        forUpdate: true,
        skipLocked: true,
      });
      expect(found!.enforceValue().getID()).toBe(id1);

      const missing = await knexEntityLoader.loadByIDNullableFromDatabaseAsync(missingId, {
        forUpdate: true,
        skipLocked: true,
      });
      expect(missing).toBeNull();
    });

    it('requires exactly one lock mode at the type level', async () => {
      const { knexEntityLoader, knexDataManagerMock, queryContext } = setup();
      const id1 = uuidv4();
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          anything(),
          anything(),
        ),
      ).thenResolve([makeFieldObject(id1, '1')]);

      // valid: exactly one lock mode, optional skipLocked on nullable variants
      await knexEntityLoader.loadByIDNullableFromDatabaseAsync(id1, { forUpdate: true });
      await knexEntityLoader.loadByIDNullableFromDatabaseAsync(id1, { forShare: true });
      await knexEntityLoader.loadByIDNullableFromDatabaseAsync(id1, {
        forShare: true,
        skipLocked: true,
      });
      await knexEntityLoader.loadByIDFromDatabaseAsync(id1, { forUpdate: true });

      // @ts-expect-error a lock mode is required
      await knexEntityLoader.loadByIDNullableFromDatabaseAsync(id1, {});
      // @ts-expect-error skipLocked alone is not a lock mode
      await knexEntityLoader.loadByIDNullableFromDatabaseAsync(id1, { skipLocked: true });
      // @ts-expect-error forUpdate must be true
      await knexEntityLoader.loadByIDNullableFromDatabaseAsync(id1, { forUpdate: false });
      await knexEntityLoader.loadByIDNullableFromDatabaseAsync(id1, {
        forUpdate: true,
        // @ts-expect-error forUpdate and forShare are mutually exclusive
        forShare: true,
      });
      // @ts-expect-error skipLocked is not permitted on throwing variants
      await knexEntityLoader.loadByIDFromDatabaseAsync(id1, { forUpdate: true, skipLocked: true });
      await knexEntityLoader.loadManyByIDsFromDatabaseAsync([id1], {
        forShare: true,
        // @ts-expect-error skipLocked is not permitted on throwing variants
        skipLocked: true,
      });
    });

    it('validates ID values for FromDatabase ID loads', async () => {
      const { knexEntityLoader, knexDataManagerMock } = setup();
      await expect(
        knexEntityLoader.loadByIDFromDatabaseAsync('not-a-uuid', { forUpdate: true }),
      ).rejects.toThrow('Entity field not valid: TestEntity (customIdField = not-a-uuid)');
      verify(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          anything(),
          anything(),
          anything(),
        ),
      ).never();
    });

    it('loads entities with loadManyByFieldEqualingFromDatabaseAsync', async () => {
      const { knexEntityLoader, knexDataManagerMock, queryContext } = setup();
      const id1 = uuidv4();
      const id2 = uuidv4();
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          anything(),
          anything(),
        ),
      ).thenResolve([makeFieldObject(id1, '1'), makeFieldObject(id2, '2')]);

      const results = await knexEntityLoader.loadManyByFieldEqualingFromDatabaseAsync(
        'stringField',
        'huh',
        { forUpdate: true },
      );
      expect(results).toHaveLength(2);
      expect(results.map((r) => r.enforceValue().getID())).toEqual([id1, id2]);

      verify(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          deepEqual([{ fieldName: 'stringField', fieldValue: 'huh' }]),
          deepEqual({ forUpdate: true }),
        ),
      ).once();
    });

    it('loads an entity or null with loadByFieldEqualingFromDatabaseAsync and throws on multiple matches', async () => {
      const { knexEntityLoader, knexDataManagerMock, queryContext } = setup();
      const id1 = uuidv4();
      const id2 = uuidv4();
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          deepEqual([{ fieldName: 'testIndexedField', fieldValue: 'one' }]),
          anything(),
        ),
      ).thenResolve([makeFieldObject(id1, 'one')]);
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          deepEqual([{ fieldName: 'testIndexedField', fieldValue: 'none' }]),
          anything(),
        ),
      ).thenResolve([]);
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          deepEqual([{ fieldName: 'testIndexedField', fieldValue: 'many' }]),
          anything(),
        ),
      ).thenResolve([makeFieldObject(id1, 'many'), makeFieldObject(id2, 'many')]);

      const found = await knexEntityLoader.loadByFieldEqualingFromDatabaseAsync(
        'testIndexedField',
        'one',
        { forShare: true },
      );
      expect(found!.enforceValue().getID()).toBe(id1);

      const missing = await knexEntityLoader.loadByFieldEqualingFromDatabaseAsync(
        'testIndexedField',
        'none',
        { forShare: true },
      );
      expect(missing).toBeNull();

      await expect(
        knexEntityLoader.loadByFieldEqualingFromDatabaseAsync('testIndexedField', 'many', {
          forShare: true,
        }),
      ).rejects.toThrow(
        'loadByFieldEqualingFromDatabase: Multiple entities of type TestEntity found for testIndexedField=many',
      );
    });

    it('matches rows to each Date ID instance the caller passes, including equal ones', async () => {
      const viewerContext = instance(mock(ViewerContext));
      const queryContext = instance(mock<EntityQueryContext>());
      const metricsAdapter = instance(mock<IEntityMetricsAdapter>());
      const privacyPolicyEvaluationContext =
        instance(
          mock<
            EntityPrivacyPolicyEvaluationContext<
              PostgresDateIDTestEntityFields,
              'dateId',
              ViewerContext,
              PostgresDateIDTestEntity
            >
          >(),
        );
      const knexDataManagerMock =
        mock<EntityKnexDataManager<PostgresDateIDTestEntityFields, 'dateId'>>(
          EntityKnexDataManager,
        );
      const constructionUtils = new EntityConstructionUtils(
        viewerContext,
        queryContext,
        privacyPolicyEvaluationContext,
        postgresDateIDTestEntityConfiguration,
        PostgresDateIDTestEntity,
        undefined,
        new PostgresDateIDTestEntityPrivacyPolicy(),
        metricsAdapter,
      );
      const knexEntityLoader = new AuthorizationResultBasedKnexEntityLoader(
        queryContext,
        postgresDateIDTestEntityConfiguration,
        PostgresDateIDTestEntity,
        instance(knexDataManagerMock),
        metricsAdapter,
        constructionUtils,
      );

      const timestamp = new Date('2025-01-01T00:00:00.000Z');
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          anything(),
          anything(),
        ),
      ).thenResolve([{ dateId: new Date(timestamp), label: 'matched' }]);

      const equalIDs = [new Date(timestamp), new Date(timestamp)];
      const missingID = new Date(0);
      const results = await knexEntityLoader.loadManyByIDsNullableFromDatabaseAsync(
        [...equalIDs, missingID],
        { forUpdate: true },
      );
      expect(results.size).toBe(3);
      for (const id of equalIDs) {
        expect(results.get(id)!.enforceValue().getField('label')).toBe('matched');
      }
      expect(results.get(missingID)).toBeNull();
    });

    it('keys a row by its own ID when only the database considers it equal to a requested ID', async () => {
      const { knexEntityLoader, knexDataManagerMock, queryContext } = setup();
      const requestedID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
      const databaseID = requestedID.toUpperCase();
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          anything(),
          anything(),
        ),
      ).thenResolve([makeFieldObject(databaseID, '1'), makeFieldObject(databaseID, '2')]);

      const results = await knexEntityLoader.loadManyByIDsNullableFromDatabaseAsync([requestedID], {
        forUpdate: true,
      });
      expect(results.get(requestedID)).toBeNull();
      expect(results.get(databaseID)!.enforceValue().getID()).toBe(databaseID);
      expect(results.get(databaseID)!.enforceValue().getField('testIndexedField')).toBe('1');
    });

    it('keeps results keyed by the original IDs when the caller mutates ids during load', async () => {
      const { knexEntityLoader, knexDataManagerMock, queryContext } = setup();
      const id1 = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
      const id2 = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
      let resolveLoad!: (rows: readonly Readonly<TestFields>[]) => void;
      when(
        knexDataManagerMock.loadManyByFieldEqualityConjunctionAsync(
          queryContext,
          anything(),
          anything(),
        ),
      ).thenCall(
        () =>
          new Promise((resolve) => {
            resolveLoad = resolve;
          }),
      );

      const ids = [id1, id2];
      const resultsPromise = knexEntityLoader.loadManyByIDsNullableFromDatabaseAsync(ids, {
        forUpdate: true,
      });
      ids.length = 0;
      // Return only id1 so the missing id2 entry cannot be reconstructed by the citext fallback
      resolveLoad([makeFieldObject(id1, '1')]);

      const results = await resultsPromise;
      expect(results.size).toBe(2);
      expect(results.get(id1)!.enforceValue().getID()).toBe(id1);
      expect(results.get(id2)).toBeNull();
    });
  });
});
