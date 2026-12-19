import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';

import { DEFAULT_TIME_MS, parsePositiveInteger } from './args.ts';
import { compareRuns, renderComparisonTable } from './format.ts';
import type { ScenarioResult } from './runner.ts';

const repositoryRoot = path.resolve(import.meta.dirname, '../../../..');

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      filter: { type: 'string', default: '' },
      json: { type: 'boolean', default: false },
      pairs: { type: 'string', default: '5' },
      'time-ms': { type: 'string', default: DEFAULT_TIME_MS },
    },
  });
  const [base = 'origin/main', head, ...extraPositionals] = positionals;
  if (extraPositionals.length > 0) {
    throw new Error(
      `Expected at most a base ref and a head ref, but also got: ${extraPositionals.join(' ')}. Usage: yarn bench:compare [base-ref] [head-ref] [--pairs N] [--time-ms N] [--filter REGEX] [--json]`,
    );
  }
  const pairs = parsePositiveInteger('--pairs', values.pairs);
  const timeMs = parsePositiveInteger('--time-ms', values['time-ms']);
  const runArguments = ['--json', `--time-ms=${timeMs}`, `--filter=${values.filter}`];

  const temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'entity-benchmarks-'));
  // Outlive Ctrl-C so that `finally` removes the temporary directory. The signal also ends the
  // running child process, which makes `execFileSync` throw.
  process.on('SIGINT', () => {});
  try {
    // Checkouts find third-party packages here, in the parent of their own `node_modules`
    symlinkSync(
      path.join(repositoryRoot, 'node_modules'),
      path.join(temporaryDirectory, 'node_modules'),
    );
    const baseRoot = checkOutAndBuild(base, path.join(temporaryDirectory, 'base'));
    const headRoot =
      head === undefined
        ? repositoryRoot
        : checkOutAndBuild(head, path.join(temporaryDirectory, 'head'));

    const baseRuns: ScenarioResult[][] = [];
    const headRuns: ScenarioResult[][] = [];
    for (let pair = 0; pair < pairs; pair++) {
      // Alternate which side runs first so that a machine that slows down over time favors neither
      if (pair % 2 === 0) {
        baseRuns.push(runBenchmarks(baseRoot, runArguments));
        headRuns.push(runBenchmarks(headRoot, runArguments));
      } else {
        headRuns.push(runBenchmarks(headRoot, runArguments));
        baseRuns.push(runBenchmarks(baseRoot, runArguments));
      }
    }

    const labels = { base, head: head ?? 'working tree', pairs };
    const scenarios = compareRuns(baseRuns, headRuns);
    process.stdout.write(
      `${values.json ? JSON.stringify({ ...labels, scenarios }, null, 2) : renderComparisonTable(scenarios, labels)}\n`,
    );
  } catch (e) {
    if (e instanceof Error && 'signal' in e && e.signal === 'SIGINT') {
      process.exitCode = 130;
      return;
    }
    throw e;
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

/**
 * Extracts and builds a ref with the working tree's benchmarks and installed dependencies, so that
 * only the entity packages differ between the sides of a comparison.
 */
function checkOutAndBuild(ref: string, root: string): string {
  const workspaceLinks = path.join(root, 'node_modules', '@expo');
  mkdirSync(workspaceLinks, { recursive: true });
  const archive = `${root}.tar`;
  execFileSync('git', ['archive', `--output=${archive}`, ref], { cwd: repositoryRoot });
  execFileSync('tar', ['-xf', archive, '-C', root]);

  const benchmarks = path.join('packages', 'entity-benchmarks');
  rmSync(path.join(root, benchmarks), { recursive: true, force: true });
  for (const entry of ['package.json', 'src', 'tsconfig.json']) {
    cpSync(path.join(repositoryRoot, benchmarks, entry), path.join(root, benchmarks, entry), {
      recursive: true,
    });
  }

  for (const name of readdirSync(path.join(root, 'packages'))) {
    symlinkSync(path.join(root, 'packages', name), path.join(workspaceLinks, name));
    const installedDependencies = path.join(repositoryRoot, 'packages', name, 'node_modules');
    if (existsSync(installedDependencies)) {
      symlinkSync(installedDependencies, path.join(root, 'packages', name, 'node_modules'));
    }
  }

  // Skip type checking because the benchmarks may use types that the ref does not have yet. Send
  // the compiler's output to stderr to keep it out of `--json` output.
  execFileSync(
    path.join(repositoryRoot, 'node_modules', '.bin', 'tsc'),
    ['--build', '--noCheck', benchmarks],
    { cwd: root, stdio: ['ignore', 2, 2] },
  );
  return root;
}

function runBenchmarks(root: string, runArguments: readonly string[]): ScenarioResult[] {
  const cli = path.join(root, 'packages', 'entity-benchmarks', 'build', 'src', 'cli.js');
  const output = execFileSync(process.execPath, ['--expose-gc', cli, ...runArguments], {
    encoding: 'utf8',
  });
  return JSON.parse(output);
}

main();
