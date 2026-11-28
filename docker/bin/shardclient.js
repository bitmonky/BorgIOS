'use strict';
// Reference-call test client for a shardTreeCell receptor (port 13355). Run INSIDE a node
// container; it talks to receptors over the container network only:
//   node /opt/borgios/bin/shardclient.js store <receptorIp> [bytes]   -> prints hash, hashID, reply
//   node /opt/borgios/bin/shardclient.js fetch <receptorIp> <hash> <hashID>
//   node /opt/borgios/bin/shardclient.js test  <storeIp> <fetchIp> [bytes]
//
// Messages are the ones the cell itself defines (shardTreeObj.js):
//   store: POST /storeShard?hash=&hashID=&hashSig=&opKey=&from=&index=&nCopys=  (raw bytes)
//          the owner signature is over hashID (reqStoreShard -> isValidSig: ownMUID is the
//          p2pkh address of the public key, signature = ECDSA secp256k1 over sha256(hashID))
//   fetch: POST /netREQ {borgToken, msg:{req:'requestShard', shard:{hash,hashID}}}
//          borgToken is built exactly like PeerTreeNet.getBorgToken()/signToken()
//          (peerTree.js:5431-5450) with the same libraries (elliptic, bitcoinjs-lib).
// The key pair is generated here, in memory, for the test; no real key is involved.
const https = require('https');
const crypto = require('crypto');
const rq = function (m) { return require(require.resolve(m, { paths: ['/opt/borgios/app'] })); };
const EC = rq('elliptic').ec;
const bitcoin = rq('bitcoinjs-lib');
const ec = new EC('secp256k1');

const sha = function (x) { return crypto.createHash('sha256').update(x).digest('hex'); };
function wallet() {
  const kp = ec.genKeyPair();
  const pub = kp.getPublic('hex');
  const addr = bitcoin.payments.p2pkh({ pubkey: Buffer.from(pub, 'hex') }).address;
  return { kp: kp, pub: pub, addr: addr };
}
const sign = function (kp, txt) { return kp.sign(sha(txt), 'base64').toDER('hex'); };

function post(ip, path, body, headers) {
  return new Promise(function (resolve, reject) {
    const req = https.request({ hostname: ip, port: 13355, path: path, method: 'POST', rejectUnauthorized: false, timeout: 60000,
      agent: false, headers: Object.assign({ 'Content-Length': Buffer.byteLength(body) }, headers || {}) }, function (res) {
      const c = [];
      res.on('data', function (d) { c.push(d); });
      res.on('end', function () { resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(c) }); });
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    req.end(body);
  });
}

async function store(ip, w, bytes, hashID) {
  const hash = sha(bytes);
  const q = new URLSearchParams({ hash: hash, hashID: hashID, hashSig: sign(w.kp, hashID), opKey: w.pub, from: w.addr, index: '0', nCopys: '3', pass: '1' });
  const r = await post(ip, '/storeShard?' + q.toString(), bytes, { 'Content-Type': 'application/octet-stream' });
  return { hash: hash, status: r.status, reply: r.body.toString('utf8') };
}
async function fetchShard(ip, w, hash, hashID) {
  const reqId = crypto.randomUUID(), reqTime = Date.now();
  const sesTok = w.addr + '-' + reqTime + '-' + reqId;
  const borgToken = { reqId: reqId, reqTime: reqTime, Address: w.addr, sesTok: sesTok, pubKey: w.pub, sesSig: sign(w.kp, sesTok) };
  const body = JSON.stringify({ borgToken: borgToken, msg: { req: 'requestShard', shard: { hash: hash, hashID: hashID } } });
  return post(ip, '/netREQ', body, { 'Content-Type': 'application/json' });
}

(async function () {
  const cmd = process.argv[2];
  const w = wallet();
  if (cmd === 'test') {
    const n = Number(process.argv[5] || 100000);
    const bytes = crypto.randomBytes(n);
    const hashID = crypto.randomBytes(32).toString('hex');
    console.log('owner address', w.addr, '| shard bytes', n, '| sha256', sha(bytes));
    const t0 = Date.now();
    const s = await store(process.argv[3], w, bytes, hashID);
    console.log('STORE via ' + process.argv[3] + ' -> http ' + s.status + ' in ' + (Date.now() - t0) + ' ms: ' + s.reply);
    await new Promise(function (r) { setTimeout(r, 3000); });
    const t1 = Date.now();
    const f = await fetchShard(process.argv[4], w, s.hash, hashID);
    const same = f.body.length === bytes.length && sha(f.body) === s.hash;
    console.log('FETCH via ' + process.argv[4] + ' -> http ' + f.status + ' ' + f.type + ' ' + f.body.length + ' bytes in ' + (Date.now() - t1) + ' ms; identical=' + same);
    if (!same) console.log('fetch body start: ' + f.body.slice(0, 200).toString('utf8'));
    process.exit(same ? 0 : 1);
  }
  console.error('usage: shardclient.js test <storeIp> <fetchIp> [bytes]');
  process.exit(2);
})().catch(function (e) { console.error('client error', e.message); process.exit(1); });