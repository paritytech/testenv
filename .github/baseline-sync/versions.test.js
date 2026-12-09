import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { imageTagForRelease } from '../actions/env-manager/definition.js';
import { decodeDescriptor } from './sources.js';
import { dockerHubRepository, findTagsAtCommit, isStableTag, parseCommit, parseLsRemoteTags, sortNewestFirst, tagShape } from './versions.js';

describe('live versions', () => {
  it('end in the commit of the build', () => {
    assert.equal(parseCommit('1.26.0-ab6dc25243a'), 'ab6dc25243a');
    assert.equal(parseCommit('1.25.3-weekly2026w48-d14e4e4d325'), 'd14e4e4d325');
    assert.equal(parseCommit('eth-rpc/stable2611-ab6dc25/x86_64-unknown-linux-gnu/rustc1.93.0'), 'ab6dc25');
    assert.equal(parseCommit('eth-rpc/mr/eth-rpc-avoid-state-call-fe2ecd3/x86_64-unknown-linux-gnu/rustc1.93.0'), 'fe2ecd3');
  });

  it("don't match a version without a commit", () => {
    assert.equal(parseCommit('1.26.0'), null);
  });
});

describe('polkadot-sdk tags', () => {
  // polkadot-stable2611 is annotated: its own object is 7de2..., the commit is ab6d....
  const tags = parseLsRemoteTags(
    [
      '7de247c7dbaa996c6acccd99ae5b8cf4f55d79d8\trefs/tags/polkadot-stable2611',
      'ab6dc25243abd566abec27f3024e80b104759edc\trefs/tags/polkadot-stable2611^{}',
      'ab6dc25243abd566abec27f3024e80b104759edc\trefs/tags/polkadot-v1.26.0',
      'd14e4e4d32540fe556b6043cea2335b3fab652ac\trefs/tags/polkadot-weekly2026w48-rc1',
    ].join('\n'),
  );

  it('count an annotated tag at its commit', () => {
    assert.deepEqual(findTagsAtCommit(tags, 'ab6dc25243a'), ['polkadot-stable2611', 'polkadot-v1.26.0']);
    assert.deepEqual(findTagsAtCommit(tags, '7de247c'), []);
  });

  it('find the tags at the short commit a node reports', () => {
    assert.deepEqual(findTagsAtCommit(tags, 'd14e4e4'), ['polkadot-weekly2026w48-rc1']);
  });

  it('have images only for stable releases', () => {
    assert.deepEqual(
      ['polkadot-stable2611', 'polkadot-stable2609-2', 'polkadot-stable2611-rc2', 'polkadot-v1.26.0', 'polkadot-weekly2026w48-rc1'].filter(isStableTag),
      ['polkadot-stable2611', 'polkadot-stable2609-2'],
    );
  });
});

describe('tag order and shape', () => {
  it('put a patch release after its stable release and before the next one', () => {
    assert.deepEqual(sortNewestFirst(['polkadot-stable2609', 'polkadot-stable2611', 'polkadot-stable2609-2', 'polkadot-stable2609-10']), [
      'polkadot-stable2611',
      'polkadot-stable2609-10',
      'polkadot-stable2609-2',
      'polkadot-stable2609',
    ]);
  });

  it('compare versions by number, not by text', () => {
    assert.deepEqual(sortNewestFirst(['v0.9.0', 'v0.10.0', 'v0.8.3']), ['v0.10.0', 'v0.9.0', 'v0.8.3']);
  });

  it('tell apart releases of one repository for different networks or parts', () => {
    assert.equal(tagShape('v0.0.26-paseo'), tagShape('v0.0.30-paseo'));
    assert.notEqual(tagShape('v0.0.26-paseo'), tagShape('v0.0.31-westend'));
    assert.notEqual(tagShape('v2.4.4'), tagShape('v2.5.0-relay'));
    assert.notEqual(tagShape('v0.5.2-provider'), tagShape('v0.5.3-paseo'));
  });
});

describe('images', () => {
  it("tag a satellite's release with the suffix of its current image tag", () => {
    assert.equal(imageTagForRelease({ version: 'v0.8.0', image_tag: 'v0.8.0-testnet' }, 'v0.10.0'), 'v0.10.0-testnet');
    assert.equal(imageTagForRelease({ version: 'polkadot-stable2609', image_tag: 'stable2609' }, 'polkadot-stable2611'), 'stable2611');
  });

  it('find the Docker Hub repository of the forms definitions use', () => {
    assert.equal(dockerHubRepository('docker.io/parity/polkadot'), 'parity/polkadot');
    assert.equal(dockerHubRepository('https://hub.docker.com/r/parity/polkadot-parachain'), 'parity/polkadot-parachain');
    assert.equal(dockerHubRepository('docker.io/library/node'), 'library/node');
    assert.equal(dockerHubRepository('postgres'), 'library/postgres');
    assert.equal(dockerHubRepository('ghcr.io/processone/eturnal'), null);
    assert.equal(dockerHubRepository('ghcr.io/eturnal'), null);
  });
});

describe('stack descriptors', () => {
  const descriptor = { name: 'Westend', chains: [{ role: 'Relay', rpc: ['wss://westend-rpc.polkadot.io'] }] };

  it('read a descriptor wrapped in a base64 payload', () => {
    assert.deepEqual(decodeDescriptor({ payload: Buffer.from(JSON.stringify(descriptor)).toString('base64') }), descriptor);
  });

  it('read a plain descriptor', () => {
    assert.deepEqual(decodeDescriptor(descriptor), descriptor);
  });
});
