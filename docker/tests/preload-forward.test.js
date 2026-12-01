'use strict';
// Two cells in one network namespace (wg profile: node-wg and node-wg-time share wg-gw) both run the
// DB forwarder of bin/preload.js. The second must not die on EADDRINUSE: it shares the first one's
// listener and takes over when that one stops. Loopback only; the "database" is a local test server.
// The forwarder's listen port is moved off 3306 with BORG_TEST_DB_LISTEN_PORT so the test never
// depends on port 3306 being free.
//   node --test docker/tests/preload-forward.test.js        (Node 18 or newer)
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const path = require('path');
const cp = require('child_process');

const PRELOAD = path.join(__dirname, '..', 'bin', 'preload.js');

function freePort() {
  return new Promise(function (res, rej) {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', function () { const p = s.address().port; s.close(function () { res(p); }); });
    s.on('error', rej);
  });
}
function spawnCell(env) {
  const child = cp.spawn(process.execPath, ['--require', PRELOAD, '-e', 'setInterval(function(){},1000)'], {
    env: Object.assign({}, process.env, { BORG_CELL: 'cronoTreeCell' }, env), stdio: ['ignore', 'pipe', 'pipe'], cwd: require('os').tmpdir()
  });
  const c = { child: child, out: '', exited: null };
  child.stdout.on('data', function (d) { c.out += d; });
  child.stderr.on('data', function (d) { c.out += d; });
  child.on('exit', function (code) { c.exited = code; });
  return c;
}
function until(fn, ms) {
  return new Promise(function (res, rej) {
    const t0 = Date.now();
    (function tick() {
      if (fn()) return res();
      if (Date.now() - t0 > ms) return rej(new Error('timeout waiting'));
      setTimeout(tick, 100);
    })();
  });
}
// Connects to the forwarder; resolves with what the fake database says, or rejects.
function ask(port) {
  return new Promise(function (res, rej) {
    const s = net.connect(port, '127.0.0.1');
    let b = '';
    s.setTimeout(3000, function () { s.destroy(); rej(new Error('timeout')); });
    s.on('data', function (d) { b += d; if (b.indexOf('\n') >= 0) { s.destroy(); res(b.trim()); } });
    s.on('error', rej);
  });
}

test('a second forwarder in the same namespace shares the first and takes over when it stops', async function () {
  const db = net.createServer(function (c) { c.on('error', function () {}); c.end('hello-from-db\n'); });
  await new Promise(function (r) { db.listen(0, '127.0.0.1', r); });
  const lp = await freePort();
  const env = { BORG_DB_FORWARD: '127.0.0.1:' + db.address().port, BORG_TEST_DB_LISTEN_PORT: String(lp) };
  const a = spawnCell(env), b = spawnCell(env);
  try {
    await until(function () { return /DB forwarder 127\.0\.0\.1:\d+ ->/.test(a.out) || /DB forwarder 127\.0\.0\.1:\d+ ->/.test(b.out); }, 10000);
    // exactly one process listens, the other shares; neither exits
    await until(function () { return /sharing it/.test(a.out + b.out); }, 10000);
    assert.equal(a.exited, null, a.out);
    assert.equal(b.exited, null, b.out);
    assert.equal(await ask(lp), 'hello-from-db');
    const first = /sharing it/.test(a.out) ? a : b;      // the sharer
    const owner = first === a ? b : a;                   // the owner of the port
    assert.match(owner.out, /DB forwarder 127\.0\.0\.1:\d+ ->/);
    assert.doesNotMatch(owner.out, /sharing it|took over/);
    // the owner stops: the sharer takes over and the database is reachable again
    owner.child.kill();
    await until(function () { return /took over/.test(first.out); }, 12000);
    assert.equal(first.exited, null, first.out);
    assert.equal(await ask(lp), 'hello-from-db');
  } finally {
    a.child.kill(); b.child.kill(); db.close();
  }
});

test('sharing a port held by another listener survives that listener closing (takeover)', async function () {
  const lp = await freePort();
  const holder = net.createServer();
  await new Promise(function (r) { holder.listen(lp, '127.0.0.1', r); });
  const a = spawnCell({ BORG_DB_FORWARD: '127.0.0.1:9', BORG_TEST_DB_LISTEN_PORT: String(lp) });
  try {
    await until(function () { return /sharing it/.test(a.out); }, 10000);
    assert.equal(a.exited, null, a.out);
    holder.close();
    await until(function () { return /took over/.test(a.out); }, 12000);
    assert.equal(a.exited, null, a.out);
  } finally { a.child.kill(); holder.close(); }
});

test('without BORG_DB_FORWARD nothing listens and nothing changes', async function () {
  const lp = await freePort();
  const a = spawnCell({ BORG_DB_FORWARD: '', BORG_TEST_DB_LISTEN_PORT: String(lp) });
  try {
    await new Promise(function (r) { setTimeout(r, 800); });
    assert.equal(a.exited, null, a.out);
    await assert.rejects(ask(lp));
  } finally { a.child.kill(); }
});
