// Spawns the environment on env-manager and waits until it runs. post.js prints its events and logs and deletes it.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { envManager } from './api.js';
import { runArtifacts } from './artifacts.js';
import { applyOverrides, OVERRIDE_INPUTS, readYaml } from './definition.js';
import { githubReleases } from './releases.js';
import { appendSummary, exportVariable, input, run, saveState, setOutput } from './runner.js';

const actionDirectory = path.dirname(fileURLToPath(import.meta.url));
// The action's own checkout of testenv, so a commit's action spawns that commit's definitions.
const repositoryRoot = path.resolve(actionDirectory, '../../..');

run(async () => {
  rejectUndeclaredInputs();

  const environment = input('environment');
  const file = path.join(repositoryRoot, 'environments', `${environment}.yaml`);
  if (!existsSync(file)) throw new Error(`testenv has no environment ${environment}: ${file} doesn't exist`);

  const bite = input('bite');
  if (bite !== 'fresh' && bite !== 'auto') throw new Error(`bite is fresh or auto, not ${bite}`);

  const overrides = Object.fromEntries(OVERRIDE_INPUTS.map((name) => [name, input(name)]));
  const token = input('github_token');
  const sources = {
    releases: githubReleases(token),
    artifacts: runArtifacts(token, process.env.GITHUB_REPOSITORY, process.env.GITHUB_RUN_ID),
  };
  const { definition, changes } = await applyOverrides(readYaml(file), overrides, sources);
  for (const change of changes) console.log(change);
  const description =
    input('description') ||
    `${process.env.GITHUB_REPOSITORY}/${process.env.GITHUB_WORKFLOW}#${process.env.GITHUB_RUN_ID} ${environment} attempt ${process.env.GITHUB_RUN_ATTEMPT ?? 1}`;

  const api = envManager(input('api_url'), input('api_key'));
  const id = await api.spawn(environment, { description, bite, definition });
  saveState('instance_id', id);
  setOutput('instance_id', id);
  setOutput('instance_url', api.instanceUrl(id));
  setOutput('ui_url', api.uiUrl(id));
  console.log(`Spawned ${environment} as ${id}: ${api.uiUrl(id)}`);
  appendSummary(
    [
      `**env-manager instance:** [${id}](${api.uiUrl(id)}) of \`${environment}\``,
      ...changes.map((change) => `- ${change}`),
      '',
    ].join('\n'),
  );

  const detail = await waitUntilRunning(api, id);
  const stackUrl = detail.stack_url ?? '';
  if (stackUrl) {
    await waitForStackDescriptor(stackUrl);
    exportVariable('STACK', stackUrl);
  }
  setOutput('stack_url', stackUrl);
  console.log(`${id} runs; stack descriptor: ${stackUrl || 'none'}`);
  appendSummary(`Stack descriptor: ${stackUrl || 'none'}`);
});

// The runner passes inputs the action doesn't declare with only a warning, which would leave a
// misspelled override silently unapplied.
function rejectUndeclaredInputs() {
  const declared = Object.keys(readYaml(path.join(actionDirectory, 'action.yml')).inputs).map((name) => `INPUT_${name.toUpperCase()}`);
  const unknown = Object.keys(process.env)
    .filter((variable) => variable.startsWith('INPUT_') && !declared.includes(variable))
    .map((variable) => variable.slice('INPUT_'.length).toLowerCase());
  if (unknown.length > 0) throw new Error(`the action has no input ${unknown.join(', ')}`);
}

// A fork's bite and spawn take up to two hours, which the calling job's timeout bounds.
async function waitUntilRunning(api, id) {
  let previousStatus;
  for (;;) {
    // About ten minutes of retries cover an env-manager restart.
    const detail = await api.get(id, { attempts: 25 });
    if (detail.status !== previousStatus) console.log(`${id}: ${detail.status}`);
    previousStatus = detail.status;
    if (detail.status === 'running') return detail;
    if (detail.status === 'failed') {
      throw new Error(`${id} failed: ${detail.failure?.reason ?? 'env-manager did not report a reason'}`);
    }
    if (detail.status !== 'pending') throw new Error(`${id} is ${detail.status} and will not run`);
    await sleep(30_000);
  }
}

// A new instance's hostname can take several minutes to resolve after it runs.
async function waitForStackDescriptor(url) {
  let lastProblem;
  for (let attempt = 1; attempt <= 90; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (response.ok) return;
      lastProblem = `status ${response.status}`;
    } catch (error) {
      lastProblem = error.cause?.message ?? error.message;
    }
    await sleep(10_000);
  }
  throw new Error(`the instance runs but its stack descriptor ${url} doesn't answer (last attempt: ${lastProblem})`);
}
