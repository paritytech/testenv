import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scanEnvironment } from './scan.js';
import { parseLsRemoteTags } from './versions.js';

const SDK = 'github.com/paritytech/polkadot-sdk';
const DUB_REPO = 'github.com/paritytech/device-uniqueness-backend-community';
const DUB_IMAGE = 'docker.io/paritytech/device-uniqueness-backend';

const STABLE2611 = 'ab6dc25243abd566abec27f3024e80b104759edc';
const STABLE2612 = '5555555555555555555555555555555555555555';
const WEEKLY = 'd14e4e4d32540fe556b6043cea2335b3fab652ac';

// polkadot-stable2612 has no images yet.
const SDK_TAGS = [
  `1111111111111111111111111111111111111111\trefs/tags/polkadot-stable2609`,
  `${STABLE2611}\trefs/tags/polkadot-stable2611`,
  `${STABLE2611}\trefs/tags/polkadot-v1.26.0`,
  `${STABLE2612}\trefs/tags/polkadot-stable2612`,
  `${WEEKLY}\trefs/tags/polkadot-weekly2026w48-rc1`,
].join('\n');

const IMAGES = [
  'docker.io/parity/polkadot:stable2611',
  'docker.io/parity/polkadot-omni-node:stable2611',
  'docker.io/parity/polkadot-parachain:stable2611',
  'docker.io/parity/eth-rpc:stable2611',
  `${DUB_IMAGE}:v0.9.0-testnet`,
  `${DUB_IMAGE}:v0.10.0-testnet`,
];

// Sources that return fixed data; a lookup without data fails the way an unreachable one does.
function fakeSources({ descriptor, nodeVersions = {}, ethRpcVersions = {}, dubVersions = {}, images = IMAGES, releases = {} }) {
  const lookup = (table, key) => {
    if (table[key] === undefined) throw new Error(`${key} is unreachable`);
    return table[key];
  };
  return {
    loadDescriptor: async () => lookup({ descriptor }, 'descriptor'),
    readNodeVersion: async (urls) => lookup(nodeVersions, urls[0]),
    readEthRpcVersion: async (url) => lookup(ethRpcVersions, url),
    readDubVersion: async (url) => lookup(dubVersions, url),
    loadSdkTags: async () => parseLsRemoteTags(SDK_TAGS),
    hasImage: async (image, tag) => images.includes(`${image}:${tag}`),
    loadReleases: async (repo) => lookup(releases, repo),
  };
}

function program(name, version) {
  return { name, version, repo_url: SDK, image: `docker.io/parity/${name}` };
}

function dubSatellite(name, version) {
  return { kind: 'program', name, version, repo_url: DUB_REPO, image: DUB_IMAGE, image_tag: `${version}-testnet` };
}

const ethRpcSatellite = { kind: 'program', name: 'eth-rpc', ...program('eth-rpc', 'polkadot-stable2609'), image_tag: 'stable2609' };

function summarize(findings) {
  return findings.map(({ label, outcome, to }) => [label, outcome, to]);
}

describe('a fork with a stack descriptor', () => {
  const definition = {
    name: 'example-fork',
    type: { fork: {} },
    relaychain: { chain: 'paseo', program: program('polkadot', 'polkadot-stable2609') },
    parachains: [
      { chain: 'asset-hub', role: 'AssetHub', program: program('polkadot-omni-node', 'polkadot-stable2609') },
      { chain: 'people', role: 'People', program: program('polkadot-omni-node', 'polkadot-stable2609') },
      { chain: 'bulletin', role: 'Bulletin', program: program('polkadot-omni-node', 'polkadot-stable2609') },
      { chain: 'storage', role: 'Web3Storage', program: program('polkadot-omni-node', 'polkadot-stable2611') },
    ],
    stack: { fork_of: { url: 'https://example.org/.well-known/trinity-stack.json' } },
    satellites: [
      ethRpcSatellite,
      { kind: 'program', name: 'kubo', version: 'v0.39.0', image: 'docker.io/ipfs/kubo' },
      dubSatellite('dub', 'v0.9.0'),
      dubSatellite('dub-chain-writer', 'v0.9.0'),
      { kind: 'program', name: 'storage-provider', version: 'v0.5.2-provider', repo_url: 'github.com/paritytech/web3-storage' },
    ],
  };
  const descriptor = {
    chains: [
      { role: 'Relay', rpc: ['wss://relay.example.org'] },
      { role: 'AssetHub', rpc: ['wss://asset-hub.example.org'] },
      { role: 'People', rpc: ['wss://people.example.org'] },
      { role: 'Bulletin', rpc: ['wss://bulletin.example.org'] },
      { role: 'Web3Storage', rpc: ['wss://storage.example.org'] },
    ],
    services: [
      { kind: 'eth-rpc', urls: ['https://eth-rpc.example.org'] },
      { kind: 'dub', urls: ['https://dub.example.org/'] },
    ],
  };
  const sources = fakeSources({
    descriptor,
    // People doesn't answer.
    nodeVersions: {
      'wss://relay.example.org': '1.26.0-ab6dc25243a',
      'wss://asset-hub.example.org': '1.25.3-weekly2026w48-d14e4e4d325',
      'wss://bulletin.example.org': '1.27.0-5555555555',
      'wss://storage.example.org': '1.26.0-ab6dc25243a',
    },
    ethRpcVersions: { 'https://eth-rpc.example.org': 'eth-rpc/mr/some-branch-fe2ecd3/x86_64-unknown-linux-gnu/rustc1.93.0' },
    dubVersions: { 'https://dub.example.org/': '0.10.0' },
  });

  it('pin what each live node runs when its image exists, and leave the pin otherwise', async () => {
    const { source, findings } = await scanEnvironment(definition, sources);
    assert.equal(source, 'https://example.org/.well-known/trinity-stack.json');
    assert.deepEqual(summarize(findings), [
      ['paseo (polkadot)', 'change', 'polkadot-stable2611'],
      ['asset-hub (polkadot-omni-node)', 'kept', 'polkadot-stable2609'],
      ['people (polkadot-omni-node)', 'unresolved', 'polkadot-stable2609'],
      ['bulletin (polkadot-omni-node)', 'kept', 'polkadot-stable2609'],
      ['storage (polkadot-omni-node)', 'match', 'polkadot-stable2611'],
      ['eth-rpc', 'kept', 'polkadot-stable2609'],
      ['dub, dub-chain-writer', 'change', 'v0.10.0'],
      ['storage-provider', 'not scanned', 'v0.5.2-provider'],
    ]);
    assert.equal(findings[1].detail, "live runs 1.25.3-weekly2026w48-d14e4e4d325 (polkadot-weekly2026w48-rc1), which doesn't have an image");
    assert.equal(
      findings[5].detail,
      "live runs eth-rpc/mr/some-branch-fe2ecd3/x86_64-unknown-linux-gnu/rustc1.93.0, and polkadot-sdk doesn't have a tag at commit fe2ecd3",
    );
  });

  it("set each chain's version and the image tag of each DUB satellite", async () => {
    const { findings } = await scanEnvironment(definition, sources);
    assert.deepEqual(
      findings.flatMap((finding) => finding.changes),
      [
        { path: ['relaychain', 'program', 'version'], from: 'polkadot-stable2609', to: 'polkadot-stable2611' },
        { path: ['satellites', 2, 'version'], from: 'v0.9.0', to: 'v0.10.0' },
        { path: ['satellites', 2, 'image_tag'], from: 'v0.9.0-testnet', to: 'v0.10.0-testnet' },
        { path: ['satellites', 3, 'version'], from: 'v0.9.0', to: 'v0.10.0' },
        { path: ['satellites', 3, 'image_tag'], from: 'v0.9.0-testnet', to: 'v0.10.0-testnet' },
      ],
    );
  });

  it('report a descriptor it cannot read without scanning anything else', async () => {
    const { findings } = await scanEnvironment(definition, fakeSources({}));
    assert.deepEqual(summarize(findings), [['live network', 'unresolved', '']]);
  });
});

describe('a Westend fork without a stack descriptor', () => {
  it('read the nodes from public Westend RPCs and pin the eth-rpc image tag with the release', async () => {
    const definition = {
      name: 'westend-example-fork',
      type: { fork: {} },
      relaychain: { chain: 'westend', program: program('polkadot', 'polkadot-stable2609') },
      parachains: [
        { chain: 'asset-hub-westend', program: program('polkadot-parachain', 'polkadot-stable2609') },
        { chain: 'bridge-hub-westend', program: program('polkadot-parachain', 'polkadot-stable2609') },
      ],
    };
    const { source, findings } = await scanEnvironment(
      definition,
      fakeSources({
        nodeVersions: {
          'https://westend-rpc.polkadot.io': '1.26.0-ab6dc25243a',
          'https://westend-asset-hub-rpc.polkadot.io': '1.26.0-ab6dc25243a',
        },
      }),
    );
    assert.equal(source, 'public Westend');
    assert.deepEqual(summarize(findings), [
      ['westend (polkadot)', 'change', 'polkadot-stable2611'],
      ['asset-hub-westend (polkadot-parachain)', 'change', 'polkadot-stable2611'],
      ['bridge-hub-westend (polkadot-parachain)', 'unresolved', 'polkadot-stable2609'],
    ]);
    assert.equal(findings[2].detail, "the sync doesn't have a public RPC URL for bridge-hub-westend");
  });
});

describe('a genesis environment', () => {
  const definition = {
    name: 'example',
    relaychain: {
      chain: 'paseo-local',
      program: program('polkadot', 'polkadot-stable2609'),
      runtime: { name: 'paseo_runtime', version: 'v2.5.5', repo_url: 'github.com/paseo-network/runtimes' },
    },
    parachains: [
      {
        chain: 'bulletin',
        program: program('polkadot-omni-node', 'polkadot-weekly2026w48-rc1'),
        runtime: { name: 'bulletin_paseo_runtime', version: 'v0.0.26-paseo', repo_url: 'https://github.com/paritytech/polkadot-bulletin-chain' },
      },
    ],
    satellites: [
      ethRpcSatellite,
      dubSatellite('dub', 'v0.8.0'),
      {
        kind: 'program',
        name: 'storage-provider',
        version: 'v0.5.2-provider',
        repo_url: 'github.com/paritytech/web3-storage',
        env: { VERSION: 'v0.5.2-provider' },
      },
    ],
  };
  const releases = {
    'paseo-network/runtimes': [{ tag: 'v2.5.5', assets: ['paseo_runtime.compressed.wasm'] }],
    'paritytech/polkadot-bulletin-chain': [
      { tag: 'v0.0.32-paseo', assets: ['bulletin_westend_runtime.compact.compressed.wasm'] },
      { tag: 'v0.0.31-westend', assets: ['bulletin_westend_runtime.compact.compressed.wasm'] },
      { tag: 'v0.0.30-paseo', assets: ['bulletin_paseo_runtime.compact.compressed.wasm'] },
      { tag: 'sdk-v0.5.0', assets: [] },
      { tag: 'v0.0.29-paseo', assets: ['bulletin_paseo_runtime.compact.compressed.wasm'] },
    ],
    // v0.11.0 has no image yet.
    'paritytech/device-uniqueness-backend-community': [
      { tag: 'v0.11.0', assets: [] },
      { tag: 'v0.10.0', assets: [] },
      { tag: 'v0.6.0-fork', assets: [] },
    ],
    'paritytech/web3-storage': [
      { tag: 'v0.5.4-provider', assets: ['storage-provider-node-v0.5.4-provider-aarch64-apple-darwin.tar.gz'] },
      { tag: 'v0.5.3-provider', assets: ['storage-provider-node-v0.5.3-provider-x86_64-unknown-linux-gnu.tar.gz'] },
      { tag: 'v0.5.3-paseo', assets: ['storage_paseo_runtime.compact.compressed.wasm'] },
    ],
  };

  it('move each pin to the newest release of its shape that has its image or asset', async () => {
    const { source, findings } = await scanEnvironment(definition, fakeSources({ releases }));
    assert.equal(source, 'the newest upstream releases');
    assert.deepEqual(summarize(findings), [
      ['paseo-local (polkadot)', 'change', 'polkadot-stable2611'],
      ['bulletin (polkadot-omni-node)', 'not scanned', 'polkadot-weekly2026w48-rc1'],
      ['paseo-local runtime (paseo_runtime)', 'match', 'v2.5.5'],
      ['bulletin runtime (bulletin_paseo_runtime)', 'change', 'v0.0.30-paseo'],
      ['eth-rpc', 'change', 'polkadot-stable2611'],
      ['dub', 'change', 'v0.10.0'],
      ['storage-provider', 'change', 'v0.5.3-provider'],
    ]);
  });

  it('set the runtime version, the eth-rpc image tag and the version the provider downloads', async () => {
    const { findings } = await scanEnvironment(definition, fakeSources({ releases }));
    assert.deepEqual(
      findings.flatMap((finding) => finding.changes),
      [
        { path: ['relaychain', 'program', 'version'], from: 'polkadot-stable2609', to: 'polkadot-stable2611' },
        { path: ['parachains', 0, 'runtime', 'version'], from: 'v0.0.26-paseo', to: 'v0.0.30-paseo' },
        { path: ['satellites', 0, 'version'], from: 'polkadot-stable2609', to: 'polkadot-stable2611' },
        { path: ['satellites', 0, 'image_tag'], from: 'stable2609', to: 'stable2611' },
        { path: ['satellites', 1, 'version'], from: 'v0.8.0', to: 'v0.10.0' },
        { path: ['satellites', 1, 'image_tag'], from: 'v0.8.0-testnet', to: 'v0.10.0-testnet' },
        { path: ['satellites', 2, 'version'], from: 'v0.5.2-provider', to: 'v0.5.3-provider' },
        { path: ['satellites', 2, 'env', 'VERSION'], from: 'v0.5.2-provider', to: 'v0.5.3-provider' },
      ],
    );
  });

  it('report a repository it cannot read and scan the rest', async () => {
    const reachable = Object.fromEntries(Object.entries(releases).filter(([repo]) => repo !== 'paseo-network/runtimes'));
    const { findings } = await scanEnvironment(definition, fakeSources({ releases: reachable }));
    assert.deepEqual(summarize(findings)[2], ['paseo-local runtime (paseo_runtime)', 'unresolved', 'v2.5.5']);
    assert.equal(findings.filter((finding) => finding.outcome === 'unresolved').length, 1);
  });
});
