'use strict';
// Test for the repeated-end tolerance in bin/preload.js (section 2d). The preload is loaded in a
// child node process (it patches http.ServerResponse globally, so not in the test process). The
// child serves on 127.0.0.1 with a plain http server (no TLS, no files, nothing outside loopback).
//   node --test docker/tests/        (Node 18 or newer)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const PRELOAD = path.join(__dirname, '..', 'bin', 'preload.js');

const CHILD = `
const http = require('http');
const srv = http.createServer(function (req, res) {
  res.writeHead(200);
  res.end('first');
  res.end('second');          // upstream does this on req=hello
  if (req.url === '/third') res.end('third');
});
srv.listen(0, '127.0.0.1', function () {
  http.get({ host: '127.0.0.1', port: srv.address().port, path: '/third' }, function (r) {
    let b = '';
    r.on('data', function (d) { b += d; });
    r.on('end', function () { console.log('BODY=' + b); srv.close(); });
  });
});
process.on('exit', function (c) { console.log('EXIT=' + c); });
`;

function run(withPreload) {
  const args = (withPreload ? ['--require', PRELOAD] : []).concat(['-e', CHILD]);
  return spawnSync(process.execPath, args, { encoding: 'utf8', env: Object.assign({}, process.env, { BORG_DB_FORWARD: '' }) });
}

test('with the preload a second end() does not throw and the client got the first body', function () {
  const r = run(true);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /BODY=first\n/);
  assert.doesNotMatch(r.stderr, /ERR_STREAM_WRITE_AFTER_END/);
});

test('control: without the preload the same server dies with ERR_STREAM_WRITE_AFTER_END', function () {
  const r = run(false);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ERR_STREAM_WRITE_AFTER_END/);
});
