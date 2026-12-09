// Decides what each pinned item of an environment moves to. A fork follows what its live network
// runs; a genesis environment follows the newest upstream releases. Programs whose images
// env-manager pulls move only to a release whose image exists.
import {
  compareTags,
  findTagsAtCommit,
  githubRepository,
  imageTagForRelease,
  imageTagOf,
  isStableTag,
  parseCommit,
  sortNewestFirst,
  tagShape,
} from './versions.js';

const SDK_REPO_URL = 'github.com/paritytech/polkadot-sdk';
const DUB_SATELLITES = ['dub', 'dub-chain-writer', 'dub-invite-pool'];

// The public RPC of each chain that the Westend forks without a stack descriptor run.
const WESTEND_RPCS = {
  westend: 'https://westend-rpc.polkadot.io',
  'asset-hub-westend': 'https://westend-asset-hub-rpc.polkadot.io',
  'people-westend': 'https://westend-people-rpc.polkadot.io',
  'coretime-westend': 'https://westend-coretime-rpc.polkadot.io',
  'collectives-westend': 'https://westend-collectives-rpc.polkadot.io',
};

// Returns what the environment follows and one finding per pinned item. A finding is
// { label, current, outcome, detail, to, changes }: `outcome` is match, change, kept, unresolved
// or not scanned, and `changes` are the YAML values to set, { path, from, to }. An item the scan
// can't read or attribute is an unresolved finding and doesn't stop the scan of the others.
export async function scanEnvironment(definition, sources) {
  if (!definition.type?.fork) {
    return { source: 'the newest upstream releases', findings: await scanGenesis(definition, sources) };
  }
  let network;
  try {
    network = await readNetwork(definition, sources);
  } catch (error) {
    return { source: definition.stack?.fork_of?.url ?? definition.relaychain.chain, findings: [unresolved('live network', '', error.message)] };
  }
  return { source: network.source, findings: await scanFork(definition, network, sources) };
}

function finding(label, current, outcome, detail, to = current, changes = []) {
  return { label, current, outcome, detail, to, changes };
}

function unresolved(label, current, detail) {
  return finding(label, current, 'unresolved', detail);
}

// Runs `scan`, turning an error it throws into an unresolved finding.
async function guard(label, current, scan) {
  try {
    return await scan();
  } catch (error) {
    return unresolved(label, current, error.message);
  }
}

function chainEntries(definition) {
  return [
    { chain: definition.relaychain, path: ['relaychain'], role: 'Relay' },
    ...(definition.parachains ?? []).map((chain, index) => ({ chain, path: ['parachains', index], role: chain.role })),
  ];
}

function satelliteEntries(definition) {
  return (definition.satellites ?? []).map((satellite, index) => ({ satellite, path: ['satellites', index] }));
}

// The chains whose node is a polkadot-sdk release: each becomes an item with the image and the
// YAML value to set.
function sdkNodeItems(definition) {
  return chainEntries(definition)
    .filter(({ chain }) => chain.program?.repo_url === SDK_REPO_URL)
    .map((entry) => ({
      entry,
      label: `${entry.chain.chain} (${entry.chain.program.name})`,
      current: entry.chain.program.version,
      image: entry.chain.program.image,
      changesFor: (tag) => [{ path: [...entry.path, 'program', 'version'], from: entry.chain.program.version, to: tag }],
    }));
}

function ethRpcItem({ satellite, path }) {
  return {
    label: satellite.name,
    current: satellite.version,
    image: satellite.image,
    changesFor: (tag) => [
      { path: [...path, 'version'], from: satellite.version, to: tag },
      { path: [...path, 'image_tag'], from: satellite.image_tag, to: imageTagOf(tag) },
    ],
  };
}

async function readNetwork(definition, sources) {
  const url = definition.stack?.fork_of?.url;
  if (url) {
    const descriptor = await sources.loadDescriptor(url);
    return {
      source: url,
      rpcUrlsOf({ chain, role }) {
        if (!role) throw new Error(`${chain.chain} has no role to find it in the stack descriptor`);
        const live = descriptor.chains.find((each) => each.role === role);
        if (!live) throw new Error(`the stack descriptor lists no chain with the role ${role}`);
        return live.rpc;
      },
      serviceUrl(kind) {
        const service = descriptor.services?.find((each) => each.kind === kind);
        if (!service) throw new Error(`the stack descriptor lists no ${kind} service`);
        return service.urls[0];
      },
    };
  }
  if (definition.relaychain.chain === 'westend') {
    return {
      source: 'public Westend',
      rpcUrlsOf({ chain }) {
        if (!WESTEND_RPCS[chain.chain]) throw new Error(`the sync knows no public RPC of ${chain.chain}`);
        return [WESTEND_RPCS[chain.chain]];
      },
      serviceUrl(kind) {
        throw new Error(`the sync knows no public ${kind} of Westend`);
      },
    };
  }
  throw new Error(`${definition.name} has no stack.fork_of, and only Westend forks follow a public network without one`);
}

// The satellites the sync pins; others are third-party programs or scripts that stay as pinned.
function findSyncedSatellites(definition) {
  const satellites = satelliteEntries(definition);
  return {
    ethRpc: satellites.find(({ satellite }) => satellite.name === 'eth-rpc'),
    dub: satellites.filter(({ satellite }) => DUB_SATELLITES.includes(satellite.name)),
    storageProvider: satellites.find(({ satellite }) => satellite.name === 'storage-provider'),
  };
}

async function scanFork(definition, network, sources) {
  const { ethRpc, dub, storageProvider } = findSyncedSatellites(definition);
  return Promise.all([
    ...sdkNodeItems(definition).map((item) =>
      followLiveSdkRelease(item, () => sources.readNodeVersion(network.rpcUrlsOf(item.entry)), sources),
    ),
    ...(ethRpc ? [followLiveSdkRelease(ethRpcItem(ethRpc), () => sources.readEthRpcVersion(network.serviceUrl('eth-rpc')), sources)] : []),
    ...(dub.length ? [followLiveDub(dub, network, sources)] : []),
    ...(storageProvider
      ? [
          finding(
            'storage-provider',
            storageProvider.satellite.version,
            'not scanned',
            "the provider doesn't report its version (https://github.com/paritytech/web3-storage/issues/670)",
          ),
        ]
      : []),
  ]);
}

// Pins the polkadot-sdk stable release at the commit the live node or eth-rpc reports, when its
// image exists. The pin doesn't change when only a weekly release has the live commit. A commit
// without a polkadot-sdk tag is unresolved.
async function followLiveSdkRelease(item, readVersion, sources) {
  return guard(item.label, item.current, async () => {
    const version = await readVersion();
    const commit = parseCommit(version);
    if (!commit) throw new Error(`live runs "${version}", which doesn't end in a commit`);
    const tags = findTagsAtCommit(await sources.loadSdkTags(), commit);
    if (tags.length === 0) throw new Error(`live runs ${version}, and no polkadot-sdk tag is at commit ${commit}`);
    const evidence = `live runs ${version} (${tags.join(', ')})`;
    if (tags.includes(item.current)) return finding(item.label, item.current, 'match', evidence);
    const tag = await findFirstWithImage(sortNewestFirst(tags.filter(isStableTag)), item.image, sources);
    if (!tag) return finding(item.label, item.current, 'kept', `${evidence}, which has no image`);
    return finding(item.label, item.current, 'change', evidence, tag, item.changesFor(tag));
  });
}

async function findFirstWithImage(tags, image, sources) {
  for (const tag of tags) {
    if (await sources.hasImage(image, imageTagOf(tag))) return tag;
  }
  return null;
}

function dubLabel(entries) {
  return entries.map(({ satellite }) => satellite.name).join(', ');
}

// DUB's version endpoint reports 0.10.0 for the release v0.10.0.
async function followLiveDub(entries, network, sources) {
  const label = dubLabel(entries);
  const current = entries[0].satellite.version;
  return guard(label, current, async () => {
    const tag = `v${await sources.readDubVersion(network.serviceUrl('dub'))}`;
    const evidence = `live runs ${tag}`;
    if (tag === current) return finding(label, current, 'match', evidence);
    const { satellite } = entries[0];
    const imageTag = imageTagForRelease(satellite, tag);
    if (!(await sources.hasImage(satellite.image, imageTag))) {
      return finding(label, current, 'kept', `${evidence}, which has no image ${satellite.image}:${imageTag}`);
    }
    return finding(label, current, 'change', evidence, tag, dubChanges(entries, tag));
  });
}

function dubChanges(entries, tag) {
  return entries.flatMap(({ satellite, path }) => [
    { path: [...path, 'version'], from: satellite.version, to: tag },
    { path: [...path, 'image_tag'], from: satellite.image_tag, to: imageTagForRelease(satellite, tag) },
  ]);
}

async function scanGenesis(definition, sources) {
  const { ethRpc, dub, storageProvider } = findSyncedSatellites(definition);
  return Promise.all([
    ...sdkNodeItems(definition).map((item) => pinNewestSdkRelease(item, sources)),
    ...chainEntries(definition)
      .filter(({ chain }) => chain.runtime)
      .map((entry) => pinNewestRuntime(entry, sources)),
    ...(ethRpc ? [pinNewestSdkRelease(ethRpcItem(ethRpc), sources)] : []),
    ...(dub.length ? [pinNewestDub(dub, sources)] : []),
    ...(storageProvider ? [pinNewestStorageProvider(storageProvider, sources)] : []),
  ]);
}

// Returns the newest of `tags` that is newer than `current` and that `accept` takes, or null.
async function findNewestAccepted(tags, current, accept) {
  for (const tag of sortNewestFirst(tags)) {
    if (compareTags(tag, current) <= 0) return null;
    if (await accept(tag)) return tag;
  }
  return null;
}

// Moves the item to the newest of `tags` newer than its pin that `accept` takes.
async function pinNewest(item, tags, description, accept = async () => true) {
  const tag = await findNewestAccepted(tags, item.current, accept);
  if (!tag) return finding(item.label, item.current, 'match', `the newest ${description}`);
  return finding(item.label, item.current, 'change', `the newest ${description}`, tag, item.changesFor(tag));
}

async function pinNewestSdkRelease(item, sources) {
  if (!isStableTag(item.current)) {
    return finding(item.label, item.current, 'not scanned', "the pin isn't a polkadot-sdk stable release, polkadot-stableYYMM[-N]");
  }
  return guard(item.label, item.current, async () => {
    const tags = [...(await sources.loadSdkTags()).values()].flat().filter(isStableTag);
    return pinNewest(item, tags, 'polkadot-sdk stable release with an image', (tag) => sources.hasImage(item.image, imageTagOf(tag)));
  });
}

// env-manager finds a runtime by the asset's name without its encoding (".compact.compressed.wasm").
function assetStem(file) {
  return file.replace(/(\.compact)?(\.compressed)?\.wasm$/, '');
}

// Releases of `repo` with tags of the same shape as `current`.
async function loadSameShapeReleases(repo, current, sources) {
  return (await sources.loadReleases(repo)).filter((release) => tagShape(release.tag) === tagShape(current));
}

async function pinNewestRuntime({ chain, path }, sources) {
  const { runtime } = chain;
  const item = {
    label: `${chain.chain} runtime (${runtime.name})`,
    current: runtime.version,
    changesFor: (tag) => [{ path: [...path, 'runtime', 'version'], from: runtime.version, to: tag }],
  };
  return guard(item.label, item.current, async () => {
    const releases = await loadSameShapeReleases(githubRepository(runtime.repo_url), runtime.version, sources);
    const withAsset = releases.filter((release) => release.assets.some((asset) => assetStem(asset) === runtime.name)).map((release) => release.tag);
    return pinNewest(item, withAsset, `${tagShape(runtime.version)} release with ${runtime.name}`);
  });
}

async function pinNewestDub(entries, sources) {
  const { satellite } = entries[0];
  const item = { label: dubLabel(entries), current: satellite.version, changesFor: (tag) => dubChanges(entries, tag) };
  return guard(item.label, item.current, async () => {
    const releases = await loadSameShapeReleases(githubRepository(satellite.repo_url), satellite.version, sources);
    return pinNewest(
      item,
      releases.map((release) => release.tag),
      'release with an image',
      (tag) => sources.hasImage(satellite.image, imageTagForRelease(satellite, tag)),
    );
  });
}

// The provider downloads the tarball of the release in VERSION; an alias of `version` follows it.
async function pinNewestStorageProvider({ satellite, path }, sources) {
  const item = {
    label: satellite.name,
    current: satellite.version,
    changesFor: (tag) => [
      { path: [...path, 'version'], from: satellite.version, to: tag },
      { path: [...path, 'env', 'VERSION'], from: satellite.env.VERSION, to: tag },
    ],
  };
  return guard(item.label, item.current, async () => {
    const releases = await loadSameShapeReleases(githubRepository(satellite.repo_url), satellite.version, sources);
    const withTarball = releases
      .filter((release) => release.assets.includes(`storage-provider-node-${release.tag}-x86_64-unknown-linux-gnu.tar.gz`))
      .map((release) => release.tag);
    return pinNewest(item, withTarball, 'provider release with a Linux x86_64 tarball');
  });
}
