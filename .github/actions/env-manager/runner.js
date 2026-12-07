// The GitHub Actions runner's interface: inputs come in environment variables, outputs, state,
// job variables and the summary go to the files the runner names.
import { appendFileSync } from 'node:fs';

export function input(name) {
  return (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim();
}

function appendLine(fileVariable, line) {
  appendFileSync(process.env[fileVariable], `${line}\n`);
}

export function setOutput(name, value) {
  appendLine('GITHUB_OUTPUT', `${name}=${value}`);
}

// The post step reads it back as STATE_<name>.
export function saveState(name, value) {
  appendLine('GITHUB_STATE', `${name}=${value}`);
}

export function exportVariable(name, value) {
  appendLine('GITHUB_ENV', `${name}=${value}`);
}

export function appendSummary(markdown) {
  appendLine('GITHUB_STEP_SUMMARY', markdown);
}

export async function group(title, body) {
  console.log(`::group::${title}`);
  try {
    await body();
  } finally {
    console.log('::endgroup::');
  }
}

export function sleep(seconds) {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

// Runs the step, turning a thrown error into a failed step with the error's message.
export async function run(step) {
  try {
    await step();
  } catch (error) {
    console.log(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
