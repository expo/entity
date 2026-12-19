import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ScenarioRunResult } from './counters.ts';
import { medianNumber } from './counters.ts';
import type { PairedComparisonEntry } from './format.ts';
import { renderCompareTable } from './format.ts';

interface CompareArgs {
  readonly baseRef: string;
  readonly headRef: string | null;
  readonly pairs: number;
  readonly timeMs: number;
  readonly filter: string | null;
  readonly verbose: boolean;
  readonly json: boolean;
}

function parseArgs(argv: readonly string[]): CompareArgs {
  const positionals: string[] = [];
  let pairs = 5;
  let timeMs = 300;
  let filter: string | null = null;
  let verbose = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--pairs' && argv[i + 1]) {
      pairs = Number(argv[++i]!);
    } else if (arg === '--time-ms' && argv[i + 1]) {
      timeMs = Number(argv[++i]!);
    } else if (arg === '--filter' && argv[i + 1]) {
      filter = argv[++i]!;
    } else if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--json') {
      json = true;
    } else if (!arg.startsWith('-')) {
      positionals.push(arg);
    }
  }

  return {
    baseRef: positionals[0] ?? 'main',
    headRef: positionals[1] ?? null,
    pairs,
    timeMs,
    filter,
    verbose,
    json,
  };
}

function getRepoRoot(): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
}

function overlayBenchmarksPackage(sourceRepoRoot: string, targetWorktree: string): void {
  const targetBenchDir = path.join(targetWorktree, 'packages', 'entity-benchmarks');
  if (existsSync(targetBenchDir)) {
    return;
  }

  const sourceBenchDir = path.join(sourceRepoRoot, 'packages', 'entity-benchmarks');
  cpSync(sourceBenchDir, targetBenchDir, {
    recursive: true,
    filter: (src) => !src.includes(`${path.sep}build`),
  });

  // Register packages/entity-benchmarks in target tsconfig.json so tsc --build emits it.
  const targetTsconfigPath = path.join(targetWorktree, 'tsconfig.json');
  const tsconfig = JSON.parse(readFileSync(targetTsconfigPath, 'utf8')) as {
    references?: { path: string }[];
  };
  tsconfig.references = tsconfig.references ?? [];
  if (!tsconfig.references.some((ref) => ref.path === './packages/entity-benchmarks')) {
    tsconfig.references.push({ path: './packages/entity-benchmarks' });
    writeFileSync(targetTsconfigPath, JSON.stringify(tsconfig, null, 2) + '\n');
  }
}

function prepareIsolatedWorktreeNodeModules(sourceRepoRoot: string, targetWorktree: string): void {
  const sourceNodeModules = path.join(sourceRepoRoot, 'node_modules');
  const targetNodeModules = path.join(targetWorktree, 'node_modules');
  rmSync(targetNodeModules, { recursive: true, force: true });
  mkdirSync(path.join(targetNodeModules, '@expo'), { recursive: true });

  for (const entry of readdirSync(sourceNodeModules)) {
    if (entry === '@expo') {
      continue;
    }
    symlinkSync(path.join(sourceNodeModules, entry), path.join(targetNodeModules, entry));
  }

  for (const entry of readdirSync(path.join(sourceNodeModules, '@expo'))) {
    const worktreePkg = path.join(targetWorktree, 'packages', entry);
    if (existsSync(worktreePkg)) {
      symlinkSync(worktreePkg, path.join(targetNodeModules, '@expo', entry));
    } else {
      symlinkSync(
        path.join(sourceNodeModules, '@expo', entry),
        path.join(targetNodeModules, '@expo', entry),
      );
    }
  }
  const benchLink = path.join(targetNodeModules, '@expo', 'entity-benchmarks');
  if (!existsSync(benchLink)) {
    symlinkSync(path.join(targetWorktree, 'packages', 'entity-benchmarks'), benchLink);
  }
}

function buildWorktree(worktreeDir: string): void {
  execFileSync(path.join(worktreeDir, 'node_modules', '.bin', 'tsc'), ['--build', '--force'], {
    cwd: worktreeDir,
    stdio: 'pipe',
  });
}

function runBenchProcess(
  worktreeDir: string,
  options: { timeMs: number; filter: string | null },
): ScenarioRunResult[] {
  const cliPath = path.join(worktreeDir, 'packages', 'entity-benchmarks', 'build', 'src', 'cli.js');
  const cliArgs = [cliPath, '--json', '--time-ms', String(options.timeMs)];
  if (options.filter) {
    cliArgs.push('--filter', options.filter);
  }
  const stdout = execFileSync(process.execPath, cliArgs, {
    cwd: worktreeDir,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(stdout) as ScenarioRunResult[];
}

function buildComparisonEntries(
  baseRuns: readonly (readonly ScenarioRunResult[])[],
  headRuns: readonly (readonly ScenarioRunResult[])[],
): PairedComparisonEntry[] {
  const firstBase = baseRuns[0] ?? [];
  const firstHead = headRuns[0] ?? [];

  const allIds: string[] = [];
  const namesById = new Map<string, string>();
  for (const r of firstBase) {
    allIds.push(r.id);
    namesById.set(r.id, r.name);
  }
  for (const r of firstHead) {
    if (!namesById.has(r.id)) {
      allIds.push(r.id);
      namesById.set(r.id, r.name);
    }
  }

  return allIds.map((id) => {
    const baseByPair = baseRuns.map((run) => run.find((r) => r.id === id) ?? null);
    const headByPair = headRuns.map((run) => run.find((r) => r.id === id) ?? null);
    const baseSample = baseByPair[0] ?? null;
    const headSample = headByPair[0] ?? null;

    if (!baseSample && headSample) {
      const headMedians = headByPair
        .map((r) => r?.timing?.medianNs ?? null)
        .filter((v): v is number => v !== null);
      return {
        id,
        name: headSample.name,
        status: 'new',
        baseCounters: null,
        headCounters: headSample.counters,
        baseMedianNs: null,
        headMedianNs: medianNumber(headMedians),
        pairedPercentDeltas: [],
      };
    }

    if (baseSample && !headSample) {
      const baseMedians = baseByPair
        .map((r) => r?.timing?.medianNs ?? null)
        .filter((v): v is number => v !== null);
      return {
        id,
        name: baseSample.name,
        status: 'removed',
        baseCounters: baseSample.counters,
        headCounters: null,
        baseMedianNs: medianNumber(baseMedians),
        headMedianNs: null,
        pairedPercentDeltas: [],
      };
    }

    const baseMedians: number[] = [];
    const headMedians: number[] = [];
    const pairedDeltas: number[] = [];
    for (let i = 0; i < Math.min(baseByPair.length, headByPair.length); i++) {
      const bNs = baseByPair[i]?.timing?.medianNs ?? null;
      const hNs = headByPair[i]?.timing?.medianNs ?? null;
      if (bNs !== null && bNs > 0 && hNs !== null) {
        baseMedians.push(bNs);
        headMedians.push(hNs);
        pairedDeltas.push(((hNs - bNs) / bNs) * 100);
      }
    }

    return {
      id,
      name: headSample?.name ?? baseSample?.name ?? id,
      status: 'matched',
      baseCounters: baseSample?.counters ?? null,
      headCounters: headSample?.counters ?? null,
      baseMedianNs: medianNumber(baseMedians),
      headMedianNs: medianNumber(headMedians),
      pairedPercentDeltas: pairedDeltas,
    };
  });
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = getRepoRoot();
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'entity-bench-compare-'));
  const worktreesToRemove: string[] = [];

  try {
    const createWorktree = (ref: string, dirName: string): string => {
      const dir = path.join(tempRoot, dirName);
      execFileSync('git', ['worktree', 'add', '--detach', dir, ref], {
        cwd: repoRoot,
        stdio: 'pipe',
      });
      worktreesToRemove.push(dir);
      overlayBenchmarksPackage(repoRoot, dir);
      prepareIsolatedWorktreeNodeModules(repoRoot, dir);
      buildWorktree(dir);
      return dir;
    };

    const baseDir = createWorktree(args.baseRef, 'base');
    const headDir = args.headRef ? createWorktree(args.headRef, 'head') : repoRoot;
    if (!args.headRef) {
      buildWorktree(headDir);
    }

    const baseRuns: ScenarioRunResult[][] = [];
    const headRuns: ScenarioRunResult[][] = [];

    // Alternate run order across pairs (base->head, head->base, ...) to reduce thermal/scheduling bias.
    for (let pair = 0; pair < args.pairs; pair++) {
      if (pair % 2 === 0) {
        baseRuns.push(runBenchProcess(baseDir, { timeMs: args.timeMs, filter: args.filter }));
        headRuns.push(runBenchProcess(headDir, { timeMs: args.timeMs, filter: args.filter }));
      } else {
        headRuns.push(runBenchProcess(headDir, { timeMs: args.timeMs, filter: args.filter }));
        baseRuns.push(runBenchProcess(baseDir, { timeMs: args.timeMs, filter: args.filter }));
      }
    }

    const entries = buildComparisonEntries(baseRuns, headRuns);
    const headLabel = args.headRef ?? 'HEAD';

    if (args.json) {
      process.stdout.write(
        JSON.stringify(
          {
            base: args.baseRef,
            head: headLabel,
            pairs: args.pairs,
            entries,
          },
          null,
          2,
        ) + '\n',
      );
    } else {
      process.stdout.write(
        renderCompareTable(entries, {
          baseLabel: args.baseRef,
          headLabel,
          pairs: args.pairs,
          verbose: args.verbose,
        }) + '\n',
      );
    }
  } finally {
    for (const dir of worktreesToRemove) {
      try {
        execFileSync('git', ['worktree', 'remove', '--force', dir], {
          cwd: repoRoot,
          stdio: 'pipe',
        });
      } catch {
        // Fallback cleanup below removes leftover temp directory.
      }
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

main();
