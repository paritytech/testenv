import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readYaml } from '../actions/env-manager/definition.js';
import { applyChanges } from './edit.js';

// Comments, flow mappings, unindented sequences and an anchor: what `yq -i` would reformat.
const INPUT_YAML = `# An example fork.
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
    writeFileSync(file, INPUT_YAML);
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
      INPUT_YAML.replaceAll('version: polkadot-stable2609', 'version: polkadot-stable2611').replace('v0.5.2-provider', 'v0.5.3-provider'),
    );
    assert.equal(readYaml(file).satellites[0].env.VERSION, 'v0.5.3-provider');
  });

  it('fail on a value other than the one the scan read', () => {
    assert.throws(
      () => applyChanges(file, [{ path: ['relaychain', 'program', 'version'], from: 'polkadot-stable2603', to: 'polkadot-stable2611' }]),
      /\.relaychain\.program\.version isn't polkadot-stable2603/,
    );
  });

  it('set a value shared through an alias and a merge key once', () => {
    const anchorYaml = `programs:
  omni: &omni
    version: polkadot-stable2609
parachains:
  - chain: one
    program: *omni
  - chain: two
    program:
      <<: *omni
`;
    writeFileSync(file, anchorYaml);
    applyChanges(file, [
      { path: ['parachains', 0, 'program', 'version'], from: 'polkadot-stable2609', to: 'polkadot-stable2611' },
      { path: ['parachains', 1, 'program', 'version'], from: 'polkadot-stable2609', to: 'polkadot-stable2611' },
    ]);
    assert.equal(readFileSync(file, 'utf8'), anchorYaml.replace('polkadot-stable2609', 'polkadot-stable2611'));
  });

  it('set two values on one line when the first gets shorter', () => {
    const flowYaml = 'satellites:\n  - { name: dub, version: v0.10.0, image_tag: v0.10.0-testnet }\n';
    writeFileSync(file, flowYaml);
    applyChanges(file, [
      { path: ['satellites', 0, 'version'], from: 'v0.10.0', to: 'v0.9.0' },
      { path: ['satellites', 0, 'image_tag'], from: 'v0.10.0-testnet', to: 'v0.9.0-testnet' },
    ]);
    assert.equal(readFileSync(file, 'utf8'), 'satellites:\n  - { name: dub, version: v0.9.0, image_tag: v0.9.0-testnet }\n');
  });
});
