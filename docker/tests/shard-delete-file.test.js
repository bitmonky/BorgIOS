'use strict';
// Which file the shard cell removes when the last record for a hash is deleted (owner delete and prune
// delete). Loads nodeJS/src/shardTreeObj.js with the database, the network and the dependencies that are
// not in the repository replaced by stand-ins; real files in a scratch directory. No network, no containers.
//   node --test docker/tests/shard-delete-file.test.js     (Node 18 or newer)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');

const SRC = path.join(__dirname, '..', '..', 'nodeJS', 'src', 'shardTreeObj.js');
const STUBS = path.join(__dirname, '..', 'stubs');

// The fake database: every select answers one record owned by `state.owner`; the count query answers `state.count`.
const state = { owner: null, count: 1 };
const fakeCon = {
  query(sql, a, b) {
    const cb = typeof a === 'function' ? a : b;
    let res;
    if (/count\(\*\)/i.test(sql)) res = [{ nRec: state.count, sownID: state.owner }];
    else if (/^\s*delete/i.test(sql)) res = { affectedRows: 1 };
    else res = [{ shardHash: 'h', shardOwnerID: state.owner, shardOwnSignature: '{"sig":"S","token":"T"}' }];
    if (cb) setImmediate(function () { cb(null, res, []); });
  },
  connect(cb) { if (cb) cb(null); }, on() {}, ping(cb) { if (cb) cb(null); }, destroy() {}
};

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'shardfile-'));
fs.mkdirSync(path.join(work, 'ftree'));
fs.writeFileSync(path.join(work, 'dbconf'), JSON.stringify({ user: 'u', pass: 'p' }));
process.chdir(work);
test.after(function () { process.chdir(os.tmpdir()); fs.rmSync(work, { recursive: true, force: true }); });

const load = Module._load;
Module._load = function (req) {
  if (req === 'mysql') return { createConnection: function () { return fakeCon; } };
  if (req === 'elliptic') return { ec: function () {} };
  if (req === 'bitcoinjs-lib' || req === 'node-schedule') return {};
  if (/networkWebConsole/.test(req)) return { MkyWebConsole: class {} };
  if (/mkyDatef$|peerCrypt$|addslashes$/.test(req)) return load.call(this, path.join(STUBS, path.basename(req)), ...[].slice.call(arguments, 1));
  return load.apply(this, arguments);
};
// The module starts a heartbeat interval when it loads; do not let it keep the test process alive.
const setIv = global.setInterval;
global.setInterval = function () { const t = setIv.apply(this, arguments); if (t && t.unref) t.unref(); return t; };
const mod = require(SRC);
global.setInterval = setIv;
Module._load = load;

const cell = Object.create(mod.shardTreeObj.prototype);
cell.net = { nIp: '10.0.0.1', peerMUID: 'me', sendReply() {}, endRes() {} };
cell.isValidSig = function () { return true; };
const quiet = console.log;

const bytes = crypto.randomBytes(2000);
const H = crypto.createHash('sha256').update(bytes).digest('hex');
const HID = 'cd'.repeat(32);
const ftree = path.join(work, 'ftree');
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
const left = function () { return fs.readdirSync(ftree); };

const byOwner = function () { return cell.doDeleteShardByOwner({ shard: { hash: H, hashID: HID, pubKey: 'pk', ownerID: 'o' } }, '10.0.0.2'); };
const prune = function () { return cell.doDeleteShard({ remIp: '10.0.0.2', shard: { hash: H, hashID: HID } }); };

// Puts `fileName` on disk, checks the read path finds it, runs the delete, returns the files left.
async function arm(owner, fileName, count, del) {
  for (const f of left()) fs.unlinkSync(path.join(ftree, f));
  state.owner = owner; state.count = count;
  fs.writeFileSync(path.join(ftree, fileName), bytes);
  console.log = function () {};
  try {
    const found = await cell.checkLocalForShard({ shard: { hash: H, hashID: HID } });
    assert.ok(found && Buffer.compare(found, bytes) === 0, 'the read path finds the file before the delete');
    await del();
    await sleep(80);
  } finally { console.log = quiet; }
  return left();
}

[['owner delete', byOwner], ['prune delete', prune]].forEach(function (c) {
  const name = c[0], del = c[1];
  test(name + ': <hash>.srd (the name the store writes) is removed with the last record', async function () {
    assert.deepEqual(await arm(null, H + '.srd', 1, del), []);
  });
  test(name + ': <ownerId>-<hash>.srd (older layout) is removed with the last record', async function () {
    assert.deepEqual(await arm(5, '5-' + H + '.srd', 1, del), []);
  });
  test(name + ': the file stays while another record still shares the bytes', async function () {
    assert.deepEqual(await arm(null, H + '.srd', 2, del), [H + '.srd']);
  });
});
