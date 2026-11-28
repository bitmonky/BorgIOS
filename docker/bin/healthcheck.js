'use strict';
// Container healthcheck: is the cell's receptor accepting TCP connections?
// Receptor ports (cell source): cronoTreeCell 13397, shardTreeCell 13355. The receptor
// is started only after the network layer is up (the cells start it after
// `await netStarted()`), so "listening" means the cell started.
// A bare TCP connect is used on purpose: the receptors log every HTTP request they
// receive (the shard receptor logs whole bodies), so an HTTP healthcheck every 15 s
// would flood the logs. Use bin/probe.js for the full request.
// Also unhealthy when the shard store is over BORG_STORE_CAP_GB (see preload.js,
// which stops the node; this makes the condition visible in `docker ps`).
const net = require('net');
const fs = require('fs');
const PORTS = { cronoTreeCell: 13397, shardTreeCell: 13355 };
const port = PORTS[process.env.BORG_CELL || 'cronoTreeCell'] || 13397;
const cap = Number(process.env.BORG_STORE_CAP_GB || 0) * 1073741824;
if (cap > 0) {
  let n = 0;
  try { fs.readdirSync('/peerTree/ftree').forEach(function (f) { try { n += fs.statSync('/peerTree/ftree/' + f).size; } catch (e) {} }); } catch (e) {}
  if (n >= cap) process.exit(1);
}
const s = net.connect({ host: '127.0.0.1', port: port });
s.setTimeout(3000);
s.on('connect', function () { s.destroy(); process.exit(0); });
s.on('timeout', function () { s.destroy(); process.exit(1); });
s.on('error', function () { process.exit(1); });