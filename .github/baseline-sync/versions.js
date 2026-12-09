// Version strings and release tags: the commit a live node reports, the polkadot-sdk tags at a
// commit, the shape and order of tags, and the image tags env-manager pulls.

// 1.26.0-ab6dc25243a, 1.25.3-weekly2026w48-d14e4e4d325, eth-rpc/stable2611-ab6dc25/x86_64-unknown-linux-gnu/rustc1.93.0
const COMMIT = /-([0-9a-f]{7,40})(?:\/[^/]+\/rustc\S*)?$/i;

// Returns the commit a node or eth-rpc version ends in, or null when it doesn't end in one.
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

// env-manager tags a program's image with its version minus a leading "polkadot-", the way
// parity tags the images of a polkadot-sdk release.
export function imageTagOf(version) {
  return version.replace(/^polkadot-/, '');
}

// The image tag of a satellite's release `tag`: the tag minus a leading "polkadot-", plus the
// suffix the satellite's current image tag has after its version, such as DUB's "-testnet".
// The env-manager action's definition.js applies the same rule to an override.
export function imageTagForRelease(satellite, tag) {
  const versionTag = imageTagOf(satellite.version);
  const suffix = satellite.image_tag?.startsWith(versionTag) ? satellite.image_tag.slice(versionTag.length) : '';
  return imageTagOf(tag) + suffix;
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
