'use strict';
// Connection guard for the receptor and monitor-console ports of a node. Loaded by preload.js
// (node --require), so no upstream file is edited. It decides at accept time, before TLS or
// HTTP is parsed, whether a remote address may talk to those ports. The peer port (13396 /
// 13350 etc.) is never guarded: joiners are not known yet and the tree protocol on that port
// does its own checks. See README-docker.md "Security model" for the full semantics.
//
// Who is allowed
//   always     loopback, this container's own addresses, BORG_ALLOW_EXTRA
//   console    + the SEED list: the peers the root gave us (keys/borg-trusted-peers.json,
//                written by prepare.js and never by the node) + BORG_MONITOR_IPS (console only)
//   receptor   + the OBSERVED peers: the node's own list file and its live peer table. Addresses
//                reported by other peers are not authenticated; that is why the console does not trust it.
// An empty or missing list admits nobody beyond "always" (fail closed). BORG_RECEPTOR_PUBLIC=1
// switches the receptor guard off (the console guard cannot be switched off).

const fs = require('fs');
const os = require('os');
const net = require('net');

// peer: node-to-node port (file name of the node list only); receptor/console: guarded.
const CELL_PORTS = {
  cronoTreeCell:    { peer: 13396, receptor: 13397, console: 13398 },
  shardTreeCell:    { peer: 13350, receptor: 13355, console: 13340 },
  ftreeFileMgrCell: { peer: 13351, receptor: 13381, console: 13341 },
  peerMemoryCell:   { peer: 1336,  receptor: 1335,  console: 1339 }
};
const SEED_FILE = 'keys/borg-trusted-peers.json';
const REFRESH_MS = 5000;
const LOG_WINDOW_MS = 60000;
const LOG_TABLE_MAX = 512;

// Canonical text of an IP address, or null for junk. IPv4-mapped IPv6 (::ffff:1.2.3.4, which is
// what a dual-stack listener reports) becomes plain IPv4. Zone ids are dropped.
function normalize(a) {
  if (typeof a !== 'string') return null;
  let s = a.trim().toLowerCase();
  const z = s.indexOf('%');
  if (z >= 0) s = s.slice(0, z);
  if (s.startsWith('::ffff:') && net.isIPv4(s.slice(7))) s = s.slice(7);
  return net.isIP(s) ? s : null;
}
function isLoopback(a) { return a === '::1' || a.startsWith('127.'); }

// A node list file: JSON array of objects with an `ip` (or of plain strings). Returns a Set of
// valid addresses (junk entries are skipped), or null when the text is not a JSON array (for
// example a file caught half-written): the caller then keeps its last good set.
function parseList(text) {
  let j;
  try { j = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return null; }
  if (!Array.isArray(j)) return null;
  const out = new Set();
  j.forEach(function (e) {
    const a = normalize(typeof e === 'string' ? e : (e && e.ip));
    if (a) out.add(a);
  });
  return out;
}

// BORG_ALLOW_EXTRA: addresses separated by commas, spaces or newlines. Junk is reported.
function parseExtra(text) {
  const set = new Set(), bad = [];
  String(text || '').split(/[\s,]+/).filter(Boolean).forEach(function (t) {
    const a = normalize(t);
    if (a) set.add(a); else bad.push(t.slice(0, 40));
  });
  return { set: set, bad: bad };
}

// Addresses of the live peer table of a PeerTreeNet instance (read-only, in memory).
function liveFromNet(n) {
  const out = [];
  const add = function (x) { out.push(x && typeof x === 'object' ? x.ip : x); };
  (n.PTnodes || []).forEach(add);
  const r = n.rnet && n.rnet.r;
  if (r) {
    [r.rootNodeIp, r.leftNode, r.rightNode, r.myParent].forEach(add);
    (r.myNodes || []).forEach(add);
  }
  return out;
}

// o: cell, extra, receptorPublic, read(file) -> text|null, own() -> [addr], live() -> [addr],
//    now(), log(line), windowMs
function createGuard(o) {
  const ports = CELL_PORTS[o.cell];
  if (!ports) throw new Error('guard: unknown cell ' + o.cell);
  const now = o.now || Date.now, log = o.log || function () {}, windowMs = o.windowMs || LOG_WINDOW_MS;
  const nodeFile = 'keys/myNodeList-' + ports.peer + '-' + o.cell + '.net';
  const ex = parseExtra(o.extra);
  if (ex.bad.length) log('[borgios-guard] BORG_ALLOW_EXTRA: ignoring ' + ex.bad.length + ' entry(ies) that are not IP addresses: ' + ex.bad.join(' '));
  const mon = parseExtra(o.monitors);
  if (mon.bad.length) log('[borgios-guard] BORG_MONITOR_IPS: ignoring ' + mon.bad.length + ' entry(ies) that are not IP addresses: ' + mon.bad.join(' '));
  let seed = new Set(), fileSet = new Set(), liveSet = new Set(), own = new Set();
  let lastDesc = '';
  const refused = new Map();
  const badText = {};

  function load(file, prev) {
    const t = o.read(file);
    if (t === null || t === undefined) return new Set();   // no file: empty list
    const p = parseList(t);
    if (p === null) {                                       // unparsable: keep last good, say so once
      if (badText[file] !== t) { badText[file] = t; log('[borgios-guard] ' + file + ' is not a valid JSON list; keeping the previous one'); }
      return prev;
    }
    delete badText[file];
    return p;
  }
  function refresh() {
    seed = load(SEED_FILE, seed);
    fileSet = load(nodeFile, fileSet);
    try { liveSet = new Set(o.live().map(function (x) { return normalize(x && typeof x === 'object' ? x.ip : x); }).filter(Boolean)); } catch (e) { /* keep last */ }
    try { own = new Set(o.own().map(normalize).filter(Boolean)); } catch (e) { /* keep last */ }
    const d = 'trusted(seed)=' + seed.size + ' observed=' + new Set([...fileSet, ...liveSet]).size + ' extra=' + ex.set.size + ' monitor=' + mon.set.size + ' own=' + own.size;
    if (d !== lastDesc) { lastDesc = d; log('[borgios-guard] allow list: ' + d); }
  }
  function kind(localPort) {
    if (localPort === ports.console) return 'console';
    if (localPort === ports.receptor) return 'receptor';
    return null;
  }
  function allowed(a, k) {
    if (isLoopback(a) || own.has(a) || ex.set.has(a) || seed.has(a)) return true;
    if (k === 'console' && mon.set.has(a)) return true;   // BORG_MONITOR_IPS: the console only
    return k === 'receptor' && (!!o.receptorPublic || fileSet.has(a) || liveSet.has(a));
  }
  function logRefusal(a, k, port) {
    const t = now(), e = refused.get(a);
    if (e && t - e.t < windowMs) { e.n++; return; }
    if (!e && refused.size >= LOG_TABLE_MAX) {
      refused.forEach(function (v, key) { if (t - v.t >= windowMs) refused.delete(key); });
      if (refused.size >= LOG_TABLE_MAX) return;
    }
    log('[borgios-guard] refused ' + a + ' on ' + k + ' port ' + port + (e && e.n ? ' (+' + e.n + ' more in the last window)' : ''));
    refused.set(a, { t: t, n: 0 });
  }
  // true: let the connection through. Never throws: an error refuses a guarded port.
  function check(remote, localPort) {
    const k = kind(localPort);
    if (!k) return true;
    try {
      const a = normalize(remote);
      if (a && allowed(a, k)) return true;
      logRefusal(a || 'unknown', k, localPort);
    } catch (e) { /* fall through: refuse */ }
    return false;
  }
  return { check: check, refresh: refresh, ports: ports };
}

// Real wiring: reads files under cwd, interfaces from the OS, the peer table from an attached
// PeerTreeNet. Wraps https.createServer so every server created afterwards is filtered on its
// 'connection' event (before the TLS layer sees the socket).
function start(env) {
  const cell = env.BORG_CELL || 'cronoTreeCell';
  let netObj = null;
  const g = createGuard({
    cell: cell,
    extra: env.BORG_ALLOW_EXTRA,
    monitors: env.BORG_MONITOR_IPS,
    receptorPublic: env.BORG_RECEPTOR_PUBLIC === '1',
    read: function (f) { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } },
    own: function () {
      const a = [], ifs = os.networkInterfaces();
      Object.keys(ifs).forEach(function (k) { ifs[k].forEach(function (i) { a.push(i.address); }); });
      return a;
    },
    live: function () { return netObj ? liveFromNet(netObj) : []; },
    log: function (l) { console.log(l); }
  });
  g.refresh();
  setInterval(g.refresh, REFRESH_MS).unref();
  const https = require('https');
  const orig = https.createServer;
  https.createServer = function () {
    const srv = orig.apply(this, arguments);
    const emit = srv.emit;
    srv.emit = function (ev, sock) {
      if (ev === 'connection' && sock && !g.check(sock.remoteAddress, sock.localPort)) { sock.destroy(); return false; }
      return emit.apply(this, arguments);
    };
    return srv;
  };
  console.log('[borgios-guard] on: ' + cell + ' receptor ' + g.ports.receptor + (env.BORG_RECEPTOR_PUBLIC === '1' ? ' (public by BORG_RECEPTOR_PUBLIC=1)' : '') + ', console ' + g.ports.console);
  return { guard: g, attachNet: function (n) { netObj = n; g.refresh(); } };
}

module.exports = { normalize: normalize, parseList: parseList, parseExtra: parseExtra, liveFromNet: liveFromNet, createGuard: createGuard, start: start, SEED_FILE: SEED_FILE, CELL_PORTS: CELL_PORTS };
