'use strict';
// Used by shims-wg/ping: can a TCP connection to 8.8.8.8:53 be made over the tunnel?
const net = require('net');
const s = net.connect({ host: '8.8.8.8', port: 53 });
s.setTimeout(5000);
const fin = function (ok, d) { console.log('borgios-docker wg ping: 8.8.8.8:53 -> ' + (ok ? 'reachable' : 'NOT reachable (' + d + ')')); s.destroy(); process.exit(ok ? 0 : 1); };
s.on('connect', function () { fin(true); });
s.on('timeout', function () { fin(false, 'timeout'); });
s.on('error', function (e) { fin(false, e.code); });
