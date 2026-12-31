# `@expo/entity-database-adapter-knex`

[Knex](http://knexjs.org/) database adapter for `@expo/entity`, currently only used with the Postgres client. This Knex adapter requires PostgreSQL 18 or newer. The PostgreSQL [RETURNING clause](https://www.postgresql.org/docs/18/dml-returning.html) reads the values an update overwrites.

[Documentation](https://expo.github.io/entity/modules/_expo_entity_database_adapter_knex.html)

## Usage

During `EntityCompanionProvider` instantiation:

```typescript
import { knex, Knex } from 'knex';

const knexInstance = knex({
  client: 'pg',
  connection: {
    user: process.env['PGUSER'],
    password: process.env['PGPASSWORD'],
    host: process.env['PGHOST'],
    port: parseInt(nullthrows(process.env['PGPORT']), 10),
    database: process.env['PGDATABASE'],
  },
});

export const createDefaultEntityCompanionProvider = (
  metricsAdapter: IEntityMetricsAdapter = new NoOpEntityMetricsAdapter()
): EntityCompanionProvider => {
  return new EntityCompanionProvider(
    metricsAdapter,
    {
      // add the knex database adapter flavor
      ['postgres']: {
        adapter: PostgresEntityDatabaseAdapter,
        queryContextProvider: new PostgresEntityQueryContextProvider(knexInstance),
      },
    },
    {
      ...
    }
  );
};
```
