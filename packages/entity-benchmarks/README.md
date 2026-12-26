# `@expo/entity-benchmarks`

Local benchmarks that show how a change affects Redis round trips, Postgres queries, and JavaScript time. They run the entity packages on in-memory stand-ins for Redis and Postgres, so they need no services.

## Usage

Measure the working tree:

```sh
yarn bench
yarn bench --counts-only
yarn bench --filter 'loadMany|delete'
```

Compare the working tree with `origin/main`, or compare any two refs:

```sh
yarn bench:compare
yarn bench:compare main my-branch --pairs 9
```

Both commands accept `--filter REGEX`, `--time-ms N` (the minimum measured time per scenario), and `--json`.

## Reading the results

- **Trips and queries** are exact and repeatable. They count round trips, including the statements that open and close transactions, but do not show which ones run concurrently.
- **Times** cover only JavaScript and vary with machine load. Timed runs receive every reply at once, so DataLoader may combine loads that the I/O columns count separately. Trust a slowdown when it is marked with `!`, and rerun with more pairs when in doubt.
- **Comparisons** run the working tree's benchmarks and installed dependencies on both sides, so the benchmarks must work with the APIs of both refs.
