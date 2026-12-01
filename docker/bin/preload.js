'use strict';
// Loaded with `node --require` before the cell. None of it edits upstream code. Besides the two jobs
// below it installs the connection guard for the receptor and console ports (bin/guard.js, see
// README-docker.md "Security model") and the optional diagnostics further down.
//
// 1. DB forwarder. shellFarmerDB.js hardcodes host "127.0.0.1" and port 3306 (no
//    config). The database is a separate container, so listen on
//    127.0.0.1:3306 inside this process and pipe to BORG_DB_FORWARD (host:port).
//    The forwarder lives and dies with the node process; it is bound to loopback.
// 2. Test-only clock skew (testnet mode and BORG_TEST_CLOCK_SKEW_MS != 0): makes
//    this process's raw clock wrong by that many ms so the clock-discipline path
//    in peerTree.js can be observed (TEST-PLAN.md). Applied to Date.now before
//    peerTree.js captures it. Never active in wg mode.

const net = require('net');
const env = process.env;

const fwd = env.BORG_DB_FORWARD;
if (fwd) {
  const m = /^([A-Za-z0-9.\-]+):(\d{1,5})$/.exec(fwd);
  if (!m) {
    console.error('[borgios-docker] BORG_DB_FORWARD must be host:port, got ' + fwd);
    process.exit(78);
  }
  const host = m[1];
  const port = Number(m[2]);
  const srv = net.createServer(function (c) {
    const u = net.connect(port, host);
    const kill = function () { c.destroy(); u.destroy(); };
    c.on('error', kill); u.on('error', kill);
    c.on('close', kill); u.on('close', kill);
    c.pipe(u); u.pipe(c);
  });
  // Two cells can share one network namespace (wg profile: node-wg and node-wg-time share wg-gw), and
  // then only one process can own 127.0.0.1:3306. When the port is taken and answers, the other
  // process is a forwarder to the same database: share it, and take over if it goes away.
  // BORG_TEST_DB_LISTEN_PORT exists for tests/preload-forward.test.js only.
  const listenPort = Number(env.BORG_TEST_DB_LISTEN_PORT || 3306);
  let shared = false, retry = null;
  const fatal = function (msg) {
    console.error('[borgios-docker] DB forwarder failed: ' + msg);
    process.exit(1);
  };
  srv.on('listening', function () {
    if (retry) { clearInterval(retry); retry = null; }
    console.log('[borgios-docker] DB forwarder 127.0.0.1:' + listenPort + ' -> ' + host + ':' + port + (shared ? ' (took over from another process)' : ''));
    shared = false;
  });
  srv.on('error', function (e) {
    if (e.code !== 'EADDRINUSE') return fatal(e.message);
    if (shared) return;                      // a retry found the port still taken
    const p = net.connect(listenPort, '127.0.0.1');
    p.setTimeout(2000);
    p.on('connect', function () {
      p.destroy();
      shared = true;
      console.log('[borgios-docker] 127.0.0.1:' + listenPort + ' is already served by another process in this network namespace; sharing it, will take over if it stops');
      retry = setInterval(function () { srv.listen(listenPort, '127.0.0.1'); }, 3000);
      retry.unref();
    });
    p.on('timeout', function () { p.destroy(); fatal(e.message + ' (and nothing answers there)'); });
    p.on('error', function () { fatal(e.message + ' (and nothing answers there)'); });
  });
  srv.listen(listenPort, '127.0.0.1');
}

const skew = Number(env.BORG_TEST_CLOCK_SKEW_MS || 0);
if (skew !== 0) {
  if ((env.BORG_MODE || 'testnet') !== 'testnet') {
    console.error('[borgios-docker] BORG_TEST_CLOCK_SKEW_MS is only honoured in testnet mode');
    process.exit(78);
  }
  const realNow = Date.now;
  Date.now = function () { return realNow.call(Date) + skew; };
  console.log('[borgios-docker] TEST: raw clock skewed by ' + skew + ' ms');
}

// 2b. PeerTreeNet hook. peerTree.js is wrapped once as it is loaded (a subclass that calls every
//     function in netHooks with the new instance); no upstream file is edited. Used by the
//     connection guard (reads the live peer table) and the join watchdog (wg mode).
const netHooks = [];
{
  const Module = require('module');
  const origLoad = Module._load;
  Module._load = function (request) {
    const m = origLoad.apply(this, arguments);
    if (m && m.PeerTreeNet && !m.__borgWrapped && /(^|[\\/])peerTree(\.js)?$/.test(request)) {
      m.__borgWrapped = true;
      const Base = m.PeerTreeNet;
      m.PeerTreeNet = class extends Base {
        constructor() {
          super(...arguments);
          netHooks.forEach(function (f) { try { f(this); } catch (e) { console.error('[borgios-docker] net hook failed: ' + e.message); } }, this);
        }
      };
    }
    return m;
  };
}

// 2c. Connection guard for the receptor and console ports (bin/guard.js, README-docker.md
//     "Security model"). Always on; the only switches are BORG_ALLOW_EXTRA and BORG_RECEPTOR_PUBLIC.
{
  const g = require('./guard.js').start(env);
  netHooks.push(g.attachNet);
}

// 2d. A second end() on a finished response is ignored. Upstream networkWebConsole.js answers
//     `req=hello` with res.end(...) and then falls through to its last else branch and calls
//     res.end(...) again. Node reports that as ERR_STREAM_WRITE_AFTER_END, emitted as an 'error'
//     event on the response with no listener, so it is an uncaught exception and the process
//     exits. The client already got the first body. Only a call made after the response has
//     ended is dropped; the first end() runs unchanged and every other error still propagates.
//     Remove this when upstream stops ending the response twice.
{
  const http = require('http');
  const origEnd = http.ServerResponse.prototype.end;
  http.ServerResponse.prototype.end = function () {
    if (this.writableEnded) return this;
    return origEnd.apply(this, arguments);
  };
}

// 3. wg mode only: the features below (trace, join watchdog) apply to nodes that join
//    an existing network through the tunnel.
const viaTunnel = (env.BORG_MODE || 'testnet') === 'wg';

// 3b. OPTIONAL TRACE (BORG_TRACE_PEERS=1, wg mode): the cell's own logging is silent, so
//     log one line per request to a peer port (method, host:port, path, the message's `req`
//     name if the body is JSON, the HTTP status, a short prefix of the reply, or the error
//     code). Tokens and signatures are never printed. Diagnostic only; no behaviour change.
if (viaTunnel && env.BORG_TRACE_PEERS === '1') {
  const wrap = function (mod, name) {
    const orig = mod[name];
    mod[name] = function () {
      const args = arguments;
      const req = orig.apply(this, args);
      try {
        const o = (typeof args[0] === 'object' && args[0] !== null && !(args[0] instanceof URL)) ? args[0] : {};
        const host = o.hostname || o.host || (args[0] instanceof URL ? args[0].hostname : (typeof args[0] === 'string' ? args[0] : ''));
        const port = o.port || (args[0] instanceof URL ? args[0].port : '');
        if (!/^\d+$/.test(String(port)) || Number(port) < 11000 || Number(port) > 14000) return req;
        let reqName = '';
        const grab = function (chunk) {
          if (reqName || chunk === undefined || chunk === null || typeof chunk === 'function') return;
          try { const j = JSON.parse(String(chunk)); reqName = (j && (j.req || (j.msg && j.msg.req))) || ''; } catch (e) { /* not json */ }
        };
        const w = req.write, e = req.end;
        req.write = function (c) { grab(c); return w.apply(this, arguments); };
        req.end = function (c) { grab(c); return e.apply(this, arguments); };
        const t0 = Date.now();
        req.on('response', function (res) {
          let b = '';
          res.on('data', function (d) { if (b.length < 160) b += String(d).slice(0, 160 - b.length); });
          res.on('end', function () {
            console.log('[trace] ' + (o.method || 'GET') + ' ' + host + ':' + port + (o.path || '') + ' req=' + reqName + ' -> ' + res.statusCode + ' ' + (Date.now() - t0) + 'ms body=' + b.replace(/\s+/g, ' ').replace(/"(signature|token|sesTok|pKey|remPublicKey)":"[^"]*"/g, '"$1":"<hidden>"'));
          });
        });
        req.on('error', function (er) { console.log('[trace] ' + (o.method || 'GET') + ' ' + host + ':' + port + (o.path || '') + ' req=' + reqName + ' -> ERROR ' + (er.code || er.message) + ' ' + (Date.now() - t0) + 'ms'); });
        req.on('timeout', function () { console.log('[trace] ' + host + ':' + port + ' req=' + reqName + ' -> TIMEOUT'); });
      } catch (er) { /* tracing must never break the request */ }
      return req;
    };
  };
  const https = require('https');
  wrap(https, 'request');
  // Inbound: log method, url, the socket's remote address and the content length of every
  // request the node's HTTPS servers receive. The body is never read here (reading would
  // change the stream the cell consumes). Diagnostic only.
  const origCreate = https.createServer;
  https.createServer = function () {
    const srv = origCreate.apply(this, arguments);
    srv.prependListener('request', function (req) {
      try {
        console.log('[trace-in] ' + req.method + ' ' + req.url + ' from ' + (req.socket && req.socket.remoteAddress) + ' len=' + (req.headers['content-length'] || '?') + ' ua=' + String(req.headers['user-agent'] || '').slice(0, 40));
      } catch (e) { /* never break a request */ }
    });
    srv.on('tlsClientError', function (er) { try { console.log('[trace-in] TLS error ' + (er && er.code)); } catch (e) { /* ignore */ } });
    return srv;
  };
  // The answer to a joinReq travels inside the body of an inbound /netREPLY that the trace must not read.
  // Passive instead: log the 'addResult' field of any parsed JSON (value only, no tokens/signatures).
  const origParse = JSON.parse;
  JSON.parse = function () {
    const r = origParse.apply(this, arguments);
    try {
      const m = r && typeof r === 'object' ? (typeof r.addResult === 'string' ? r : (r.msg && typeof r.msg === 'object' ? r.msg : null)) : null;
      if (m && typeof m.addResult === 'string') console.log('[trace-in] reply addResult=' + m.addResult.slice(0, 40) + ' (from ' + (m.remIp || 'peer') + ')');
    } catch (e) { /* ignore */ }
    return r;
  };
  console.log('[borgios-docker] trace: peer requests are logged (BORG_TRACE_PEERS=1)');
}

// 4. Join watchdog (wg mode). Without a join the cell would live as the root of a
//    one-node tree (peerTree.js MkyRouting.init: no root answered -> "I am alone",
//    status 'root') and advertise itself. The node list is never empty in wg
//    mode, so a node that has never been 'online' and is still 'root' after
//    BORG_JOIN_GRACE_S (default 90 s) exits 75; wg-run.sh waits and retries.
//    State is read from the PeerTreeNet object itself: peerTree.js is wrapped as it is
//    loaded (a subclass that records the instance); no upstream file is edited.
if (viaTunnel) {
  const grace = Number(env.BORG_JOIN_GRACE_S || 90) * 1000;
  netHooks.push(function (self) {
    const t0 = Date.now();
    let everOnline = false, last = null;
    setInterval(function () {
      const st = self.rnet && self.rnet.status;
      if (st !== last) { console.log('[borgios-docker] tree status: ' + st + ', advertised address: ' + (self.rnet && self.rnet.myIp)); last = st; }
      if (st === 'online') everOnline = true;
      if (!everOnline && st === 'root' && Date.now() - t0 > grace) {
        console.error('[borgios-docker] still a root of its own tree after ' + (grace / 1000) + ' s: the join did not happen ' +
                      '(not whitelisted by the remote root, or no listed node answered). Exiting instead of running as a lone root.');
        process.exit(75);
      }
    }, 5000).unref();
  });
}

// 5. Shard store cap (BORG_STORE_CAP_GB, default 5, any mode that mounts a store at
//    /peerTree/ftree). A named volume cannot be size-limited on Docker Desktop and the
//    cell has no limit of its own, so the process measures the directory every 15 s and
//    exits 70 when it is at or over the cap; wg-run.sh then keeps it stopped in
//    60 s steps while the store stays over the cap. It checks once at start too.
{
  const capGb = Number(env.BORG_STORE_CAP_GB || 0);
  if (capGb > 0) {
    const fs = require('fs');
    const dir = '/peerTree/ftree';
    const capBytes = capGb * 1024 * 1024 * 1024;
    const used = function () {
      let n = 0;
      try { fs.readdirSync(dir).forEach(function (f) { try { n += fs.statSync(dir + '/' + f).size; } catch (e) { /* gone */ } }); } catch (e) { /* none yet */ }
      return n;
    };
    const check = function () {
      const u = used();
      if (u >= capBytes) {
        console.error('[borgios-docker] shard store ' + (u / 1048576).toFixed(1) + ' MB is at or over the cap of ' + capGb + ' GB (BORG_STORE_CAP_GB): stopping the node');
        process.exit(70);
      }
    };
    check();
    setInterval(check, 15000).unref();
    console.log('[borgios-docker] shard store cap ' + capGb + ' GB on ' + dir);
  }
}