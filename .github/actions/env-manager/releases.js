// Looks up GitHub releases, to resolve `@latest` and to find a runtime's asset in a release.
import { fetchWithRetries } from './http.js';

export function githubReleases(token) {
  // Returns the release, or null when there is none.
  async function getRelease(repo, which) {
    const response = await fetchWithRetries(`https://api.github.com/repos/${repo}/releases/${which}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub returned ${response.status} for the release ${which} of ${repo}: ${response.text}`);
    return JSON.parse(response.text);
  }

  return {
    async fetchLatestTag(repo) {
      const release = await getRelease(repo, 'latest');
      if (!release) throw new Error(`${repo} has no latest release`);
      return release.tag_name;
    },
    async fetchAssetNames(repo, tag) {
      const release = await getRelease(repo, `tags/${encodeURIComponent(tag)}`);
      if (!release) throw new Error(`${repo} has no release ${tag}`);
      return release.assets.map((asset) => asset.name);
    },
  };
}
