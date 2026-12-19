import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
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
import type { ComparisonPair } from './format.ts';
import { compareRuns, renderComparisonTable } from './format.ts';
import type { ScenarioResult } from './runner.ts';

const repositoryRoot = path.resolve(import.meta.dirname, '../../../..');
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40,64}$/;

class UserSignalError extends Error {
  constructor(public readonly signal: 'SIGINT' | 'SIGTERM') {
    super(`Interrupted by ${signal}`);
  }
}

let activeChild: ChildProcess | null = null;
let pendingSignal: 'SIGINT' | 'SIGTERM' | null = null;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      filter: { type: 'string', default: '' },
      json: { type: 'boolean', default: false },
      pairs: { type: 'string', default: '5' },
      'time-ms': { type: 'string', default: DEFAULT_TIME_MS },
    },
  });
  const [baseRef = 'origin/main', headRef, ...extraPositionals] = positionals;
  if (extraPositionals.length > 0) {
    throw new Error(
      `Expected at most a base ref and a head ref, but also got: ${extraPositionals.join(' ')}. Usage: yarn bench:compare [base-ref] [head-ref] [--pairs N] [--time-ms N] [--filter REGEX] [--json]`,
    );
  }
  const pairs = parsePositiveInteger('--pairs', values.pairs);
  const timeMs = parsePositiveInteger('--time-ms', values['time-ms']);
  const runArguments = ['--json', `--time-ms=${timeMs}`, `--filter=${values.filter}`];

  const baseCommit = await resolveCommitAsync(baseRef);
  const headCommit = headRef === undefined ? null : await resolveCommitAsync(headRef);

  // Install signal handlers before creating the temporary directory and keep them registered until
  // recursive removal finishes so a late SIGINT/SIGTERM cannot leave temporary files behind.
  const onSignal = (signal: NodeJS.Signals): void => {
    if (signal === 'SIGINT' || signal === 'SIGTERM') {
      pendingSignal = signal;
      activeChild?.kill(signal);
    }
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  let temporaryDirectory: string | null = null;
  try {
    try {
      if (pendingSignal) {
        throw new UserSignalError(pendingSignal);
      }
      temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'entity-benchmarks-'));
      // Checkouts find third-party packages here, in the parent of their own `node_modules`
      symlinkSync(
        path.join(repositoryRoot, 'node_modules'),
        path.join(temporaryDirectory, 'node_modules'),
      );
      const baseRoot = await checkOutAndBuildAsync(
        baseCommit,
        path.join(temporaryDirectory, 'base'),
      );
      const headRoot =
        headCommit === null
          ? repositoryRoot
          : await checkOutAndBuildAsync(headCommit, path.join(temporaryDirectory, 'head'));

      const completedPairs: ComparisonPair[] = [];
      for (let pairIndex = 0; pairIndex < pairs; pairIndex++) {
        // Alternate which side runs first so that a machine that slows down over time favors neither
        if (pairIndex % 2 === 0) {
          const base = await runBenchmarksAsync(baseRoot, runArguments);
          const head = await runBenchmarksAsync(headRoot, runArguments);
          completedPairs.push({ base, head });
        } else {
          const head = await runBenchmarksAsync(headRoot, runArguments);
          const base = await runBenchmarksAsync(baseRoot, runArguments);
          completedPairs.push({ base, head });
        }
      }

      const labels = {
        base: formatRefLabel(baseRef, baseCommit),
        head: headCommit === null ? 'working tree' : formatRefLabel(headRef!, headCommit),
        pairs,
      };
      const scenarios = compareRuns(completedPairs);
      if (pendingSignal) {
        throw new UserSignalError(pendingSignal);
      }
      process.stdout.write(
        `${values.json ? JSON.stringify({ ...labels, scenarios }, null, 2) : renderComparisonTable(scenarios, labels)}\n`,
      );
    } catch (e) {
      if (e instanceof UserSignalError) {
        process.exitCode = e.signal === 'SIGINT' ? 130 : 143;
        return;
      }
      throw e;
    } finally {
      if (temporaryDirectory !== null) {
        rmSync(temporaryDirectory, { recursive: true, force: true });
      }
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

async function resolveCommitAsync(ref: string): Promise<string> {
  let stdout: string;
  try {
    ({ stdout } = await runCommandAsync(
      'git',
      ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`],
      { cwd: repositoryRoot, captureStdout: true },
    ));
  } catch (e) {
    if (e instanceof UserSignalError) {
      throw e;
    }
    throw new Error(
      `Unknown git revision ${JSON.stringify(ref)}. Pass a single commit ref such as a branch, tag, or SHA (for example, "origin/main").`,
      { cause: e },
    );
  }
  const commit = stdout.trim();
  // Reject revision expressions like `^HEAD` that rev-parse accepts with a `^` prefix
  if (!COMMIT_SHA_PATTERN.test(commit)) {
    throw new Error(
      `Invalid git revision ${JSON.stringify(ref)}: expected a single commit SHA, got ${JSON.stringify(commit)}.`,
    );
  }
  return commit;
}

function formatRefLabel(ref: string, commit: string): string {
  const shortCommit = commit.slice(0, 9);
  return ref === commit || ref === shortCommit ? shortCommit : `${ref} (${shortCommit})`;
}

/**
 * Extracts and builds a commit with the working tree's benchmarks and installed dependencies, so
 * that only the entity packages differ between the sides of a comparison.
 */
async function checkOutAndBuildAsync(commit: string, root: string): Promise<string> {
  const workspaceLinks = path.join(root, 'node_modules', '@expo');
  mkdirSync(workspaceLinks, { recursive: true });
  const archive = `${root}.tar`;
  await runCommandAsync('git', ['archive', `--output=${archive}`, commit], {
    cwd: repositoryRoot,
  });
  await runCommandAsync('tar', ['-xf', archive, '-C', root]);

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
  await runCommandAsync(
    path.join(repositoryRoot, 'node_modules', '.bin', 'tsc'),
    ['--build', '--noCheck', benchmarks],
    { cwd: root, forwardStdoutToStderr: true },
  );
  return root;
}

async function runBenchmarksAsync(
  root: string,
  runArguments: readonly string[],
): Promise<ScenarioResult[]> {
  const cli = path.join(root, 'packages', 'entity-benchmarks', 'build', 'src', 'cli.js');
  const { stdout } = await runCommandAsync(
    process.execPath,
    ['--expose-gc', cli, ...runArguments],
    {
      captureStdout: true,
    },
  );
  return JSON.parse(stdout);
}

async function runCommandAsync(
  command: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly captureStdout?: boolean;
    readonly forwardStdoutToStderr?: boolean;
  } = {},
): Promise<{ readonly stdout: string }> {
  if (pendingSignal) {
    throw new UserSignalError(pendingSignal);
  }
  const stdoutStdio = options.captureStdout
    ? 'pipe'
    : options.forwardStdoutToStderr
      ? 2
      : 'inherit';
  const child = spawn(command, args, {
    cwd: options.cwd,
    stdio: ['ignore', stdoutStdio, 'inherit'],
  });
  activeChild = child;

  const chunks: Buffer[] = [];
  if (child.stdout) {
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
  }

  return await new Promise((resolve, reject) => {
    child.on('error', (e) => {
      activeChild = null;
      reject(e);
    });
    child.on('close', (code, signal) => {
      activeChild = null;
      if (pendingSignal) {
        reject(new UserSignalError(pendingSignal));
        return;
      }
      if (signal) {
        reject(new Error(`Command terminated by ${signal}: ${command} ${args.join(' ')}`));
        return;
      }
      if (code !== 0) {
        reject(new Error(`Command failed (${code}): ${command} ${args.join(' ')}`));
        return;
      }
      resolve({ stdout: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

await main();
