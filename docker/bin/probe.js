'use strict';
// Manual probe: asks a cronoTreeCell receptor for network time (the same request
// peerTree.js sends to localhost:13397, see docs/protocol/05-time-sync.md TS-5).
//   docker compose exec node1 node /opt/borgios/bin/probe.js [host]
// Prints the reply, the local raw clock and the difference. host defaults to 127.0.0.1.
// The receptor needs no token on a cronoTreeCell and is reachable inside the
// test network only. Sends nothing outside the address you give it.
const https = require('https');
const host = process.argv[2] || '127.0.0.1';
if (!/^[A-Za-z0-9.\-]+$/.test(host)) { console.error('bad host'); process.exit(2); }
const body = JSON.stringify({ msg: { req: 'sendCronoTime' } });
const req = https.request({
  hostname: host, port: 13397, path: '/netReq', method: 'POST',
  rejectUnauthorized: false, timeout: 4000,
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
}, function (res) {
  let d = '';
  res.on('data', function (c) { d += c; });
  res.on('end', function () {
    const now = Date.now();
    console.log('http status:', res.statusCode);
    console.log('reply      :', d);
    try {
      const t = JSON.parse(d).cronoTreeSystemClock.rootTime;
      if (typeof t === 'number') {
        console.log('their time :', new Date(t).toISOString());
        console.log('my raw time:', new Date(now).toISOString());
        console.log('their - mine (ms):', t - now);
      }
    } catch (e) { /* not JSON */ }
  });
});
req.on('timeout', function () { req.destroy(new Error('timeout')); });
req.on('error', function (e) { console.error('probe failed:', e.message); process.exit(1); });
req.write(body);
req.end();
