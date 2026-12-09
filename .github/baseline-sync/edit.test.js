import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readYaml } from '../actions/env-manager/definition.js';
import { applyChanges } from './edit.js';

// Comments, flow mappings, unindented sequences and an anchor: what `yq -i` would reformat.
const ORIGINAL = `# An example fork.
name: example
relaychain:
  program:
    name: polkadot
    version: polkadot-stable2609
    extra_bins: [polkadot-execute-worker, polkadot-prepare-worker]
parachains:
- chain: asset-hub
  program:
  # A comment indented less than its mapping.
    version: polkadot-stable2609 # pinned by the sync
    ports: { rpc: { port: 9944 } }
satellites:
  - name: storage-provider
    version: &provider-version v0.5.2-provider
    env:
      VERSION: *provider-version
`;

describe('applyChanges', () => {
  let directory;
  let file;
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'baseline-sync-'));
    file = path.join(directory, 'example.yaml');
    writeFileSync(file, ORIGINAL);
  });
  afterEach(() => rmSync(directory, { recursive: true }));

  it('change only the values, and set an alias through its anchor', () => {
    applyChanges(file, [
      { path: ['relaychain', 'program', 'version'], from: 'polkadot-stable2609', to: 'polkadot-stable2611' },
      { path: ['parachains', 0, 'program', 'version'], from: 'polkadot-stable2609', to: 'polkadot-stable2611' },
      { path: ['satellites', 0, 'version'], from: 'v0.5.2-provider', to: 'v0.5.3-provider' },
      { path: ['satellites', 0, 'env', 'VERSION'], from: 'v0.5.2-provider', to: 'v0.5.3-provider' },
    ]);
    assert.equal(
      readFileSync(file, 'utf8'),
      ORIGINAL.replaceAll('version: polkadot-stable2609', 'version: polkadot-stable2611').replace('v0.5.2-provider', 'v0.5.3-provider'),
    );
    assert.equal(readYaml(file).satellites[0].env.VERSION, 'v0.5.3-provider');
  });

  it('fail on a value other than the one the scan read', () => {
    assert.throws(
      () => applyChanges(file, [{ path: ['relaychain', 'program', 'version'], from: 'polkadot-stable2603', to: 'polkadot-stable2611' }]),
      /\.relaychain\.program\.version isn't polkadot-stable2603/,
    );
  });
});
