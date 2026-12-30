'use strict';

const crypto = require('crypto');
const {
  parseDogeAmount,
  dogeUnitsToString,
  dogeToFixed8,
  validateBorgMUID,
  validateDogeAddress,
  computeLedgerTxId,
  validateRecordEnvelope,
  ledgerTxPayload
} = require('./borgDogeCore.js');

/*
 * BorgDoge account ledger.
 *
 * The home dogeNode is authoritative for its account records and signs every
 * record it creates.  Records are stored locally and replicated to random
 * dogeNode peers selected through the organ's PoW node-list helper.
 */
class BorgDogeLedger {
  constructor(organ, options = {}) {
    this.organ = organ;
    this.net = organ.net;
    if (options.store) {
      this.store = options.store;
    }
    else {
      const { BorgDogeStore } = require('./borgDogeDB.js');
      this.store = new BorgDogeStore(options.db || null);
    }
    this.wallet = options.wallet || organ.dogeWallet || null;
    // The cell constructs its ledger before netStarted() assigns peerMUID.
    // Resolve the node ID lazily so opening an account after startup sees it.
    this._nodeId = options.dogeNID || null;
    this.replicationTargets = options.replicationTargets === undefined ? 3 : options.replicationTargets;
    this._opening = new Map();
  }

  get nodeId() {
    return this._nodeId || (this.net && this.net.peerMUID) || null;
  }

  set nodeId(value) {
    this._nodeId = value || null;
  }

  _nodeIp() {
    return (this.net && this.net.rnet && this.net.rnet.myIp) ||
           (this.net && this.net.nIp) || '';
  }

  _publicAccount(account) {
    if (!account) return null;
    const available = dogeToFixed8(account.available || '0');
    const reserved = dogeToFixed8(account.reserved || '0');
    const balance = dogeUnitsToString(
      parseDogeAmount(available, 'available balance') +
      parseDogeAmount(reserved, 'reserved balance')
    );
    return {
      ...account,
      available,
      reserved,
      balance
    };
  }

  _normalizeRemoteAccount(account) {
    if (!account || typeof account !== 'object') return null;
    if (!validateBorgMUID(account.borgMUID)) return null;
    if (!account.dogeNID || !validateDogeAddress(account.dogeAddress)) return null;
    if (!account.openTx || !account.lastTx) return null;
    return {
      borgMUID: account.borgMUID,
      dogeNID: account.dogeNID,
      dogeAddress: account.dogeAddress,
      nodeIp: account.nodeIp || '',
      openTx: account.openTx,
      lastTx: account.lastTx,
      seq: Number(account.seq) || 0,
      available: dogeToFixed8(account.available || '0'),
      reserved: dogeToFixed8(account.reserved || '0'),
      status: account.status || 'active',
      createdAt: Number(account.createdAt) || 0,
      updatedAt: Number(account.updatedAt) || 0
    };
  }

  async lookupAccountNetwork(muid, waitMs = 1500) {
    const net = this.net;
    if (!net || typeof net.on !== 'function' || typeof net.broadcast !== 'function' ||
        typeof net.removeListener !== 'function') {
      return null;
    }

    return await new Promise((resolve) => {
      const reqId = crypto.randomUUID();
      let done = false;
      let timer = null;
      const finish = (account) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        net.removeListener('mkyReply', onReply);
        resolve(account || null);
      };
      const onReply = (r) => {
        if (!r || r.req !== 'dogeAccountLookupRes' || r.reqId !== reqId || !r.account) return;
        const account = this._normalizeRemoteAccount(r.account);
        if (account && account.borgMUID === muid) finish(account);
      };
      timer = setTimeout(() => finish(null), waitMs);
      if (timer.unref) timer.unref();
      net.on('mkyReply', onReply);
      try {
        net.broadcast({
          to: 'dogeNodes',
          req: 'dogeAccountLookup',
          reqId,
          borgMUID: muid
        });
      }
      catch (_) {
        finish(null);
      }
    });
  }

  async handleAccountLookup(j) {
    const account = validateBorgMUID(j.borgMUID)
      ? await this.store.getAccount(j.borgMUID) : null;
    if (!account) return false;
    if (this.net && typeof this.net.sendReply === 'function') {
      this.net.sendReply(j.remIp, {
        req: 'dogeAccountLookupRes',
        reqId: j.reqId,
        result: true,
        account: this._publicAccount(account)
      });
    }
    return true;
  }

  async handleBCast(j) {
    const msg = j.msg || j;
    if (msg.req === 'dogeAccountLookup') {
      return await this.handleAccountLookup({ ...msg, remIp: j.remIp });
    }
    return false;
  }

  async getAccount(muid, allowNetwork = true) {
    if (!validateBorgMUID(muid)) throw new Error('invalid borgMUID');
    let account = await this.store.getAccount(muid);
    if (account) return this._publicAccount(account);

    if (allowNetwork) {
      const remote = await this.lookupAccountNetwork(muid);
      if (remote) {
        const cached = await this.store.saveRemoteAccount(remote);
        if (cached) return this._publicAccount(cached);
      }
    }
    return null;
  }

  async getBalance(muid) {
    return await this.getAccount(muid);
  }

  async _signRecord(base) {
    const record = { ...base };
    record.txId = computeLedgerTxId(record);
    if (this.net && typeof this.net.signToken === 'function') {
      try {
        record.originSig = this.net.signToken(ledgerTxPayload(record));
      }
      catch (err) {
        console.log('BorgDogeLedger._signRecord():: ', err.message);
        record.originSig = null;
      }
    }
    else {
      record.originSig = null;
    }
    return record;
  }

  async getOrCreateAccount(muid) {
    if (!validateBorgMUID(muid)) throw new Error('invalid borgMUID');
    let account = await this.store.getAccount(muid);
    if (account) return this._publicAccount(account);

    if (this._opening.has(muid)) return await this._opening.get(muid);
    const task = this._openAccount(muid).finally(() => this._opening.delete(muid));
    this._opening.set(muid, task);
    return await task;
  }

  async _openAccount(muid) {
    let existing = await this.store.getAccount(muid);
    if (existing) return this._publicAccount(existing);

    const remote = await this.lookupAccountNetwork(muid);
    if (remote) {
      const cached = await this.store.saveRemoteAccount(remote);
      if (cached) return this._publicAccount(cached);
    }

    existing = await this.store.getAccount(muid);
    if (existing) return this._publicAccount(existing);
    if (!this.nodeId) throw new Error('dogeNID is unavailable');
    if (!this.wallet || typeof this.wallet.getNewAddress !== 'function') {
      throw new Error('DOGE wallet RPC is unavailable');
    }

    const address = await this.wallet.getNewAddress('borg:' + muid);
    if (!validateDogeAddress(address)) throw new Error('DOGE wallet returned an invalid address');

    // A concurrent request on another node may have won while the RPC call was
    // in flight.  Prefer that existing account; the new address stays unused.
    const racedRemote = await this.lookupAccountNetwork(muid, 1000);
    if (racedRemote) {
      const cached = await this.store.saveRemoteAccount(racedRemote);
      if (cached) return this._publicAccount(cached);
    }
    existing = await this.store.getAccount(muid);
    if (existing) return this._publicAccount(existing);

    const now = Date.now();
    const record = await this._signRecord({
      type: 'open',
      borgMUID: muid,
      dogeNID: this.nodeId,
      dogeAddress: address,
      nodeIp: this._nodeIp(),
      seq: 1,
      prevTx: null,
      amount: '0.00000000',
      fee: '0.00000000',
      ref: muid,
      availableAfter: '0.00000000',
      reservedAfter: '0.00000000',
      status: 'confirmed',
      createdAt: now
    });

    let result;
    try {
      result = await this.store.applyRecord(record);
    }
    catch (err) {
      existing = await this.store.getAccount(muid);
      if (existing) return this._publicAccount(existing);
      throw err;
    }
    if (result.status === 'duplicate' && result.account) {
      return this._publicAccount(result.account);
    }
    if (result.status !== 'applied') {
      existing = await this.store.getAccount(muid);
      if (existing) return this._publicAccount(existing);
      throw new Error(result.error || 'unable to create DOGE account');
    }

    const replicas = await this._replicateRecord(record);
    return { ...this._publicAccount(result.account), replicas };
  }

  async _sendRecordTo(ip, record) {
    const net = this.net;
    if (!net || typeof net.sendMsg !== 'function' || typeof net.on !== 'function') return false;
    const reqId = crypto.randomUUID();
    return await new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = (ok) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (typeof net.removeListener === 'function') net.removeListener('mkyReply', onReply);
        resolve(!!ok);
      };
      const onReply = (r) => {
        if (!r || r.req !== 'dogeLedgerStoreRes' || r.reqId !== reqId) return;
        finish(r.result === 'OK' || r.result === 'DUP');
      };
      timer = setTimeout(() => finish(false), 5000);
      if (timer.unref) timer.unref();
      net.on('mkyReply', onReply);
      try {
        net.sendMsg(ip, {
          to: 'dogeNodes',
          req: 'dogeLedgerStore',
          reqId,
          record
        });
      }
      catch (_) {
        finish(false);
      }
    });
  }

  async _replicateRecord(record) {
    const organ = this.organ;
    const net = this.net;
    if (!organ || typeof organ.receptorReqNodeList !== 'function' ||
        !net || typeof net.sendMsg !== 'function' ||
        typeof net.on !== 'function' || typeof net.removeListener !== 'function') {
      return { stored: 0, attempted: 0 };
    }
    if (this.replicationTargets <= 0) return { stored: 0, attempted: 0 };

    let ips;
    try {
      ips = await organ.receptorReqNodeList({}, [], this.replicationTargets, 2500);
    }
    catch (err) {
      console.log('BorgDogeLedger._replicateRecord():: ', err.message);
      return { stored: 0, attempted: 0 };
    }
    ips = Array.from(new Set(ips || []))
      .filter((ip) => ip && ip !== this._nodeIp())
      .slice(0, this.replicationTargets);
    if (!ips.length) return { stored: 0, attempted: 0 };

    const results = await Promise.all(ips.map((ip) => this._sendRecordTo(ip, record)));
    return { stored: results.filter(Boolean).length, attempted: ips.length };
  }

  async applyRemoteRecord(record) {
    validateRecordEnvelope(record);
    return await this.store.applyRecord(record);
  }

  async handleStoreRpc(j) {
    const reply = {
      req: 'dogeLedgerStoreRes',
      reqId: j.reqId,
      result: 'FAIL'
    };
    try {
      const result = await this.applyRemoteRecord(j.record);
      if (result.status === 'applied') {
        reply.result = 'OK';
        reply.account = this._publicAccount(result.account);
      }
      else if (result.status === 'duplicate') {
        reply.result = 'DUP';
        reply.account = this._publicAccount(result.account);
      }
      else {
        reply.error = result.error || 'ledger record rejected';
      }
    }
    catch (err) {
      reply.error = err.message;
    }
    if (this.net && typeof this.net.sendReply === 'function') {
      this.net.sendReply(j.remIp, reply);
    }
    return reply;
  }
}

module.exports = { BorgDogeLedger };
