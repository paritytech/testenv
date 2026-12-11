// Builds the definition the action spawns: an environment of environments/ read as JSON, with the
// override inputs applied. action.yml describes the forms each input accepts.
import { execFileSync } from 'node:child_process';

// The satellites that run releases of the device uniqueness backend (DUB).
export const DUB_SATELLITES = ['dub', 'dub-chain-writer', 'dub-invite-pool'];

// Each override input: the forms of value it accepts, and how a value changes the definition.
// `apply` returns what it set, for the log.
const INPUTS = {
  binary_polkadot: { forms: ['release', 'image'], apply: setBinary('polkadot') },
  binary_polkadot_omni_node: { forms: ['release', 'image'], apply: setBinary('polkadot-omni-node') },
  binary_polkadot_parachain: { forms: ['release', 'image'], apply: setBinary('polkadot-parachain') },
  runtime_relay: { forms: ['release', 'asset'], apply: setRuntime('relay') },
  runtime_asset_hub: { forms: ['release', 'asset'], apply: setRuntime('AssetHub') },
  runtime_people: { forms: ['release', 'asset'], apply: setRuntime('People') },
  runtime_bulletin: { forms: ['release', 'asset'], apply: setRuntime('Bulletin') },
  runtime_web3_storage: { forms: ['release', 'asset'], apply: setRuntime('Web3Storage') },
  service_eth_rpc: { forms: ['release', 'image'], apply: setImageService(['eth-rpc']) },
  service_device_uniqueness_backend: { forms: ['release', 'image'], apply: setImageService(DUB_SATELLITES) },
  service_storage_provider_node: { forms: ['release'], apply: setStorageProvider },
};

export const OVERRIDE_INPUTS = Object.keys(INPUTS);

// The runtime asset a release of each repository publishes for each role, copied from CHAINS in
// polkadot-pop-e2e's environments/release-map.mjs as of commit 5d16cae. A `*` stands for the spec
// version that polkadot-sdk's release pipeline puts in the name.
const RUNTIME_ASSETS = {
  relay: {
    'paseo-network/runtimes': 'paseo_runtime.compressed.wasm',
    'paritytech/polkadot-sdk': 'westend_runtime-v*.compact.compressed.wasm',
    'paritytech/release-automation': 'westend_runtime-v*.compact.compressed.wasm',
  },
  AssetHub: {
    'paritytech/individuality-community': 'next_asset_hub_paseo_runtime.compact.compressed.wasm',
    'paseo-network/runtimes': 'asset-hub-paseo_runtime.compressed.wasm',
    'paritytech/polkadot-sdk': 'asset-hub-westend_runtime-v*.compact.compressed.wasm',
    'paritytech/release-automation': 'asset-hub-westend_runtime-v*.compact.compressed.wasm',
  },
  People: {
    'paritytech/individuality-community': 'next_people_paseo_runtime.compact.compressed.wasm',
    'paseo-network/runtimes': 'people-paseo_runtime.compressed.wasm',
    'paritytech/polkadot-sdk': 'people-westend_runtime-v*.compact.compressed.wasm',
    'paritytech/release-automation': 'people-westend_runtime-v*.compact.compressed.wasm',
  },
  Bulletin: {
    'paritytech/polkadot-bulletin-chain': 'bulletin_paseo_runtime.compact.compressed.wasm',
  },
  Web3Storage: {
    'paritytech/web3-storage': 'storage_paseo_runtime.compact.compressed.wasm',
  },
};

// The forms of value, how to recognise each, and how errors describe it.
const FORMS = {
  // <owner>/<repo>@<tag>. A git tag can't contain ":", which tells it apart from an image digest.
  release: {
    name: '<owner>/<repo>@<tag>',
    pattern: /^([\w.-]+\/[\w.-]+)@([^\s:@]+)$/,
    read: ([, repo, tag]) => ({ repo, tag }),
  },
  asset: {
    name: 'a release asset URL',
    pattern: /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/download\/([^/\s]+)\/([^/\s]+\.wasm)$/,
    read: ([, repo, tag, file]) => ({ repo, tag, file }),
  },
  // <image>:<tag>, with the tag as Docker allows it.
  image: {
    name: '<image>:<tag>',
    pattern: /^([^\s@]+):(\w[\w.-]{0,127})$/,
    read: ([, image, tag]) => ({ image, tag }),
  },
};

export function readYaml(file) {
  return JSON.parse(execFileSync('yq', ['-o=json', 'explode(.)', file], { encoding: 'utf8' }));
}

// Returns a copy of `definition` with each non-empty override applied, and one line per applied input
// with what it set. Fails on a value the input doesn't accept, or a chain, role or satellite the
// definition doesn't have.
export async function applyOverrides(definition, overrides, releases) {
  const result = structuredClone(definition);
  const changes = [];
  for (const [input, rawValue] of Object.entries(overrides)) {
    const value = (rawValue ?? '').trim();
    if (!value) continue;
    const { forms, apply } = INPUTS[input];
    const pin = parseValue(input, value, forms);
    if (pin.kind === 'release' && pin.tag === 'latest') pin.tag = await releases.fetchLatestTag(pin.repo);
    changes.push(`${input}: ${value} → ${await apply(result, input, pin, releases)}`);
  }
  return { definition: result, changes };
}

function parseValue(input, value, forms) {
  if (value.startsWith('artifact:')) {
    throw new Error(
      `${input}: ${value} is a build of the calling run, which env-manager can't fetch: ` +
        'it fetches GitHub releases and images only (https://github.com/paritytech/testenv-manager/issues/150)',
    );
  }
  for (const kind of forms) {
    const match = FORMS[kind].pattern.exec(value);
    if (match) return { kind, ...FORMS[kind].read(match) };
  }
  throw new Error(`${input}: "${value}" isn't ${forms.map((kind) => FORMS[kind].name).join(' or ')}`);
}

function chainsOf(definition) {
  return [definition.relaychain, ...(definition.parachains ?? [])];
}

// env-manager tags a program's image with its version minus a leading "polkadot-", the way
// parity tags the images of a polkadot-sdk release.
export function imageTagOf(version) {
  return version.replace(/^polkadot-/, '');
}

function setBinary(binary) {
  return (definition, input, pin) => {
    const chains = chainsOf(definition).filter((chain) => chain.program?.name === binary);
    if (chains.length === 0) {
      const binaries = [...new Set(chainsOf(definition).map((chain) => chain.program?.name))];
      throw new Error(`${input}: no chain of ${definition.name} runs ${binary}; its chains run ${binaries.join(', ')}`);
    }
    if (pin.kind === 'image' && pin.tag.startsWith('polkadot-')) {
      throw new Error(`${input}: the tag of ${pin.image}:${pin.tag} starts with "polkadot-", which env-manager removes from an image tag`);
    }
    const program =
      pin.kind === 'release'
        ? { version: pin.tag, repo_url: `github.com/${pin.repo}` }
        : { image: pin.image, version: pin.tag };
    for (const chain of chains) {
      delete chain.program.image_url;
      Object.assign(chain.program, program);
    }
    const pinText = pin.kind === 'release' ? `${pin.repo}@${pin.tag}` : `${pin.image}:${pin.tag}`;
    return `${pinText} on ${chains.map((chain) => chain.chain).join(', ')}`;
  };
}

function setRuntime(role) {
  return async (definition, input, pin, releases) => {
    const chain = role === 'relay' ? definition.relaychain : definition.parachains?.find((para) => para.role === role);
    if (!chain) {
      throw new Error(`${input}: ${definition.name} has no parachain with the role ${role}`);
    }
    const name = pin.kind === 'asset' ? assetStem(pin.file) : await findRuntimeName(input, role, chain, pin, releases);
    chain.runtime = { ...chain.runtime, repo_url: `github.com/${pin.repo}`, version: pin.tag, name };
    return `${name} of ${pin.repo}@${pin.tag} on ${chain.chain}`;
  };
}

// env-manager finds a runtime by the asset's name without its encoding (".compact.compressed.wasm").
export function assetStem(file) {
  return file.replace(/(\.compact)?(\.compressed)?\.wasm$/, '');
}

// A chain that already takes its runtime from the repository continues to use its declared asset, such as
// previewnet's paseo_fast_runtime; otherwise the asset is the one pop-e2e takes for the role.
async function findRuntimeName(input, role, chain, { repo, tag }, releases) {
  if (chain.runtime?.repo_url === `github.com/${repo}`) return chain.runtime.name;

  const pattern = RUNTIME_ASSETS[role][repo];
  if (!pattern) {
    throw new Error(
      `${input}: ${chain.chain} takes runtimes from ${Object.keys(RUNTIME_ASSETS[role]).join(', ')}, not ${repo}; ` +
        'pass a release asset URL for another repository',
    );
  }
  const names = await releases.fetchAssetNames(repo, tag);
  const matching = names.filter((name) => matchesPattern(name, pattern));
  if (matching.length !== 1) {
    throw new Error(`${input}: ${repo}@${tag} has ${matching.length} assets named ${pattern}, not one: ${matching.join(', ') || 'none'}`);
  }
  return assetStem(matching[0]);
}

function matchesPattern(name, pattern) {
  const [before, after] = pattern.split('*');
  if (after === undefined) return name === pattern;
  return name.startsWith(before) && name.endsWith(after) && name.length > before.length + after.length;
}

function findSatellites(definition, input, names) {
  const satellites = (definition.satellites ?? []).filter((satellite) => names.includes(satellite.name));
  if (satellites.length === 0) {
    throw new Error(`${input}: ${definition.name} has no ${names.join(' or ')} satellite`);
  }
  return satellites;
}

function setImageService(names) {
  return (definition, input, pin) => {
    const satellites = findSatellites(definition, input, names);
    for (const satellite of satellites) {
      if (pin.kind === 'release') {
        satellite.image_tag = imageTagForRelease(satellite, pin.tag);
        satellite.version = pin.tag;
        satellite.repo_url = `github.com/${pin.repo}`;
      } else {
        satellite.image = pin.image;
        satellite.image_tag = pin.tag;
      }
    }
    const satelliteImages = satellites.map((satellite) => `${satellite.name} (${satellite.image}:${satellite.image_tag})`);
    return pin.kind === 'release' ? `${pin.repo}@${pin.tag} on ${satelliteImages.join(', ')}` : satelliteImages.join(', ');
  };
}

// A definition tags a satellite's image with its version, minus a leading "polkadot-", plus a
// suffix such as DUB's "-testnet"; the image of another release contains that suffix. DUB is the
// exception: from v0.12.0 it publishes one image for every network, tagged with the release alone,
// and the image of an earlier release is the testnet build, which every environment here runs.
export function imageTagForRelease(satellite, tag) {
  if (satellite.repo_url === DUB_REPO_URL) return isDubSingleImage(tag) ? tag : `${tag}-testnet`;
  const versionTag = imageTagOf(satellite.version);
  const suffix = satellite.image_tag?.startsWith(versionTag) ? satellite.image_tag.slice(versionTag.length) : '';
  return imageTagOf(tag) + suffix;
}

const DUB_REPO_URL = 'github.com/paritytech/device-uniqueness-backend-community';

// Whether a DUB release v<major>.<minor>.<patch> is v0.12.0 or later.
function isDubSingleImage(tag) {
  const [major = 0, minor = 0] = (tag.match(/\d+/g) ?? []).map(Number);
  return major > 0 || minor >= 12;
}

// The storage provider downloads the tarball of the release in its VERSION variable from the
// repository in its repo_url, so only the tag can change.
function setStorageProvider(definition, input, pin) {
  const satellites = findSatellites(definition, input, ['storage-provider']);
  for (const satellite of satellites) {
    if (satellite.repo_url !== `github.com/${pin.repo}`) {
      throw new Error(`${input}: ${satellite.name} runs releases of ${satellite.repo_url}, not ${pin.repo}`);
    }
    if (!pin.tag.endsWith('-provider')) {
      throw new Error(`${input}: ${pin.repo}@${pin.tag} isn't a provider release, v<version>-provider`);
    }
    satellite.version = pin.tag;
    satellite.env.VERSION = pin.tag;
  }
  return `${pin.repo}@${pin.tag} on storage-provider`;
}
