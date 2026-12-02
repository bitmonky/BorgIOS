'use strict';
// Unit tests for bin/guard.js. No network, no containers, no files: everything is injected.
//   node --test docker/tests/        (Node 18 or newer)
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../bin/guard.js');

const SEED = G.SEED_FILE;
const NODEFILE = 'keys/myNodeList-13396-cronoTreeCell.net';
const REC = 13397, CON = 13398, PEER = 13396;

// A guard whose files, interfaces, live table and clock are plain variables.
function make(over) {
  const s = { files: {}, own: ['10.0.0.9', '127.0.0.1'], live: [], t: 1000, logs: [] };
  const g = G.createGuard(Object.assign({
    cell: 'cronoTreeCell',
    read: function (f) { return Object.prototype.hasOwnProperty.call(s.files, f) ? s.files[f] : null; },
    own: function () { return s.own; },
    live: function () { return s.live; },
    now: function () { return s.t; },
    log: function (l) { s.logs.push(l); },
    windowMs: 60000
  }, over || {}));
  g.refresh();
  return { g: g, s: s };
}
const list = function () { return JSON.stringify(Array.from(arguments).map(function (ip) { return { ip: ip, errors: 0 }; })); };

test('normalize: IPv4, mapped IPv6, IPv6, junk', function () {
  assert.equal(G.normalize('1.2.3.4'), '1.2.3.4');
  assert.equal(G.normalize('::ffff:172.105.15.49'), '172.105.15.49');
  assert.equal(G.normalize('::FFFF:1.2.3.4'), '1.2.3.4');
  assert.equal(G.normalize('2001:DB8::1'), '2001:db8::1');
  assert.equal(G.normalize('fe80::1%eth0'), 'fe80::1');
  for (const bad of ['', 'abc', '1.2.3', '1.2.3.4.5', '256.1.1.1', '01.2.3.4', '1.2.3.4/24', '::ffff:1.2.3', null, undefined, 42, {}]) {
    assert.equal(G.normalize(bad), null, String(bad));
  }
});

test('parseList: objects, strings, junk entries, not an array, half-written', function () {
  const p = G.parseList('[{"ip":"1.2.3.4"},{"ip":"::ffff:5.6.7.8"},"9.9.9.9",{"ip":"nope"},{"x":1},null,3]');
  assert.deepEqual(Array.from(p).sort(), ['1.2.3.4', '5.6.7.8', '9.9.9.9']);
  assert.equal(G.parseList('{"ip":"1.2.3.4"}'), null);
  assert.equal(G.parseList('[{"ip":"1.2.3.4"},{"ip":"5.6'), null);
  assert.equal(G.parseList(''), null);
  assert.equal(G.parseList('[]').size, 0);
});

test('parseExtra: commas, spaces, newlines; junk is reported', function () {
  const e = G.parseExtra('203.0.113.7, ::ffff:198.51.100.2\n2001:db8::5  junk 999.1.1.1');
  assert.deepEqual(Array.from(e.set).sort(), ['198.51.100.2', '2001:db8::5', '203.0.113.7']);
  assert.deepEqual(e.bad, ['junk', '999.1.1.1']);
  assert.equal(G.parseExtra(undefined).set.size, 0);
});

test('fail closed: empty everything admits only loopback and own addresses', function () {
  const { g } = make();
  for (const port of [REC, CON]) {
    assert.equal(g.check('127.0.0.1', port), true);
    assert.equal(g.check('::ffff:127.0.0.1', port), true);
    assert.equal(g.check('::1', port), true);
    assert.equal(g.check('127.5.5.5', port), true);
    assert.equal(g.check('10.0.0.9', port), true);        // own address
    assert.equal(g.check('::ffff:10.0.0.9', port), true);
    assert.equal(g.check('203.0.113.50', port), false);
    assert.equal(g.check('::ffff:203.0.113.50', port), false);
    assert.equal(g.check(undefined, port), false);
    assert.equal(g.check('garbage', port), false);
  }
});

test('the peer port and unknown ports are never guarded', function () {
  const { g } = make();
  assert.equal(g.check('203.0.113.50', PEER), true);
  assert.equal(g.check('203.0.113.50', 8080), true);
  assert.equal(g.check(undefined, PEER), true);
});

test('seed list admits peers to both receptor and console, mapped form included', function () {
  const { g, s } = make();
  s.files[SEED] = list('172.105.15.49', '139.177.195.184');
  g.refresh();
  for (const port of [REC, CON]) {
    assert.equal(g.check('::ffff:172.105.15.49', port), true);
    assert.equal(g.check('139.177.195.184', port), true);
    assert.equal(g.check('172.105.15.50', port), false);
  }
});

test('observed peers (node list file, live table) reach the receptor but not the console', function () {
  const { g, s } = make();
  s.files[NODEFILE] = list('198.51.100.12');
  s.live = ['198.51.100.13', { ip: '198.51.100.14' }, null, 'junk'];
  g.refresh();
  for (const a of ['198.51.100.12', '198.51.100.13', '198.51.100.14']) {
    assert.equal(g.check(a, REC), true, a);
    assert.equal(g.check(a, CON), false, a);
  }
});

test('explicit extras reach both; BORG_RECEPTOR_PUBLIC opens only the receptor', function () {
  const a = make({ extra: '203.0.113.7' });
  assert.equal(a.g.check('203.0.113.7', REC), true);
  assert.equal(a.g.check('203.0.113.7', CON), true);
  assert.equal(a.g.check('203.0.113.8', CON), false);
  const b = make({ receptorPublic: true });
  assert.equal(b.g.check('203.0.113.8', REC), true);
  assert.equal(b.g.check('203.0.113.8', CON), false);
});

test('refresh: a list change takes effect without restart, in both directions', function () {
  const { g, s } = make();
  assert.equal(g.check('203.0.113.20', CON), false);
  s.files[SEED] = list('203.0.113.20');
  assert.equal(g.check('203.0.113.20', CON), false);   // not before the refresh
  g.refresh();
  assert.equal(g.check('203.0.113.20', CON), true);
  s.files[SEED] = list('203.0.113.21');
  g.refresh();
  assert.equal(g.check('203.0.113.20', CON), false);
  assert.equal(g.check('203.0.113.21', CON), true);
  delete s.files[SEED];                                 // file removed: back to fail closed
  g.refresh();
  assert.equal(g.check('203.0.113.21', CON), false);
  s.live = ['203.0.113.30']; g.refresh();
  assert.equal(g.check('203.0.113.30', REC), true);
  s.live = []; g.refresh();
  assert.equal(g.check('203.0.113.30', REC), false);
});

test('a half-written or broken list keeps the last good one', function () {
  const { g, s } = make();
  s.files[SEED] = list('203.0.113.20');
  g.refresh();
  s.files[SEED] = '[{"ip":"203.0.113.2';
  g.refresh();
  assert.equal(g.check('203.0.113.20', CON), true);
  s.files[SEED] = '[]';                                 // a valid empty list does clear it
  g.refresh();
  assert.equal(g.check('203.0.113.20', CON), false);
});

test('a list saved with a byte-order mark (Windows editors, PowerShell pipes) still parses; a broken one is reported once', function () {
  assert.equal(G.parseList('\uFEFF[{"ip":"1.2.3.4"}]').size, 1);
  const { g, s } = make();
  s.files[SEED] = '[{"ip":"1.2';
  s.logs.length = 0;
  g.refresh(); g.refresh();
  assert.equal(s.logs.filter(function (l) { return /not a valid JSON list/.test(l); }).length, 1);
});

test('a live-table accessor that throws does not break the guard', function () {
  const { g, s } = make({ live: function () { throw new Error('boom'); } });
  s.files[SEED] = list('203.0.113.20');
  g.refresh();
  assert.equal(g.check('203.0.113.20', CON), true);
  assert.equal(g.check('203.0.113.99', CON), false);
});

test('bootstrap: a joining node is guarded fail closed until its list exists, and is never locked out of joining', function () {
  const { g, s } = make();
  // before the root's list exists: only the node itself; the peer port (where joins happen) is open
  assert.equal(g.check('203.0.113.11', REC), false);
  assert.equal(g.check('203.0.113.11', PEER), true);
  // prepare.js writes the root's address into the seed file; next refresh admits it
  s.files[SEED] = list('203.0.113.11');
  g.refresh();
  assert.equal(g.check('203.0.113.11', REC), true);
  assert.equal(g.check('203.0.113.11', CON), true);
  // the node's own list later learns another peer: receptor only
  s.live = ['203.0.113.12']; g.refresh();
  assert.equal(g.check('203.0.113.12', REC), true);
  assert.equal(g.check('203.0.113.12', CON), false);
});

test('refusals are logged once per address per window, then summarised', function () {
  const { g, s } = make();
  s.logs.length = 0;
  for (let i = 0; i < 5; i++) g.check('203.0.113.50', CON);
  g.check('203.0.113.51', REC);
  const lines = function () { return s.logs.filter(function (l) { return l.indexOf('refused') >= 0; }); };
  assert.equal(lines().length, 2);
  assert.match(lines()[0], /refused 203\.0\.113\.50 on console port 13398$/);
  assert.match(lines()[1], /refused 203\.0\.113\.51 on receptor port 13397$/);
  s.t += 59000; g.check('203.0.113.50', CON);
  assert.equal(lines().length, 2);
  s.t += 2000; g.check('203.0.113.50', CON);
  assert.equal(lines().length, 3);
  assert.match(lines()[2], /refused 203\.0\.113\.50 on console port 13398 \(\+5 more in the last window\)$/);
  g.check('203.0.113.50', CON);                         // new window already counted from the log above
  assert.equal(lines().length, 3);
});

test('the log table is bounded', function () {
  const { g, s } = make();
  s.logs.length = 0;
  for (let i = 0; i < 2000; i++) g.check('203.' + (i >> 8) + '.' + (i & 255) + '.1', CON);
  assert.ok(s.logs.length <= 513, String(s.logs.length));
});

test('allow-list summary is logged once per change; bad extras are reported', function () {
  const { g, s } = make({ extra: '203.0.113.7 nonsense' });
  assert.ok(s.logs.some(function (l) { return /BORG_ALLOW_EXTRA: ignoring 1/.test(l); }));
  const n = s.logs.filter(function (l) { return /allow list:/.test(l); }).length;
  g.refresh(); g.refresh();
  assert.equal(s.logs.filter(function (l) { return /allow list:/.test(l); }).length, n);
  s.files[SEED] = list('203.0.113.20'); g.refresh();
  assert.equal(s.logs.filter(function (l) { return /allow list:/.test(l); }).length, n + 1);
});

test('ports follow the cell', function () {
  const { g } = make({ cell: 'shardTreeCell' });
  assert.equal(g.check('203.0.113.50', 13355), false);
  assert.equal(g.check('203.0.113.50', 13340), false);
  assert.equal(g.check('203.0.113.50', 13397), true);   // not this cell's receptor
  assert.throws(function () { G.createGuard({ cell: 'nope', read: function () { return null; } }); });
});

test('liveFromNet reads the peer table and routing neighbours defensively', function () {
  const n = { PTnodes: [{ ip: '1.1.1.1' }, null], rnet: { r: { rootNodeIp: '2.2.2.2', leftNode: null, rightNode: '3.3.3.3', myParent: { ip: '4.4.4.4' }, myNodes: [{ ip: '5.5.5.5' }] } } };
  assert.deepEqual(G.liveFromNet(n).filter(Boolean).sort(), ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4', '5.5.5.5']);
  assert.deepEqual(G.liveFromNet({}), []);
});

test('start(): servers made afterwards drop a refused socket before any listener sees it', function () {
  const https = require('https');
  const env = { BORG_CELL: 'cronoTreeCell' };
  const before = https.createServer;
  const h = G.start(env);
  assert.notEqual(https.createServer, before);
  const srv = https.createServer();
  srv.removeAllListeners('connection');                 // the TLS layer would choke on a fake socket
  let seen = 0;
  srv.on('connection', function () { seen++; });
  const sock = function (addr, port) { return { remoteAddress: addr, localPort: port, destroyed: false, destroy: function () { this.destroyed = true; } }; };
  const bad = sock('::ffff:203.0.113.50', CON), loop = sock('::ffff:127.0.0.1', CON), peer = sock('203.0.113.50', PEER);
  assert.equal(srv.emit('connection', bad), false);
  assert.equal(bad.destroyed, true);
  assert.equal(seen, 0);
  srv.emit('connection', loop); srv.emit('connection', peer);
  assert.equal(seen, 2);
  assert.equal(loop.destroyed || peer.destroyed, false);
  h.attachNet({ PTnodes: [{ ip: '203.0.113.50' }], rnet: null });   // live peer: receptor yes, console no
  assert.equal(srv.emit('connection', sock('203.0.113.50', CON)), false);
  srv.emit('connection', sock('203.0.113.50', REC));
  assert.equal(seen, 3);
});
