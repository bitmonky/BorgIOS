'use strict';
// Generates, from environment variables, the files BorgIOS reads from disk.
// Runs as uid 10001 in /peerTree (tmpfs) with /peerTree/keys on a named volume.
// Writes: shellfarmerdbconf (tmpfs, 0400), keys/privkey.pem + keys/fullchain.pem
// (only if missing), keys/myNodeList-13396-cronoTreeCell.net (from env).
// Does not touch any upstream source file.

const fs = require('fs');
const os = require('os');
const env = process.env;

function die(msg) {
  console.error('[borgios-docker] FATAL: ' + msg);
  process.exit(78);
}
function info(msg) {
  console.log('[borgios-docker] ' + msg);
}
function need(name) {
  const v = env[name];
  if (!v) die('missing environment variable ' + name);
  return v;
}

// Test-network address prefix. The default matches docker-compose.yml; the end-to-end guard test
// (tests/e2e) runs on another range because the default one may already be in use on the machine.
const TESTNET_PREFIX = env.BORG_TESTNET_PREFIX || '198.51.100.';
if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.$/.test(TESTNET_PREFIX)) die('BORG_TESTNET_PREFIX must look like 198.51.100.');
const mode = env.BORG_MODE || 'testnet';
if (mode !== 'testnet' && mode !== 'wg') die('BORG_MODE must be testnet or wg');
if (mode === 'wg' && env.BORG_I_UNDERSTAND_NO_REAL_FUNDS !== 'yes') {
  die('wg mode needs BORG_I_UNDERSTAND_NO_REAL_FUNDS=yes. BorgIOS is alpha software: ' +
      'never use real funds or keys. See README-docker.md.');
}

// ---- which cell, which port (the node list file name is derived from both) ----
// peerTree.js reads keys/myNodeList-<netPort>-<netName>.net; netName is the cell's
// process.title. Ports are constants inside each cell (no env), so they are checked
// here, not chosen here.
const CELLS = { cronoTreeCell: 13396, shardTreeCell: 13350, ftreeFileMgrCell: 13351, peerMemoryCell: 1336 };
const cell = env.BORG_CELL || 'cronoTreeCell';
const port = Number(env.BORG_PORT || CELLS[cell] || 0);
if (!Object.prototype.hasOwnProperty.call(CELLS, cell)) die('BORG_CELL must be one of ' + Object.keys(CELLS).join(', '));
if (port !== CELLS[cell]) die('BORG_PORT for ' + cell + ' must be ' + CELLS[cell] + ' (a constant in the cell source), got ' + env.BORG_PORT);
if (!fs.existsSync('/opt/borgios/app/' + cell + '.js')) {
  die(cell + '.js is not in this image.');
}

// ---- wg mode: configuration that must exist before anything starts ------
let listUrl = null;
if (mode === 'wg') {
  listUrl = (env.BORG_NODE_LIST_URL || '').trim();
  if (!listUrl) {
    die('BORG_NODE_LIST_URL is empty. wg mode never starts without a node list, because an empty list ' +
        'makes a node the Genesis ROOT of its own tree and it would advertise itself. Set BORG_NODE_LIST_URL ' +
        'in docker/.env to the node list for the network you are joining. Not starting.');
  }
  if (!/^https:\/\/[A-Za-z0-9.\-]+(:\d{1,5})?\/[\x21-\x7e]*$/.test(listUrl)) die('BORG_NODE_LIST_URL must be an https URL');
}

const name = env.BORG_NODE_NAME || 'node';
if (!/^[A-Za-z0-9._-]{1,40}$/.test(name)) die('BORG_NODE_NAME has unsupported characters');

// ---- keys directory (named volume) ---------------------------------------
try {
  fs.mkdirSync('keys', { recursive: true, mode: 0o700 });
  fs.chmodSync('keys', 0o700);
  fs.accessSync('keys', fs.constants.W_OK);
} catch (e) {
  die('/peerTree/keys is not writable by uid ' + process.getuid() + ' (' + e.message +
      '). If the volume was created by an older image run: docker compose down -v');
}

// ---- testnet: refuse to start unless we really are on the test subnet -----
if (mode === 'testnet') {
  const mine = [];
  const ifs = os.networkInterfaces();
  for (const k of Object.keys(ifs)) {
    for (const a of ifs[k]) {
      if (a.family === 'IPv4' && !a.internal) mine.push(a.address);
    }
  }
  if (!mine.some(ip => ip.startsWith(TESTNET_PREFIX))) {
    // Without a non-private-range address peerTree.js would call api.ipify.org.
    die('testnet mode expects an address in ' + TESTNET_PREFIX + '0/24, found [' + mine.join(', ') +
        ']. Refusing to start so the node does not try to look up a public IP.');
  }
  info('container address(es): ' + mine.join(', '));
}

// ---- wg: every interface address must be private ---------------------------
// A non-private address would be taken by peerTree.js tryGetExternalIp as the node's
// public address (no ipify lookup). Here the node must learn 'public=>private'.
if (mode === 'wg') {
  const bad = [];
  const ifs = os.networkInterfaces();
  for (const k of Object.keys(ifs)) for (const a of ifs[k]) {
    if (a.family !== 'IPv4' || a.internal) continue;
    const p = a.address.split('.').map(Number);
    const priv = p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
    if (!priv) bad.push(a.address);
  }
  if (bad.length) die(mode + ' mode expects only private (10/8, 172.16/12, 192.168/16) interface addresses, found ' + bad.join(', '));
  const w = (os.networkInterfaces().wg0 || []).filter(function (a) { return a.family === 'IPv4'; });
  if (!w.length) die('wg mode: no wg0 interface in this network namespace (is node-wg sharing wg-gw?). Not starting.');
  info('wg0 address ' + w[0].address + '; all traffic leaves through the tunnel');
}

// ---- shellfarmerdbconf (read by shellFarmerDB.js from cwd) ----------------
{
  const user = need('BORG_DB_USER');
  const passFile = need('BORG_DB_PASS_FILE');
  let pass;
  try {
    pass = fs.readFileSync(passFile, 'utf8').trim();
  } catch (e) {
    die('cannot read DB password file ' + passFile + ': ' + e.message);
  }
  if (!pass) die('DB password file is empty');
  try { fs.unlinkSync('shellfarmerdbconf'); } catch (e) { /* not there */ }
  fs.writeFileSync('shellfarmerdbconf', JSON.stringify({ user: user, pass: pass }), { mode: 0o400 });
  info('wrote shellfarmerdbconf for user ' + user + ' (password not printed)');
  // shardTreeObj.js reads ./dbconf (same JSON shape) for its own database shardTree.
  if (cell === 'shardTreeCell') {
    try { fs.unlinkSync('dbconf'); } catch (e) { /* not there */ }
    fs.writeFileSync('dbconf', JSON.stringify({ user: user, pass: pass }), { mode: 0o400 });
    info('wrote dbconf for shardTreeCell (password not printed)');
  }
}

// ---- TLS key pair (read by cronoTreeCell.js and the receptor) --------------
if (!fs.existsSync('keys/privkey.pem') || !fs.existsSync('keys/fullchain.pem')) {
  const selfsigned = require('selfsigned');
  const pems = selfsigned.generate([{ name: 'commonName', value: name }],
    { days: 3650, keySize: 2048, algorithm: 'sha256' });
  fs.writeFileSync('keys/privkey.pem', pems.private, { mode: 0o600 });
  fs.writeFileSync('keys/fullchain.pem', pems.cert, { mode: 0o644 });
  fs.chmodSync('keys/privkey.pem', 0o600);
  fs.chmodSync('keys/fullchain.pem', 0o644);
  info('generated self-signed TLS key pair for CN=' + name);
} else {
  info('reusing existing TLS key pair in keys/');
}

// ---- node list (how the node learns the network) ----------------------------------
// File name as peerTree.js builds it: keys/myNodeList-<netPort>-<netName>.net
// testnet:   BORG_BOOTSTRAP_IPS (local, 198.51.100.x only); empty = this node is root.
// wg:        BORG_NODE_LIST_URL fetched through wg0, validated, and at least
//            one listed node must accept a TCP connection over wg0.
function directCheck(host, prt, ms) {
  const net = require('net');
  return new Promise(function (resolve) {
    let done = false;
    const s = net.connect(prt, host);
    const fin = function (ok, detail) { if (done) return; done = true; s.destroy(); resolve({ ok: ok, detail: detail }); };
    s.setTimeout(ms || 8000, function () { fin(false, 'timeout'); });
    s.on('error', function (e) { fin(false, e.code); });
    s.on('connect', function () { fin(true, 'tcp connect ok'); });
  });
}
// The trusted peer list for the connection guard (bin/guard.js): the list exactly as the root gave
// it (wg) or as configured (testnet). Only this script writes it; the node never touches it.
// No list, no file.
function writeSeed(list) {
  const f = require('./guard.js').SEED_FILE;
  try { fs.unlinkSync(f); } catch (e) { /* none */ }
  if (list && list.length) fs.writeFileSync(f, JSON.stringify(list.map(function (n) { return { ip: n.ip }; })), { mode: 0o600 });
}
async function nodeList() {
  const nl = require('./nodelist.js');
  const file = 'keys/myNodeList-' + port + '-' + cell + '.net';
  let list;
  if (mode === 'wg') {
    info('attempt ' + (env.BORG_ATTEMPT || '1') + ': fetching node list through wg0 from ' + listUrl);
    let text;
    try { text = await nl.fetchList(listUrl); }
    catch (e) { console.error('[borgios-docker] node list fetch failed: ' + e.message); process.exit(75); }
    try { list = nl.validate(text); }
    catch (e) { console.error('[borgios-docker] node list REJECTED: ' + e.message); process.exit(75); }
    info('node list accepted: ' + list.length + ' entries');
    const res = await Promise.all(list.map(function (n) { return directCheck(n.ip, port, 8000).then(function (r) { return { ip: n.ip, r: r }; }); }));
    const up = res.filter(function (x) { return x.r.ok; });
    res.forEach(function (x) { info('  ' + x.ip + ':' + port + ' ' + (x.r.ok ? 'reachable' : 'NOT reachable (' + x.r.detail + ')')); });
    if (!up.length) {
      console.error('[borgios-docker] none of the listed nodes is reachable through wg0; not starting the cell ' +
                    '(it would otherwise fall back to being a lone root). Will retry after the backoff.');
      process.exit(75);
    }
    fs.writeFileSync(file, JSON.stringify(list, null, 1), { mode: 0o600 });
    writeSeed(list);
    info('wrote ' + file + ' (' + list.length + ' nodes, ' + up.length + ' reachable); this node will try to join as a child');
    return;
  }
  const ips = (env.BORG_BOOTSTRAP_IPS || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  for (const ip of ips) {
    if (!ip.startsWith(TESTNET_PREFIX)) die('testnet mode only allows bootstrap IPs in ' + TESTNET_PREFIX + '0/24, got ' + ip);
  }
  if (ips.length) {
    try { list = nl.validate(JSON.stringify(ips.map(function (ip) { return { ip: ip }; }))); }
    catch (e) { die('bad bootstrap list: ' + e.message); }
    fs.writeFileSync(file, JSON.stringify(list, null, 1), { mode: 0o600 });
    writeSeed(list);
    info('node list: ' + ips.join(', ') + ' (this node joins as a child)');
  } else {
    try { fs.unlinkSync(file); } catch (e) { /* none */ }
    writeSeed(null);
    info('node list empty: this node starts as ROOT of its own tree (documented single-node mode)');
  }
}

nodeList().then(function () {
  // identity key keys/peerTreeNet.key is created by peerTree.js itself on first
  // start (secp256k1, plaintext JSON) and persists on the keys volume.
  info('prepare done, mode=' + mode + ', cell=' + cell + ', port=' + port);
}, function (e) { die('node list step crashed: ' + e.message); });