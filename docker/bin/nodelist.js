'use strict';
// Node list handling for the cell (peerTree.js readNodeFile reads
// keys/myNodeList-<netPort>-<netName>.net: a JSON array of objects with an `ip`).
//
//   validate(text)            -> sanitised array, or throws Error with the reason
//   fetchList(url)            -> Promise<text>, fetched over https
//
// CLI (offline check of a file, nothing is fetched):
//   node nodelist.js --validate < list.net
//
// Rules: size < 64 KB, 1..49 entries, every entry an object with a string `ip` that is
// a PUBLIC IPv4 literal, optional string `pKey` (<= 256 chars). Everything else in an
// entry (errors, date, ...) is dropped. Duplicates are dropped.

const MAX_BYTES = 64 * 1024;
const MAX_ENTRIES = 49;

function isPublicV4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some(function (n, i) { return n > 255 || String(n) !== m[i + 1]; })) return false;
  const a = o[0], b = o[1];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return true;
}

function validate(text) {
  if (Buffer.byteLength(text, 'utf8') >= MAX_BYTES) throw new Error('list is 64 KB or more');
  let j;
  try { j = JSON.parse(text); } catch (e) { throw new Error('not JSON: ' + e.message); }
  if (!Array.isArray(j)) throw new Error('JSON is not an array');
  if (j.length < 1) throw new Error('list is empty');
  if (j.length > MAX_ENTRIES) throw new Error('more than ' + MAX_ENTRIES + ' entries (' + j.length + ')');
  const seen = new Set();
  const out = [];
  j.forEach(function (e, i) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error('entry ' + i + ' is not an object');
    if (typeof e.ip !== 'string') throw new Error('entry ' + i + ' has no string ip');
    if (!isPublicV4(e.ip)) throw new Error('entry ' + i + ' ip is not a public IPv4 literal: ' + JSON.stringify(e.ip).slice(0, 40));
    if (e.pKey !== undefined && (typeof e.pKey !== 'string' || e.pKey.length > 256)) throw new Error('entry ' + i + ' pKey invalid');
    if (seen.has(e.ip)) return;
    seen.add(e.ip);
    const n = { ip: e.ip };
    if (e.pKey !== undefined) n.pKey = e.pKey;
    out.push(n);
  });
  return out;
}

function fetchList(url) {
  return new Promise(function (resolve, reject) {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('BORG_NODE_LIST_URL is not a URL')); }
    if (u.protocol !== 'https:') return reject(new Error('BORG_NODE_LIST_URL must be https://'));
    const https = require('https');
    const req = https.get(u, { timeout: 20000, headers: { 'user-agent': 'borgios-docker-nodelist/1' } }, function (res) {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP status ' + res.statusCode)); }
      let n = 0; const chunks = [];
      res.on('data', function (c) {
        n += c.length;
        if (n >= MAX_BYTES) { req.destroy(new Error('response is 64 KB or more')); return; }
        chunks.push(c);
      });
      res.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
      res.on('error', reject);
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

module.exports = { validate: validate, fetchList: fetchList, isPublicV4: isPublicV4 };

if (require.main === module && process.argv[2] === '--validate') {
  let s = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function (c) { s += c; if (s.length > MAX_BYTES * 2) process.exit(2); });
  process.stdin.on('end', function () {
    try { const r = validate(s); console.log('OK ' + r.length + ' entries: ' + r.map(function (x) { return x.ip; }).join(' ')); }
    catch (e) { console.log('REJECT ' + e.message); process.exit(1); }
  });
}
