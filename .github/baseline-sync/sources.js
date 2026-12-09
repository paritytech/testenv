// What the sync reads from outside: stack descriptors, live nodes and services, polkadot-sdk's
// tags, Docker Hub and GitHub releases. Each lookup runs once per run.
import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fetchWithRetries } from '../actions/env-manager/http.js';
import { dockerHubRepository, parseLsRemoteTags } from './versions.js';

const SDK_REPO_URL = 'https://github.com/paritytech/polkadot-sdk';

export function liveSources({ token }) {
  const cache = new Map();
  function once(key, load) {
    if (!cache.has(key)) cache.set(key, load());
    return cache.get(key);
  }
  return {
    loadDescriptor: (url) => once(`descriptor ${url}`, () => fetchDescriptor(url)),
    readNodeVersion: (urls) => callFirstAnswering(urls, 'system_version'),
    readEthRpcVersion: (url) => callRpc(url, 'web3_clientVersion'),
    readDubVersion: (url) => fetchDubVersion(url),
    loadSdkTags: () => once('sdk tags', fetchSdkTags),
    hasImage: (image, tag) => once(`image ${image}:${tag}`, () => checkDockerHubTag(image, tag)),
    loadReleases: (repo) => once(`releases ${repo}`, () => fetchReleases(repo, token)),
  };
}

// A descriptor is either the descriptor JSON or `{payload: <the descriptor JSON in base64>}`.
export function decodeDescriptor(json) {
  return json.payload ? JSON.parse(Buffer.from(json.payload, 'base64').toString('utf8')) : json;
}

async function fetchJson(url, init = {}) {
  const response = await fetchWithRetries(url, init, { attempts: 2 });
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return JSON.parse(response.text);
}

async function fetchDescriptor(url) {
  return decodeDescriptor(await fetchJson(url));
}

// The descriptor lists WebSocket URLs; the same nodes answer JSON-RPC over HTTP.
async function callRpc(url, method) {
  const body = await fetchJson(url.replace(/^ws/, 'http'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }),
  });
  if (typeof body.result !== 'string') throw new Error(`${url} returned no ${method}: ${JSON.stringify(body.error ?? body)}`);
  return body.result;
}

async function callFirstAnswering(urls, method) {
  const errors = [];
  for (const url of urls) {
    try {
      return await callRpc(url, method);
    } catch (error) {
      errors.push(error.message);
    }
  }
  throw new Error(errors.join('; '));
}

async function fetchDubVersion(url) {
  const body = await fetchJson(new URL('api/v1/version', url.endsWith('/') ? url : `${url}/`).href);
  if (typeof body.version !== 'string') throw new Error(`${url} returned no version: ${JSON.stringify(body)}`);
  return body.version;
}

// Retries once after 5 s, as fetchWithRetries does for HTTP.
async function fetchSdkTags() {
  const listTags = () => promisify(execFile)('git', ['ls-remote', '--tags', SDK_REPO_URL], { timeout: 60_000, maxBuffer: 64 << 20 });
  const { stdout } = await listTags().catch(() => sleep(5_000).then(listTags));
  return parseLsRemoteTags(stdout);
}

async function checkDockerHubTag(image, tag) {
  const repository = dockerHubRepository(image);
  if (!repository) throw new Error(`${image} isn't on Docker Hub, which is the only registry the sync checks`);
  const url = `https://hub.docker.com/v2/repositories/${repository}/tags/${encodeURIComponent(tag)}`;
  const response = await fetchWithRetries(url, {}, { attempts: 2 });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return true;
}

// The repository's newest 100 releases, without drafts and pre-releases.
async function fetchReleases(repo, token) {
  const releases = await fetchJson(`https://api.github.com/repos/${repo}/releases?per_page=100`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  return releases
    .filter((release) => !release.draft && !release.prerelease)
    .map((release) => ({ tag: release.tag_name, assets: release.assets.map((asset) => asset.name) }));
}
