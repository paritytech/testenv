// Scans every environment of environments/ and prints the report. `--write` writes the changes into
// the files, `--report <file>` also writes the report to the file. In a workflow it sets the
// outputs `complete`, true when every item is resolved, and `auto_merge`, true when only forks
// that fork-gate.yml tests change.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readYaml } from '../actions/env-manager/definition.js';
import { applyChanges } from './edit.js';
import { scanEnvironment } from './scan.js';
import { liveSources } from './sources.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const FINDING_LINES = {
  change: ({ label, current, to, detail }) => `- ${label}: ${current} → ${to}, ${detail}`,
  match: ({ label, current, detail }) => `- ${label}: ${current}, ${detail}`,
  kept: ({ label, current, detail }) => `- ${label}: kept ${current}, ${detail}`,
  unresolved: ({ label, detail }) => `- ${label}: unresolved, ${detail}`,
  'not scanned': ({ label, current, detail }) => `- ${label}: ${current}, not scanned, ${detail}`,
};

// The environment files fork-gate.yml tests: the files of its changed-files groups other than `all`.
function readGatedFiles() {
  const workflow = readYaml(path.join(root, '.github/workflows/fork-gate.yml'));
  const step = workflow.jobs.networks.steps.find((each) => each.id === 'changed');
  const groups = JSON.parse(execFileSync('yq', ['-o=json'], { input: step.with.files_yaml, encoding: 'utf8' }));
  delete groups.all;
  return Object.values(groups).flat();
}

function renderReport(results, ungatedFiles, unresolvedCount) {
  const sections = results.map(({ file, source, findings }) =>
    [`**${path.basename(file, '.yaml')}** follows ${source}`, ...findings.map((finding) => FINDING_LINES[finding.outcome](finding))].join('\n'),
  );
  const notes = [];
  if (ungatedFiles.length) notes.push(`No gate test covers ${ungatedFiles.join(', ')}, so a PR with these changes waits for a review.`);
  if (unresolvedCount) notes.push(`Unresolved items: ${unresolvedCount}, so the sync job fails after the PR step.`);
  return [
    'Each fork follows what its live network runs, and each genesis environment the newest upstream releases.',
    ...sections,
    ...notes,
  ].join('\n\n');
}

const { values: options } = parseArgs({ options: { write: { type: 'boolean' }, report: { type: 'string' } } });
const sources = liveSources({ token: process.env.GITHUB_TOKEN });
const files = readdirSync(path.join(root, 'environments'))
  .filter((name) => name.endsWith('.yaml'))
  .sort()
  .map((name) => `environments/${name}`);
const results = await Promise.all(
  files.map(async (file) => ({ file, ...(await scanEnvironment(readYaml(path.join(root, file)), sources)) })),
);

const changedResults = results.filter(({ findings }) => findings.some((finding) => finding.changes.length));
if (options.write) {
  for (const { file, findings } of changedResults) applyChanges(path.join(root, file), findings.flatMap((finding) => finding.changes));
}
const gatedFiles = readGatedFiles();
const ungatedFiles = changedResults.map(({ file }) => file).filter((file) => !gatedFiles.includes(file));
const unresolvedCount = results.flatMap(({ findings }) => findings).filter((finding) => finding.outcome === 'unresolved').length;

const report = renderReport(results, ungatedFiles, unresolvedCount);
console.log(report);
if (options.report) writeFileSync(options.report, `${report}\n`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `complete=${unresolvedCount === 0}\nauto_merge=${changedResults.length > 0 && ungatedFiles.length === 0}\n`,
  );
}
