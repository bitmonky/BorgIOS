'use strict';

/*
 * BTrader SHELLS escrow wallet (sell side only).
 *
 * One escrow wallet holds the SHELLS of every open sell order.  Its private
 * key is kept in full on CUSTODIAN_COUNT BTrader nodes (the network is a
 * closed trusted set).  This class:
 *   - creates / adopts that one wallet and stores its public metadata,
 *   - elects custodians and replicates the key to them,
 *   - audits the replicas and repairs them from a node that holds the key,
 *   - asks the custodians to sign a payment and takes the first valid reply,
 *   - verifies + relays user-signed sell deposits through peerPays,
 *   - sends refunds / fill releases from the escrow wallet.
 *
 * Users never send SHELLS to the escrow until their signed deposit is
 * accepted and confirmed by peerPays.  A sell order is only created after
 * acceptSellDeposit() has returned successfully.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const EC = require('elliptic').ec;
const ec = new EC('secp256k1');
const bitcoin = require('bitcoinjs-lib');
const iosMnemonic = require('./borgIOSMnemonic.js');
const { SecureMnemonicStorage } = iosMnemonic;
const { BorgIOSptreeAPI } = require('./borgIOSptreeAPI.js');
const {
  parseUnits,
  unitsToString,
  orderAmount,
  orderFilled
} = require('./btraderCore.js');

const CUSTODIAN_COUNT = 3;

function uuidFromBin(value) {
  if (typeof value === 'string') return value;
  const hex = Buffer.from(value).toString('hex').padStart(32, '0').slice(-32);
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' +
         hex.slice(16, 20) + '-' + hex.slice(20);
}

function sha256(txt) {
  return crypto.createHash('sha256').update(txt).digest('hex');
}

function addressFromPublicKey(publicKey) {
  const key = bitcoin.payments.p2pkh({ pubkey: Buffer.from(String(publicKey), 'hex') });
  return key.address;
}

// Same rules the peerPays relay now enforces: the payer signs the exact
// payment, auth.tx is its hash, and auth.pubKey belongs to payment.from.
function verifySignedPayment(trans) {
  try {
    if (!trans || !trans.payment || !trans.auth) return false;
    const payment = trans.payment;
    const auth = trans.auth;
    if (!payment.from || !auth.pubKey || !auth.signature) return false;
    if (trans.from !== payment.from) return false;

    const msgHash = sha256(JSON.stringify(payment));
    if (!auth.tx || auth.tx !== msgHash) return false;
    if (addressFromPublicKey(auth.pubKey) !== payment.from) return false;

    const publicKey = ec.keyFromPublic(auth.pubKey, 'hex');
    return publicKey.verify(msgHash, auth.signature) === true;
  }
  catch (err) {
    return false;
  }
}

// Builds the same payment object shape peerPaysMakeUserTrans signs.
function buildPayment(from, to, amount, unixTime = Date.now()) {
  const unix = Number(unixTime);
  return {
    pacID: 1,
    to,
    from,
    amount: unitsToString(parseUnits(amount, 'amount')),
    unixTime: unix,
    date: new Date(unix).toISOString().replace('T', ' ').replace('Z', '')
  };
}

function signPayment(payment, privateKey) {
  const tx = sha256(JSON.stringify(payment));
  const key = ec.keyFromPrivate(privateKey, 'hex');
  return {
    tx,
    signature: key.sign(tx, 'base64').toDER('hex'),
    pubKey: key.getPublic('hex')
  };
}

function makeWallet() {
  const key = ec.genKeyPair();
  const privateKey = key.getPrivate('hex').padStart(64, '0');
  const publicKey = key.getPublic('hex');
  const address = addressFromPublicKey(publicKey);
  const words = iosMnemonic.privateKeyToMnemonic(Buffer.from(privateKey, 'hex'));
  return { address, publicKey, privateKey, mnemonic: words };
}

function withTimeout(promise, ms, label = 'request') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label + ' timeout')), ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

// Resolves with the first fulfilled value for which valid(value) is true.
function firstValid(promises, valid) {
  return new Promise((resolve, reject) => {
    let pending = promises.length;
    let settled = false;
    if (pending === 0) return reject(new Error('no responders'));
    for (const promise of promises) {
      Promise.resolve(promise).then((value) => {
        if (settled) return;
        let ok = false;
        try { ok = !!valid(value); } catch (_) { ok = false; }
        if (ok) { settled = true; resolve(value); return; }
        if (--pending === 0) reject(new Error('no valid response'));
      }, () => {
        if (!settled && --pending === 0) reject(new Error('no valid response'));
      });
    }
  });
}

function normalizeWallet(wallet) {
  if (!wallet || !wallet.address) return null;
  let custodians = wallet.custodians;
  if (typeof custodians === 'string') {
    try { custodians = JSON.parse(custodians); } catch (_) { custodians = []; }
  }
  if (!Array.isArray(custodians)) custodians = [];
  custodians = custodians.filter((ip, i) => typeof ip === 'string' && ip && custodians.indexOf(ip) === i);
  return {
    address: String(wallet.address),
    publicKey: String(wallet.publicKey || ''),
    custodians,
    createdAt: Number(wallet.createdAt || 0),
    updatedAt: Number(wallet.updatedAt || wallet.createdAt || 0)
  };
}

class BTraderEscrow {
  constructor(organ, options = {}) {
    this.organ = organ;
    this.net = organ.net;
    this.PTree = new BorgIOSptreeAPI(this.net);
    this.wallet = null;
    this.holding = null;          // { address, privateKey, mnemonic } if this node is a custodian
    this.passFile = options.passFile || path.resolve(process.cwd(), 'keys', 'btraderEscrow.key');
    this._passphrase = null;
    this.auditTimer = null;
    this.auditEvery = Number(process.env.BTRADER_ESCROW_AUDIT_MS) || 5 * 60 * 1000;
    this._ensurePromise = null;
    this.openingChecked = null;
    this.lastOpeningError = null;
  }

  query(sql, params = []) {
    return this.organ.query(sql, params);
  }

  // Custodian key material is encrypted at rest (AES-256-GCM, PBKDF2-SHA256)
  // with a passphrase kept in a node-local file (default
  // keys/btraderEscrow.key, mode 0600).  The file is generated on first use.
  // A legacy BTRADER_ESCROW_PASSPHRASE environment value is migrated into the
  // file when present so PM2 environment configuration is no longer required.
  _readPassphraseFile() {
    let raw;
    try {
      raw = fs.readFileSync(this.passFile, 'utf8');
    }
    catch (err) {
      if (err.code === 'ENOENT') return '';
      throw err;
    }
    const pass = raw.trim();
    if (!pass) throw new Error('BTrader escrow passphrase file is empty: ' + this.passFile);
    try {
      const stat = fs.statSync(this.passFile);
      if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
        fs.chmodSync(this.passFile, 0o600);
      }
    }
    catch (err) {
      console.log('BTraderEscrow: could not secure passphrase file:', err.message);
    }
    return pass;
  }

  _writePassphraseFile(value) {
    fs.mkdirSync(path.dirname(this.passFile), { recursive: true, mode: 0o700 });
    let fd = null;
    try {
      fd = fs.openSync(this.passFile, 'wx', 0o600);
      fs.writeFileSync(fd, value + '\n', { encoding: 'utf8' });
      try { fs.fchmodSync(fd, 0o600); } catch (_) {}
    }
    catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch (_) {}
      }
    }
    const stored = this._readPassphraseFile();
    if (!stored) throw new Error('Unable to read BTrader escrow passphrase file: ' + this.passFile);
    return stored;
  }

  custodyPassphrase(create = false) {
    if (this._passphrase) return this._passphrase;
    let pass = this._readPassphraseFile();
    if (!pass) {
      const envPass = String(process.env.BTRADER_ESCROW_PASSPHRASE || '').trim();
      if (envPass) {
        try {
          pass = this._writePassphraseFile(envPass);
          console.log('BTraderEscrow: migrated env passphrase to node-local file', this.passFile);
        }
        catch (err) {
          console.log('BTraderEscrow: passphrase file migration:', err.message);
        }
        if (!pass) pass = envPass;
      }
      else if (create) {
        pass = this._writePassphraseFile(crypto.randomBytes(32).toString('hex'));
        console.log('BTraderEscrow: generated node-local passphrase file', this.passFile);
      }
    }
    if (!pass) {
      throw new Error('BTrader escrow passphrase is unavailable; missing ' + this.passFile);
    }
    this._passphrase = pass;
    return pass;
  }

  // Both the private key and the mnemonic are encrypted together with
  // SecureMnemonicStorage (random salt + IV, AES-256-GCM).  Only the
  // ciphertext record is written to tblmrkEscrowCustody.tecSecret.
  encryptCustodySecret(address, privateKey, mnemonic) {
    const pass = this.custodyPassphrase(true);
    const store = new SecureMnemonicStorage(null);
    const plain = JSON.stringify({ address, privateKey, mnemonic: mnemonic || '' });
    return JSON.stringify(store.encryptMnemonic(plain, pass));
  }

  decryptCustodySecret(record) {
    const pass = this.custodyPassphrase(false);
    const store = new SecureMnemonicStorage(null);
    return JSON.parse(store.decryptMnemonic(JSON.parse(record), pass));
  }

  // ------------------------------------------------------------------
  // Wallet metadata / custody storage
  // ------------------------------------------------------------------
  async init() {
    await this.loadLocal();
    await this.repairDepositClaims();
    if (this.wallet) this.startAuditTimer();
  }

  // Repair confirmed deposits whose tedOrderId was cleared by the old
  // broadcast-ack bug.  The sell order's msorEscrowTx is the authoritative
  // link back to the deposit transaction.
  async repairDepositClaims() {
    try {
      const rows = await this.query(
        `SELECT d.tedTx, o.msorTranId
           FROM tblmrkEscrowDeposit d
           JOIN tblmrkSellOrder o ON o.msorEscrowTx = d.tedTx
          WHERE d.tedOrderId IS NULL`
      );
      if (!Array.isArray(rows) || !rows.length) return 0;
      let repaired = 0;
      for (const row of rows) {
        if (!row || !row.msorTranId || !row.tedTx) continue;
        const result = await this.query(
          `UPDATE tblmrkEscrowDeposit SET tedOrderId=?, tedUpdatedAt=?
           WHERE tedTx=? AND tedOrderId IS NULL`,
          [uuidFromBin(row.msorTranId), Date.now(), row.tedTx]
        );
        if (result && Number(result.affectedRows) === 1) repaired++;
      }
      if (repaired) console.log('BTraderEscrow.repairDepositClaims():: repaired', repaired, 'deposit claim(s)');
      return repaired;
    }
    catch (err) {
      console.log('BTraderEscrow.repairDepositClaims()::', err.message);
      return 0;
    }
  }

  async loadLocal() {
    try {
      const rows = await this.query(
        'SELECT tewAddress,tewPublicKey,tewCustodians,tewCreatedAt,tewUpdatedAt FROM tblmrkEscrowWallet WHERE tewID=1 LIMIT 1'
      );
      if (rows && rows.length) {
        this.wallet = normalizeWallet({
          address: rows[0].tewAddress,
          publicKey: rows[0].tewPublicKey,
          custodians: rows[0].tewCustodians,
          createdAt: rows[0].tewCreatedAt,
          updatedAt: rows[0].tewUpdatedAt
        });
      }
    } catch (err) {
      console.log('BTraderEscrow.loadLocal():: wallet table:', err.code || err.message);
    }
    try {
      const rows = await this.query(
        'SELECT tecAddress,tecSecret FROM tblmrkEscrowCustody WHERE tecID=1 LIMIT 1'
      );
      if (rows && rows.length) {
        const secret = this.decryptCustodySecret(rows[0].tecSecret);
        if (!secret || !secret.privateKey || secret.address !== rows[0].tecAddress) {
          throw new Error('custody record does not match its address');
        }
        const key = ec.keyFromPrivate(secret.privateKey, 'hex');
        if (addressFromPublicKey(key.getPublic('hex')) !== rows[0].tecAddress) {
          throw new Error('custody key does not match its address');
        }
        this.holding = {
          address: rows[0].tecAddress,
          privateKey: secret.privateKey,
          mnemonic: secret.mnemonic || ''
        };
      }
    } catch (err) {
      console.log('BTraderEscrow.loadLocal():: custody:', err.code || err.message);
    }
    if (this.holding && this.wallet && this.holding.address !== this.wallet.address) {
      // Leftover custody for an abandoned wallet.  Keep the key so its owner
      // can still be contacted, but do not use it for the current wallet.
      this.holding = null;
    }
  }

  async saveWallet(wallet) {
    const now = Date.now();
    await this.query(
      `INSERT INTO tblmrkEscrowWallet
         (tewID,tewAddress,tewPublicKey,tewCustodians,tewCreatedAt,tewUpdatedAt)
       VALUES (1,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE
         tewAddress=VALUES(tewAddress), tewPublicKey=VALUES(tewPublicKey),
         tewCustodians=VALUES(tewCustodians), tewUpdatedAt=VALUES(tewUpdatedAt)`,
      [wallet.address, wallet.publicKey, JSON.stringify(wallet.custodians || []), wallet.createdAt || now, now]
    );
  }

  // Adopt the advertised wallet.  Same address -> take newer custodian list.
  // Different address -> earliest createdAt wins (tie: lower address).
  async adoptWallet(candidate) {
    const incoming = normalizeWallet(candidate);
    if (!incoming) return false;
    let take = false;
    if (!this.wallet) take = true;
    else if (this.wallet.address === incoming.address) {
      take = incoming.updatedAt >= this.wallet.updatedAt;
      if (take) incoming.createdAt = this.wallet.createdAt || incoming.createdAt;
    }
    else {
      take = incoming.createdAt < this.wallet.createdAt ||
        (incoming.createdAt === this.wallet.createdAt && incoming.address < this.wallet.address);
    }
    if (!take) return false;
    this.wallet = incoming;
    try { await this.saveWallet(incoming); } catch (err) { console.log('adoptWallet():: save:', err.message); }
    this.startAuditTimer();
    return true;
  }

  // ------------------------------------------------------------------
  // Wallet bootstrap: discover an existing wallet, else create one
  // ------------------------------------------------------------------
  async ensureWallet() {
    if (this.wallet) return this.wallet;
    if (this._ensurePromise) return this._ensurePromise;
    this._ensurePromise = (async () => {
      await this.loadLocal();
      if (this.wallet) return this.wallet;
      if (await this.discoverWallet()) return this.wallet;
      return await this.createWallet();
    })().finally(() => { this._ensurePromise = null; });
    return this._ensurePromise;
  }

  async discoverWallet(waitMs = 2000) {
    const reqId = crypto.randomUUID();
    let found = null;
    await new Promise((resolve) => {
      let timer = null;
      const onReply = (r) => {
        if (!r || r.response !== 'btraderEscrowLookupResult' || r.reqId !== reqId) return;
        if (r.wallet && r.wallet.address) finish(r.wallet);
      };
      const finish = (wallet) => {
        if (timer) { clearTimeout(timer); timer = null; }
        this.net.removeListener('mkyReply', onReply);
        if (wallet) found = wallet;
        resolve();
      };
      timer = setTimeout(() => finish(null), waitMs);
      this.net.on('mkyReply', onReply);
      try {
        this.net.broadcast({ req: 'btraderEscrowLookup', response: 'btraderEscrowLookupResult', reqId });
      } catch (err) {
        finish(null);
      }
    });
    if (!found) return false;
    await this.adoptWallet(found);
    return !!this.wallet;
  }

  async pickCustodians(count, exclude = [], waitMs = 2000) {
    const picked = [];
    if (count <= 0) return picked;
    const reqId = crypto.randomUUID();
    await new Promise((resolve) => {
      let timer = null;
      const finish = () => {
        if (timer) { clearTimeout(timer); timer = null; }
        this.net.removeListener('mkyReply', onReply);
        resolve();
      };
      const onReply = (r) => {
        if (!r || r.response !== 'btraderEscrowOfferResult' || r.reqId !== reqId || r.accept !== true) return;
        const ip = r.remIp;
        if (!ip || picked.includes(ip) || exclude.includes(ip)) return;
        picked.push(ip);
        if (picked.length >= count) finish();
      };
      timer = setTimeout(finish, waitMs);
      this.net.on('mkyReply', onReply);
      try {
        this.net.broadcast({ req: 'btraderEscrowOffer', response: 'btraderEscrowOfferResult', reqId });
      } catch (err) {
        finish();
      }
    });
    return picked;
  }

  async storeOnCustodian(ip, walletKey) {
    const msg = {
      req       : 'btraderEscrowStore',
      response  : 'btraderEscrowStoreResult',
      address   : walletKey.address,
      publicKey : walletKey.publicKey,
      privateKey: walletKey.privateKey,
      mnemonic  : walletKey.mnemonic
    };
    try {
      const reply = await withTimeout(this.net.reqReply.waitForReply(ip, msg), 7000, 'escrow store');
      return !!(reply && (reply.result === 'OK' || reply.result === true));
    } catch (err) {
      console.log('BTraderEscrow.storeOnCustodian()::', ip, err.message);
      return false;
    }
  }

  async createWallet() {
    const key = makeWallet();
    // Another cell may have created the wallet while this one was starting.
    if (await this.discoverWallet(600)) return this.wallet;
    const custodians = [];
    const exclude = [];
    for (let round = 0; round < 3 && custodians.length < CUSTODIAN_COUNT; round++) {
      const picks = await this.pickCustodians(CUSTODIAN_COUNT - custodians.length, exclude);
      for (const ip of picks) {
        exclude.push(ip);
        if (await this.storeOnCustodian(ip, key)) custodians.push(ip);
      }
    }
    if (custodians.length < CUSTODIAN_COUNT) {
      throw new Error('Unable to place escrow wallet on ' + CUSTODIAN_COUNT + ' custodians');
    }
    const now = Date.now();
    const wallet = { address: key.address, publicKey: key.publicKey, custodians, createdAt: now, updatedAt: now };
    this.wallet = wallet;
    await this.saveWallet(wallet);
    this.startAuditTimer();
    try {
      this.net.broadcast({ req: 'btraderEscrowAnnounce', wallet });
    } catch (err) {
      console.log('createWallet():: announce:', err.message);
    }
    try { await this.ensureOpeningBalance(); }
    catch (err) {
      console.log('createWallet():: opening balance:', err.message);
    }
    if (!this.openingChecked) {
      console.log('createWallet():: opening balance pending:', this.lastOpeningError || 'peerPays did not accept opening balance');
    }
    return wallet;
  }

  // ------------------------------------------------------------------
  // Audit / repair (shardTree-style replica maintenance)
  // ------------------------------------------------------------------
  startAuditTimer() {
    if (this.auditTimer) clearInterval(this.auditTimer);
    this.auditTimer = setInterval(() => {
      this.audit().catch((err) => console.log('BTraderEscrow.audit()::', err.message));
    }, this.auditEvery);
    if (this.auditTimer.unref) this.auditTimer.unref();
  }

  async auditCustodian(ip, nonce) {
    try {
      const reply = await withTimeout(this.net.reqReply.waitForReply(ip, {
        req: 'btraderEscrowAudit',
        response: 'btraderEscrowAuditResult',
        address: this.wallet.address,
        nonce
      }), 4000, 'escrow audit');
      if (!reply || reply.result !== 'OK' || reply.address !== this.wallet.address || !reply.signature) return false;
      return ec.keyFromPublic(this.wallet.publicKey, 'hex').verify(sha256(nonce), reply.signature) === true;
    } catch (_) {
      return false;
    }
  }

  async audit() {
    if (!this.wallet || !this.wallet.custodians.length) return { alive: [], changed: false };
    const nonce = crypto.randomBytes(16).toString('hex');
    const checks = this.wallet.custodians.map((ip) =>
      this.auditCustodian(ip, nonce).then((ok) => ok ? ip : null)
    );
    const alive = (await Promise.all(checks)).filter(Boolean);
    if (alive.length >= this.wallet.custodians.length) return { alive, changed: false };

    // Only a node that actually holds the key can repair the replica set.
    if (!this.holding || this.holding.address !== this.wallet.address) {
      return { alive, changed: false, canRepair: false };
    }

    let next = alive.slice();
    const exclude = this.wallet.custodians.slice();
    for (let round = 0; round < 3 && next.length < CUSTODIAN_COUNT; round++) {
      const need = CUSTODIAN_COUNT - next.length;
      const picks = await this.pickCustodians(need, exclude);
      for (const ip of picks) {
        exclude.push(ip);
        if (await this.storeOnCustodian(ip, {
          address: this.wallet.address,
          publicKey: this.wallet.publicKey,
          privateKey: this.holding.privateKey,
          mnemonic: this.holding.mnemonic || ''
        })) next.push(ip);
      }
    }
    if (next.length === 0) return { alive, changed: false };
    // Every live custodian stays in `next`; only dead replicas are replaced.
    // A dead node is unreachable, so there is nothing to revoke on it.
    this.wallet.custodians = next;
    this.wallet.updatedAt = Date.now();
    try { await this.saveWallet(this.wallet); } catch (err) { console.log('audit():: save:', err.message); }
    try { this.net.broadcast({ req: 'btraderEscrowAnnounce', wallet: this.wallet }); } catch (_) {}
    return { alive, custodians: next, changed: true };
  }

  // ------------------------------------------------------------------
  // Signing: ask all custodians, first valid signature wins
  // ------------------------------------------------------------------
  async signPaymentViaCustodians(payment) {
    const wallet = await this.ensureWallet();
    const tx = sha256(JSON.stringify(payment));
    const publicKey = ec.keyFromPublic(wallet.publicKey, 'hex');
    const asks = wallet.custodians.map((ip) =>
      withTimeout(this.net.reqReply.waitForReply(ip, {
        req: 'btraderEscrowSign',
        response: 'btraderEscrowSignResult',
        address: wallet.address,
        payment
      }), 6000, 'escrow sign').then((reply) => {
        if (!reply || reply.result !== 'OK' || reply.tx !== tx || !reply.signature) return null;
        if (!publicKey.verify(tx, reply.signature)) return null;
        return { tx, signature: reply.signature, pubKey: wallet.publicKey };
      }).catch(() => null)
    );
    return await firstValid(asks, (auth) => !!auth);
  }

  async submitPeerPays(trans) {
    let out = null;
    try {
      out = await this.PTree._postJSON('peerPaysCell', { msg: { req: 'makeUserTransaction', trans } });
    } catch (err) {
      return { ok: false, error: err.message };
    }
    const j = out && out.json;
    if (j && j.result === 'tranOK') {
      return { ok: true, txID: j.txID || trans.auth.tx, nCopies: j.nCopies, hosts: j.hosts, raw: out };
    }
    const error = (j && (j.error || j.peerPays)) || (out && out.error) || 'peerPays relay failed';
    return { ok: false, error: typeof error === 'string' ? error : JSON.stringify(error), raw: out, json: j };
  }

  // peerPays rejects a first incoming transaction to an address that has no
  // opening-balance record (NOCONF).  Open the escrow account once with the
  // signed zero-amount self transaction.  Later calls are no-ops; "Account
  // Already Exists" from peerPays is also treated as success.
  async ensureOpeningBalance() {
    const wallet = await this.ensureWallet();
    if (this.openingChecked === wallet.address) return true;
    const payment = buildPayment(wallet.address, wallet.address, '0');
    let auth;
    try { auth = await this.signPaymentViaCustodians(payment); }
    catch (err) {
      console.log('ensureOpeningBalance():: signing:', err.message);
      this.lastOpeningError = 'escrow signing failed: ' + err.message;
      return false;
    }
    const trans = { from: wallet.address, payment, auth, status: 0, nCopies: 3 };
    try {
      const out = await this.PTree._postJSON('peerPaysCell', { msg: { req: 'createOpeningBalance', trans } });
      const j = out && out.json;
      if (j && (j.result === 'tranOK' || /already exists/i.test(String(j.error || '')))) {
        this.openingChecked = wallet.address;
        this.lastOpeningError = null;
        return true;
      }
      const transport = out && typeof out === 'object' ? out : {};
      const rawBody = transport.raw ? String(transport.raw) : '';
      const reason = j
        ? (j.error || j.peerPays || j.result || 'peerPays rejected opening balance')
        : (transport.error ||
           (transport.status ? `HTTP ${transport.status}` : 'HTTP error'));
      const where = transport.url
        ? ` [${transport.url}${transport.status ? ` status ${transport.status}` : ''}]`
        : '';
      const bodySuffix = !j && rawBody ? ` body=${rawBody.slice(0, 200)}` : '';
      this.lastOpeningError = 'peerPays: ' + reason + where + bodySuffix;
      console.log('ensureOpeningBalance()::', this.lastOpeningError);
      if (!j) {
        console.log('ensureOpeningBalance():: peerPays transport',
          transport.status, transport.error || '', transport.url || '', rawBody.slice(0, 500));
      }
    } catch (err) {
      console.log('ensureOpeningBalance()::', err.message);
      this.lastOpeningError = 'peerPays request failed: ' + err.message;
    }
    return false;
  }

  async payout(refId, kind, toAddress, amountUnits) {
    await this.ensureWallet();
    if (!toAddress) return { ok: false, error: 'NO_RECIPIENT' };
    if (amountUnits <= 0n) return { ok: true, skipped: true };

    try {
      const prior = await this.query('SELECT tepTx,tepStatus FROM tblmrkEscrowPayout WHERE tepRef=? LIMIT 1', [refId]);
      if (prior.length && prior[0].tepStatus === 'paid') {
        return { ok: true, tx: prior[0].tepTx, alreadyPaid: true };
      }
    } catch (err) {
      console.log('payout():: ledger lookup:', err.message);
    }

    const payment = buildPayment(this.wallet.address, toAddress, unitsToString(amountUnits));
    let auth;
    try {
      auth = await this.signPaymentViaCustodians(payment);
    } catch (err) {
      return { ok: false, error: 'SIGN_FAILED: ' + err.message };
    }
    const trans = { from: this.wallet.address, payment, auth, status: 0, nCopies: 3 };
    let relay;
    try { relay = await this.submitPeerPays(trans); }
    catch (err) { relay = { ok: false, error: err.message }; }

    const now = Date.now();
    try {
      await this.query(
        `INSERT INTO tblmrkEscrowPayout
           (tepRef,tepKind,tepTo,tepAmount,tepTx,tepStatus,tepError,tepCreatedAt,tepUpdatedAt)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE
           tepTx=VALUES(tepTx), tepStatus=VALUES(tepStatus), tepError=VALUES(tepError), tepUpdatedAt=VALUES(tepUpdatedAt)`,
        [refId, kind || 'payout', toAddress, unitsToString(amountUnits), auth.tx,
         relay.ok ? 'paid' : 'failed', String(relay.error || '').slice(0, 250), now, now]
      );
    } catch (err) {
      console.log('payout():: ledger save:', err.message);
    }
    return relay.ok ? { ok: true, tx: auth.tx } : { ok: false, error: relay.error || 'payout failed', tx: auth.tx };
  }

  // ------------------------------------------------------------------
  // Sell-side deposit (signed by the seller, verified + relayed here)
  // ------------------------------------------------------------------
  async acceptSellDeposit(data, orderId) {
    const wallet = await this.ensureWallet();
    if (!(await this.ensureOpeningBalance())) {
      throw new Error('ESCROW_ACCOUNT_NOT_READY' +
        (this.lastOpeningError ? ': ' + this.lastOpeningError : ''));
    }
    const deposit = data && data.deposit;
    if (!deposit || !deposit.payment || !deposit.auth) throw new Error('SIGNED_DEPOSIT_REQUIRED');
    if (!verifySignedPayment(deposit)) throw new Error('INVALID_DEPOSIT_SIGNATURE');
    if (deposit.from !== data.userId || deposit.payment.from !== data.userId) throw new Error('DEPOSIT_SENDER_MISMATCH');
    if (deposit.payment.to !== wallet.address) throw new Error('DEPOSIT_WRONG_ADDRESS');

    const required = parseUnits(data.baseQty, 'baseQty');
    const paid = parseUnits(deposit.payment.amount, 'deposit amount');
    if (paid !== required) throw new Error('DEPOSIT_AMOUNT_MISMATCH');

    const tx = deposit.auth.tx;
    const prior = await this.query(
      'SELECT tedStatus,tedOrderId FROM tblmrkEscrowDeposit WHERE tedTx=? LIMIT 1', [tx]
    );
    if (prior.length) {
      const row = prior[0];
      if (row.tedStatus !== 'confirmed') throw new Error('DEPOSIT_' + String(row.tedStatus).toUpperCase());
      if (row.tedOrderId) throw new Error('DEPOSIT_ALREADY_USED');
      const ordered = await this.query(
        'SELECT msorTranId FROM tblmrkSellOrder WHERE msorEscrowTx=? LIMIT 1', [tx]
      );
      if (ordered.length) {
        try {
          const repaired = await this.query(
            `UPDATE tblmrkEscrowDeposit SET tedOrderId=?, tedUpdatedAt=?
             WHERE tedTx=? AND tedOrderId IS NULL`,
            [uuidFromBin(ordered[0].msorTranId), Date.now(), tx]
          );
          if (repaired && Number(repaired.affectedRows) === 1) {
            console.log('acceptSellDeposit():: repaired missing tedOrderId for', tx);
          }
        }
        catch (err) {
          console.log('acceptSellDeposit():: deposit claim repair:', err.message);
        }
        throw new Error('DEPOSIT_ALREADY_USED');
      }
      const claim = await this.query(
        `UPDATE tblmrkEscrowDeposit SET tedOrderId=?, tedUpdatedAt=?
         WHERE tedTx=? AND tedStatus='confirmed' AND tedOrderId IS NULL`,
        [orderId, Date.now(), tx]
      );
      if (!claim || Number(claim.affectedRows) !== 1) throw new Error('DEPOSIT_ALREADY_USED');
      return { tx, confirmed: true, claimed: true };
    }

    const now = Date.now();
    await this.query(
      `INSERT INTO tblmrkEscrowDeposit
         (tedTx,tedFrom,tedTo,tedAmount,tedOrderId,tedStatus,tedCreatedAt,tedUpdatedAt)
       VALUES (?,?,?,?,?,'pending',?,?)`,
      [tx, deposit.payment.from, deposit.payment.to, unitsToString(paid), orderId, now, now]
    );

    let relay;
    try {
      relay = await this.submitPeerPays({
        from: deposit.from,
        payment: deposit.payment,
        auth: deposit.auth,
        status: 0,
        nCopies: 3
      });
    } catch (err) {
      relay = { ok: false, error: err.message };
    }
    if (!relay.ok) {
      const errText = String(relay.error || 'relay failed').slice(0, 250);
      try {
        await this.query(
          `UPDATE tblmrkEscrowDeposit SET tedStatus='failed', tedError=?, tedOrderId=NULL, tedUpdatedAt=? WHERE tedTx=?`,
          [errText, Date.now(), tx]
        );
      } catch (_) {}
      throw new Error('DEPOSIT_RELAY_FAILED: ' + errText);
    }
    await this.query(
      `UPDATE tblmrkEscrowDeposit SET tedStatus='confirmed', tedUpdatedAt=? WHERE tedTx=?`,
      [Date.now(), tx]
    );
    return { tx, confirmed: true, claimed: true };
  }

  // The order could not be created after the deposit was claimed: release the
  // claim so the same signed deposit can be retried.  The SHELLS are already
  // in the escrow wallet and stay there until a sell order is created.
  async releaseDepositClaim(tx, orderId) {
    if (!tx || !orderId) return;
    try {
      const existing = await this.query(
        'SELECT msorTranId FROM tblmrkSellOrder WHERE msorEscrowTx=? LIMIT 1', [tx]
      );
      if (existing.length) {
        console.log('releaseDepositClaim():: order already exists; keeping claim for', orderId);
        return;
      }
      await this.query(
        `UPDATE tblmrkEscrowDeposit SET tedOrderId=NULL, tedUpdatedAt=?
         WHERE tedTx=? AND tedOrderId=?`,
        [Date.now(), tx, orderId]
      );
    } catch (err) {
      console.log('releaseDepositClaim()::', err.message);
    }
  }

  async refundSell(order) {
    if (!order || !order.msorEscrowTx) return { ok: true, skipped: true };
    const remaining = orderAmount(order, 'sell') - orderFilled(order, 'sell');
    if (remaining <= 0n) return { ok: true, skipped: true };
    return await this.payout('cancel:' + order.msorTranId, 'refund', order.msorUID, remaining);
  }

  async releaseFill(fill, buyerUid, sellEscrowTx) {
    if (!sellEscrowTx) return { ok: true, skipped: true };
    if (!buyerUid) return { ok: false, error: 'NO_BUYER' };
    const amount = parseUnits(fill.baseAmt, 'baseAmt');
    if (amount <= 0n) return { ok: true, skipped: true };
    return await this.payout('fill:' + fill.buyId + ':' + fill.sellId, 'fill', buyerUid, amount);
  }

  // ------------------------------------------------------------------
  // Network handlers
  // ------------------------------------------------------------------
  async handleRpc(remIp, j) {
    if (!j || !j.req) return false;
    try {
      switch (j.req) {
        case 'btraderEscrowStore': {
          const key = ec.keyFromPrivate(j.privateKey, 'hex');
          const publicKey = key.getPublic('hex');
          if (j.publicKey && publicKey !== j.publicKey) throw new Error('public key mismatch');
          if (addressFromPublicKey(publicKey) !== j.address) throw new Error('address mismatch');
          const secret = this.encryptCustodySecret(j.address, j.privateKey, j.mnemonic || '');
          await this.query(
            `INSERT INTO tblmrkEscrowCustody (tecID,tecAddress,tecSecret,tecStoredAt)
             VALUES (1,?,?,?)
             ON DUPLICATE KEY UPDATE
               tecAddress=VALUES(tecAddress), tecSecret=VALUES(tecSecret), tecStoredAt=VALUES(tecStoredAt)`,
            [j.address, secret, Date.now()]
          );
          this.holding = { address: j.address, privateKey: j.privateKey, mnemonic: j.mnemonic || '' };
          this.net.sendReply(remIp, { reqId: j.reqId, response: 'btraderEscrowStoreResult', result: 'OK' });
          return true;
        }
        case 'btraderEscrowSign': {
          if (!this.holding || this.holding.address !== j.address || !j.payment || j.payment.from !== j.address) {
            this.net.sendReply(remIp, { reqId: j.reqId, response: 'btraderEscrowSignResult', result: 'FAIL' });
            return true;
          }
          const auth = signPayment(j.payment, this.holding.privateKey);
          this.net.sendReply(remIp, {
            reqId: j.reqId, response: 'btraderEscrowSignResult', result: 'OK',
            tx: auth.tx, signature: auth.signature
          });
          return true;
        }
        case 'btraderEscrowAudit': {
          if (!this.holding || this.holding.address !== j.address) {
            this.net.sendReply(remIp, { reqId: j.reqId, response: 'btraderEscrowAuditResult', result: 'FAIL' });
            return true;
          }
          const key = ec.keyFromPrivate(this.holding.privateKey, 'hex');
          const signature = key.sign(sha256(String(j.nonce || '')), 'base64').toDER('hex');
          this.net.sendReply(remIp, {
            reqId: j.reqId, response: 'btraderEscrowAuditResult', result: 'OK',
            address: this.holding.address, signature
          });
          return true;
        }
        case 'btraderEscrowDrop': {
          await this.query('DELETE FROM tblmrkEscrowCustody WHERE tecID=1 AND tecAddress=?', [j.address]);
          if (this.holding && this.holding.address === j.address) this.holding = null;
          this.net.sendReply(remIp, { reqId: j.reqId, response: 'btraderEscrowDropResult', result: 'OK' });
          return true;
        }
        case 'btraderEscrowInfo': {
          this.net.sendReply(remIp, {
            reqId: j.reqId, response: 'btraderEscrowInfoResult',
            result: this.wallet ? 'OK' : 'FAIL', wallet: this.wallet
          });
          return true;
        }
        default:
          return false;
      }
    } catch (err) {
      console.log('BTraderEscrow.handleRpc()::', j.req, err.message);
      try { this.net.sendReply(remIp, { reqId: j.reqId, response: (j.req || 'escrow') + 'Result', result: 'FAIL', error: err.message }); } catch (_) {}
      return true;
    }
  }

  async handleOffer(payload) {
    try {
      this.custodyPassphrase(true);
    }
    catch (err) {
      this.net.sendReply(payload.remIp, {
        reqId: payload.reqId, response: 'btraderEscrowOfferResult', result: 'FAIL',
        accept: false, error: err.message
      });
      return true;
    }
    this.net.sendReply(payload.remIp, {
      reqId: payload.reqId, response: 'btraderEscrowOfferResult', result: 'OK', accept: true
    });
    return true;
  }

  async handleLookup(payload) {
    if (!this.wallet) return false;
    this.net.sendReply(payload.remIp, {
      reqId: payload.reqId, response: 'btraderEscrowLookupResult', result: 'OK', wallet: this.wallet
    });
    return true;
  }

  async handleAnnounce(payload) {
    if (!payload || !payload.wallet) return false;
    return await this.adoptWallet(payload.wallet);
  }

  async getInfo() {
    const wallet = await this.ensureWallet();
    return {
      ok: true, result: true,
      address: wallet.address,
      publicKey: wallet.publicKey,
      custodians: wallet.custodians,
      token: 'SHELLS'
    };
  }
}

module.exports = {
  BTraderEscrow,
  CUSTODIAN_COUNT,
  sha256,
  addressFromPublicKey,
  verifySignedPayment,
  buildPayment,
  signPayment,
  makeWallet,
  withTimeout,
  firstValid
};
