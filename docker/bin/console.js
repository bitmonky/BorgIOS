'use strict';
// Read-only client for the node's monitor console (networkWebConsole.js).
//   docker compose exec node1 node /opt/borgios/bin/console.js [host] [getNode|getNodeList] [port]
// host defaults to 127.0.0.1 (always allowed by the connection guard); the port defaults to the
// console port of BORG_CELL. Only the two read-only questions are offered. Prints the http status
// and the reply (getNode: a short summary). A refused connection prints "connection closed".
const https = require('https');
const host = process.argv[2] || '127.0.0.1';
const what = process.argv[3] || 'getNode';
const type = process.env.BORG_CELL || 'cronoTreeCell';
const CP = require('./guard.js').CELL_PORTS[type] || {};
const port = Number(process.argv[4] || CP.console || 13398);
if (!/^[A-Za-z0-9.\-]+$/.test(host) || (what !== 'getNode' && what !== 'getNodeList') || !(port > 0 && port < 65536)) {
  console.error('usage: console.js [host] [getNode|getNodeList] [port]'); process.exit(2);
}
const msg = JSON.stringify({ req: 'monitor', what: what, port: CP.peer, nodeType: type });
const req = https.request({
  hostname: host, port: port, path: '/netREQ/msg=' + encodeURIComponent(msg), method: 'GET',
  rejectUnauthorized: false, timeout: 5000, agent: false
}, function (res) {
  let d = '';
  res.on('data', function (c) { d += c; });
  res.on('end', function () {
    console.log('http status: ' + res.statusCode);
    try {
      const j = JSON.parse(d);
      if (what === 'getNode' && j && j.r) { console.log('node ip: ' + j.ip + ', status: ' + j.status + ', type: ' + j.type + ', tree size: ' + j.r.lnode); return; }
    } catch (e) { /* not JSON */ }
    console.log(d.slice(0, 2000));
  });
});
req.on('timeout', function () { req.destroy(new Error('timeout')); });
req.on('error', function (e) { console.log('connection closed: ' + (e.code || e.message)); process.exit(1); });
req.end();
