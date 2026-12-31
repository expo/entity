# `@expo/entity-database-adapter-knex`

[Knex](http://knexjs.org/) database adapter for `@expo/entity`, currently only used with the Postgres client.

Updates and deletes with a non-empty `columnsToReturn` projection use PostgreSQL 18's [`RETURNING WITH (OLD AS ...)`](https://www.postgresql.org/docs/18/dml-returning.html) clause and require PostgreSQL 18 or newer; an empty projection keeps the existing SQL. Entity requests prior values on updates and deletes whenever a non-ID field is cached individually or belongs to a cached composite key.

Returning prior columns requires a Knex PostgreSQL client (`client.dialect === 'postgresql'`, including PostgreSQL client subclasses that preserve ordinary PostgreSQL quoting, bindings, counts, and returned row semantics) without custom `wrapIdentifier` or `postProcessResponse` hooks, a table name or alias that does not contain `__entity_old__` (case-insensitive), and valid UTF-8 column names of 1 to 63 bytes without NUL or `?`.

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
