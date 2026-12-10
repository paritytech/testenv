import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import { readZipEntryNames, runArtifacts } from './artifacts.js';

describe('readZipEntryNames', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'zip-entries-'));
  after(() => rmSync(directory, { recursive: true, force: true }));

  // Creates `files` with some content and runs `zip <name> <args>` in `directory`.
  function zip(name, files, args = files) {
    for (const file of files) {
      mkdirSync(path.join(directory, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(directory, file), `content of ${file}`);
    }
    execFileSync('zip', ['-q', name, ...args], { cwd: directory });
    return readFileSync(path.join(directory, name));
  }

  it('read files at the top', () => {
    assert.deepEqual(readZipEntryNames(zip('flat.zip', ['a.wasm', 'b.json'])), ['a.wasm', 'b.json']);
  });

  it('read files in directories, and the directories', () => {
    const files = ['wbuild/westend-runtime/westend_runtime.compact.compressed.wasm', 'westend-info.json'];
    assert.deepEqual(readZipEntryNames(zip('nested.zip', files, ['-r', 'wbuild', 'westend-info.json'])), [
      'wbuild/',
      'wbuild/westend-runtime/',
      'wbuild/westend-runtime/westend_runtime.compact.compressed.wasm',
      'westend-info.json',
    ]);
  });

  it('reject a ZIP64 zip', () => {
    // -fz makes zip write the ZIP64 records, and from stdin it marks the central directory's offset as in them.
    execFileSync('zip', ['-q', '-fz', 'zip64.zip', '-'], { cwd: directory, input: 'runtime' });
    assert.throws(() => readZipEntryNames(readFileSync(path.join(directory, 'zip64.zip'))), /ZIP64/);
  });

  it('reject a file that is no zip', () => {
    assert.throws(() => readZipEntryNames(Buffer.from('not a zip')), /isn't a zip/);
  });
});

describe('runArtifacts', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('list the newest artifact of each name across pages', async () => {
    const pages = [
      [
        { id: 5, name: 'e2e-runtime-wasm', expired: false, digest: 'sha256:5' },
        { id: 6, name: 'logs', expired: false, digest: 'sha256:6' },
      ],
      [{ id: 9, name: 'e2e-runtime-wasm', expired: false, digest: 'sha256:9' }],
    ];
    const requested = [];
    globalThis.fetch = async (url) => {
      requested.push(url);
      const page = Number(new URL(url).searchParams.get('page'));
      return new Response(JSON.stringify({ total_count: 3, artifacts: pages[page - 1] }));
    };
    const artifacts = await runArtifacts('token', 'paritytech/testenv', '7').list();
    assert.deepEqual(artifacts, [
      { id: 9, name: 'e2e-runtime-wasm', expired: false, digest: 'sha256:9' },
      { id: 6, name: 'logs', expired: false, digest: 'sha256:6' },
    ]);
    assert.equal(requested.length, 2);
  });

  it('name actions: read when GitHub refuses the list', async () => {
    globalThis.fetch = async () => new Response('{"message":"Resource not accessible by integration"}', { status: 403 });
    await assert.rejects(runArtifacts('token', 'paritytech/testenv', '7').list(), /actions: read/);
  });
});
