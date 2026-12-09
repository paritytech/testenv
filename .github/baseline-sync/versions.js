// Version strings and release tags: the commit a live node or service reports, a repository's
// tags at a commit, the shape and order of tags, and where an image or a repository is.

export const SDK_REPO = 'paritytech/polkadot-sdk';

// 1.26.0-ab6dc25243a, 1.25.3-weekly2026w48-d14e4e4d325, eth-rpc/stable2611-ab6dc25/x86_64-unknown-linux-gnu/rustc1.93.0
const COMMIT = /-([0-9a-f]{7,40})(?:\/[^/]+\/rustc\S*)?$/i;

// Returns the commit a node, eth-rpc or storage provider version ends in, or null when it doesn't end in one.
export function parseCommit(version) {
  const match = COMMIT.exec(version.trim());
  return match ? match[1].toLowerCase() : null;
}

// Returns a Map from commit to the tags at it, from `git ls-remote --tags` output. An annotated
// tag counts at the commit of its `^{}` line.
export function parseLsRemoteTags(text) {
  const commitOfTag = new Map();
  for (const [, sha, tag, peeled] of text.matchAll(/^([0-9a-f]{40})\s+refs\/tags\/(\S+?)(\^\{\})?$/gm)) {
    if (peeled || !commitOfTag.has(tag)) commitOfTag.set(tag, sha);
  }
  const tagsOfCommit = new Map();
  for (const [tag, sha] of commitOfTag) tagsOfCommit.set(sha, [...(tagsOfCommit.get(sha) ?? []), tag]);
  return tagsOfCommit;
}

export function findTagsAtCommit(tagsOfCommit, commit) {
  return [...tagsOfCommit].filter(([sha]) => sha.startsWith(commit)).flatMap(([, tags]) => tags).sort();
}

// A polkadot-sdk stable release, the only polkadot-sdk releases with images.
export function isStableTag(tag) {
  return /^polkadot-stable\d{4}(-\d+)?$/.test(tag);
}

// Tags have the same shape when they differ only in their numbers: v0.0.26-paseo and v0.0.30-paseo.
export function tagShape(tag) {
  return tag.replace(/\d+/g, 'N');
}

// Orders tags by their numbers, a missing number counting as 0, so polkadot-stable2609-1 comes
// after polkadot-stable2609. Negative when `left` is older.
export function compareTags(left, right) {
  const leftNumbers = left.match(/\d+/g)?.map(Number) ?? [];
  const rightNumbers = right.match(/\d+/g)?.map(Number) ?? [];
  for (let index = 0; index < Math.max(leftNumbers.length, rightNumbers.length); index++) {
    const difference = (leftNumbers[index] ?? 0) - (rightNumbers[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function sortNewestFirst(tags) {
  return [...tags].sort((left, right) => compareTags(right, left));
}

// Returns <namespace>/<repository> of an image on Docker Hub, or null for another registry.
export function dockerHubRepository(image) {
  const path = image.replace(/^(https:\/\/hub\.docker\.com\/r\/|docker\.io\/|index\.docker\.io\/)/, '');
  const segments = path.split('/');
  if (segments.length > 2 || (segments.length === 2 && /[.:]/.test(segments[0]))) return null;
  return segments.length === 1 ? `library/${path}` : path;
}

// github.com/<owner>/<repo> or https://github.com/<owner>/<repo> to <owner>/<repo>.
export function githubRepository(repoUrl) {
  return repoUrl.replace(/^(https:\/\/)?github\.com\//, '');
}
