'use strict';

const fs = require('fs');
const mysql = require('mysql2/promise');
const {
  applyLedgerRecord,
  dogeToFixed8
} = require('./borgDogeCore.js');

const DB_CONFIG_PATH = process.env.BORGDOGE_DB_CONFIG || 'borgdogedbconf';
const HEARTBEAT_INTERVAL_MS = 3000;

let pool = null;
let heartbeatInterval = null;
let heartbeatInFlight = false;

function getPool() {
  if (pool) return pool;
  let conf;
  try {
    conf = JSON.parse(fs.readFileSync(DB_CONFIG_PATH, 'utf8'));
  }
  catch (err) {
    throw new Error(`Unable to load borgDoge database config from ${DB_CONFIG_PATH}: ${err.message}`);
  }
  pool = mysql.createPool({
    host: conf.host || '127.0.0.1',
    port: conf.port ? Number(conf.port) : 3306,
    user: conf.user,
    password: conf.pass || conf.password,
    database: conf.database || 'borgDoge',
    waitForConnections: true,
    connectionLimit: Number(conf.connectionLimit) || 10,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true
  });
  startHeartbeat();
  return pool;
}

function startHeartbeat() {
  if (heartbeatInterval) return;
  heartbeatInterval = setInterval(async () => {
    if (!pool || heartbeatInFlight) return;
    heartbeatInFlight = true;
    try {
      await pool.query('SELECT 1');
    }
    catch (err) {
      console.error('BORG:DOGE:Heartbeat failed:', err.code || err.message);
    }
    finally {
      heartbeatInFlight = false;
    }
  }, HEARTBEAT_INTERVAL_MS);
  if (heartbeatInterval.unref) heartbeatInterval.unref();
}

async function query(sql, params = []) {
  const [rows] = await getPool().query(sql, params);
  return rows;
}

async function transaction(fn) {
  const connection = await getPool().getConnection();
  const tx = {
    query: async (sql, params = []) => {
      const [rows] = await connection.query(sql, params);
      return rows;
    }
  };
  try {
    await connection.beginTransaction();
    const result = await fn(tx);
    await connection.commit();
    return result;
  }
  catch (err) {
    try { await connection.rollback(); } catch (_) {}
    throw err;
  }
  finally {
    connection.release();
  }
}

async function close() {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
  if (pool) {
    const oldPool = pool;
    pool = null;
    await oldPool.end();
  }
}

class BorgDogeStore {
  constructor(db = null) {
    this.db = db || module.exports;
  }

  _mapRow(row) {
    if (!row) return null;
    return {
      borgMUID: row.dgaMUID,
      dogeNID: row.dgaDogeNID,
      dogeAddress: row.dgaDogeAddress,
      nodeIp: row.dgaNodeIp || '',
      openTx: row.dgaOpenTx,
      lastTx: row.dgaLastTx,
      seq: Number(row.dgaSeq),
      available: dogeToFixed8(row.dgaAvailable, 'available balance'),
      reserved: dogeToFixed8(row.dgaReserved, 'reserved balance'),
      status: row.dgaStatus || 'active',
      createdAt: Number(row.dgaCreatedAt),
      updatedAt: Number(row.dgaUpdatedAt)
    };
  }

  async getAccount(muid) {
    const rows = await this.db.query(
      `SELECT dgaMUID,dgaDogeNID,dgaDogeAddress,dgaNodeIp,dgaOpenTx,dgaLastTx,
              dgaSeq,dgaAvailable,dgaReserved,dgaStatus,dgaCreatedAt,dgaUpdatedAt
       FROM tblDogeAccount WHERE dgaMUID = ? LIMIT 1`,
      [muid]
    );
    return rows && rows[0] ? this._mapRow(rows[0]) : null;
  }

  // Cache an account snapshot learned from another ledger node.  This never
  // overwrites a local record and is used for read-only lookup/balance queries.
  async saveRemoteAccount(account) {
    if (!account || !account.borgMUID) return null;
    await this.db.query(
      `INSERT IGNORE INTO tblDogeAccount
         (dgaMUID,dgaDogeNID,dgaDogeAddress,dgaNodeIp,dgaOpenTx,dgaLastTx,dgaSeq,
          dgaAvailable,dgaReserved,dgaStatus,dgaCreatedAt,dgaUpdatedAt)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        account.borgMUID,
        account.dogeNID,
        account.dogeAddress,
        account.nodeIp || '',
        account.openTx,
        account.lastTx,
        Number(account.seq) || 0,
        dogeToFixed8(account.available || '0'),
        dogeToFixed8(account.reserved || '0'),
        account.status || 'active',
        Number(account.createdAt) || 0,
        Number(account.updatedAt) || 0
      ]
    );
    return await this.getAccount(account.borgMUID);
  }

  async applyRecord(record) {
    return await this.db.transaction(async (tx) => {
      const rows = await tx.query(
        `SELECT dgaMUID,dgaDogeNID,dgaDogeAddress,dgaNodeIp,dgaOpenTx,dgaLastTx,
                dgaSeq,dgaAvailable,dgaReserved,dgaStatus,dgaCreatedAt,dgaUpdatedAt
         FROM tblDogeAccount WHERE dgaMUID = ? FOR UPDATE`,
        [record.borgMUID]
      );
      const existing = rows && rows[0] ? this._mapRow(rows[0]) : null;

      if (existing && existing.lastTx === record.txId) {
        return { status: 'duplicate', account: existing };
      }
      const seen = await tx.query(
        'SELECT dltTxId FROM tblDogeLedgerTx WHERE dltTxId = ? LIMIT 1',
        [record.txId]
      );
      if (seen && seen.length) return { status: 'duplicate', account: existing };

      const refSeen = await tx.query(
        'SELECT dltTxId FROM tblDogeLedgerTx WHERE dltType = ? AND dltRef = ? LIMIT 1',
        [record.type, record.ref]
      );
      if (refSeen && refSeen.length) {
        return { status: 'error', error: 'ledger ref already used', account: existing };
      }

      let updated;
      try {
        updated = applyLedgerRecord(existing, record);
      }
      catch (err) {
        return { status: 'error', error: err.message, account: existing };
      }

      await tx.query(
        `INSERT INTO tblDogeLedgerTx
           (dltTxId,dltType,dltMUID,dltDogeNID,dltDogeAddress,dltNodeIp,dltAmount,dltFee,
            dltRef,dltSeq,dltPrevTx,dltAvailableAfter,dltReservedAfter,dltStatus,dltOriginSig,dltCreatedAt)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          record.txId,
          record.type,
          record.borgMUID,
          record.dogeNID,
          record.dogeAddress,
          record.nodeIp || null,
          dogeToFixed8(record.amount || '0'),
          dogeToFixed8(record.fee || '0'),
          record.ref,
          Number(record.seq),
          record.prevTx || null,
          updated.available,
          updated.reserved,
          record.status || 'confirmed',
          record.originSig || null,
          Number(record.createdAt)
        ]
      );

      if (!existing) {
        await tx.query(
          `INSERT INTO tblDogeAccount
             (dgaMUID,dgaDogeNID,dgaDogeAddress,dgaNodeIp,dgaOpenTx,dgaLastTx,dgaSeq,
              dgaAvailable,dgaReserved,dgaStatus,dgaCreatedAt,dgaUpdatedAt)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            updated.borgMUID,
            updated.dogeNID,
            updated.dogeAddress,
            updated.nodeIp || '',
            updated.openTx,
            updated.lastTx,
            updated.seq,
            updated.available,
            updated.reserved,
            updated.status,
            updated.createdAt,
            updated.updatedAt
          ]
        );
      }
      else {
        const result = await tx.query(
          `UPDATE tblDogeAccount
             SET dgaNodeIp=?,dgaLastTx=?,dgaSeq=?,dgaAvailable=?,dgaReserved=?,dgaStatus=?,dgaUpdatedAt=?
           WHERE dgaMUID=? AND dgaSeq=?`,
          [
            updated.nodeIp || '',
            updated.lastTx,
            updated.seq,
            updated.available,
            updated.reserved,
            updated.status,
            updated.updatedAt,
            updated.borgMUID,
            existing.seq
          ]
        );
        if (!result || Number(result.affectedRows) !== 1) {
          throw new Error('account changed concurrently while applying ledger record');
        }
      }

      return { status: 'applied', account: updated };
    });
  }
}

module.exports = {
  query,
  transaction,
  close,
  getPool,
  BorgDogeStore
};
