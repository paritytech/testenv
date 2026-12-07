// Builds the definition the action spawns: an environment of environments/ read as JSON, with the
// override inputs applied. The inputs are named and take values like polkadot-pop-e2e's
// release-gate inputs, so a caller can move between the two without renaming anything.
import { execFileSync } from 'node:child_process';

// Each binary input sets the program of every chain that runs that binary.
const BINARY_INPUTS = {
  binary_polkadot: 'polkadot',
  binary_polkadot_omni_node: 'polkadot-omni-node',
  binary_polkadot_parachain: 'polkadot-parachain',
};

// Each runtime input sets the runtime of the relay chain or of the parachain with that role.
const RUNTIME_INPUTS = {
  runtime_relay: 'relay',
  runtime_asset_hub: 'AssetHub',
  runtime_people: 'People',
  runtime_bulletin: 'Bulletin',
};

// Each service input sets these satellites.
const SERVICE_INPUTS = {
  service_eth_rpc: ['eth-rpc'],
  service_device_uniqueness_backend: ['dub', 'dub-chain-writer', 'dub-invite-pool'],
  service_storage_provider_node: ['storage-provider'],
};

export const OVERRIDE_INPUTS = [
  ...Object.keys(BINARY_INPUTS),
  ...Object.keys(RUNTIME_INPUTS),
  ...Object.keys(SERVICE_INPUTS),
];

// The runtime asset a release of each repository publishes for each role, as pop-e2e picks them
// (environments/release-map.mjs there). A `*` stands for the spec version that polkadot-sdk's
// release pipeline puts in the name.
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
};

// <owner>/<repo>@<tag>. A git tag can't contain ":", which tells it apart from an image digest.
const RELEASE_REF = /^([\w.-]+\/[\w.-]+)@([^\s:@]+)$/;
// https://github.com/<owner>/<repo>/releases/download/<tag>/<file>.wasm
const RELEASE_ASSET_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/download\/([^/\s]+)\/([^/\s]+\.wasm)$/;
// <image>:<tag>, with the tag as Docker allows it.
const IMAGE_REF = /^([^\s@]+):(\w[\w.-]{0,127})$/;

export function readDefinition(file) {
  return JSON.parse(execFileSync('yq', ['-o=json', 'explode(.)', file], { encoding: 'utf8' }));
}

// `overrides` maps input names to values; an empty value leaves that part of the definition as it is.
// `releases` looks up GitHub releases (see releases.js).
export async function applyOverrides(definition, overrides, releases) {
  const result = structuredClone(definition);
  for (const [input, rawValue] of Object.entries(overrides)) {
    const value = (rawValue ?? '').trim();
    if (!value) continue;
    if (input in BINARY_INPUTS) {
      await overrideBinary(result, input, BINARY_INPUTS[input], value, releases);
    } else if (input in RUNTIME_INPUTS) {
      await overrideRuntime(result, input, RUNTIME_INPUTS[input], value, releases);
    } else if (input in SERVICE_INPUTS) {
      await overrideService(result, input, SERVICE_INPUTS[input], value, releases);
    } else {
      throw new Error(`unknown override input ${input}`);
    }
  }
  return result;
}

function parseValue(input, value, acceptedForms) {
  if (value.startsWith('artifact:')) {
    throw new Error(
      `${input}: ${value} is a build of the calling run, which env-manager can't fetch: ` +
        'it fetches GitHub releases and images only (https://github.com/paritytech/testenv-manager/issues/150)',
    );
  }
  let match = RELEASE_REF.exec(value);
  if (match) return { kind: 'release', repo: match[1], tag: match[2] };
  match = RELEASE_ASSET_URL.exec(value);
  if (match) return { kind: 'asset', repo: match[1], tag: match[2], file: match[3] };
  match = IMAGE_REF.exec(value);
  if (match) return { kind: 'image', image: match[1], tag: match[2] };
  throw new Error(`${input}: "${value}" isn't ${acceptedForms}`);
}

async function releaseTag(release, releases) {
  return release.tag === 'latest' ? releases.latestTag(release.repo) : release.tag;
}

function chainsOf(definition) {
  return [definition.relaychain, ...(definition.parachains ?? [])];
}

// env-manager tags a program's image with its version minus a leading "polkadot-", the way
// parity tags the images of a polkadot-sdk release.
function imageTagOf(version) {
  return version.replace(/^polkadot-/, '');
}

async function overrideBinary(definition, input, binary, value, releases) {
  const chains = chainsOf(definition).filter((chain) => chain.program?.name === binary);
  if (chains.length === 0) {
    const binaries = [...new Set(chainsOf(definition).map((chain) => chain.program?.name))];
    throw new Error(`${input}: no chain of ${definition.name} runs ${binary}; its chains run ${binaries.join(', ')}`);
  }
  const pin = parseValue(input, value, '<owner>/<repo>@<tag> or <image>:<tag>');
  let program;
  if (pin.kind === 'release') {
    program = { version: await releaseTag(pin, releases), repo_url: `github.com/${pin.repo}` };
  } else if (pin.kind === 'image') {
    if (pin.tag !== imageTagOf(pin.tag)) {
      throw new Error(`${input}: the tag of ${value} starts with "polkadot-", which env-manager removes from an image tag`);
    }
    program = { image: pin.image, version: pin.tag };
  } else {
    throw new Error(`${input}: "${value}" isn't <owner>/<repo>@<tag> or <image>:<tag>`);
  }
  for (const chain of chains) {
    delete chain.program.image_url;
    Object.assign(chain.program, program);
  }
}

async function overrideRuntime(definition, input, role, value, releases) {
  const chain = role === 'relay' ? definition.relaychain : definition.parachains?.find((para) => para.role === role);
  if (!chain) {
    throw new Error(`${input}: ${definition.name} has no parachain with the role ${role}`);
  }
  const pin = parseValue(input, value, '<owner>/<repo>@<tag> or a release asset URL');
  let runtime;
  if (pin.kind === 'asset') {
    runtime = { repo_url: `github.com/${pin.repo}`, version: pin.tag, name: assetStem(pin.file) };
  } else if (pin.kind === 'release') {
    const tag = await releaseTag(pin, releases);
    runtime = { repo_url: `github.com/${pin.repo}`, version: tag, name: await runtimeName(input, role, chain, pin.repo, tag, releases) };
  } else {
    throw new Error(`${input}: "${value}" isn't <owner>/<repo>@<tag> or a release asset URL`);
  }
  chain.runtime = { ...chain.runtime, ...runtime };
}

// env-manager finds a runtime by the asset's name without its encoding (".compact.compressed.wasm").
function assetStem(file) {
  return file.replace(/(\.compact)?(\.compressed)?\.wasm$/, '');
}

// A chain that already takes its runtime from the repository keeps the asset it names, such as
// previewnet's paseo_fast_runtime; otherwise the asset is the one pop-e2e takes for the role.
async function runtimeName(input, role, chain, repo, tag, releases) {
  if (chain.runtime?.repo_url === `github.com/${repo}`) return chain.runtime.name;

  const pattern = RUNTIME_ASSETS[role][repo];
  if (!pattern) {
    throw new Error(
      `${input}: ${chain.chain} takes runtimes from ${Object.keys(RUNTIME_ASSETS[role]).join(', ')}, not ${repo}; ` +
        'pass a release asset URL for another repository',
    );
  }
  const names = await releases.assetNames(repo, tag);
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

async function overrideService(definition, input, names, value, releases) {
  const satellites = (definition.satellites ?? []).filter((satellite) => names.includes(satellite.name));
  if (satellites.length === 0) {
    throw new Error(`${input}: ${definition.name} has no ${names.join(' or ')} satellite`);
  }
  if (input === 'service_storage_provider_node') {
    await overrideStorageProvider(satellites, input, value, releases);
    return;
  }
  const pin = parseValue(input, value, '<owner>/<repo>@<tag> or <image>:<tag>');
  if (pin.kind === 'release') {
    const tag = await releaseTag(pin, releases);
    for (const satellite of satellites) {
      satellite.image_tag = imageTagForRelease(satellite, tag);
      satellite.version = tag;
      satellite.repo_url = `github.com/${pin.repo}`;
    }
  } else if (pin.kind === 'image') {
    for (const satellite of satellites) {
      satellite.image = pin.image;
      satellite.image_tag = pin.tag;
    }
  } else {
    throw new Error(`${input}: "${value}" isn't <owner>/<repo>@<tag> or <image>:<tag>`);
  }
}

// A definition tags a satellite's image with its version, minus a leading "polkadot-", plus a
// suffix such as DUB's "-testnet"; the image of another release keeps that suffix.
function imageTagForRelease(satellite, tag) {
  const versionTag = imageTagOf(satellite.version);
  const suffix = satellite.image_tag?.startsWith(versionTag) ? satellite.image_tag.slice(versionTag.length) : '';
  return imageTagOf(tag) + suffix;
}

// The storage provider downloads the tarball of the release in its VERSION variable from the
// repository its command names, so only the tag can change.
async function overrideStorageProvider(satellites, input, value, releases) {
  const pin = parseValue(input, value, '<owner>/<repo>@<tag>');
  if (pin.kind !== 'release') throw new Error(`${input}: "${value}" isn't <owner>/<repo>@<tag>`);
  const tag = await releaseTag(pin, releases);
  for (const satellite of satellites) {
    if (satellite.repo_url !== `github.com/${pin.repo}`) {
      throw new Error(`${input}: ${satellite.name} runs releases of ${satellite.repo_url}, not ${pin.repo}`);
    }
    if (!tag.endsWith('-provider')) {
      throw new Error(`${input}: ${pin.repo}@${tag} isn't a provider release, v<version>-provider`);
    }
    satellite.version = tag;
    satellite.env.VERSION = tag;
  }
}
