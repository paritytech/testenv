import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyOverrides, imageTagForRelease, OVERRIDE_INPUTS, readYaml } from './definition.js';

const environments = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../environments');

const releases = {
  async fetchLatestTag(repo) {
    const latest = { 'paritytech/polkadot-sdk': 'polkadot-stable2612' };
    if (!latest[repo]) throw new Error(`no latest release of ${repo} in the test`);
    return latest[repo];
  },
  async fetchAssetNames(repo, tag) {
    const assets = {
      'paseo-network/runtimes@v2.5.5': ['paseo_runtime.compressed.wasm', 'paseo_fast_runtime.compressed.wasm', 'asset-hub-paseo_runtime.compressed.wasm'],
      'paritytech/individuality-community@v0.3.7': [
        'next_asset_hub_paseo_runtime.compact.compressed.wasm',
        'next_people_paseo_runtime.compact.compressed.wasm',
      ],
      'paritytech/polkadot-sdk@polkadot-stable2612': [
        'polkadot',
        'westend_runtime-v1021000.compact.compressed.wasm',
        'asset-hub-westend_runtime-v1021000.compact.compressed.wasm',
        'people-westend_runtime-v1021000.compact.compressed.wasm',
      ],
      'paritytech/polkadot-sdk@polkadot-stable2612-1': ['polkadot'],
      'paritytech/web3-storage@v0.5.4-paseo': [
        'storage_paseo_runtime.compact.compressed.wasm',
        'storage-provider-node-v0.5.4-x86_64-unknown-linux-gnu.tar.gz',
      ],
    };
    if (!assets[`${repo}@${tag}`]) throw new Error(`${repo} has no release ${tag} in the test`);
    return assets[`${repo}@${tag}`];
  },
};

function read(environment) {
  return readYaml(path.join(environments, `${environment}.yaml`));
}

// The artifacts of a run of `repo`, as { id, name, expired, digest, files }.
function runArtifacts(repo, artifacts) {
  return {
    repo,
    runUrl: `https://github.com/${repo}/actions/runs/7`,
    async list() {
      return artifacts.map(({ files, ...artifact }) => artifact);
    },
    async listEntries(artifact) {
      return artifacts.find((each) => each.id === artifact.id).files;
    },
  };
}

const digest = (n) => `sha256:${String(n).repeat(64)}`;

// individuality-community's e2e build: one zip with both runtimes, in each encoding.
const individualityRun = runArtifacts('paritytech/individuality-community', [
  { id: 11, name: 'release-gate-fork-logs-previewnet-target', expired: false, digest: digest(1), files: ['fork.log'] },
  {
    id: 12,
    name: 'e2e-runtime-wasm',
    expired: false,
    digest: digest(2),
    files: [
      'next_asset_hub_paseo_runtime.compact.compressed.wasm',
      'next_asset_hub_paseo_runtime.wasm',
      'next_people_paseo_runtime.compact.compressed.wasm',
      'next_people_paseo_runtime.wasm',
    ],
  },
]);

async function override(environment, overrides, artifacts = individualityRun) {
  return (await applyOverrides(read(environment), overrides, { releases, artifacts })).definition;
}

async function changes(environment, overrides, artifacts = individualityRun) {
  return (await applyOverrides(read(environment), overrides, { releases, artifacts })).changes;
}

const parachain = (definition, chain) => definition.parachains.find((para) => para.chain === chain);
const satellite = (definition, name) => definition.satellites.find((each) => each.name === name);

describe('no override inputs', () => {
  for (const file of readdirSync(environments).filter((name) => name.endsWith('.yaml'))) {
    it(`leave ${file} unchanged`, async () => {
      const definition = readYaml(path.join(environments, file));
      const empty = Object.fromEntries(OVERRIDE_INPUTS.map((name) => [name, '']));
      assert.deepEqual(await applyOverrides(definition, empty, { releases, artifacts: individualityRun }), { definition, changes: [] });
    });
  }
});

describe('binaries', () => {
  it('set the release of every chain running the binary on previewnet-fork', async () => {
    const definition = await override('previewnet-fork', { binary_polkadot_omni_node: 'paritytech/polkadot-sdk@polkadot-stable2612' });
    for (const para of definition.parachains) {
      assert.equal(para.program.version, 'polkadot-stable2612');
      assert.equal(para.program.repo_url, 'github.com/paritytech/polkadot-sdk');
      assert.equal(para.program.image, 'docker.io/parity/polkadot-omni-node');
    }
    assert.equal(definition.relaychain.program.version, 'polkadot-stable2609');
  });

  it('resolve @latest on westend-stack-fork', async () => {
    const definition = await override('westend-stack-fork', { binary_polkadot_parachain: 'paritytech/polkadot-sdk@latest' });
    assert.deepEqual(parachain(definition, 'asset-hub-westend').program, {
      name: 'polkadot-parachain',
      version: 'polkadot-stable2612',
      repo_url: 'github.com/paritytech/polkadot-sdk',
      image: 'docker.io/parity/polkadot-parachain',
    });
    assert.equal(parachain(definition, 'people-westend').program.version, 'polkadot-stable2612');
  });

  it('set an image on paseo-next-v2-fork', async () => {
    const definition = await override('paseo-next-v2-fork', { binary_polkadot: 'ghcr.io/paritytech/polkadot:pr-123' });
    assert.deepEqual(definition.relaychain.program, {
      name: 'polkadot',
      version: 'pr-123',
      repo_url: 'github.com/paritytech/polkadot-sdk',
      image: 'ghcr.io/paritytech/polkadot',
      extra_bins: ['polkadot-execute-worker', 'polkadot-prepare-worker'],
    });
  });

  it('set a release of another repository on paseo-local', async () => {
    const definition = await override('paseo-local', { binary_polkadot: 'paritytech/release-automation@polkadot-weekly2026w48-rc1' });
    assert.equal(definition.relaychain.program.version, 'polkadot-weekly2026w48-rc1');
    assert.equal(definition.relaychain.program.repo_url, 'github.com/paritytech/release-automation');
  });
});

describe('runtimes', () => {
  it('take the role\'s asset on previewnet-fork', async () => {
    const definition = await override('previewnet-fork', { runtime_people: 'paritytech/individuality-community@v0.3.7' });
    assert.deepEqual(parachain(definition, 'individuality-local').runtime, {
      repo_url: 'github.com/paritytech/individuality-community',
      version: 'v0.3.7',
      name: 'next_people_paseo_runtime',
    });
    assert.equal(parachain(definition, 'asset-hub-local').runtime, undefined);
  });

  it('find the asset with the spec version in its name on westend-stack-fork', async () => {
    const definition = await override('westend-stack-fork', {
      runtime_relay: 'paritytech/polkadot-sdk@latest',
      runtime_asset_hub: 'paritytech/polkadot-sdk@polkadot-stable2612',
    });
    assert.deepEqual(definition.relaychain.runtime, {
      repo_url: 'github.com/paritytech/polkadot-sdk',
      version: 'polkadot-stable2612',
      name: 'westend_runtime-v1021000',
    });
    assert.deepEqual(parachain(definition, 'asset-hub-westend').runtime, {
      repo_url: 'github.com/paritytech/polkadot-sdk',
      version: 'polkadot-stable2612',
      name: 'asset-hub-westend_runtime-v1021000',
    });
  });

  it('take paseo_runtime for the relay of paseo-next-v2-fork', async () => {
    const definition = await override('paseo-next-v2-fork', { runtime_relay: 'paseo-network/runtimes@v2.5.5' });
    assert.deepEqual(definition.relaychain.runtime, {
      repo_url: 'github.com/paseo-network/runtimes',
      version: 'v2.5.5',
      name: 'paseo_runtime',
    });
  });

  it('take a release asset URL on paseo-next-v2-fork', async () => {
    const definition = await override('paseo-next-v2-fork', {
      runtime_bulletin: 'https://github.com/paritytech/polkadot-bulletin-chain/releases/download/v0.0.31-paseo/bulletin_paseo_runtime.compact.compressed.wasm',
    });
    assert.deepEqual(parachain(definition, 'bulletin-next').runtime, {
      repo_url: 'github.com/paritytech/polkadot-bulletin-chain',
      version: 'v0.0.31-paseo',
      name: 'bulletin_paseo_runtime',
    });
  });

  it('use the asset a chain already takes from the repository on paseo-local', async () => {
    const definition = await override('paseo-local', { runtime_relay: 'paseo-network/runtimes@v2.5.0-relay' });
    assert.deepEqual(definition.relaychain.runtime, {
      name: 'paseo_runtime',
      version: 'v2.5.0-relay',
      repo_url: 'github.com/paseo-network/runtimes',
    });
  });

  it('take the Web3 Storage runtime on previewnet-fork', async () => {
    const definition = await override('previewnet-fork', { runtime_web3_storage: 'paritytech/web3-storage@v0.5.4-paseo' });
    assert.deepEqual(parachain(definition, 'web3-storage-local').runtime, {
      repo_url: 'github.com/paritytech/web3-storage',
      version: 'v0.5.4-paseo',
      name: 'storage_paseo_runtime',
    });
  });
});

describe('what an input set', () => {
  it('is one line per input, with @latest resolved', async () => {
    assert.deepEqual(
      await changes('previewnet-fork', {
        binary_polkadot: 'paritytech/polkadot-sdk@latest',
        runtime_people: 'paritytech/individuality-community@v0.3.7',
        service_device_uniqueness_backend: 'docker.io/paritytech/device-uniqueness-backend:v0.9.0-testnet',
        service_storage_provider_node: 'paritytech/web3-storage@v0.5.3-provider',
      }),
      [
        'binary_polkadot: paritytech/polkadot-sdk@latest → paritytech/polkadot-sdk@polkadot-stable2612 on paseo-local',
        'runtime_people: paritytech/individuality-community@v0.3.7 → next_people_paseo_runtime of paritytech/individuality-community@v0.3.7 on individuality-local',
        'service_device_uniqueness_backend: docker.io/paritytech/device-uniqueness-backend:v0.9.0-testnet → ' +
          'dub (docker.io/paritytech/device-uniqueness-backend:v0.9.0-testnet), ' +
          'dub-chain-writer (docker.io/paritytech/device-uniqueness-backend:v0.9.0-testnet), ' +
          'dub-invite-pool (docker.io/paritytech/device-uniqueness-backend:v0.9.0-testnet)',
        'service_storage_provider_node: paritytech/web3-storage@v0.5.3-provider → paritytech/web3-storage@v0.5.3-provider on storage-provider',
      ],
    );
  });

  it('shows the image a service release runs', async () => {
    assert.deepEqual(await changes('westend-stack-fork', { service_eth_rpc: 'paritytech/polkadot-sdk@polkadot-stable2612' }), [
      'service_eth_rpc: paritytech/polkadot-sdk@polkadot-stable2612 → paritytech/polkadot-sdk@polkadot-stable2612 on eth-rpc (docker.io/parity/eth-rpc:stable2612)',
    ]);
  });
});

describe('services', () => {
  it('set an eth-rpc release and its image tag on westend-stack-fork', async () => {
    const definition = await override('westend-stack-fork', { service_eth_rpc: 'paritytech/polkadot-sdk@polkadot-stable2612' });
    const ethRpc = satellite(definition, 'eth-rpc');
    assert.deepEqual(
      { version: ethRpc.version, repo_url: ethRpc.repo_url, image: ethRpc.image, image_tag: ethRpc.image_tag },
      { version: 'polkadot-stable2612', repo_url: 'github.com/paritytech/polkadot-sdk', image: 'docker.io/parity/eth-rpc', image_tag: 'stable2612' },
    );
  });

  it('set a DUB release on its three satellites, with the -testnet image, on paseo-next-v2-fork', async () => {
    const definition = await override('paseo-next-v2-fork', {
      service_device_uniqueness_backend: 'paritytech/device-uniqueness-backend-community@v0.11.0',
    });
    for (const name of ['dub', 'dub-chain-writer', 'dub-invite-pool']) {
      const dub = satellite(definition, name);
      assert.deepEqual(
        { version: dub.version, repo_url: dub.repo_url, image: dub.image, image_tag: dub.image_tag },
        {
          version: 'v0.11.0',
          repo_url: 'github.com/paritytech/device-uniqueness-backend-community',
          image: 'docker.io/paritytech/device-uniqueness-backend',
          image_tag: 'v0.11.0-testnet',
        },
      );
    }
  });

  it('set a DUB release from v0.12.0 with its one image, unsuffixed, on paseo-next-v2-fork', async () => {
    const definition = await override('paseo-next-v2-fork', {
      service_device_uniqueness_backend: 'paritytech/device-uniqueness-backend-community@v0.12.0',
    });
    for (const name of ['dub', 'dub-chain-writer', 'dub-invite-pool']) {
      const dub = satellite(definition, name);
      assert.deepEqual({ version: dub.version, image_tag: dub.image_tag }, { version: 'v0.12.0', image_tag: 'v0.12.0' });
    }
  });

  it('set a DUB release before v0.12.0 with the -testnet image on previewnet', async () => {
    const definition = await override('previewnet', {
      service_device_uniqueness_backend: 'paritytech/device-uniqueness-backend-community@v0.11.0',
    });
    const dub = satellite(definition, 'dub');
    assert.deepEqual({ version: dub.version, image_tag: dub.image_tag }, { version: 'v0.11.0', image_tag: 'v0.11.0-testnet' });
  });

  it('set a DUB image on previewnet-fork', async () => {
    const definition = await override('previewnet-fork', {
      service_device_uniqueness_backend: 'docker.io/paritytech/device-uniqueness-backend:v0.9.0-testnet',
    });
    const dub = satellite(definition, 'dub-invite-pool');
    assert.deepEqual(
      { version: dub.version, image: dub.image, image_tag: dub.image_tag },
      { version: 'v0.11.0', image: 'docker.io/paritytech/device-uniqueness-backend', image_tag: 'v0.9.0-testnet' },
    );
  });

  it('set the storage provider release on previewnet-fork', async () => {
    const definition = await override('previewnet-fork', { service_storage_provider_node: 'paritytech/web3-storage@v0.5.3-provider' });
    const provider = satellite(definition, 'storage-provider');
    assert.equal(provider.version, 'v0.5.3-provider');
    assert.equal(provider.env.VERSION, 'v0.5.3-provider');
  });
});

describe('errors', () => {
  const cases = [
    ['previewnet-fork', { binary_polkadot_parachain: 'paritytech/polkadot-sdk@polkadot-stable2612' }, /no chain of previewnet-fork runs polkadot-parachain/],
    ['paseo-local', { binary_polkadot: 'docker.io/parity/polkadot:polkadot-stable2612' }, /starts with "polkadot-"/],
    ['paseo-local', { binary_polkadot: 'docker.io/parity/polkadot' }, /isn't <owner>\/<repo>@<tag> or <image>:<tag>/],
    ['paseo-local', { binary_polkadot: 'https://github.com/paritytech/polkadot-sdk/releases/download/polkadot-stable2612/x.wasm' }, /isn't <owner>\/<repo>@<tag> or <image>:<tag>/],
    ['westend-stack-fork', { runtime_bulletin: 'paritytech/polkadot-bulletin-chain@v0.0.30-paseo' }, /has no parachain with the role Bulletin/],
    ['paseo-next-v2-fork', { runtime_web3_storage: 'paritytech/web3-storage@v0.5.4-paseo' }, /has no parachain with the role Web3Storage/],
    ['westend-fork', { runtime_asset_hub: 'paritytech/polkadot-sdk@polkadot-stable2612' }, /has no parachain with the role AssetHub/],
    ['previewnet-fork', { binary_polkadot_omni_node: 'artifact:e2e-node-binaries' }, /^Error: binary_polkadot_omni_node takes <owner>\/<repo>@<tag> or <image>:<tag>; only runtime inputs take artifact:<name>$/],
    ['previewnet-fork', { service_storage_provider_node: 'artifact:e2e-node-binaries' }, /takes <owner>\/<repo>@<tag>; only runtime inputs take artifact:<name>/],
    ['previewnet-fork', { runtime_asset_hub: 'someone/runtimes@v1' }, /takes runtimes from .*; someone\/runtimes isn't one of them; pass a release asset URL/],
    ['previewnet-fork', { runtime_relay: 'paseo-network/runtimes@v9.9.9' }, /has no release v9.9.9/],
    ['westend-stack-fork', { runtime_people: 'paritytech/polkadot-sdk@polkadot-stable2612-1' }, /exactly one asset of .* must match people-westend_runtime-v\*\.compact\.compressed\.wasm; 0 do/],
    ['paseo-local', { runtime_relay: 'docker.io/parity/polkadot:stable2612' }, /isn't <owner>\/<repo>@<tag> or a release asset URL/],
    ['paseo-next-v2-fork', { service_storage_provider_node: 'paritytech/web3-storage@v0.5.2-provider' }, /has no storage-provider satellite/],
    ['paseo-local', { service_device_uniqueness_backend: 'paritytech/device-uniqueness-backend-community@v0.11.0' }, /has no dub or dub-chain-writer or dub-invite-pool satellite/],
    ['previewnet-fork', { service_storage_provider_node: 'paritytech/web3-storage@v0.5.3-paseo' }, /isn't a provider release/],
    ['previewnet-fork', { service_storage_provider_node: 'someone/web3-storage@v0.5.3-provider' }, /runs releases of github.com\/paritytech\/web3-storage, not someone\/web3-storage/],
    ['previewnet-fork', { service_storage_provider_node: 'docker.io/library/node:22' }, /isn't <owner>\/<repo>@<tag>/],
    ['previewnet-fork', { service_eth_rpc: 'not a pin' }, /isn't <owner>\/<repo>@<tag> or <image>:<tag>/],
  ];
  for (const [environment, overrides, message] of cases) {
    it(`reject ${JSON.stringify(overrides)} on ${environment}`, async () => {
      await assert.rejects(override(environment, overrides), message);
    });
  }
});

describe('runtimes of the calling run', () => {
  it("take People's and Asset Hub's runtimes from one artifact on previewnet-fork", async () => {
    const overrides = { runtime_people: 'artifact:e2e-runtime-wasm', runtime_asset_hub: 'artifact:e2e-runtime-wasm' };
    const definition = await override('previewnet-fork', overrides);
    const artifact = { repo: 'paritytech/individuality-community', id: 12, digest: digest(2) };
    assert.deepEqual(parachain(definition, 'individuality-local').runtime, { name: 'next_people_paseo_runtime', artifact });
    assert.deepEqual(parachain(definition, 'asset-hub-local').runtime, { name: 'next_asset_hub_paseo_runtime', artifact });
    assert.deepEqual(await changes('previewnet-fork', overrides), [
      'runtime_people: artifact:e2e-runtime-wasm → next_people_paseo_runtime of the artifact e2e-runtime-wasm (12) of ' +
        'https://github.com/paritytech/individuality-community/actions/runs/7 on individuality-local',
      'runtime_asset_hub: artifact:e2e-runtime-wasm → next_asset_hub_paseo_runtime of the artifact e2e-runtime-wasm (12) of ' +
        'https://github.com/paritytech/individuality-community/actions/runs/7 on asset-hub-local',
    ]);
  });

  it('replace the release of a declared runtime on previewnet', async () => {
    const definition = await override('previewnet', { runtime_people: 'artifact:e2e-runtime-wasm' });
    assert.deepEqual(parachain(definition, 'individuality-local').runtime, {
      name: 'next_people_paseo_runtime',
      artifact: { repo: 'paritytech/individuality-community', id: 12, digest: digest(2) },
    });
  });

  // release-automation's srtool builds, in the shape its release runs upload them.
  const srtoolRun = (directory, runtime, id, name) => ({
    id,
    name,
    expired: false,
    digest: digest(id % 10),
    files: [
      `${name.replace(/-runtime$/, '')}-info.json`,
      `${name.replace(/-runtime$/, '')}-diff.txt`,
      `${directory}/target/srtool/production/wbuild/${name}/${runtime}.compact.wasm`,
      `${directory}/target/srtool/production/wbuild/${name}/${runtime}.compact.compressed.wasm`,
      `${name.replace(/-runtime$/, '')}-srtool-digest.json`,
    ],
  });
  const releaseAutomationRun = runArtifacts('paritytech/release-automation', [
    { id: 21, name: 'e2e-node-binaries', expired: false, digest: digest(1), files: ['polkadot', 'polkadot-parachain'] },
    srtoolRun('polkadot/runtime/westend', 'westend_runtime', 22, 'westend-runtime'),
    srtoolRun('cumulus/parachains/runtimes/assets/asset-hub-westend', 'asset_hub_westend_runtime', 23, 'asset-hub-westend-runtime'),
    srtoolRun('cumulus/parachains/runtimes/people/people-westend', 'people_westend_runtime', 24, 'people-westend-runtime'),
  ]);

  it("take each runtime from the artifact of a glob that contains srtool's build on westend-stack-fork", async () => {
    const overrides = { runtime_relay: 'artifact:*-runtime', runtime_asset_hub: 'artifact:*-runtime', runtime_people: 'artifact:*-runtime' };
    const definition = await override('westend-stack-fork', overrides, releaseAutomationRun);
    const artifact = (id) => ({ repo: 'paritytech/release-automation', id, digest: digest(id % 10) });
    assert.deepEqual(definition.relaychain.runtime, { name: 'westend_runtime', artifact: artifact(22) });
    assert.deepEqual(parachain(definition, 'asset-hub-westend').runtime, { name: 'asset_hub_westend_runtime', artifact: artifact(23) });
    assert.deepEqual(parachain(definition, 'people-westend').runtime, { name: 'people_westend_runtime', artifact: artifact(24) });
  });

  it('take the runtime a chain declares from another repository on paseo-local', async () => {
    const run = runArtifacts('paritytech/testenv', [
      { id: 61, name: 'check-relay-runtime', expired: false, digest: digest(6), files: ['paseo_runtime.compressed.wasm'] },
    ]);
    const definition = await override('paseo-local', { runtime_relay: 'artifact:check-relay-runtime' }, run);
    assert.deepEqual(definition.relaychain.runtime, {
      name: 'paseo_runtime',
      artifact: { repo: 'paritytech/testenv', id: 61, digest: digest(6) },
    });
  });

  it('match a `*` to no characters', async () => {
    const definition = await override('previewnet-fork', { runtime_people: 'artifact:e2e-runtime-wasm*' });
    assert.equal(parachain(definition, 'individuality-local').runtime.artifact.id, 12);
  });

  const people = 'next_people_paseo_runtime.compact.compressed.wasm';
  const cases = [
    ['no artifact matches the name', individualityRun, 'artifact:e2e-runtime', /has no artifact matching e2e-runtime; its artifacts are release-gate-fork-logs-previewnet-target \(11\), e2e-runtime-wasm \(12\)/],
    [
      'two artifacts contain the runtime',
      runArtifacts('paritytech/individuality-community', [
        { id: 31, name: 'e2e-runtime-wasm', expired: false, digest: digest(1), files: [people] },
        { id: 32, name: 'release-runtime-wasm', expired: false, digest: digest(2), files: [`out/${people}`, 'other.wasm'] },
      ]),
      'artifact:*-runtime-wasm',
      /exactly one artifact matching \*-runtime-wasm of .* must contain next_people_paseo_runtime\*\.wasm; 2 do: e2e-runtime-wasm \(31\) contains next_people.*; release-runtime-wasm \(32\) contains next_people.*, other\.wasm/,
    ],
    ['no artifact contains the runtime', individualityRun, 'artifact:release-gate-*', /; 0 do: release-gate-fork-logs-previewnet-target \(11\) contains fork\.log/],
    [
      'the artifact expired',
      runArtifacts('paritytech/individuality-community', [{ id: 41, name: 'e2e-runtime-wasm', expired: true, digest: digest(1), files: [] }]),
      'artifact:e2e-runtime-wasm',
      /the artifacts e2e-runtime-wasm \(41\) of .* expired/,
    ],
    [
      "the caller's repository has no asset for the role",
      runArtifacts('someone/runtimes', [{ id: 51, name: 'e2e-runtime-wasm', expired: false, digest: digest(1), files: [people] }]),
      'artifact:e2e-runtime-wasm',
      /takes runtimes from .*; someone\/runtimes isn't one of them; pass a release asset URL, or declare the runtime name of individuality-local/,
    ],
  ];
  for (const [title, run, value, message] of cases) {
    it(`fail when ${title}`, async () => {
      await assert.rejects(override('previewnet-fork', { runtime_people: value }, run), message);
    });
  }
});

describe('imageTagForRelease', () => {
  it("tag a release with the suffix of the satellite's current image tag", () => {
    assert.equal(imageTagForRelease({ version: 'v0.8.0', image_tag: 'v0.8.0-testnet' }, 'v0.11.0'), 'v0.11.0-testnet');
    assert.equal(imageTagForRelease({ version: 'polkadot-stable2609', image_tag: 'stable2609' }, 'polkadot-stable2611'), 'stable2611');
  });

  it('tag a DUB release from v0.12.0 with the release alone, and an earlier one with -testnet', () => {
    const dub = (version, image_tag) => ({ version, image_tag, repo_url: 'github.com/paritytech/device-uniqueness-backend-community' });
    assert.equal(imageTagForRelease(dub('v0.10.0', 'v0.10.0-testnet'), 'v0.12.0'), 'v0.12.0');
    assert.equal(imageTagForRelease(dub('v0.12.0', 'v0.12.0'), 'v0.13.1'), 'v0.13.1');
    assert.equal(imageTagForRelease(dub('v0.12.0', 'v0.12.0'), 'v0.11.0'), 'v0.11.0-testnet');
    assert.equal(imageTagForRelease(dub('v0.10.0', 'v0.10.0-testnet'), 'v0.11.0'), 'v0.11.0-testnet');
    assert.equal(imageTagForRelease(dub('v0.12.0', 'v0.12.0'), 'v1.0.0'), 'v1.0.0');
  });
});
