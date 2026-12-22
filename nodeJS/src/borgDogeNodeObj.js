'use strict';

const PtreeReceptor    = require('./ptreeReceptorObj');
const {MkyWebConsole}  = require('./networkWebConsole.js');
const fs               = require('fs');
const crypto           = require('crypto');
const { BorgDogeLedger } = require('./borgDogeLedger.js');

const DOGE_CONF_PATH = process.env.BORGDOGE_RPC_CONFIG || './borgDoge/dogecoinrpc.json';

let dogeClient = null;

// Load and initialise node-dogecoin lazily so the peer process can start and
// join the network even if the local dogecoin daemon is temporarily offline.
function getDogeClient() {
    if (dogeClient) return dogeClient;
    const conf = JSON.parse(fs.readFileSync(DOGE_CONF_PATH, 'utf8'));
    const nodeDoge = require('node-dogecoin');
    const client = nodeDoge();
    client.set('Host', conf.host || '127.0.0.1');
    client.set('Port', conf.port || 22555);
    client.auth(conf.user, conf.pass);
    dogeClient = client;
    return dogeClient;
}

function getNewAddress(label) {
    return new Promise((resolve, reject) => {
        getDogeClient().getNewAddress(label, (err, address) => {
            if (err) return reject(err);
            resolve(address);
        });
    });
}

function sendJSON(res, status, payload) {
    if (res.writableEnded) return;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
}

class BorgDogeNodeReceptor extends PtreeReceptor {
  constructor(peerTree, port) {
    super(peerTree, port);
    this.peer = peerTree;
  }

  _owner(j) {
    return j && j.borgToken && typeof j.borgToken.Address === 'string'
      ? j.borgToken.Address : null;
  }

  async handleReq(j, res) {
    const msg = j.msg || {};
    try {
      switch (msg.req) {
        case 'getNewDogeAddress':
          return await this.handleGetNewDogeAddress(j, res);
        case 'getDogeAccount':
        case 'getDogeBalance':
          return await this.handleGetDogeAccount(j, res);
        case 'send':
          return sendJSON(res, 503, {
            result: false,
            error: 'DOGE withdrawals are not enabled until coin-control is implemented'
          });
        default:
          return sendJSON(res, 404, { result: false, error: `Unknown request: ${msg.req || ''}` });
      }
    }
    catch (err) {
      console.error('BorgDogeNodeReceptor.handleReq():: ', err);
      return sendJSON(res, 200, { result: false, error: err.message });
    }
  }

  async handleGetNewDogeAddress(j, res) {
    const owner = this._owner(j);
    if (!owner) return sendJSON(res, 401, { result: false, error: 'A verified borgToken is required' });
    const account = await this.peer.ledger.getOrCreateAccount(owner);
    return sendJSON(res, 200, {
      result: true,
      newDogeAddress: account.dogeAddress,
      dogeAddress: account.dogeAddress,
      dogeMUID: account.dogeNID,
      dogeNID: account.dogeNID,
      dogeIP: account.nodeIp,
      account
    });
  }

  async handleGetDogeAccount(j, res) {
    const owner = this._owner(j);
    if (!owner) return sendJSON(res, 401, { result: false, error: 'A verified borgToken is required' });
    const account = await this.peer.ledger.getAccount(owner);
    if (!account) return sendJSON(res, 404, { result: false, error: 'DOGE account not found' });
    return sendJSON(res, 200, {
      result: true,
      dogeAddress: account.dogeAddress,
      dogeMUID: account.dogeNID,
      dogeNID: account.dogeNID,
      dogeIP: account.nodeIp,
      balance: account.balance,
      available: account.available,
      reserved: account.reserved,
      account
    });
  }

  // Kept for compatibility with older callers.  Do not enable without the
  // signed-withdrawal and UTXO coin-control implementation.
  sendDogeCoinTo(j, res) {
    return sendJSON(res, 503, {
      result: false,
      error: 'DOGE withdrawals are not enabled yet'
    });
  }

  retEr(msg, res) {
    return sendJSON(res, 200, { result: false, error: String(msg) });
  }
}

class BorgDogeNodeObj {
  constructor(peerTree, reset, options = {}) {
    this.reset        = reset;
    this.isRoot       = null;
    this.status       = 'starting';
    this.net          = peerTree;
    this.receptor     = null;
    this.wcon         = new MkyWebConsole(this.net, null, this, 'borgDogeNodeCell');
    this.dogeWallet   = options.dogeWallet || { getNewAddress };
    this.ledger       = options.ledger || new BorgDogeLedger(this, {
      wallet: this.dogeWallet,
      store: options.store,
      dogeNID: options.dogeNID || (this.net && this.net.peerMUID) || null,
      replicationTargets: options.replicationTargets
    });
  }

  startCell() {
    this.init();
    this.setNetErrHandle();
    this.sayHelloPeerGroup();
  }

  attachReceptor(inReceptor) {
    this.receptor = inReceptor;
  }

  setNetErrHandle() {
    this.net.on('mkyRejoin', (j) => {
      console.log('Network Drop Detected', j);
      this.status = 'starting';
      this.init();
    });
  }

  async init() {
    this.status = 'Online';
  }

  handleXhrError() {
    // Responses are processed through mkyReply listeners registered per call.
  }

  // PeerTree mkyReq wiring passes (res, j).  Handle the ledger RPC requests
  // that other dogeNodes send to this cell while it is alive.
  handleReq(res, j) {
    if (!j || !j.req) return false;
    if (j.req === 'dogeLedgerStore') {
      this.ledger.handleStoreRpc(j).catch((err) => {
        console.error('handleReq(dogeLedgerStore):: ', err.message);
      });
      return true;
    }
    return false;
  }

  handleReply() {
    // Ledger replication and lookup register their own mkyReply listeners.
  }

  handleBCast(j) {
    if (j.remIp == this.net.nIp) return;
    const msg = j.msg || {};
    if (!msg.to) return;

    if (msg.to === 'dogeNodes') {
      if (msg.req === 'dogeAccountLookup') {
        this.ledger.handleAccountLookup({ ...msg, remIp: j.remIp })
          .catch((err) => console.error('dogeAccountLookup:: ', err.message));
        return;
      }
      if (msg.req === 'sendNodeList') {
        this.doPow(msg, j.remIp);
        return;
      }
      if (msg.req === 'stopNodeGenIP') {
        this.doPowStop(j.remIp);
        return;
      }
      if (msg.req === 'hello') {
        if (this.net && typeof this.net.sendReply === 'function') {
          this.net.sendReply(j.remIp, { req: 'helloBack', mNodeID: this.net.peerMUID });
        }
        return;
      }
    }
  }

  sayHelloPeerGroup() {
    const breq = { to: 'dogeNodes', req: 'hello' };
    try { this.net.broadcast(breq); } catch (_) {}
    setTimeout(() => this.sayHelloPeerGroup(), 15 * 1000).unref?.();
  }

  doPowStop(remIp) {
    this.net.gpow.doStop(remIp);
  }

  doPow(j, remIp) {
    const difficulty = Number.isFinite(Number(j.difficulty)) ? Number(j.difficulty) : 2;
    this.net.gpow.doPow(difficulty, j.work, remIp, j.reqId);
  }

  receptorReqStopIPGen(work, reqId) {
    const req = { to: 'dogeNodes', req: 'stopNodeGenIP', work, reqId };
    this.net.broadcast(req);
  }

  receptorReqNodeList(j = {}, exIPs = [], nCopys = 3, waitMs = 7000) {
    return new Promise((resolve) => {
      let maxIP = j && j.agent && j.agent.nCopys;
      if (!maxIP) maxIP = nCopys;
      const IPs = [];
      const reqId = crypto.randomUUID();
      let done = false;
      let gtime = null;

      const finish = () => {
        if (done) return;
        done = true;
        if (gtime) clearTimeout(gtime);
        if (typeof this.net.removeListener === 'function') {
          this.net.removeListener('mkyReply', onReply);
        }
        resolve(IPs);
      };
      const onReply = (r) => {
        if (!r || r.req !== 'pNodeListGenIP' || r.reqId !== reqId) return;
        if (exIPs.includes(r.remIp) || IPs.includes(r.remIp)) return;
        if (this.net.gpow && typeof this.net.gpow.doVerifyProof === 'function' &&
            !this.net.gpow.doVerifyProof(r, 2)) return;
        IPs.push(r.remIp);
        if (IPs.length >= maxIP) {
          try { this.receptorReqStopIPGen(null, reqId); } catch (_) {}
          finish();
        }
      };

      gtime = setTimeout(() => {
        console.log('Send Node List Request Timeout:');
        finish();
      }, waitMs);
      if (gtime.unref) gtime.unref();

      const req = {
        to: 'dogeNodes',
        req: 'sendNodeList',
        reqId,
        difficulty: 2,
        nodes: maxIP,
        xnodes: exIPs,
        work: crypto.randomBytes(20).toString('hex')
      };

      this.net.on('mkyReply', onReply);
      try {
        this.net.broadcast(req);
      }
      catch (_) {
        finish();
      }
    });
  }
}

function retEr(msg, res) {
  return sendJSON(res, 200, { result: false, error: String(msg) });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports.BorgDogeNodeObj = BorgDogeNodeObj;
module.exports.BorgDogeNodeReceptor = BorgDogeNodeReceptor;
module.exports.retEr = retEr;
module.exports.sleep = sleep;
