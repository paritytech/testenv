import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeDescriptor } from './sources.js';

describe('stack descriptors', () => {
  const descriptor = { name: 'Westend', chains: [{ role: 'Relay', rpc: ['wss://westend-rpc.polkadot.io'] }] };

  it('read a descriptor wrapped in a base64 payload', () => {
    assert.deepEqual(decodeDescriptor({ payload: Buffer.from(JSON.stringify(descriptor)).toString('base64') }), descriptor);
  });

  it('read a plain descriptor', () => {
    assert.deepEqual(decodeDescriptor(descriptor), descriptor);
  });
});
