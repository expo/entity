# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.73.0](https://github.com/expo/entity/compare/v0.72.0...v0.73.0) (2026-12-31)

### Bug Fixes

- align testing stubs and example adapters with production behavior ([7e713d1](https://github.com/expo/entity/commit/7e713d1e70ea55d44129245df85e541e522092b4))
- compare Date and Buffer load keys by value in equality loaders ([957aa91](https://github.com/expo/entity/commit/957aa91f83925c403e4c6c21d06c014af7e94c78))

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

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.71.0](https://github.com/expo/entity/compare/v0.70.0...v0.71.0) (2026-10-09)

### Bug Fixes

- declare runtime dependencies imported by published packages ([#717](https://github.com/expo/entity/issues/717)) ([3c96f3b](https://github.com/expo/entity/commit/3c96f3b9ea2b097c979447354f0abe35ed5e8d57))

# [0.70.0](https://github.com/expo/entity/compare/v0.69.0...v0.70.0) (2026-10-05)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.69.0](https://github.com/expo/entity/compare/v0.68.0...v0.69.0) (2026-09-29)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.68.0](https://github.com/expo/entity/compare/v0.67.0...v0.68.0) (2026-09-25)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.67.0](https://github.com/expo/entity/compare/v0.66.0...v0.67.0) (2026-09-18)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.66.0](https://github.com/expo/entity/compare/v0.65.0...v0.66.0) (2026-08-03)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.65.0](https://github.com/expo/entity/compare/v0.64.0...v0.65.0) (2026-07-10)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.62.0](https://github.com/expo/entity/compare/v0.61.0...v0.62.0) (2026-03-16)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.61.0](https://github.com/expo/entity/compare/v0.60.0...v0.61.0) (2026-03-12)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.60.0](https://github.com/expo/entity/compare/v0.59.0...v0.60.0) (2026-03-06)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.59.0](https://github.com/expo/entity/compare/v0.58.0...v0.59.0) (2026-03-03)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.58.0](https://github.com/expo/entity/compare/v0.57.0...v0.58.0) (2026-03-02)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.57.0](https://github.com/expo/entity/compare/v0.56.0...v0.57.0) (2026-02-28)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.56.0](https://github.com/expo/entity/compare/v0.55.0...v0.56.0) (2026-02-28)

### Bug Fixes

- move EntityPrivacyUtils back into core package ([#429](https://github.com/expo/entity/issues/429)) ([56ec27d](https://github.com/expo/entity/commit/56ec27d5f201d83930a2cc05dfc380a054bff1e1))
- refactor install method to instead be free functions ([#441](https://github.com/expo/entity/issues/441)) ([51d632d](https://github.com/expo/entity/commit/51d632da1619dc039d5c41ce6533f63254ec4337)), closes [#410](https://github.com/expo/entity/issues/410)

### Features

- Add authorization action to EntityPrivacyPolicyRuleEvaluationContext ([#464](https://github.com/expo/entity/issues/464)) ([e71ae5f](https://github.com/expo/entity/commit/e71ae5fcbae95096e0d6a42a8c960896ab83ccfb))

# [0.55.0](https://github.com/expo/entity/compare/v0.54.0...v0.55.0) (2026-01-27)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.54.0](https://github.com/expo/entity/compare/v0.53.0...v0.54.0) (2026-01-21)

### Bug Fixes

- **deps:** pin dependencies ([#328](https://github.com/expo/entity/issues/328)) ([5679f27](https://github.com/expo/entity/commit/5679f27209f1515ca5e626d858c4aa054b414625))

# [0.53.0](https://github.com/expo/entity/compare/v0.52.0...v0.53.0) (2025-12-19)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.52.0](https://github.com/expo/entity/compare/v0.51.0...v0.52.0) (2025-12-19)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.51.0](https://github.com/expo/entity/compare/v0.50.0...v0.51.0) (2025-11-21)

### Bug Fixes

- add default for TSelectedFields in PrivacyPolicyTestUtils Case ([#316](https://github.com/expo/entity/issues/316)) ([2f9d487](https://github.com/expo/entity/commit/2f9d4873aaefe891920c25a41088f7c467da6113))

# [0.50.0](https://github.com/expo/entity/compare/v0.49.0...v0.50.0) (2025-10-07)

### Bug Fixes

- make in memory and stub database adapters behave more similarly to sql ([#315](https://github.com/expo/entity/issues/315)) ([0f53c24](https://github.com/expo/entity/commit/0f53c24faff8a994906e630d7f17d67d89ff5b0f)), closes [#311](https://github.com/expo/entity/issues/311)

# [0.49.0](https://github.com/expo/entity/compare/v0.48.0...v0.49.0) (2025-10-07)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.48.0](https://github.com/expo/entity/compare/v0.47.0...v0.48.0) (2025-09-19)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.47.0](https://github.com/expo/entity/compare/v0.46.0...v0.47.0) (2025-09-19)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.46.0](https://github.com/expo/entity/compare/v0.45.0...v0.46.0) (2025-06-26)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.45.0](https://github.com/expo/entity/compare/v0.44.0...v0.45.0) (2025-06-06)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.44.0](https://github.com/expo/entity/compare/v0.43.0...v0.44.0) (2025-05-29)

### Bug Fixes

- introduce transactional dataloader mode and fix global transaction ID generation ([#289](https://github.com/expo/entity/issues/289)) ([d3e89bd](https://github.com/expo/entity/commit/d3e89bdd82e6df5c5b35522bc3574fd9e1cfddff))

# [0.43.0](https://github.com/expo/entity/compare/v0.42.0...v0.43.0) (2025-04-10)

**Note:** Version bump only for package @expo/entity-testing-utils

# [0.42.0](https://github.com/expo/entity/compare/v0.41.0...v0.42.0) (2025-04-10)

### Features

- add @expo/entity-testing-utils package ([#280](https://github.com/expo/entity/issues/280)) ([485894a](https://github.com/expo/entity/commit/485894af16e233d533a9480285bbda56812cbe0b))
