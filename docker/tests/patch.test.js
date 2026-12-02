'use strict';
// Unit tests for patches/shard-host-length.js (the build-time fix of the shard-cell typo).
// Runs the script itself on scratch copies, so the exit codes and printed lines are the real ones.
//   node --test docker/tests/        (Node 18 or newer)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'patches', 'shard-host-length.js');
const BROKEN = '      if (host.length >= j.shard.maxn){\n';
const FIXED = '      if (hosts.length >= j.shard.maxn){\n';

function run(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shardpatch-'));
  const f = path.join(dir, 'shardTreeObj.js');
  fs.writeFileSync(f, content);
  const r = spawnSync(process.execPath, [SCRIPT, f], { encoding: 'utf8' });
  const after = fs.readFileSync(f, 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, out: r.stdout, err: r.stderr, after: after };
}

test('broken text is patched, nothing else changes', function () {
  const r = run('a\n' + BROKEN + 'b\n');
  assert.equal(r.code, 0);
  assert.match(r.out, /applied shard host\.length fix; remove when upstream has it/);
  assert.equal(r.after, 'a\n' + FIXED + 'b\n');
});

test('already fixed upstream: unchanged, says so', function () {
  const r = run('a\n' + FIXED + 'b\n');
  assert.equal(r.code, 0);
  assert.match(r.out, /already fixed upstream/);
  assert.equal(r.after, 'a\n' + FIXED + 'b\n');
});

test('neither text, both, or twice: build fails and the file is untouched', function () {
  ['a\nif (list.length >= j.shard.maxn){\nb\n', BROKEN + FIXED, BROKEN + BROKEN].forEach(function (src) {
    const r = run(src);
    assert.equal(r.code, 1);
    assert.match(r.err, /changed in an unexpected way/);
    assert.equal(r.after, src);
  });
});
