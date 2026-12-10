// Lists the calling run's artifacts and their files, for the `artifact:` runtime inputs. On a private
// repository the token requires `actions: read`.
import { fetchWithRetries } from './http.js';

export function runArtifacts(token, repo, runId) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const runUrl = `https://github.com/${repo}/actions/runs/${runId}`;
  let artifacts;
  const entries = new Map();

  // The newest artifact of each name: a re-run of failed jobs leaves the earlier attempt's artifacts.
  async function fetchArtifacts() {
    const newest = new Map();
    let listed = 0;
    for (let pageNumber = 1; ; pageNumber++) {
      const url = `https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts?per_page=100&page=${pageNumber}`;
      const response = await fetchWithRetries(url, { headers });
      if (!response.ok) {
        throw new Error(
          `GitHub returned ${response.status} for the artifacts of ${runUrl}; ` +
            `on a private repository, listing them requires a github_token with actions: read: ${response.text}`,
        );
      }
      const { total_count, artifacts: page } = JSON.parse(response.text);
      for (const { id, name, expired, digest } of page) {
        if ((newest.get(name)?.id ?? 0) < id) newest.set(name, { id, name, expired, digest });
      }
      listed += page.length;
      if (page.length === 0 || listed >= total_count) return [...newest.values()];
    }
  }

  async function fetchEntries(artifact) {
    const url = `https://api.github.com/repos/${repo}/actions/artifacts/${artifact.id}/zip`;
    const response = await fetchWithRetries(url, { headers }, { binary: true });
    if (!response.ok) {
      throw new Error(
        `GitHub returned ${response.status} for the zip of the artifact ${artifact.name} (${artifact.id}) of ${runUrl}; ` +
          'on a private repository, downloading it requires a github_token with actions: read',
      );
    }
    try {
      return readZipEntryNames(response.bytes);
    } catch (error) {
      throw new Error(`the zip of the artifact ${artifact.name} (${artifact.id}) of ${runUrl}: ${error.message}`);
    }
  }

  return {
    repo,
    runUrl,
    // The run's artifacts, as { id, name, expired, digest }.
    list() {
      artifacts ??= fetchArtifacts();
      return artifacts;
    },
    // The paths of the files in the artifact's zip.
    listEntries(artifact) {
      if (!entries.has(artifact.id)) entries.set(artifact.id, fetchEntries(artifact));
      return entries.get(artifact.id);
    },
  };
}

// Returns the paths of the files in a zip. Fails on a ZIP64 zip.
export function readZipEntryNames(zip) {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error("it isn't a zip");
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new Error('it is a ZIP64 zip, which the action does not read');
  const names = [];
  for (let index = 0; index < count; index++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error(`its central directory is broken at entry ${index}`);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    names.push(zip.toString('utf8', offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}
