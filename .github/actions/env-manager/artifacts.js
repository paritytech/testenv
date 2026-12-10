// Looks up the artifacts of the calling workflow run, for the `artifact:` runtime inputs. The token
// needs `actions: read` on the run's repository.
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

  async function fetchArtifacts() {
    const all = [];
    for (let page = 1; ; page++) {
      const url = `https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts?per_page=100&page=${page}`;
      const response = await fetchWithRetries(url, { headers });
      if (!response.ok) {
        throw new Error(
          `GitHub returned ${response.status} for the artifacts of ${runUrl}; ` +
            `listing them needs a github_token with actions: read: ${response.text}`,
        );
      }
      const { total_count, artifacts } = JSON.parse(response.text);
      all.push(...artifacts.map(({ id, name, expired, digest }) => ({ id, name, expired, digest })));
      if (artifacts.length === 0 || all.length >= total_count) return all;
    }
  }

  async function fetchEntries(artifact) {
    const url = `https://api.github.com/repos/${repo}/actions/artifacts/${artifact.id}/zip`;
    const response = await fetchWithRetries(url, { headers }, { binary: true });
    if (!response.ok) {
      throw new Error(`GitHub returned ${response.status} for the zip of the artifact ${artifact.name} (${artifact.id}) of ${runUrl}`);
    }
    try {
      return zipEntryNames(response.bytes);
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

// Reads the paths of a zip's files from its central directory, which the end of central directory
// record at the end of the zip locates.
export function zipEntryNames(zip) {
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
