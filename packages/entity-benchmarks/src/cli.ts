import { renderSingleRunTable } from './format.ts';
import { runBenchmarkSuiteAsync } from './runner.ts';
import { createBenchmarkScenarios } from './scenarios.ts';

function parseArgs(argv: readonly string[]): {
  verbose: boolean;
  json: boolean;
  countsOnly: boolean;
  filter: RegExp | undefined;
  timeMs: number;
} {
  let verbose = false;
  let json = false;
  let countsOnly = false;
  let filter: RegExp | undefined;
  let timeMs = 250;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--counts-only') {
      countsOnly = true;
    } else if (arg === '--filter' && argv[i + 1]) {
      filter = new RegExp(argv[++i]!, 'i');
    } else if (arg === '--time-ms' && argv[i + 1]) {
      timeMs = Number(argv[++i]!);
    }
  }

  return { verbose, json, countsOnly, filter, timeMs };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const scenarios = createBenchmarkScenarios();
  const results = await runBenchmarkSuiteAsync(scenarios, {
    countsOnly: args.countsOnly,
    filter: args.filter,
    minCpuTimeMs: args.timeMs,
  });

  if (args.json) {
    process.stdout.write(JSON.stringify(results, null, 2) + '\n');
  } else {
    process.stdout.write(renderSingleRunTable(results, { verbose: args.verbose }) + '\n');
  }
}

await main();
