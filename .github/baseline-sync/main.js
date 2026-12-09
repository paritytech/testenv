// Scans every environment of environments/ and prints a report per sync branch: baseline/tested
// has the files fork-gate.yml tests, baseline/untested the others. `--write` writes the changes
// into the files, `--report-dir <dir>` writes each branch's report to <dir>/<branch>.md. In a
// workflow it also appends the reports to the job summary and sets, per branch, `<branch>_files`,
// the changed files, and `<branch>_complete`, true when every item of the branch's files was
// read; `complete` is the same for all files.
import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readYaml } from '../actions/env-manager/definition.js';
import { appendSummary, setOutput } from '../actions/env-manager/runner.js';
import { applyChanges } from './edit.js';
import { scanEnvironment } from './scan.js';
import { createLiveSources } from './sources.js';

// Outside a workflow, the runner's files don't exist.
const inWorkflow = Boolean(process.env.GITHUB_OUTPUT);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const FINDING_LINES = {
  change: ({ label, current, to, detail }) => `- ${label}: ${current} → ${to}, ${detail}`,
  match: ({ label, current, detail }) => `- ${label}: ${current}, ${detail}`,
  kept: ({ label, current, detail }) => `- ${label}: kept ${current}, ${detail}`,
  unresolved: ({ label, detail }) => `- ${label}: unresolved, ${detail}`,
  'not scanned': ({ label, current, detail }) => `- ${label}: ${current}, not scanned, ${detail}`,
};

// The environment files fork-gate.yml tests: the files of its changed-files groups other than `all`.
function readGateFiles() {
  const workflow = readYaml(path.join(root, '.github/workflows/fork-gate.yml'));
  const step = workflow.jobs.networks.steps.find((each) => each.id === 'changed');
  const groups = JSON.parse(execFileSync('yq', ['-o=json'], { input: step.with.files_yaml, encoding: 'utf8' }));
  delete groups.all;
  return Object.values(groups).flat();
}

const BRANCH_INTROS = {
  tested: () => 'The fork gate tests these files, so this PR merges itself once the gate passes.',
  untested: (changedFiles) => `No gate test covers ${changedFiles.join(', ') || 'these files'}, so this PR waits for a review.`,
};

function isComplete({ findings }) {
  return findings.every((finding) => finding.outcome !== 'unresolved');
}

function hasChanges({ findings }) {
  return findings.some((finding) => finding.changes.length);
}

function renderReport(branch, results) {
  const sections = results.map(({ file, source, findings }) =>
    [`**${path.basename(file, '.yaml')}** follows ${source}`, ...findings.map((finding) => FINDING_LINES[finding.outcome](finding))].join('\n'),
  );
  const unresolvedCount = results.flatMap(({ findings }) => findings).filter((finding) => finding.outcome === 'unresolved').length;
  return [
    'Each fork follows what its live network runs, and each genesis environment the newest upstream releases.',
    BRANCH_INTROS[branch](results.filter(hasChanges).map(({ file }) => file)),
    ...sections,
    ...(unresolvedCount ? [`Unresolved items: ${unresolvedCount}, so the sync job fails after the PR steps.`] : []),
  ].join('\n\n');
}

const { values: options } = parseArgs({ options: { write: { type: 'boolean' }, 'report-dir': { type: 'string' } } });
const sources = createLiveSources({ token: process.env.GITHUB_TOKEN });
const files = readdirSync(path.join(root, 'environments'))
  .filter((name) => name.endsWith('.yaml'))
  .sort()
  .map((name) => `environments/${name}`);
const results = await Promise.all(
  files.map(async (file) => ({ file, ...(await scanEnvironment(readYaml(path.join(root, file)), sources)) })),
);

if (options.write) {
  for (const { file, findings } of results.filter(hasChanges)) {
    applyChanges(path.join(root, file), findings.flatMap((finding) => finding.changes));
  }
}

const gateFiles = readGateFiles();
const branches = {
  tested: results.filter(({ file }) => gateFiles.includes(file)),
  untested: results.filter(({ file }) => !gateFiles.includes(file)),
};
if (inWorkflow) setOutput('complete', results.every(isComplete));
for (const [branch, branchResults] of Object.entries(branches)) {
  const report = renderReport(branch, branchResults);
  console.log(`baseline/${branch}\n\n${report}\n`);
  if (options['report-dir']) writeFileSync(path.join(options['report-dir'], `${branch}.md`), `${report}\n`);
  if (inWorkflow) {
    appendSummary(`## baseline/${branch}\n\n${report}\n`);
    setOutput(`${branch}_files`, branchResults.filter(hasChanges).map(({ file }) => file).join(' '));
    setOutput(`${branch}_complete`, branchResults.every(isComplete));
  }
}
