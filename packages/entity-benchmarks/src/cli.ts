import process from 'node:process';
import { parseArgs } from 'node:util';

import { DEFAULT_TIME_MS, parsePositiveInteger } from './args.ts';
import { renderRunTable } from './format.ts';
import type { ScenarioResult } from './runner.ts';
import { measureScenarioAsync } from './runner.ts';
import { scenarios } from './scenarios.ts';

const { values } = parseArgs({
  options: {
    'counts-only': { type: 'boolean', default: false },
    filter: { type: 'string', default: '' },
    json: { type: 'boolean', default: false },
    'time-ms': { type: 'string', default: DEFAULT_TIME_MS },
  },
});

const timeMs = values['counts-only'] ? null : parsePositiveInteger('--time-ms', values['time-ms']);
const filter = new RegExp(values.filter, 'i');
const matchingScenarios = scenarios.filter(({ name }) => filter.test(name));
if (matchingScenarios.length === 0) {
  throw new Error(
    `No scenario name matches --filter ${JSON.stringify(values.filter)}. Pass a regular expression that matches one of:\n${scenarios.map(({ name }) => `  ${name}`).join('\n')}`,
  );
}

const results: ScenarioResult[] = [];
for (const scenario of matchingScenarios) {
  results.push(await measureScenarioAsync(scenario, timeMs));
}
process.stdout.write(
  `${values.json ? JSON.stringify(results, null, 2) : renderRunTable(results)}\n`,
);
