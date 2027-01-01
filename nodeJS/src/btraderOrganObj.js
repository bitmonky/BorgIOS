/*
 * Distributed Borg-Trader Organism
 * Core matching + order handling organ
 */

const PtreeReceptor = require('./ptreeReceptorObj');
const {MkyWebConsole}     = require('./networkWebConsole.js');

const db = require('./btraderDB');
const crypto = require('crypto');
const { BTraderEscrow } = require('./btraderEscrow.js');
const {
  parseUnits,
  unitsToString,
  toFixed9,
  mulUnits,
  divUnits,
  samePair,
  orderId,
  orderUid,
  orderPrice,
  orderAmount,
  orderFilled,
  sortBuys,
  sortSells,
  publicOrder,
  matchBuyAgainstBook
} = require('./btraderCore.js');

class MsgObj {
  constructor(obj) {
    Object.assign(this, obj);
  }
}

function toMySQLDate(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Convert UUID string (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)
 * into a 16-byte Buffer for MySQL BINARY(16)
 */

function uuidToBin(uuid) {
  const hex = uuid.replace(/-/g, '');
  return Buffer.from(hex, 'hex');
}

/**
 * Convert 16-byte Buffer from MySQL BINARY(16)
 * back into canonical UUID string
 */
function binToUuid(buffer) {
  const hex = buffer.toString('hex');

  return (
    hex.substring(0, 8) + '-' +
    hex.substring(8, 12) + '-' +
    hex.substring(12, 16) + '-' +
    hex.substring(16, 20) + '-' +
    hex.substring(20)
  );
}

/**
 * Generate a crypto-random UUID and return BINARY(16)
 */
function randomUuidBin() {
  return uuidToBin(crypto.randomUUID());
}

function sendJSON(res, status, payload) {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

// PtreeMultiReplyHandler.getReplies() returns an array of reply groups
// ({ reply, nCopies }).  The single-node/root shortcut returns {result:'NOBODY'}.
// Treat a non-empty array of OK replies as delivery success.
function broadcastAccepted(result) {
  if (!result) return false;
  if (Array.isArray(result)) {
    return result.some((group) => group && group.reply && group.reply.result === 'OK');
  }
  return result.result === 'OK' || result.result === 'NOBODY';
}

// ---------------------------------------------------------
// Organism Object
// ---------------------------------------------------------
class BTraderOrganObj {
  constructor(peerTree, reset) {
    this.reset     = reset;
    this.isRoot    = null;
    this.status    = 'starting';
    this.net       = peerTree;
    this.wcon      = new MkyWebConsole(this.net,null,this, process.title);

    this.net.DStream.attachCell(this);

    this.receptor  = null;
    this.db        = db.getConnection();
    this.buys      = [];
    this.sells     = [];
    this.ordBookStatus = 'startup';
    this.ordBookReady = this.ordBookStart();
    this.escrow    = new BTraderEscrow(this);
    this.escrow.init().catch((err) => console.log('BTraderEscrow.init():: ', err.message));
    this._orderLocks = new Map();
    //setTimeout(()=> {this.testSendFile();},10*1000);
  }

  attachReceptor(inReceptor) {
    this.receptor = inReceptor;
  }
  query(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.db.query(sql, params, (err, rows) => err ? reject(err) : resolve(rows));
    });
  }
  async _withOrderLock(key, fn) {
    if (!this._orderLocks) this._orderLocks = new Map();
    const previous = this._orderLocks.get(key) || Promise.resolve();
    let release;
    const current = previous.catch(() => {}).then(() => new Promise((resolve) => { release = resolve; }));
    this._orderLocks.set(key, current);
    await previous.catch(() => {});
    try {
      return await fn();
    }
    finally {
      release();
      if (this._orderLocks.get(key) === current) this._orderLocks.delete(key);
    }
  }
  async loadOrderBookFromSQL() {
    const [buys, sells] = await Promise.all([
      this.query(`
        SELECT mborID,mborTranId,mborUID,mborToken,mborCurrency,mborMax,mborAmt,mborFillAmt,mborFilled
        FROM tblmrkBuyOrder
        WHERE mborFilled IS NULL AND mborTradeCanceled IS NULL
        ORDER BY mborID ASC
      `),
      this.query(`
        SELECT msorID,msorTranId,msorUID,msorToken,msorCurrency,msorMin,msorAmtGP,msorAllocated,msorFilled,msorEscrowTx
        FROM tblmrkSellOrder
        WHERE msorFilled IS NULL AND msorTradeCanceled IS NULL
        ORDER BY msorID ASC
      `)
    ]);

    this.buys = buys.map((buy) => ({
      ...buy,
      mborTranId : binToUuid(buy.mborTranId),
      mborMax    : toFixed9(buy.mborMax, 'buy price'),
      mborAmt    : toFixed9(buy.mborAmt, 'buy amount'),
      mborFillAmt: toFixed9(buy.mborFillAmt || '0', 'buy filled amount'),
      mborCurrency: buy.mborCurrency || ''
    }));
    this.sells = sells.map((sell) => ({
      ...sell,
      msorTranId : binToUuid(sell.msorTranId),
      msorMin    : toFixed9(sell.msorMin, 'sell price'),
      msorAmtGP  : toFixed9(sell.msorAmtGP, 'sell amount'),
      msorAllocated: toFixed9(sell.msorAllocated || '0', 'sell filled amount'),
      msorCurrency: sell.msorCurrency || '',
      msorEscrowTx: sell.msorEscrowTx || null
    }));
    console.log(`loadOrderBookFromSQL():: loaded ${this.buys.length} buys and ${this.sells.length} sells`);
  }
  async ordBookStart(){
    console.log(`BTraderOrganObj.ordBookStart():: starting`);
    try {
      await this.loadOrderBookFromSQL();
      this.ordBookStatus = 'ready';
      return true;
    }
    catch (err) {
      console.error('ordBookStart():: unable to load order book:', err);
      this.ordBookStatus = 'error';
      return false;
    }
  }
  async waitUntilReady() {
    if (this.ordBookReady) await this.ordBookReady;
    if (this.ordBookStatus !== 'ready') throw new Error('Order book is not ready');
  }
  applyOrderBookSnapshot(snapshot) {

    // Replace local state
    this.buys        = snapshot.buys  || [];
    this.sells       = snapshot.sells || [];
    this.fills       = snapshot.fills || [];
    this.lastMatchId = snapshot.lastMatchId || 0;

    this.ordBookStatus = 'ready';   // safe to match again
    return true;
  }
  // ---------------------------------------------------------
  // Broadcast handler (future: market events)
  // ---------------------------------------------------------
  async handleBCast(j) {
    const m = j.msg || j;
    const remIp = j.remIp;
    const payload = { ...m, remIp, reqId: j.reqId || m.reqId };
    console.log('handleBCast():: j',j);
    switch (m.req) {
      case 'sendNodeList':
        return this.doPow(m, remIp);
      
      case 'stopNodeGenIP':
        return this.doPowStop(remIp);

      case 'placeBuyOrder':
        return await this.handlePlaceBuy(remIp, payload);

      case 'placeSellOrder':
        return await this.handlePlaceSell(remIp, payload);

      case 'matchNow':
        return await this.matchNow(m.token, m.currency);

      case 'applyMatchResults':
        return await this.handleApplyMatchResults(remIp, payload);

      case 'cancelOrder':
        return await this.handleCancelOrderBCast(remIp, payload);

      case 'btraderEscrowOffer':
        return await this.escrow.handleOffer(payload);

      case 'btraderEscrowLookup':
        return await this.escrow.handleLookup(payload);

      case 'btraderEscrowAnnounce':
        return await this.escrow.handleAnnounce(payload);

      default:
        return false;
    }
  }

  // ---------------------------------------------------------
  // P2P RPC handler
  // ---------------------------------------------------------
  async handleReq(remIp, j) {
    switch (j.req) {
      case 'getOrderBookSnapshot':
        return this.getOrderBookSnapshot(remIp, j);

      case 'getFile':
        return this.getFile(j);

      case 'getFileFinal':
        return this.getFileFinal(j);

      default:
        if (this.escrow && await this.escrow.handleRpc(remIp, j)) return true;
        return false;
    }
  }
  async testSendFile(){
    return;
    console.log(`testSendFile():: start`);
    if (this.net.rnet.myIp !== '23.92.26.62'){
      return;
    } 
    console.log(`attaching DStreamMgr`);
    this.net.DStream.attachCell(this);
    const msg = {
      req      : 'getFile',
      response : 'getFileResult',
      filename : '/mkyDoge/dogecoin-1.14.5-x86_64-linux-gnu.tar.gz'
   } 
   let list = ['172.105.15.49','139.177.195.184','172.105.110.34','172.105.106.134', '172.105.22.200','172.105.98.225'];
   //let list = ['172.105.98.225'];

   for (let ip of list) {
     this.net.DStream.sendMsg(new MsgObj(msg), ip,'file',35)
    .then(res => {
        if (res && res.result === 'STREAM_META_ACK') {
          console.log(`File ${msg.filename} sent to ${ip}`);
        } else {
          console.log(`FAILED sending ${msg.filename} to ${ip}`, res);
        }
      })
      .catch(err => {
        console.log(`ERROR sending ${msg.filename} to ${ip}`, err);
      });
    }
  }
/*
   let list = ['172.105.106.134','172.105.22.200']   
   let doSend = await this.net.DStream.sendMsg(msg,'172.105.106.134');
   if (doSend.result === 'STREAM_META_ACK'){
      console.log(`File : ${msg.filename} sent`);
      return; 
   }
   console.log(`File : ${msg.filename} send FAILED`,doSend);
  }
*/
  getFile(j){
    console.log(`btrader.getFile:: file retrieved thx:`,j);
    return true;
  }
  async requestSnapshotFromPeer() {
    return;
    const msg = {
      req      : 'getOrderBookSnapshot',
      response : 'getOrderBookSnapshotResult'
    };

    // Pick any healthy peer
    const peerIp = this.net.getRandomPeerIp();

    return await this.net.reqReply.waitForReply(peerIp, msg);
  }
  getOrderBookSnapshot(remIp,j) {

    const snapshot = {
      buys:  this.buys,
      sells: this.sells,
      fills: this.fills,                   
      lastMatchId: this.lastMatchId || 0
    };

    const reply = {
      reqId: j.reqId,
      response: 'getOrderBookSnapshotResult',
      result: 'OK',
      snapshot
    };

    this.net.sendReply(remIp, reply);
    return true;
  }
  // ---------------------------------------------------------
  // BUY ORDER
  // ---------------------------------------------------------
  async doHandlePlaceBuy(j){
    try {
      await this.waitUntilReady();
      const { userId, token, currency, maxPrice, quoteAmt } = j.data || {};
      if (!userId || !token || !currency) throw new Error('userId, token and currency are required');

      const priceUnits = parseUnits(maxPrice, 'maxPrice');
      if (priceUnits <= 0n) throw new Error('maxPrice must be greater than zero');

      // `baseQty` is the canonical field.  Keep accepting quoteAmt from older
      // clients and derive the base quantity at the limit price.
      let baseUnits = j.data.baseQty !== undefined
        ? parseUnits(j.data.baseQty, 'baseQty')
        : divUnits(parseUnits(quoteAmt, 'quoteAmt'), priceUnits);
      if (baseUnits <= 0n) throw new Error('baseQty must be greater than zero');

      const order = {
        mborTranId   : crypto.randomUUID(),
        mborUID      : userId,
        mborToken    : token,
        mborCurrency : currency,
        mborMax      : unitsToString(priceUnits),
        mborAmt      : unitsToString(baseUnits),
        mborFillAmt  : '0.000000000',
        mborFilled   : null
      };
      const msg = {
        req      : 'placeBuyOrder',
        response : 'placeBuyOrderResult',
        order
      };
      console.log(`doHandlePlaceBuy():: bcasting: `, msg);

      const doTry = await this.net.bcastMgr.getReplies(msg);
      if (!broadcastAccepted(doTry)) {
        return { ok: false, error: 'ORDER_BROADCAST_FAILED' };
      }

      const local = await this.handlePlaceBuy('localhost', msg);
      if (!local || local.result !== 'OK') {
        return { ok: false, error: (local && local.error) || 'SQL_INSERT_FAILED' };
      }

      await this.matchNow(token, currency, true);
      return { ok: true, result: true, orderId: order.mborTranId };
    }
    catch (err) {
      console.error('doHandlePlaceBuy():: ', err);
      return { ok: false, result: false, error: err.message };
    }
  }
  async handlePlaceBuy(remIp, j) {
    const order = j && j.order;
    if (!order || !order.mborTranId) return await this._handlePlaceBuy(remIp, j);
    return await this._withOrderLock('buy:' + order.mborTranId,
      () => this._handlePlaceBuy(remIp, j));
  }
  async _handlePlaceBuy(remIp, j) {
    const o = j.order;
    const reqId = j.reqId || (j.msg && j.msg.reqId);

    // The sender's own bcast echo and doHandlePlaceBuy()'s explicit local
    // insert both reach this method.  Treat the second one as an idempotent
    // acknowledgement instead of creating a duplicate order.
    const existing = this.buys.find((buy) => buy.mborTranId === o.mborTranId);
    if (existing) {
      if (remIp !== 'localhost') {
        this.net.sendReply(remIp, {
          reqId,
          response: 'placeBuyOrderResult',
          result: 'OK',
          jsonResData: { orderId: o.mborTranId }
        });
      }
      return remIp === 'localhost' ? { result: 'OK', orderId: o.mborTranId } : true;
    }

    // 1. Insert into SQL (with error handling)
    const sql = `
      INSERT INTO tblmrkBuyOrder
        (mborTranId,mborUID,mborToken,mborCurrency,mborMax,mborAmt,mborDate,mborFillAmt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

    const params = [
      uuidToBin(o.mborTranId),
      o.mborUID,
      o.mborToken,
      o.mborCurrency,
      toFixed9(o.mborMax, 'buy price'),
      toFixed9(o.mborAmt, 'buy amount'),
      toMySQLDate(Date.now()),
      toFixed9(o.mborFillAmt || '0', 'buy filled amount')
    ];
    console.log(`handlePlaceBuy():: `,sql,params);
    let insertId = null;

    try {
      insertId = await new Promise((resolve, reject) => {
        this.db.query(sql, params, (err, result) => {
          if (err) return reject(err);
          resolve(result.insertId);
        });
      });
    } 
    catch (err) {
      console.error("SQL ERROR (Buy Insert):", err);

      // Remote peer → send FAIL reply
      if (remIp !== 'localhost') {
        const reply = {
          reqId,
          response: 'placeBuyOrderResult',
          result: 'FAIL',
          error: 'SQL_INSERT_FAILED'
        };
        this.net.sendReply(remIp, reply);
      }
      return { result: 'FAIL', error: 'SQL_INSERT_FAILED' };
    }

    // 2. SQL succeeded → update order ID
    o.mborID = insertId;

    // 3. Update in-memory order book
    this.buys.push({
      ...o,
      mborMax    : toFixed9(o.mborMax, 'buy price'),
      mborAmt    : toFixed9(o.mborAmt, 'buy amount'),
      mborFillAmt: toFixed9(o.mborFillAmt || '0', 'buy filled amount'),
      mborCurrency: o.mborCurrency || ''
    });

    // 4. Local initiator does not send reply
    if (remIp === 'localhost') {
      return { result: 'OK', orderId: o.mborTranId };
    }

    // Remote peer → send success reply
    const reply = {
      reqId,
      response: 'placeBuyOrderResult',
      result: 'OK',
      jsonResData: { orderId: o.mborTranId }
    };

    this.net.sendReply(remIp, reply);
    return true;
  }

  // ---------------------------------------------------------
  // SELL ORDER
  // ---------------------------------------------------------
  async doHandlePlaceSell(j) {
    let deposit = null;
    let orderId = null;
    let orderInserted = false;
    try {
      await this.waitUntilReady();
      const { userId, token, currency, minPrice, baseQty } = j.data || {};
      if (!userId || !token || !currency) throw new Error('userId, token and currency are required');

      const priceUnits = parseUnits(minPrice, 'minPrice');
      const baseUnits  = parseUnits(baseQty, 'baseQty');
      if (priceUnits <= 0n) throw new Error('minPrice must be greater than zero');
      if (baseUnits <= 0n) throw new Error('baseQty must be greater than zero');

      // A sell order is only accepted once the seller's signed SHELLS deposit
      // has been verified, relayed to peerPays, and confirmed there.  The
      // deposit is claimed for this order UUID before the order is broadcast.
      orderId = crypto.randomUUID();
      try {
        deposit = await this.escrow.acceptSellDeposit(j.data, orderId);
      }
      catch (err) {
        return { ok: false, result: false, error: err.message };
      }

      const order = {
        msorTranId    : orderId,
        msorUID       : userId,
        msorToken     : token,
        msorCurrency  : currency,
        msorMin       : unitsToString(priceUnits),
        msorAmtGP     : unitsToString(baseUnits),
        msorAllocated : '0.000000000',
        msorFilled    : null,
        msorEscrowTx  : deposit.tx
      };
      const msg = {
        req      : 'placeSellOrder',
        response : 'placeSellOrderResult',
        order
      };

      const doTry = await this.net.bcastMgr.getReplies(msg);
      if (!broadcastAccepted(doTry)) {
        await this.escrow.releaseDepositClaim(deposit.tx, orderId);
        return { ok: false, error: 'ORDER_BROADCAST_FAILED' };
      }

      const local = await this.handlePlaceSell('localhost', msg);
      if (!local || local.result !== 'OK') {
        await this.escrow.releaseDepositClaim(deposit.tx, orderId);
        return { ok: false, error: (local && local.error) || 'SQL_INSERT_FAILED' };
      }
      orderInserted = true;
      await this.matchNow(token, currency, true);
      return { ok: true, result: true, orderId: order.msorTranId };
    }
    catch (err) {
      if (deposit && orderId && !orderInserted) {
        await this.escrow.releaseDepositClaim(deposit.tx, orderId).catch(() => {});
      }
      console.error('doHandlePlaceSell():: ', err);
      return { ok: false, result: false, error: err.message };
    }
  }
  async handlePlaceSell(remIp, j) {
    const order = j && j.order;
    if (!order || !order.msorTranId) return await this._handlePlaceSell(remIp, j);
    return await this._withOrderLock('sell:' + order.msorTranId,
      () => this._handlePlaceSell(remIp, j));
  }
  async _handlePlaceSell(remIp, j) {
    const o = j.order;
    const reqId = j.reqId || (j.msg && j.msg.reqId);

    // Own-broadcast echo and the initiator's explicit local insert both reach
    // here.  A retry/echo for the same order must acknowledge, not insert twice
    // or release the escrow claim.
    const existing = this.sells.find((sell) => sell.msorTranId === o.msorTranId);
    if (existing) {
      if (remIp !== 'localhost') {
        this.net.sendReply(remIp, {
          reqId,
          response: 'placeSellOrderResult',
          result: 'OK',
          jsonResData: { orderId: o.msorTranId }
        });
      }
      return remIp === 'localhost' ? { result: 'OK', orderId: o.msorTranId } : true;
    }

    // 1. Insert into SQL (with error handling)
    const sql = `
      INSERT INTO tblmrkSellOrder
        (msorTranId,msorUID,msorToken,msorCurrency,msorMin,msorAmtGP,msorAllocated,msorDate,msorEscrowTx)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    const params = [
      uuidToBin(o.msorTranId),
      o.msorUID,
      o.msorToken,
      o.msorCurrency,
      toFixed9(o.msorMin, 'sell price'),
      toFixed9(o.msorAmtGP, 'sell amount'),
      toFixed9(o.msorAllocated || '0', 'sell filled amount'),
      toMySQLDate(Date.now()),
      o.msorEscrowTx || null
    ];

    console.log(`handlePlaceSell():: `,sql,params);

    let insertId = null;

    try {
      insertId = await new Promise((resolve, reject) => {
        this.db.query(sql, params, (err, result) => {
          if (err) return reject(err);
          resolve(result.insertId);
        });
      });
    } 
    catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        console.log('handlePlaceSell():: duplicate order', o.msorTranId);
        if (remIp !== 'localhost') {
          this.net.sendReply(remIp, {
            reqId,
            response: 'placeSellOrderResult',
            result: 'OK',
            jsonResData: { orderId: o.msorTranId }
          });
        }
        return remIp === 'localhost' ? { result: 'OK', orderId: o.msorTranId } : true;
      }
      console.error("SQL ERROR (Sell Insert):", err);

      // Remote peer → send FAIL reply
      if (remIp !== 'localhost') {
        const reply = {
          reqId,
          response: 'placeSellOrderResult',
          result: 'FAIL',
          error: 'SQL_INSERT_FAILED'
        };
        this.net.sendReply(remIp, reply);
      }
      return { result: 'FAIL', error: 'SQL_INSERT_FAILED' };
    }

    // 2. SQL succeeded → update order ID
    o.msorID = insertId;

    // 3. Update in-memory order book
    this.sells.push({
      ...o,
      msorMin       : toFixed9(o.msorMin, 'sell price'),
      msorAmtGP     : toFixed9(o.msorAmtGP, 'sell amount'),
      msorAllocated : toFixed9(o.msorAllocated || '0', 'sell filled amount'),
      msorCurrency  : o.msorCurrency || ''
    });

    // 4. Local initiator does not send reply
    if (remIp === 'localhost') {
      return { result: 'OK', orderId: o.msorTranId };
    }

    // Remote peer → send success reply
    const reply = {
      reqId,
      response: 'placeSellOrderResult',
      result: 'OK',
      jsonResData: { orderId: o.msorTranId }
    };

    this.net.sendReply(remIp, reply);
    return true;
  }

  // ---------------------------------------------------------
  // MATCHING TRIGGER
  // ---------------------------------------------------------
  async matchNow(token = null, currency = null, settle = false) {
    console.log(`matchNow():: Begin`);
    // Prevent matching during rejoin
    await this.waitUntilReady();

    let pairs;
    if (token && currency) {
      pairs = [[token, currency]];
    }
    else {
      const seen = new Set();
      pairs = [];
      for (const buy of this.buys) {
        const key = `${buy.mborToken}\u0000${buy.mborCurrency || ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          pairs.push([buy.mborToken, buy.mborCurrency || '']);
        }
      }
    }

    const allFills = [];
    for (const [pairToken, pairCurrency] of pairs) {
      const buys = sortBuys(this.buys.filter(o => samePair(o, 'buy', pairToken, pairCurrency)));
      let sells = sortSells(this.sells.filter(o => samePair(o, 'sell', pairToken, pairCurrency)));

      for (const buy of buys) {
        if (orderFilled(buy, 'buy') >= orderAmount(buy, 'buy')) continue;
        const result = matchBuyAgainstBook(buy, sells);
        sells = result.updatedSells;
        if (result.fills.length > 0) allFills.push(...result.fills);
      }
    }

    if (allFills.length === 0) return { matched: 0, fills: [] };

    // Remember who receives the base token and whether the resting sell was
    // escrow-funded.  Orders are still in this.buys/this.sells here; the
    // in-memory book is pruned only by applyMatchResultsLocal() below.
    for (const f of allFills) {
      const buy  = this.buys.find((o) => o.mborTranId === f.buyId);
      const sell = this.sells.find((o) => o.msorTranId === f.sellId);
      f.buyerUid     = buy ? buy.mborUID : null;
      f.sellEscrowTx = sell ? (sell.msorEscrowTx || null) : null;
    }

    // Apply fills to SQL + memory
    const ok = await this.applyMatchResultsSQL({ fills: allFills });
    if (!ok) {
      console.error('SQL error applying match results');
      return { matched: 0, fills: [], error: 'SQL_MATCH_FAILED' };
    }

    // Broadcast results to other nodes.  The local database is already the
    // source of truth, so keep the local in-memory book in sync even if a
    // peer acknowledgement is unavailable.
    const msg = {
      req      : 'applyMatchResults',
      response : 'applyMatchResultsResult',
      result   : { fills: allFills }
    };
    try {
      await this.net.bcastMgr.getReplies(msg);
    }
    catch (err) {
      console.error('matchNow():: broadcast failed:', err);
    }
    this.applyMatchResultsLocal(allFills);

    // Release the sold SHELLS from the escrow wallet to each buyer.  Only the
    // node that ran this match releases; peers only apply the fill broadcast.
    // Fills of sells that were not escrow-funded are skipped.
    if (settle && this.escrow) {
      for (const f of allFills) {
        if (!f.sellEscrowTx) continue;
        try {
          const paid = await this.escrow.releaseFill(f, f.buyerUid, f.sellEscrowTx);
          if (!paid.ok) console.log('matchNow():: escrow fill payout failed:', f.sellId, paid.error);
        }
        catch (err) {
          console.log('matchNow():: escrow fill payout error:', err.message);
        }
      }
    }
    return { matched: allFills.length, fills: allFills };
  }
  async handleApplyMatchResults(remIp, j) {
    const result = j.result || (j.msg && j.msg.result);
    const reply = {
      reqId: j.reqId || (j.msg && j.msg.reqId),
      response: 'applyMatchResultsResult',
      result: 'OK'
    };

    // Apply to SQL
    const ok = await this.applyMatchResultsSQL(result);
    if (!ok) {
      reply.result = 'FAIL_MATCH_SQL';
    }
    else {
      // Apply to memory
      this.applyMatchResultsLocal(result);
      if (remIp === 'localhost') return 'OK';
    }

    this.net.sendReply(remIp, reply);
    return true;
  }
  async applyMatchResultsSQL(result) {
    const fills = Array.isArray(result) ? result : (result && result.fills) || [];
    console.log(`applyMatchResultsSQL():: Begin`, fills.length);
    return new Promise((resolve) => {

      let conn = this.db;
      conn.beginTransaction(async (err) => {
          if (err) {
            console.error("BEGIN error:", err);
            return resolve(false);
          }
          try {
            console.log(`applyMatchResultsSQL():: Bigin`, fills.length);
            for (const f of fills) {

              // Fill log insert
              await new Promise((res, rej) => {
                conn.query(
                  `INSERT INTO tblmrkFillsLog
                    (mflgTranId,mflgBTranId,mflgSTranId,mflgPrice,mflgAmtGP,mflgDate,mflgComplete,mflgCurrency,mflgToken,mflgPaymentAmt)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                  [
                    randomUuidBin(),
                    uuidToBin(f.buyId),
                    uuidToBin(f.sellId),
                    f.price,
                    f.baseAmt,
                    new Date(Date.now()),
                    f.buyFilled || null,
                    f.currency || '',
                    f.token || '',
                    f.quoteAmt
                  ],
                  (err) => err ? rej(err) : res()
                );
              });

              // BUY update
              await new Promise((res, rej) => {
                conn.query(`UPDATE tblmrkBuyOrder SET mborFillAmt = mborAmt - ?, mborFilled = ? WHERE mborTranId = ? AND mborTradeCanceled IS NULL`,
                [f.newBuyRemaining, f.buyFilled, uuidToBin(f.buyId) ], (err) => err ? rej(err) : res());
              });

              console.log(`applyMatchResultsSQL():: consolidate fill price for order `,f.buyFilled,f.buyId);

              if (f.buyFilled !== null) {
                console.log(`applyMatchResultsSQL():: consolidate fill price for order `,f.buyFilled,f.buyId);
                await new Promise((res, rej) => {
                  let SQL = `
                  UPDATE tblmrkBuyOrder b
                  JOIN (
                    SELECT mflgBTranId AS buyId,SUM(mflgAmtGP * mflgPrice) / SUM(mflgAmtGP) AS actualPricePaid
                    FROM tblmrkFillsLog
                    WHERE mflgBTranId = ?
                  ) x ON b.mborTranId = x.buyId
                  SET b.mborFillPrice = x.actualPricePaid`;
                  conn.query(SQL,[uuidToBin(f.buyId)], (err) => err ? rej(err) : res());
                  console.log(SQL,f.buyId,uuidToBin(f.buyId));
                });

                await new Promise((res, rej) => {
                  conn.query(`UPDATE tblmrkFillsLog set mflgComplete = ? where mflgBTranId = ? `,
                  [f.buyFilled,uuidToBin(f.buyId)], (err) => err ? rej(err) : res());
                });
              }

              // SELL update
              await new Promise((res, rej) => {
                conn.query(`UPDATE tblmrkSellOrder SET msorFilled = ?, msorAllocated = msorAmtGP - ? WHERE msorTranId = ? AND msorTradeCanceled IS NULL`,
                [f.sellFilled, f.newSellRemaining, uuidToBin(f.sellId) ], (err) => err ? rej(err) : res());
              });


            } // end for each fill

            // If we got here, everything succeeded
            conn.commit((err) => {
              if (err) {
                console.error("COMMIT error:", err);
                return resolve(false);
              }
              resolve(true);
            });

          } catch (err) {
            console.error("MATCH SQL ERROR, ROLLBACK:", err);

            conn.rollback(() => {
              resolve(false);
            });
          }

        }); // beginTransaction
    }); // Promise
  }
  applyMatchResultsLocal(result) {
    const fills = Array.isArray(result) ? result : (result && result.fills) || [];

    for (const f of fills) {

      const buyIndex = this.buys.findIndex(b => b.mborTranId === f.buyId);
      if (buyIndex !== -1) {
        const buy = this.buys[buyIndex];
        const remaining = parseUnits(f.newBuyRemaining, 'remaining buy amount');
        const amount = parseUnits(buy.mborAmt, 'buy amount');
        buy.mborFillAmt = unitsToString(amount - remaining);
        buy.mborFilled  = f.buyFilled;

        // REMOVE BUY IF FILLED
        if (buy.mborFilled !== null || remaining === 0n) {
          this.buys.splice(buyIndex, 1);
        }
      }

      const sellIndex = this.sells.findIndex(s => s.msorTranId === f.sellId);
      if (sellIndex !== -1) {
        const sell = this.sells[sellIndex];
        const remaining = parseUnits(f.newSellRemaining, 'remaining sell amount');
        const amount = parseUnits(sell.msorAmtGP, 'sell amount');
        sell.msorAllocated = unitsToString(amount - remaining);
        sell.msorFilled    = f.sellFilled;

        // REMOVE SELL IF FILLED
        if (sell.msorFilled !== null || remaining === 0n) {
          this.sells.splice(sellIndex, 1);
        }
      }
    }

    console.log(`applyMatchResultsLocal() updated order book`, this.buys, this.sells);
  }

  // ---------------------------------------------------------
  // QUERIES + CANCELLATION
  // ---------------------------------------------------------
  async _lastTradePrice(token, currency) {
    try {
      const rows = await this.query(
        `SELECT mflgPrice FROM tblmrkFillsLog
         WHERE mflgToken = ? AND mflgCurrency = ?
         ORDER BY mflgID DESC LIMIT 1`,
        [token, currency]
      );
      return rows && rows[0] ? toFixed9(rows[0].mflgPrice, 'last price') : '0.000000000';
    }
    catch (err) {
      console.error('_lastTradePrice():: ', err);
      return '0.000000000';
    }
  }
  _orderPairFilter(data) {
    const token = data && data.token ? String(data.token) : '';
    const currency = data && data.currency ? String(data.currency) : '';
    if (!token || !currency) throw new Error('token and currency are required');
    return { token, currency };
  }
  async handleQryOrders(data, res) {
    try {
      await this.waitUntilReady();
      const { token, currency } = this._orderPairFilter(data);
      const buyOrders = sortBuys(this.buys.filter(o => samePair(o, 'buy', token, currency))).map(o => publicOrder(o, 'buy'));
      const sellOrders = sortSells(this.sells.filter(o => samePair(o, 'sell', token, currency))).map(o => publicOrder(o, 'sell'));
      let buyDepth = 0n;
      for (const order of buyOrders) {
        buyDepth += mulUnits(parseUnits(order.remaining), parseUnits(order.price));
      }
      const lastPrice = await this._lastTradePrice(token, currency);
      sendJSON(res, 200, {
        ok: true,
        result: true,
        buyOrders,
        sellOrders,
        lastPrice,
        buyDepth: unitsToString(buyDepth)
      });
    }
    catch (err) {
      console.error('handleQryOrders():: ', err);
      sendJSON(res, 200, { ok: false, result: false, error: err.message });
    }
  }
  async handleQryTrades(data, res) {
    try {
      const { token, currency } = this._orderPairFilter(data);
      let max = Number(data && data.max) || 50;
      if (!Number.isFinite(max) || max < 1) max = 50;
      max = Math.min(200, Math.floor(max));
      const rows = await this.query(
        `SELECT mflgID, mflgPrice, mflgAmtGP,
                UNIX_TIMESTAMP(mflgDate) * 1000 AS mflgTs
         FROM tblmrkFillsLog
         WHERE mflgToken = ? AND mflgCurrency = ?
         ORDER BY mflgID DESC LIMIT ?`,
        [token, currency, max]
      );
      const trades = rows.map(row => {
        const price = parseUnits(row.mflgPrice, 'trade price');
        const amount = parseUnits(row.mflgAmtGP, 'trade amount');
        return {
          id: row.mflgID,
          price: unitsToString(price),
          amount: unitsToString(amount),
          total: unitsToString(mulUnits(amount, price)),
          ts: row.mflgTs === null || row.mflgTs === undefined ? null : Number(row.mflgTs)
        };
      });
      sendJSON(res, 200, { ok: true, result: true, trades });
    }
    catch (err) {
      console.error('handleQryTrades():: ', err);
      sendJSON(res, 200, { ok: false, result: false, error: err.message });
    }
  }
  _requireOwner(j, userId) {
    const address = j && j.borgToken && j.borgToken.Address;
    return !!address && !!userId && address === userId;
  }
  async handleQryMyOrders(j, data, res) {
    try {
      await this.waitUntilReady();
      const { token, currency } = this._orderPairFilter(data);
      const userId = data && data.userId;
      if (!this._requireOwner(j, userId)) {
        return sendJSON(res, 403, { ok: false, result: false, error: 'userId does not match authenticated wallet' });
      }
      const buyOrders = sortBuys(
        this.buys.filter(o => samePair(o, 'buy', token, currency) && orderUid(o, 'buy') === userId)
      ).map(o => publicOrder(o, 'buy'));
      const sellOrders = sortSells(
        this.sells.filter(o => samePair(o, 'sell', token, currency) && orderUid(o, 'sell') === userId)
      ).map(o => publicOrder(o, 'sell'));
      sendJSON(res, 200, { ok: true, result: true, buyOrders, sellOrders });
    }
    catch (err) {
      console.error('handleQryMyOrders():: ', err);
      sendJSON(res, 200, { ok: false, result: false, error: err.message });
    }
  }
  _findOwnedOpenOrder(data) {
    const { token, currency } = this._orderPairFilter(data);
    const userId = data && data.userId;
    const wantedId = data && data.orderId;
    const side = data && (data.side === 'buy' || data.side === 'sell') ? data.side : null;
    if (side !== 'sell') {
      const index = this.buys.findIndex(o =>
        o.mborTranId === wantedId && o.mborUID === userId && samePair(o, 'buy', token, currency)
      );
      if (index !== -1) return { side: 'buy', index, order: this.buys[index] };
    }
    if (side !== 'buy') {
      const index = this.sells.findIndex(o =>
        o.msorTranId === wantedId && o.msorUID === userId && samePair(o, 'sell', token, currency)
      );
      if (index !== -1) return { side: 'sell', index, order: this.sells[index] };
    }
    return null;
  }
  async _loadCancelledOrder(data) {
    const { token, currency } = this._orderPairFilter(data);
    const userId = data && data.userId;
    const orderId = data && data.orderId;
    if (!userId || !orderId) return null;
    const sides = data.side === 'buy' ? ['buy'] : (data.side === 'sell' ? ['sell'] : ['buy', 'sell']);

    for (const side of sides) {
      if (side === 'buy') {
        const rows = await this.query(
          `SELECT mborID,mborTranId,mborUID,mborToken,mborCurrency,mborMax,mborAmt,mborFillAmt,mborFilled,mborTradeCanceled
           FROM tblmrkBuyOrder
           WHERE mborTranId=? AND mborUID=? AND mborTradeCanceled IS NOT NULL LIMIT 1`,
          [uuidToBin(orderId), userId]
        );
        const row = Array.isArray(rows) && rows[0];
        if (!row) continue;
        if (row.mborToken !== token || (row.mborCurrency || '') !== currency) continue;
        return {
          side: 'buy',
          order: {
            ...row,
            mborTranId : binToUuid(row.mborTranId),
            mborMax    : toFixed9(row.mborMax || '0', 'buy price'),
            mborAmt    : toFixed9(row.mborAmt || '0', 'buy amount'),
            mborFillAmt: toFixed9(row.mborFillAmt || '0', 'buy filled amount'),
            mborCurrency: row.mborCurrency || ''
          }
        };
      }

      const rows = await this.query(
        `SELECT msorID,msorTranId,msorUID,msorToken,msorCurrency,msorMin,msorAmtGP,msorAllocated,msorFilled,msorTradeCanceled,msorEscrowTx
         FROM tblmrkSellOrder
         WHERE msorTranId=? AND msorUID=? AND msorTradeCanceled IS NOT NULL LIMIT 1`,
        [uuidToBin(orderId), userId]
      );
      const row = Array.isArray(rows) && rows[0];
      if (!row) continue;
      if (row.msorToken !== token || (row.msorCurrency || '') !== currency) continue;
      return {
        side: 'sell',
        order: {
          ...row,
          msorTranId : binToUuid(row.msorTranId),
          msorMin    : toFixed9(row.msorMin || '0', 'sell price'),
          msorAmtGP  : toFixed9(row.msorAmtGP || '0', 'sell amount'),
          msorAllocated: toFixed9(row.msorAllocated || '0', 'sell filled amount'),
          msorCurrency: row.msorCurrency || '',
          msorEscrowTx: row.msorEscrowTx || null
        }
      };
    }
    return null;
  }
  async _cancelLocalOrder(data) {
    const orderId = data && data.orderId;
    return await this._withOrderLock('cancel:' + orderId, () => this._cancelLocalOrderLocked(data));
  }
  async _cancelLocalOrderLocked(data) {
    await this.waitUntilReady();
    const { token, currency } = this._orderPairFilter(data);
    const userId = data && data.userId;
    const orderIdToCancel = data && data.orderId;
    if (!userId || !orderIdToCancel) throw new Error('userId and orderId are required');

    const found = this._findOwnedOpenOrder(data);
    if (!found) {
      const prior = await this._loadCancelledOrder(data);
      if (prior) {
        return {
          ok: true, result: true, orderId: orderIdToCancel, side: prior.side,
          token, currency, alreadyCancelled: true, order: prior.order
        };
      }
      return { ok: false, result: false, error: 'Order not found, already closed, or not owned by wallet' };
    }
    const table = found.side === 'buy' ? 'tblmrkBuyOrder' : 'tblmrkSellOrder';
    const idCol = found.side === 'buy' ? 'mborTranId' : 'msorTranId';
    const uidCol = found.side === 'buy' ? 'mborUID' : 'msorUID';
    const filledCol = found.side === 'buy' ? 'mborFilled' : 'msorFilled';
    const canceledCol = found.side === 'buy' ? 'mborTradeCanceled' : 'msorTradeCanceled';
    const result = await this.query(
      `UPDATE ${table} SET ${canceledCol} = ? WHERE ${idCol} = ? AND ${uidCol} = ? AND ${filledCol} IS NULL AND ${canceledCol} IS NULL`,
      [new Date(), uuidToBin(orderIdToCancel), userId]
    );
    if (!result || Number(result.affectedRows) !== 1) {
      const prior = await this._loadCancelledOrder({ ...data, side: found.side });
      if (prior) {
        const list = found.side === 'buy' ? this.buys : this.sells;
        const index = list.findIndex((o) =>
          (found.side === 'buy' ? o.mborTranId : o.msorTranId) === orderIdToCancel);
        if (index !== -1) list.splice(index, 1);
        return {
          ok: true, result: true, orderId: orderIdToCancel, side: found.side,
          token, currency, alreadyCancelled: true, order: prior.order
        };
      }
      return { ok: false, result: false, error: 'Order was already filled or cancelled' };
    }
    if (found.side === 'buy') this.buys.splice(found.index, 1);
    else this.sells.splice(found.index, 1);
    return {
      ok: true, result: true, orderId: orderIdToCancel, side: found.side,
      token, currency, order: found.order
    };
  }
  async doHandleCancelOrder(j, data) {
    await this.waitUntilReady();
    const { token, currency } = this._orderPairFilter(data);
    const userId = data && data.userId;
    if (!this._requireOwner(j, userId)) {
      return { ok: false, result: false, status: 403, error: 'userId does not match authenticated wallet' };
    }
    if (!data || !data.orderId) throw new Error('orderId is required');

    let found = this._findOwnedOpenOrder(data);
    let result = null;
    if (!found) {
      // The initiator's own broadcast echo may have already cancelled and
      // removed the order from the in-memory book.  Recognise that state and
      // continue to the escrow refund instead of returning a generic error.
      const prior = await this._loadCancelledOrder(data);
      if (!prior) {
        return { ok: false, result: false, error: 'Order not found, already closed, or not owned by wallet' };
      }
      found = { side: prior.side, order: prior.order, index: -1 };
      result = {
        ok: true, result: true, orderId: data.orderId, side: found.side,
        token, currency, alreadyCancelled: true, order: prior.order
      };
    }
    else {
      const payload = { userId, orderId: data.orderId, token, currency, side: found.side };
      const msg = { req: 'cancelOrder', response: 'cancelOrderResult', data: payload };
      try {
        await this.net.bcastMgr.getReplies(msg);
      }
      catch (err) {
        console.error('doHandleCancelOrder():: broadcast failed:', err);
      }
      result = await this._cancelLocalOrder(payload);
    }

    // Sell orders hold the seller's SHELLS in the BTrader escrow wallet.
    // Return whatever was not filled to the seller.  Only the node that ran
    // the cancel refunds; peers only apply the cancel broadcast.
    if (result && result.ok && found.side === 'sell' && this.escrow) {
      try {
        result.refund = await this.escrow.refundSell(result.order || found.order);
      }
      catch (err) {
        console.error('doHandleCancelOrder():: escrow refund failed:', err.message);
        result.refund = { ok: false, error: err.message };
      }
      if (!result.refund || result.refund.ok !== true) {
        result.ok = false;
        result.result = false;
        result.error = 'CANCEL_REFUND_FAILED: ' +
          ((result.refund && result.refund.error) || 'escrow refund failed');
      }
    }
    return result;
  }
  async handleCancelOrder(j, data, res) {
    try {
      const result = await this.doHandleCancelOrder(j, data);
      const status = result.status || 200;
      const body = { ...result };
      delete body.status;
      sendJSON(res, status, body);
    }
    catch (err) {
      console.error('handleCancelOrder():: ', err);
      sendJSON(res, 200, { ok: false, result: false, error: err.message });
    }
  }
  async handleCancelOrderBCast(remIp, j) {
    let result;
    try {
      result = await this._cancelLocalOrder(j.data || {});
    }
    catch (err) {
      result = { ok: false, result: false, error: err.message };
    }
    if (remIp !== 'localhost') {
      this.net.sendReply(remIp, {
        reqId: j.reqId || (j.msg && j.msg.reqId),
        response: 'cancelOrderResult',
        result: result.ok ? 'OK' : 'FAIL',
        error: result.error,
        jsonResData: result.ok ? { orderId: result.orderId, side: result.side } : undefined
      });
    }
    return result;
  }
  receptorReqNodeList(j,excludeIps=[],ncopies=3){
    console.log('Send Node List: j,excludeIps=[],ncopies',j,excludeIps=[],ncopies);
    return new Promise( (resolve,reject)=>{
      var mkyReply = null;
      const maxIP = ncopies;
      var   IPs = [];
      const gtime = setTimeout( ()=>{
        console.log('Send Node List Request Timeout:');
        this.net.removeListener('mkyReply', mkyReply);
        resolve(IPs);
      },7*1000);
      const reqId = crypto.randomUUID();
      var req = {
        req    : 'sendNodeList',
        reqId  : reqId,
        nodes  : maxIP,
        xnodes : excludeIps,
        work   : crypto.randomBytes(20).toString('hex')
      }

      this.net.broadcast(req);
      this.net.on('mkyReply', mkyReply = (r)=>{
        if (r.req === 'pNodeListGenIP' && r.reqId === reqId) {
          console.log('mkyReply NodeGen is:',r);
          if (IPs.length < maxIP  && !IPs.includes(r.remIp)) {
            IPs.push(r.remIp);
          }
          else {
            this.receptorReqStopIPGen(req.work);
            clearTimeout(gtime);
            this.net.removeListener('mkyReply', mkyReply);
            resolve(IPs);
          }
        }
      });
    });
  }
  receptorReqStopIPGen(work){
    var req = {
      req : 'stopNodeGenIP',
      work  : work
    }
    this.net.broadcast(req);
  }
  doPowStop(remIp){
    console.log(`doPowStop():: `,remIp);
    this.net.gpow.doStop(remIp);
  }
  doPow(j,remIp){
    console.log(`doPow():: `,remIp);
    if (j.xnodes.includes(this.net.nIp)){
      return;
    }
    this.net.gpow.doPow(2,j.work,remIp,j.reqId);
  }
}

// ---------------------------------------------------------
// Receptor: HTTP API
// ---------------------------------------------------------
class BTraderReceptor extends PtreeReceptor {
  constructor(peerTree, port) {
    super(peerTree, port);
    this.peer = peerTree;
  }

  _walletAddress(j) {
    return j && j.borgToken && j.borgToken.Address;
  }
  async handleReq(j, res) {
    const msg = j.msg || {};
    const data = msg.data || {};
    try {
      switch (msg.req) {
        case 'buy':
          return await this.handleBuy(j, data, res);

        case 'sell':
          return await this.handleSell(j, data, res);

        case 'qryOrders':
          return await this.peer.handleQryOrders(data, res);

        case 'qryTrades':
          return await this.peer.handleQryTrades(data, res);

        case 'qryMyOrders':
          return await this.peer.handleQryMyOrders(j, data, res);

        case 'cancelOrder':
          return await this.peer.handleCancelOrder(j, data, res);

        case 'match':
          return await this.handleMatch(data, res);

        case 'escrowInfo': {
          if (!this.peer.escrow) return sendJSON(res, 503, { ok: false, result: false, error: 'Escrow not available' });
          try {
            const info = await this.peer.escrow.getInfo();
            return sendJSON(res, 200, { ok: true, result: true, ...info });
          }
          catch (err) {
            return sendJSON(res, 200, { ok: false, result: false, error: err.message });
          }
        }

        default:
          return sendJSON(res, 404, { ok: false, result: false, error: 'Unknown request' });
      }
    }
    catch (err) {
      console.error('BTraderReceptor.handleReq():: ', err);
      return sendJSON(res, 200, { ok: false, result: false, error: err.message });
    }
  }

  async handleBuy(j, data, res) {
    if (!data.userId || data.userId !== this._walletAddress(j)) {
      return sendJSON(res, 403, { ok: false, result: false, error: 'userId does not match authenticated wallet' });
    }
    const result = await this.peer.doHandlePlaceBuy({
      req: 'placeBuyOrder',
      data
    });
    return sendJSON(res, 200, result);
  }

  async handleSell(j, data, res) {
    if (!data.userId || data.userId !== this._walletAddress(j)) {
      return sendJSON(res, 403, { ok: false, result: false, error: 'userId does not match authenticated wallet' });
    }
    const result = await this.peer.doHandlePlaceSell({
      req: 'placeSellOrder',
      data
    });
    return sendJSON(res, 200, result);
  }

  async handleMatch(data, res) {
    const result = await this.peer.matchNow(data.token, data.currency, true);
    if (result && result.error) {
      return sendJSON(res, 200, { ok: false, result: false, error: result.error });
    }
    return sendJSON(res, 200, { ok: true, result: true, ...(result || {}) });
  }
}

module.exports.BTraderOrganObj = BTraderOrganObj;
module.exports.BTraderReceptor = BTraderReceptor;
