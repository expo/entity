import { ApolloServer, type BaseContext, HeaderMap } from '@apollo/server';
import type { EntityCompanionProvider } from '@expo/entity';
import { bodyParser } from '@koa/bodyparser';
import cors from '@koa/cors';
import Router from '@koa/router';
import Koa from 'koa';

import { entityCompanionMiddleware, viewerContextMiddleware } from './middleware.ts';
import { notesRouter } from './routers/notesRouter.ts';
import { resolvers, typeDefs } from './schema.ts';
import type { ExampleViewerContext } from './viewerContexts.ts';

export type ExampleContext = Koa.ParameterizedContext<ExampleState>;

/**
 * Koa provides a per-request state container to place custom properties.
 * For Entity, this contains the ViewerContext and optionally the companion
 * provider (to separate out the viewer context and companion provider middleware).
 */
export type ExampleState = {
  viewerContext: ExampleViewerContext; // viewerContextMiddleware
  entityCompanionProvider: EntityCompanionProvider; // entityCompanionMiddleware
};

export interface GraphQLContext extends BaseContext {
  viewerContext: ExampleViewerContext;
}

export async function createAppAsync(): Promise<Koa<ExampleState, ExampleContext>> {
  const app = new Koa<ExampleState, ExampleContext>();

  // initialze the entity framework for each request
  app.use(entityCompanionMiddleware);

  // generate a viewer context for each request
  app.use(viewerContextMiddleware);

  app.use(cors());

  // body parsing for POST/PUT requests
  app.use(bodyParser());

  // serve routes that make use of the viewer context
  const router = new Router<ExampleState, ExampleContext>();

  // normal API routes
  router.use(notesRouter.routes());

  // GraphQL routes
  const server = new ApolloServer<GraphQLContext>({
    typeDefs,
    resolvers,
  });
  await server.start();
  router.post('/graphql', async (ctx) => {
    const requestHeaders = new HeaderMap();
    for (const [key, value] of Object.entries(ctx.headers)) {
      if (value !== undefined) {
        requestHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
    }

    const { body, headers, status } = await server.executeHTTPGraphQLRequest({
      httpGraphQLRequest: {
        method: ctx.method.toUpperCase(),
        headers: requestHeaders,
        search: ctx.search,
        body: ctx.request.body,
      },
      context: async () => ({
        viewerContext: ctx.state.viewerContext,
      }),
    });

    if (body.kind !== 'complete') {
      throw new Error(`Unsupported GraphQL response body kind "${body.kind}".`);
    }

    // Set headers and status after `ctx.body` so Koa does not reset `Content-Type` or status
    ctx.body = body.string;
    for (const [key, value] of headers) {
      ctx.set(key, value);
    }
    ctx.status = status ?? 200;
  });

  app.use(router.routes()).use(router.allowedMethods());

  return app;
}
