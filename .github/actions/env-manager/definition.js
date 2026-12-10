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
  runtime_relay: { forms: ['release', 'asset', 'artifact'], apply: setRuntime('relay') },
  runtime_asset_hub: { forms: ['release', 'asset', 'artifact'], apply: setRuntime('AssetHub') },
  runtime_people: { forms: ['release', 'asset', 'artifact'], apply: setRuntime('People') },
  runtime_bulletin: { forms: ['release', 'asset', 'artifact'], apply: setRuntime('Bulletin') },
  runtime_web3_storage: { forms: ['release', 'asset', 'artifact'], apply: setRuntime('Web3Storage') },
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
  // artifact:<name>, an artifact of the calling run, where a `*` in the name stands for any text.
  artifact: {
    name: 'artifact:<name>',
    pattern: /^artifact:(\S+)$/,
    read: ([, name]) => ({ name }),
  },
};

export function readYaml(file) {
  return JSON.parse(execFileSync('yq', ['-o=json', 'explode(.)', file], { encoding: 'utf8' }));
}

// Returns a copy of `definition` with each non-empty override applied, and one line per applied input
// with what it set. Fails on a value the input doesn't accept, or a chain, role or satellite the
// definition doesn't have. `sources` holds the GitHub releases and the calling run's artifacts.
export async function applyOverrides(definition, overrides, sources) {
  const result = structuredClone(definition);
  const changes = [];
  for (const [input, rawValue] of Object.entries(overrides)) {
    const value = (rawValue ?? '').trim();
    if (!value) continue;
    const { forms, apply } = INPUTS[input];
    const pin = parseValue(input, value, forms);
    if (pin.kind === 'release' && pin.tag === 'latest') pin.tag = await sources.releases.fetchLatestTag(pin.repo);
    changes.push(`${input}: ${value} → ${await apply(result, input, pin, sources)}`);
  }
  return { definition: result, changes };
}

function parseValue(input, value, forms) {
  const accepted = forms.map((kind) => FORMS[kind].name).join(' or ');
  if (value.startsWith('artifact:') && !forms.includes('artifact')) {
    throw new Error(`${input}: env-manager runs binaries from images, not from a run's artifacts; pass ${accepted}`);
  }
  for (const kind of forms) {
    const match = FORMS[kind].pattern.exec(value);
    if (match) return { kind, ...FORMS[kind].read(match) };
  }
  throw new Error(`${input}: "${value}" isn't ${accepted}`);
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
  return async (definition, input, pin, { releases, artifacts }) => {
    const chain = role === 'relay' ? definition.relaychain : definition.parachains?.find((para) => para.role === role);
    if (!chain) {
      throw new Error(`${input}: ${definition.name} has no parachain with the role ${role}`);
    }
    if (pin.kind === 'artifact') {
      const { name, artifact } = await findArtifactRuntime(input, role, chain, pin.name, artifacts);
      const { version, repo_url, local_path, ...rest } = chain.runtime ?? {};
      chain.runtime = { ...rest, name, artifact: { repo: artifacts.repo, id: artifact.id, digest: artifact.digest } };
      return `${name} of the artifact ${describeArtifact(artifact)} of ${artifacts.runUrl} on ${chain.chain}`;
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

// Which file of a build of `repo` is the chain's runtime. A chain that already takes its runtime from the
// repository continues to use its declared one, such as previewnet's paseo_fast_runtime, and `name` is
// set; otherwise it is the asset pop-e2e takes for the role. `described` names the file in errors.
function runtimeFile(input, role, chain, repo, otherwise) {
  if (chain.runtime?.repo_url === `github.com/${repo}`) {
    const { name } = chain.runtime;
    return { name, described: name, matches: (file) => assetStem(file) === name };
  }
  const pattern = RUNTIME_ASSETS[role][repo];
  if (!pattern) {
    throw new Error(`${input}: ${chain.chain} takes runtimes from ${Object.keys(RUNTIME_ASSETS[role]).join(', ')}, not ${repo}; ${otherwise}`);
  }
  return { described: pattern, matches: (file) => matchesPattern(file, pattern) };
}

async function findRuntimeName(input, role, chain, { repo, tag }, releases) {
  const runtime = runtimeFile(input, role, chain, repo, 'pass a release asset URL for another repository');
  if (runtime.name) return runtime.name;
  const matching = (await releases.fetchAssetNames(repo, tag)).filter(runtime.matches);
  if (matching.length !== 1) {
    throw new Error(`${input}: ${repo}@${tag} has ${matching.length} assets named ${runtime.described}, not one: ${matching.join(', ') || 'none'}`);
  }
  return assetStem(matching[0]);
}

// Of the calling run's artifacts named `namePattern`, the one holding the chain's runtime, which is
// the file a release of the run's repository would have.
async function findArtifactRuntime(input, role, chain, namePattern, artifacts) {
  const all = await artifacts.list();
  const named = all.filter((artifact) => matchesPattern(artifact.name, namePattern));
  if (named.length === 0) {
    throw new Error(
      `${input}: ${artifacts.runUrl} has no artifact named ${namePattern}; it has ${all.map(describeArtifact).join(', ') || 'none'}`,
    );
  }
  const expired = named.filter((artifact) => artifact.expired);
  if (expired.length > 0) {
    throw new Error(`${input}: the artifacts ${expired.map(describeArtifact).join(', ')} of ${artifacts.runUrl} expired`);
  }
  const runtime = runtimeFile(
    input,
    role,
    chain,
    artifacts.repo,
    `pass a release asset URL, or declare the runtime name of ${chain.chain} with the repo_url github.com/${artifacts.repo}`,
  );
  const holding = [];
  const contents = [];
  for (const artifact of named) {
    const files = (await artifacts.listEntries(artifact)).map((entry) => entry.split('/').pop());
    const stems = [...new Set(files.filter(runtime.matches).map(assetStem))];
    if (stems.length > 0) holding.push({ artifact, stems });
    contents.push(`${describeArtifact(artifact)} holds ${files.join(', ') || 'nothing'}`);
  }
  if (holding.length !== 1) {
    throw new Error(
      `${input}: ${holding.length} artifacts named ${namePattern} of ${artifacts.runUrl} hold ${runtime.described}, not one: ${contents.join('; ')}`,
    );
  }
  const [{ artifact, stems }] = holding;
  if (stems.length !== 1) {
    throw new Error(`${input}: ${describeArtifact(artifact)} holds ${stems.length} runtimes named ${runtime.described}, not one: ${stems.join(', ')}`);
  }
  return { name: stems[0], artifact };
}

function describeArtifact(artifact) {
  return `${artifact.name} (${artifact.id})`;
}

// Whether `name` matches `pattern`, where each `*` stands for one or more characters.
function matchesPattern(name, pattern) {
  const parts = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('.+')}$`).test(name);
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
// suffix such as DUB's "-testnet"; the image of another release contains that suffix.
export function imageTagForRelease(satellite, tag) {
  const versionTag = imageTagOf(satellite.version);
  const suffix = satellite.image_tag?.startsWith(versionTag) ? satellite.image_tag.slice(versionTag.length) : '';
  return imageTagOf(tag) + suffix;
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
