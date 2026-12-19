# `@expo/entity-benchmarks`

Local benchmarks that show how a change affects Redis round trips, simulated database queries, and local elapsed time. They run the entity packages on in-memory stand-ins for Redis and Postgres, so they need no services.

## Usage

Measure the working tree:

```sh
yarn bench
yarn bench --counts-only
yarn bench --filter 'loadMany|delete'
```

Compare the working tree with `origin/main`, or compare two compatible refs:

```sh
yarn bench:compare
yarn bench:compare main my-branch --pairs 9
```

Both commands accept `--filter REGEX`, `--time-ms N` (the minimum measured time per scenario), and `--json`.

## Reading the results

- **Trips and queries** are exact and repeatable, recorded as one ordered cross-service sequence. Per-service columns collapse consecutive identical operations to preserve execution order, and comparisons also flag cross-service reordering (such as moving Redis invalidations before `COMMIT`).
  - **Redis** counts real `GenericRedisCacher` client operations, with each `MULTI`/`EXEC` transaction counted as one `SET` round trip (`MGET 100` = 100 keys).
  - **Postgres** counts simulated `StubDatabaseAdapter` calls, including transaction statements (`SELECT 50 (25)` = 50 keys queried, 25 rows returned). Knex and `PostgresEntityDatabaseAdapter` are bypassed; the SQL builder scenario constructs fragments and Knex bindings directly without executing Knex.
- **Times** report median local elapsed time per operation (including fixture execution, promise scheduling, and GC, without network or database latency). Stateful scenarios are timed run by run (median of individual runs), while read-only scenarios are timed in 64-run batches (median of per-operation batch averages). If immediate replies change a scenario's cross-service I/O sequence relative to turn-separated replies, timing is omitted (`—`) so timing never measures a different workload than the I/O columns report.
- **Comparisons** build each ref with the working tree's benchmarks and installed dependencies, so both refs must be compatible with the current benchmark APIs and dependencies. Every pair is verified for identical cross-service I/O on each side; the table reports the median delta alongside how many pairs crossed the 5% slowdown threshold (`(k/N)`, with `!` when every pair crossed it).
