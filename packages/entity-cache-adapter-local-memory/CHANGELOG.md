# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.73.0](https://github.com/expo/entity/compare/v0.72.0...v0.73.0) (2026-12-31)

### Bug Fixes

- isolate local-memory cache by flavor and sort secondary keys ([ce1cff1](https://github.com/expo/entity/commit/ce1cff1740837ee2a53610f5eba8e68d5a7c104f))

### Features

- cache writes combine positive and negative entries in one call ([c909fe9](https://github.com/expo/entity/commit/c909fe92f3a466208877bb5c7cf8655851ea8e73))
- entity mutations batch cache invalidations into one adapter call ([d32e103](https://github.com/expo/entity/commit/d32e103f35ae9072aca849cd6ee343be7bc3764a))

### BREAKING CHANGES

- `IEntityCacheAdapter.invalidateManyAsync(key, values)` is replaced by `invalidateKeyValuePairsAsync(pairs: readonly EntityLoadKeyValuePair<TFields, TIDField>[])`, and the internal `LoadPair` type is replaced by `EntityLoadKeyValuePair`. `IEntityGenericCacher.invalidateManyAsync(keys)` is unchanged.
  - Custom `IEntityCacheAdapter` implementations: replace `invalidateManyAsync(key, values)` with `invalidateKeyValuePairsAsync(pairs)`. Each element of `pairs` is an `EntityLoadKeyValuePair<TFields, TIDField>` (`[key, value]` tuple exported from `@expo/entity`) that may repeat and may mix single and composite load keys. Collect generated cache keys into a `Set` to deduplicate before invalidating in one batch (skipping when empty); if generating keys for one pair throws, still invalidate the remaining valid keys and rethrow the first error.
  - Subclasses of `GenericEntityCacheAdapter` or `ComposedEntityCacheAdapter`: TypeScript will not flag an `invalidateManyAsync` override unless `override` is used; move any such override to `invalidateKeyValuePairsAsync`. Layered adapters must invalidate lower layers before higher layers and continue through remaining layers if a lower layer throws, rethrowing the first error.
  - Direct callers and tests calling `invalidateManyAsync` on an `IEntityCacheAdapter` or `ReadThroughEntityCache`: pass `values.map((value) => [key, value] as const)` to `invalidateKeyValuePairsAsync`.
- `IEntityCacheAdapter` and `IEntityGenericCacher` replace `cacheManyAsync` and `cacheDBMissesAsync` with `cacheHitsAndMissesAsync`.
  - Custom `IEntityCacheAdapter` implementations: replace `cacheManyAsync(key, objectMap)` and `cacheDBMissesAsync(key, values)` with `cacheHitsAndMissesAsync(key, objectMap, missValues)`. Map `objectMap` keys and `missValues` to storage cache keys and write both in one call. Layered adapters must write lower layers before higher layers and propagate a lower-layer error without writing higher layers.
  - Custom `IEntityGenericCacher` implementations: replace `cacheManyAsync(objectMap)` and `cacheDBMissesAsync(keys)` with `cacheHitsAndMissesAsync(objectMap, missKeys)`. Write positive entries (`objectMap`) and negative-cache sentinels (`missKeys`) in one batch (for Redis, one `MULTI`/`EXEC` transaction), and return early without issuing I/O when both `objectMap.size === 0` and `missKeys.length === 0`.
  - Subclasses of `GenericEntityCacheAdapter`, `ComposedEntityCacheAdapter`, `GenericRedisCacher`, or `GenericLocalMemoryCacher`: TypeScript will not flag `cacheManyAsync` or `cacheDBMissesAsync` overrides unless `override` is used; move them to `cacheHitsAndMissesAsync`.
  - Direct callers and tests: call `cacheHitsAndMissesAsync(key, objectMap, [])` for hits only, `cacheHitsAndMissesAsync(key, new Map(), missValues)` for misses only, or pass both together (omit `key` on `IEntityGenericCacher`).

# [0.72.0](https://github.com/expo/entity/compare/v0.71.0...v0.72.0) (2026-10-29)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.71.0](https://github.com/expo/entity/compare/v0.70.0...v0.71.0) (2026-10-09)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.70.0](https://github.com/expo/entity/compare/v0.69.0...v0.70.0) (2026-10-05)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.69.0](https://github.com/expo/entity/compare/v0.68.0...v0.69.0) (2026-09-29)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.68.0](https://github.com/expo/entity/compare/v0.67.0...v0.68.0) (2026-09-25)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.67.0](https://github.com/expo/entity/compare/v0.66.0...v0.67.0) (2026-09-18)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.66.0](https://github.com/expo/entity/compare/v0.65.0...v0.66.0) (2026-08-03)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.65.0](https://github.com/expo/entity/compare/v0.64.0...v0.65.0) (2026-07-10)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.62.0](https://github.com/expo/entity/compare/v0.61.0...v0.62.0) (2026-03-16)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.61.0](https://github.com/expo/entity/compare/v0.60.0...v0.61.0) (2026-03-12)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.60.0](https://github.com/expo/entity/compare/v0.59.0...v0.60.0) (2026-03-06)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.59.0](https://github.com/expo/entity/compare/v0.58.0...v0.59.0) (2026-03-03)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.58.0](https://github.com/expo/entity/compare/v0.57.0...v0.58.0) (2026-03-02)

### Bug Fixes

- escape all matching portions of parts of cacher cache keys ([#486](https://github.com/expo/entity/issues/486)) ([21f2f6f](https://github.com/expo/entity/commit/21f2f6f461ee771e8b1c1b22dbaf9b275094c0db))

# [0.57.0](https://github.com/expo/entity/compare/v0.56.0...v0.57.0) (2026-02-28)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.56.0](https://github.com/expo/entity/compare/v0.55.0...v0.56.0) (2026-02-28)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.55.0](https://github.com/expo/entity/compare/v0.54.0...v0.55.0) (2026-01-27)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.54.0](https://github.com/expo/entity/compare/v0.53.0...v0.54.0) (2026-01-21)

### Bug Fixes

- **deps:** pin dependencies ([#328](https://github.com/expo/entity/issues/328)) ([5679f27](https://github.com/expo/entity/commit/5679f27209f1515ca5e626d858c4aa054b414625))

# [0.53.0](https://github.com/expo/entity/compare/v0.52.0...v0.53.0) (2025-12-19)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.52.0](https://github.com/expo/entity/compare/v0.51.0...v0.52.0) (2025-12-19)

### Features

- switch local cache to an interface ([#322](https://github.com/expo/entity/issues/322)) ([c453726](https://github.com/expo/entity/commit/c4537262d810ea01e519f9aec6ae5b17a54ce936))

# [0.51.0](https://github.com/expo/entity/compare/v0.50.0...v0.51.0) (2025-11-21)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.50.0](https://github.com/expo/entity/compare/v0.49.0...v0.50.0) (2025-10-07)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.49.0](https://github.com/expo/entity/compare/v0.48.0...v0.49.0) (2025-10-07)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.48.0](https://github.com/expo/entity/compare/v0.47.0...v0.48.0) (2025-09-19)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.47.0](https://github.com/expo/entity/compare/v0.46.0...v0.47.0) (2025-09-19)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.46.0](https://github.com/expo/entity/compare/v0.45.0...v0.46.0) (2025-06-26)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.45.0](https://github.com/expo/entity/compare/v0.44.0...v0.45.0) (2025-06-06)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.44.0](https://github.com/expo/entity/compare/v0.43.0...v0.44.0) (2025-05-29)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.43.0](https://github.com/expo/entity/compare/v0.42.0...v0.43.0) (2025-04-10)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.42.0](https://github.com/expo/entity/compare/v0.41.0...v0.42.0) (2025-04-10)

### Features

- add @expo/entity-testing-utils package ([#280](https://github.com/expo/entity/issues/280)) ([485894a](https://github.com/expo/entity/commit/485894af16e233d533a9480285bbda56812cbe0b))
- add composite field loading and caching ([#272](https://github.com/expo/entity/issues/272)) ([f0aa0da](https://github.com/expo/entity/commit/f0aa0dafebdb56418cbd22dda437233d850db3e7))
- change entity id field generic to field name and derive type where necessary ([#278](https://github.com/expo/entity/issues/278)) ([b7e524c](https://github.com/expo/entity/commit/b7e524c41892797608d0b884410b8d520a80a9ef))
- convert batched/cached loader interface to holder pattern ([#271](https://github.com/expo/entity/issues/271)) ([06b3cb7](https://github.com/expo/entity/commit/06b3cb7f8076ef9e5b83cdf154da159801bd14cc)), closes [#201](https://github.com/expo/entity/issues/201)
- invalidate n+/-1 cacheKeyVersion for entities for push safety ([#275](https://github.com/expo/entity/issues/275)) ([d9c1852](https://github.com/expo/entity/commit/d9c1852706f98f0761ff24ddd244e4ed2beca580))

# [0.41.0](https://github.com/expo/entity/compare/v0.40.0...v0.41.0) (2025-03-07)

- feat!: Default all loaders and mutators to enforcing (#256) ([a976e76](https://github.com/expo/entity/commit/a976e765098bca27049585e43a3bed5c71b9ac6b)), closes [#256](https://github.com/expo/entity/issues/256)

### BREAKING CHANGES

- Default all loaders and mutators to enforcing

# [0.40.0](https://github.com/expo/entity/compare/v0.39.0...v0.40.0) (2025-02-27)

### Reverts

- Revert "v0.40.0" ([fa78ce8](https://github.com/expo/entity/commit/fa78ce84e2f2eb8199e36fd51779fc68905001c0))

# [0.39.0](https://github.com/expo/entity/compare/v0.38.0...v0.39.0) (2024-11-21)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.38.0](https://github.com/expo/entity/compare/v0.37.0...v0.38.0) (2024-06-27)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.37.0](https://github.com/expo/entity/compare/v0.36.0...v0.37.0) (2024-06-12)

### Bug Fixes

- update barrels ([#241](https://github.com/expo/entity/issues/241)) ([8c5f81b](https://github.com/expo/entity/commit/8c5f81bcca107e9b7bbea5f0ab41b0105057806e))

# [0.36.0](https://github.com/expo/entity/compare/v0.35.0...v0.36.0) (2024-06-12)

### Bug Fixes

- constrain entity fields type to string-keyed object ([#235](https://github.com/expo/entity/issues/235)) ([7e2cea1](https://github.com/expo/entity/commit/7e2cea16973a0ae1917f867cd25d6ef7c8eaecef))

# [0.35.0](https://github.com/expo/entity/compare/v0.34.0...v0.35.0) (2024-04-11)

### Bug Fixes

- Revert: require explicit query context specification ([#219](https://github.com/expo/entity/issues/219)) ([1bdfbd6](https://github.com/expo/entity/commit/1bdfbd6b562d1200e4029df0533b5adb2d917831))

# [0.34.0](https://github.com/expo/entity/compare/v0.33.0...v0.34.0) (2024-04-11)

### Features

- require explicit query context specification ([#219](https://github.com/expo/entity/issues/219)) ([8b0b31f](https://github.com/expo/entity/commit/8b0b31fdde5bd565aa527719003ef283a45f55cc))

# [0.33.0](https://github.com/expo/entity/compare/v0.32.0...v0.33.0) (2023-10-06)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.32.0](https://github.com/expo/entity/compare/v0.31.1...v0.32.0) (2023-06-10)

### Features

- entity companion definition static thunk ([#210](https://github.com/expo/entity/issues/210)) ([4b18010](https://github.com/expo/entity/commit/4b18010d42be50ef329f428b08330e21bf676586))

# [0.31.0](https://github.com/expo/entity/compare/v0.30.0...v0.31.0) (2023-01-19)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.30.0](https://github.com/expo/entity/compare/v0.29.0...v0.30.0) (2022-12-23)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.29.0](https://github.com/expo/entity/compare/v0.28.0...v0.29.0) (2022-10-06)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.28.0](https://github.com/expo/entity/compare/v0.27.0...v0.28.0) (2022-09-13)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.27.0](https://github.com/expo/entity/compare/v0.26.1...v0.27.0) (2022-08-09)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

## [0.26.1](https://github.com/expo/entity/compare/v0.26.0...v0.26.1) (2022-07-28)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.26.0](https://github.com/expo/entity/compare/v0.25.3...v0.26.0) (2022-07-14)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

## [0.25.3](https://github.com/expo/entity/compare/v0.25.2...v0.25.3) (2022-03-12)

### Bug Fixes

- lock lru-cache to v6.0.0 ([#170](https://github.com/expo/entity/issues/170)) ([293868b](https://github.com/expo/entity/commit/293868b1a73df9f749216af68b1ae94ac22ac2b9))

## [0.25.2](https://github.com/expo/entity/compare/v0.25.1...v0.25.2) (2022-03-12)

### Bug Fixes

- lru-cache yarn workspace version resolution ([#168](https://github.com/expo/entity/issues/168)) ([e76ca8c](https://github.com/expo/entity/commit/e76ca8c2f72da84aa372a64ef1898ade220ed0a8))

## [0.25.1](https://github.com/expo/entity/compare/v0.25.0...v0.25.1) (2022-03-10)

**Note:** Version bump only for package @expo/entity-cache-adapter-local-memory

# [0.25.0](https://github.com/expo/entity/compare/v0.24.0...v0.25.0) (2022-03-10)

### Features

- composed cache adapter, composed secondary cache, local memory secondary cache ([#164](https://github.com/expo/entity/issues/164)) ([6b6e70e](https://github.com/expo/entity/commit/6b6e70e75f7e42a4dce13edeb406a4d88d9264f0))

# [0.24.0](https://github.com/expo/entity/compare/v0.23.0...v0.24.0) (2022-02-16)

### Features

- add local memory cache package ([#158](https://github.com/expo/entity/issues/158)) ([85d3575](https://github.com/expo/entity/commit/85d35752fa0919a62efb776a762a6829e83ca7af))
