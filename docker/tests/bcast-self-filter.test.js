'use strict';
// What a node does with a broadcast that has come back to the node that sent it.
// Written by EvaluatedApplications for PR #22; adapted to the id-based echo check.
// Loads nodeJS/src/peerTree.js with the database, the network and the dependencies that are not in the
// repository replaced by stand-ins, and with MkyRouting added to its exports for the test (the source is
// not modified). The tree is a few in-memory nodes that use the real bcast(), forwardMsg() and the real
// 'peerTReq' handler, and the test counts how many times each node hands the broadcast on. No network.
//   node --test docker/tests/bcast-self-filter.test.js     (Node 18 or newer)
//   PEERTREE_SRC=<path to another peerTree.js> node --test ...  runs the same checks against that file
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const EventEmitter = require('events');

const SRC = process.env.PEERTREE_SRC || path.join(__dirname, '..', '..', 'nodeJS', 'src', 'peerTree.js');
const STUBS = path.join(__dirname, '..', 'stubs');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'peertree-'));
process.chdir(work);
test.after(function () { process.chdir(os.tmpdir()); fs.rmSync(work, { recursive: true, force: true }); });

// peerTree.js replaces the global Date when it loads and starts timers; put both back.
const realDate = Date;
const setIv = global.setInterval;
const realLoad = Module._load;
Module._load = function (req) {
  if (req === 'elliptic') return { ec: function () { this.keyFromPublic = function () { return {}; }; } };
  if (req === 'bitcoinjs-lib' || req === 'node-schedule' || req === 'axios' || req === 'portscanner') return {};
  if (/DStreamMgrObj|shellFarmerDB|sFarmAccountant|networkWebConsole/.test(req)) {
    return { DStreamMgrObj: class {}, ShellFarmerDB: class {}, SFarmAccountant: class {}, MkyWebConsole: class {} };
  }
  if (/mkyDatef$|peerCrypt$|addslashes$/.test(req)) return realLoad.call(this, path.join(STUBS, path.basename(req)), ...[].slice.call(arguments, 1));
  return realLoad.apply(this, arguments);
};
global.setInterval = function () { const t = setIv.apply(this, arguments); if (t && t.unref) t.unref(); return t; };
const realTitle = process.title;
process.title = 'peerTreeTest'; // the module opens `<title>NodeErrors.log` in the working directory
const m = new Module(SRC, null);
m.filename = SRC;
m.paths = Module._nodeModulePaths(path.dirname(SRC));
m._compile(fs.readFileSync(SRC, 'utf8') + '\nmodule.exports.MkyRouting = MkyRouting;\n', SRC);
global.setInterval = setIv;
Module._load = realLoad;
Date = realDate;
process.title = realTitle;
const { PeerTreeNet, MkyRouting } = m.exports;

const tick = function () { return new Promise(function (r) { setImmediate(r); }); };
const settle = async function () { for (let i = 0; i < 20; i++) await tick(); };

// One node: a PeerTreeNet with its real 'peerTReq' handler, a real MkyRouting for bcast()/forwardMsg(),
// and a network that delivers to the other nodes in memory the way the server does: the receiver learns the
// sender's address and records it as `remIp` only when the message does not already carry one.
function makeTree(layout, rootIp) {
  const nodes = new Map();
  const log = [];
  for (const ip of Object.keys(layout)) {
    const net = Object.create(PeerTreeNet.prototype);
    EventEmitter.call(net);
    net.setErrorHandlers = function () {};
    net.isValidSig = function () { return true; };
    net.analyseTrafficRate = function () {};
    net.pushToContacts = function () { return Promise.resolve(); };
    net.ip = ip;
    net.heard = [];       // 'bcastMsg' emits: what the cells on this node would see
    net.handled = [];     // handleBcast calls: what the routing layer would act on
    net.on('bcastMsg', function (j) { net.heard.push(j.msg.id); });
    net.sendMsgCX = function (toHost, msg) {
      const target = nodes.get(toHost);
      if (!target) return;
      const wire = JSON.parse(JSON.stringify(msg));
      if (!wire.remIp) wire.remIp = ip;
      log.push(ip + '->' + toHost);
      setImmediate(function () { target.emit('peerTReq', ip, wire); });
    };
    const rnet = Object.create(MkyRouting.prototype);
    rnet.myIp = ip;
    rnet.status = ip === rootIp ? 'root' : 'online';
    rnet.r = { rootNodeIp: rootIp, ptreeId: 'tree', myNodes: layout[ip].map(function (c) { return { ip: c }; }) };
    rnet.net = net;
    rnet.handleReq = async function () { return false; };
    rnet.handleBcast = function (j) { net.handled.push(j.msg.id); return true; };
    net.rnet = rnet;
    net.initHandlers();
    nodes.set(ip, net);
  }
  return { nodes, log };
}

// root R has children A and B; A has a child C.
const LAYOUT = { R: ['A', 'B'], A: ['C'], B: [], C: [] };

test('a broadcast from a non-root node reaches every node once, its own cells included', async function () {
  const { nodes } = makeTree(LAYOUT, 'R');
  nodes.get('A').rnet.bcast({ id: 'm1' });
  await settle();
  const heard = {};
  for (const [ip, n] of nodes) heard[ip] = n.heard.length;
  // A's cells hear root's copy once, as on main (chat and mail cells send with include:'self').
  assert.deepEqual(heard, { R: 1, A: 1, B: 1, C: 1 }, 'bcastMsg emits per node');
  for (const [ip, n] of nodes) assert.equal(n.handled.length, heard[ip], ip + ': handled as often as emitted');
});

test('the sender does not send its own broadcast on a second time', async function () {
  const { nodes, log } = makeTree(LAYOUT, 'R');
  nodes.get('A').rnet.bcast({ id: 'm1' });
  await settle();
  // A sends to R and to its child C. R sends to A and to B. Nothing else: A must not forward again.
  assert.deepEqual(log.slice().sort(), ['A->C', 'A->R', 'R->A', 'R->B'].sort());
});

test('a broadcast from the root is unaffected: every other node hears it once', async function () {
  const { nodes } = makeTree(LAYOUT, 'R');
  nodes.get('R').rnet.bcast({ id: 'm2' });
  await settle();
  const heard = {};
  for (const [ip, n] of nodes) heard[ip] = n.heard.length;
  assert.deepEqual(heard, { R: 0, A: 1, B: 1, C: 1 });
});

test('the echo of a node\'s own broadcast is emitted and handled once but not forwarded', async function () {
  const { nodes } = makeTree(LAYOUT, 'R');
  const a = nodes.get('A');
  a.rnet.rememberOwnBcast('own-1');
  let forwarded = 0;
  a.rnet.forwardMsg = function () { forwarded++; };
  a.emit('peerTReq', 'R', { req: 'bcast', bcastId: 'own-1', remIp: 'A', msg: { id: 'self' } });
  await settle();
  assert.deepEqual(a.heard, ['self'], 'emitted once');
  assert.deepEqual(a.handled, ['self'], 'handled once');
  assert.equal(forwarded, 0, 'not forwarded');
});

test('naming the receiver as sender does not make it drop another node\'s broadcast', async function () {
  const { nodes } = makeTree(LAYOUT, 'R');
  const a = nodes.get('A');
  let forwarded = 0;
  a.rnet.forwardMsg = function () { forwarded++; };
  a.emit('peerTReq', 'R', { req: 'bcast', bcastId: 'not-mine', remIp: 'A', msg: { id: 'spoofed' } });
  await settle();
  assert.deepEqual(a.heard, ['spoofed']);
  assert.deepEqual(a.handled, ['spoofed']);
  assert.equal(forwarded, 1, 'forwarded to the subtree as usual');
});

test('a node forgets the ids of its own broadcasts after the TTL', async function () {
  const { nodes } = makeTree(LAYOUT, 'R');
  const r = nodes.get('A').rnet;
  const realNow = Date.now;
  try {
    Date.now = function () { return 1000; };
    r.rememberOwnBcast('old');
    Date.now = function () { return 1000 + 6 * 60 * 1000; };
    r.rememberOwnBcast('new');
  } finally { Date.now = realNow; }
  assert.equal(r.isOwnBcast('old'), false);
  assert.equal(r.isOwnBcast('new'), true);
  assert.equal(r.isOwnBcast(undefined), false);
});

test('a broadcast from another node, or with no sender recorded, is emitted, forwarded and handled once', async function () {
  const { nodes } = makeTree(LAYOUT, 'R');
  const a = nodes.get('A');
  let forwarded = 0;
  a.rnet.forwardMsg = function () { forwarded++; };
  a.emit('peerTReq', 'R', { req: 'bcast', remIp: 'B', msg: { id: 'other' } });
  a.emit('peerTReq', 'R', { req: 'bcast', msg: { id: 'none' } });
  await settle();
  assert.deepEqual(a.heard, ['other', 'none']);
  assert.deepEqual(a.handled, ['other', 'none']);
  assert.equal(forwarded, 2);
});
