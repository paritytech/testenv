// Writes changed values into an environment file. yq finds each value's line, and only the value
// changes on that line: `yq -i` would also reformat flow mappings, sequence indents and comments.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { readYaml } from '../actions/env-manager/definition.js';

// `path` is the keys and indexes of the value: ['parachains', 0, 'program', 'version'].
function yqPath(path) {
  return path.map((key) => (typeof key === 'number' ? `[${key}]` : `.${key}`)).join('');
}

// Sets each change's `to` in place of its `from`. A value that is an alias, or that another change
// already set through a shared anchor or merge key, isn't edited again. Fails when a value isn't
// `from` before or `to` after the edit.
export function applyChanges(file, changes) {
  const expression = `[${changes.map((change) => `(${yqPath(change.path)})`).join(', ')}] | map({"line": line, "column": column, "kind": kind})`;
  const positions = JSON.parse(execFileSync('yq', ['-o=json', expression, file], { encoding: 'utf8' }));
  // From the rightmost value of each line, so an edit doesn't move the columns of those still to do.
  const edits = changes
    .map((change, index) => ({ change, ...positions[index] }))
    .filter(({ kind }) => kind !== 'alias')
    .sort((left, right) => left.line - right.line || right.column - left.column);
  const lines = readFileSync(file, 'utf8').split('\n');
  const editedPositions = new Set();
  for (const { change, line, column } of edits) {
    if (editedPositions.has(`${line}:${column}`)) continue;
    editedPositions.add(`${line}:${column}`);
    const text = lines[line - 1] ?? '';
    const start = text.indexOf(change.from, column - 1);
    if (start === -1) throw new Error(`${file}: ${yqPath(change.path)} isn't ${change.from}`);
    lines[line - 1] = text.slice(0, start) + change.to + text.slice(start + change.from.length);
  }
  writeFileSync(file, lines.join('\n'));

  const definition = readYaml(file);
  for (const change of changes) {
    const value = change.path.reduce((node, key) => node?.[key], definition);
    if (value !== change.to) throw new Error(`${file}: ${yqPath(change.path)} is ${value} after the edit, not ${change.to}`);
  }
}
