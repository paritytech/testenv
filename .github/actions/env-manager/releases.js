// Looks up GitHub releases: to resolve `@latest`, to find a runtime's asset in a release, and to
// list a repository's releases for the baseline sync.
import { fetchWithRetries } from './http.js';

export function githubReleases(token) {
  // Returns the parsed body of `https://api.github.com/repos/<repo>/releases<path>`, or null on a 404.
  async function getReleases(repo, path) {
    const response = await fetchWithRetries(`https://api.github.com/repos/${repo}/releases${path}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub returned ${response.status} for the releases${path} of ${repo}: ${response.text}`);
    return JSON.parse(response.text);
  }

  return {
    async fetchLatestTag(repo) {
      const release = await getReleases(repo, '/latest');
      if (!release) throw new Error(`${repo} has no latest release`);
      return release.tag_name;
    },
    async fetchAssetNames(repo, tag) {
      const release = await getReleases(repo, `/tags/${encodeURIComponent(tag)}`);
      if (!release) throw new Error(`${repo} has no release ${tag}`);
      return release.assets.map((asset) => asset.name);
    },
    // The repository's newest 100 releases, without drafts and pre-releases, as { tag, assets }.
    async listReleases(repo) {
      const releases = await getReleases(repo, '?per_page=100');
      if (!releases) throw new Error(`GitHub has no repository ${repo}`);
      return releases
        .filter((release) => !release.draft && !release.prerelease)
        .map((release) => ({ tag: release.tag_name, assets: release.assets.map((asset) => asset.name) }));
    },
  };
}
