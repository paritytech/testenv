// Decides what each pinned item of an environment moves to. A fork follows what its live network
// runs; a genesis environment follows the newest upstream releases. Programs whose images
// env-manager pulls move only to a release whose image exists.
import { assetStem, DUB_SATELLITES, imageTagForRelease, imageTagOf } from '../actions/env-manager/definition.js';
import { compareTags, findTagsAtCommit, githubRepository, isStableTag, parseCommit, SDK_REPO, sortNewestFirst, tagShape } from './versions.js';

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
// or not scanned, and `changes` are the YAML values to set, { path, from, to }. An item whose
// source can't be read is unresolved and doesn't stop the scan of the others.
export async function scanEnvironment(definition, sources) {
  if (!definition.type?.fork) {
    return { source: 'the newest upstream releases', findings: await scanGenesis(definition, sources) };
  }
  let network;
  try {
    network = await readNetwork(definition, sources);
  } catch (error) {
    return {
      source: definition.stack?.fork_of?.url ?? definition.relaychain.chain,
      findings: [createUnresolvedFinding('live network', '', error.message)],
    };
  }
  return { source: network.source, findings: await scanFork(definition, network, sources) };
}

function createFinding(label, current, outcome, detail, to = current, changes = []) {
  return { label, current, outcome, detail, to, changes };
}

function createUnresolvedFinding(label, current, detail) {
  return createFinding(label, current, 'unresolved', detail);
}

async function guard(label, current, scan) {
  try {
    return await scan();
  } catch (error) {
    return createUnresolvedFinding(label, current, error.message);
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

// An item is what the scan pins: its label, its current version, the image whose tag
// `imageTagFor(release)` env-manager pulls, and `changesFor(release)`, the YAML values to set.
function sdkNodeItems(definition) {
  return chainEntries(definition)
    .filter(({ chain }) => chain.program?.repo_url === `github.com/${SDK_REPO}`)
    .map((entry) => ({
      entry,
      label: `${entry.chain.chain} (${entry.chain.program.name})`,
      current: entry.chain.program.version,
      image: entry.chain.program.image,
      imageTagFor: imageTagOf,
      changesFor: (tag) => [{ path: [...entry.path, 'program', 'version'], from: entry.chain.program.version, to: tag }],
    }));
}

// One item for satellites that run the same release, such as eth-rpc alone or the DUB satellites.
function imageSatelliteItem(entries) {
  const [{ satellite }] = entries;
  return {
    label: entries.map((entry) => entry.satellite.name).join(', '),
    current: satellite.version,
    repoUrl: satellite.repo_url,
    image: satellite.image,
    imageTagFor: (tag) => imageTagForRelease(satellite, tag),
    changesFor: (tag) =>
      entries.flatMap((entry) => [
        { path: [...entry.path, 'version'], from: entry.satellite.version, to: tag },
        { path: [...entry.path, 'image_tag'], from: entry.satellite.image_tag, to: imageTagForRelease(entry.satellite, tag) },
      ]),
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
        const liveChain = descriptor.chains.find((each) => each.role === role);
        if (!liveChain) throw new Error(`the stack descriptor doesn't list a chain with the role ${role}`);
        return liveChain.rpc;
      },
      serviceUrl(kind) {
        const service = descriptor.services?.find((each) => each.kind === kind);
        if (!service) throw new Error(`the stack descriptor doesn't list a ${kind} service`);
        return service.urls[0];
      },
    };
  }
  if (definition.relaychain.chain === 'westend') {
    return {
      source: 'public Westend',
      rpcUrlsOf({ chain }) {
        if (!WESTEND_RPCS[chain.chain]) throw new Error(`the sync doesn't have a public RPC URL for ${chain.chain}`);
        return [WESTEND_RPCS[chain.chain]];
      },
      serviceUrl(kind) {
        throw new Error(`the sync doesn't have a public ${kind} URL for Westend`);
      },
    };
  }
  throw new Error(`${definition.name} has no stack.fork_of, and only Westend forks follow a public network without one`);
}

// The satellites the sync pins; others are third-party programs or scripts that stay as pinned.
function findSyncSatellites(definition) {
  const satellites = satelliteEntries(definition);
  const ethRpc = satellites.filter(({ satellite }) => satellite.name === 'eth-rpc');
  const dub = satellites.filter(({ satellite }) => DUB_SATELLITES.includes(satellite.name));
  const storageProvider = satellites.find(({ satellite }) => satellite.name === 'storage-provider');
  return {
    ethRpc: ethRpc.length ? imageSatelliteItem(ethRpc) : null,
    dub: dub.length ? imageSatelliteItem(dub) : null,
    storageProvider: storageProvider ? storageProviderItem(storageProvider) : null,
  };
}

// The provider downloads the tarball of the release in VERSION; an alias of `version` follows it.
function storageProviderItem({ satellite, path }) {
  return {
    label: satellite.name,
    current: satellite.version,
    repo: githubRepository(satellite.repo_url),
    changesFor: (tag) => [
      { path: [...path, 'version'], from: satellite.version, to: tag },
      { path: [...path, 'env', 'VERSION'], from: satellite.env.VERSION, to: tag },
    ],
  };
}

function hasProviderTarball(release) {
  return release.assets.includes(`storage-provider-node-${release.tag}-x86_64-unknown-linux-gnu.tar.gz`);
}

async function scanFork(definition, network, sources) {
  const { ethRpc, dub, storageProvider } = findSyncSatellites(definition);
  return Promise.all([
    ...sdkNodeItems(definition).map((item) =>
      followLiveSdkRelease(item, () => sources.readNodeVersion(network.rpcUrlsOf(item.entry)), sources),
    ),
    ...(ethRpc ? [followLiveSdkRelease(ethRpc, () => sources.readEthRpcVersion(network.serviceUrl('eth-rpc')), sources)] : []),
    ...(dub ? [followLiveDub(dub, network, sources)] : []),
    ...(storageProvider ? [followLiveStorageProvider(storageProvider, network, sources)] : []),
  ]);
}

// Pins the polkadot-sdk stable release at the commit the live node or eth-rpc reports, when its
// image exists. The pin doesn't change when no stable release with an image has the live commit.
async function followLiveSdkRelease(item, readVersion, sources) {
  return guard(item.label, item.current, async () => {
    const version = await readVersion();
    const commit = parseCommit(version);
    if (!commit) return createFinding(item.label, item.current, 'kept', `live runs "${version}", which doesn't end in a commit`);
    const tags = findTagsAtCommit(await sources.loadTags(SDK_REPO), commit);
    if (tags.length === 0) {
      return createFinding(item.label, item.current, 'kept', `live runs ${version}, and polkadot-sdk doesn't have a tag at commit ${commit}`);
    }
    const evidence = `live runs ${version} (${tags.join(', ')})`;
    if (tags.includes(item.current)) return createFinding(item.label, item.current, 'match', evidence);
    const tag = await findFirstWithImage(sortNewestFirst(tags.filter(isStableTag)), item, sources);
    if (!tag) return createFinding(item.label, item.current, 'kept', `${evidence}, which doesn't have an image`);
    return createFinding(item.label, item.current, 'change', evidence, tag, item.changesFor(tag));
  });
}

// The provider reports 0.5.3-6d6e7fd6ceb for the release v0.5.3-provider at commit 6d6e7fd6ceb.
async function followLiveStorageProvider(item, network, sources) {
  return guard(item.label, item.current, async () => {
    const version = await sources.readProviderVersion(network.serviceUrl('storage-provider'));
    const commit = parseCommit(version);
    if (!commit) return createFinding(item.label, item.current, 'kept', `live runs "${version}", which doesn't end in a commit`);
    const tag = `v${version.slice(0, -commit.length - 1)}-provider`;
    if (!findTagsAtCommit(await sources.loadTags(item.repo), commit).includes(tag)) {
      return createFinding(item.label, item.current, 'kept', `live runs ${version}, and ${item.repo} doesn't have the tag ${tag} at commit ${commit}`);
    }
    const evidence = `live runs ${version} (${tag})`;
    if (tag === item.current) return createFinding(item.label, item.current, 'match', evidence);
    const release = (await sources.loadReleases(item.repo)).find((each) => each.tag === tag);
    if (!release || !hasProviderTarball(release)) {
      return createFinding(item.label, item.current, 'kept', `${evidence}, which doesn't have a Linux x86_64 tarball`);
    }
    return createFinding(item.label, item.current, 'change', evidence, tag, item.changesFor(tag));
  });
}

async function findFirstWithImage(tags, item, sources) {
  for (const tag of tags) {
    if (await sources.hasImage(item.image, item.imageTagFor(tag))) return tag;
  }
  return null;
}

// DUB's version endpoint reports 0.10.0 for the release v0.10.0.
async function followLiveDub(item, network, sources) {
  return guard(item.label, item.current, async () => {
    const tag = `v${await sources.readDubVersion(network.serviceUrl('dub'))}`;
    const evidence = `live runs ${tag}`;
    if (tag === item.current) return createFinding(item.label, item.current, 'match', evidence);
    if (!(await sources.hasImage(item.image, item.imageTagFor(tag)))) {
      return createFinding(item.label, item.current, 'kept', `${evidence}, which doesn't have an image ${item.image}:${item.imageTagFor(tag)}`);
    }
    return createFinding(item.label, item.current, 'change', evidence, tag, item.changesFor(tag));
  });
}

async function scanGenesis(definition, sources) {
  const { ethRpc, dub, storageProvider } = findSyncSatellites(definition);
  return Promise.all([
    ...sdkNodeItems(definition).map((item) => pinNewestSdkRelease(item, sources)),
    ...chainEntries(definition)
      .filter(({ chain }) => chain.runtime)
      .map((entry) => pinNewestRuntime(entry, sources)),
    ...(ethRpc ? [pinNewestSdkRelease(ethRpc, sources)] : []),
    ...(dub ? [pinNewestImageRelease(dub, sources)] : []),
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

async function pinNewest(item, tags, description, accept = async () => true) {
  const tag = await findNewestAccepted(tags, item.current, accept);
  if (!tag) return createFinding(item.label, item.current, 'match', `the newest ${description}`);
  return createFinding(item.label, item.current, 'change', `the newest ${description}`, tag, item.changesFor(tag));
}

async function pinNewestSdkRelease(item, sources) {
  if (!isStableTag(item.current)) {
    return createFinding(item.label, item.current, 'not scanned', "the pin isn't a polkadot-sdk stable release, polkadot-stableYYMM[-N]");
  }
  return guard(item.label, item.current, async () => {
    const tags = [...(await sources.loadTags(SDK_REPO)).values()].flat().filter(isStableTag);
    return pinNewest(item, tags, 'polkadot-sdk stable release with an image', (tag) => sources.hasImage(item.image, item.imageTagFor(tag)));
  });
}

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
    const assetTags = releases.filter((release) => release.assets.some((asset) => assetStem(asset) === runtime.name)).map((release) => release.tag);
    return pinNewest(item, assetTags, `${tagShape(runtime.version)} release with ${runtime.name}`);
  });
}

async function pinNewestImageRelease(item, sources) {
  return guard(item.label, item.current, async () => {
    const releases = await loadSameShapeReleases(githubRepository(item.repoUrl), item.current, sources);
    return pinNewest(
      item,
      releases.map((release) => release.tag),
      'release with an image',
      (tag) => sources.hasImage(item.image, item.imageTagFor(tag)),
    );
  });
}

async function pinNewestStorageProvider(item, sources) {
  return guard(item.label, item.current, async () => {
    const releases = await loadSameShapeReleases(item.repo, item.current, sources);
    const tarballTags = releases.filter(hasProviderTarball).map((release) => release.tag);
    return pinNewest(item, tarballTags, 'provider release with a Linux x86_64 tarball');
  });
}
