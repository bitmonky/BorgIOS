'use strict';

/*
 * Pure DOGE ledger helpers.
 *
 * Dogecoin amounts use 8 decimal places ("koinu").  Balances and ledger
 * transitions are evaluated with BigInt units so ledger arithmetic never
 * depends on binary floating point.
 */

const crypto = require('crypto');

const DOGE_DECIMALS = 8;
const DOGE_SCALE = 100000000n;
const DOGE_RE = /^\d+(?:\.\d{1,8})?$/;
const MUID_RE = /^[1-9A-HJ-NP-Za-km-z]{25,64}$/;
const ADDRESS_RE = /^[A-Za-z0-9]{25,64}$/;

const LEDGER_TYPES = Object.freeze({
  OPEN: 'open',
  DEPOSIT: 'deposit',
  WITHDRAW_RESERVE: 'withdraw_reserve',
  WITHDRAW_RELEASE: 'withdraw_release',
  WITHDRAW_SETTLE: 'withdraw_settle'
});

function parseDogeAmount(value, label = 'amount') {
  let str;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw new Error(`${label} must be a non-negative number`);
    str = value.toFixed(DOGE_DECIMALS);
  }
  else {
    str = value === null || value === undefined ? '' : String(value).trim();
  }
  if (!DOGE_RE.test(str)) {
    throw new Error(`${label} must be a non-negative DOGE amount with up to 8 decimal places`);
  }
  let [whole, fraction = ''] = str.split('.');
  whole = whole.replace(/^0+(?=\d)/, '');
  if (whole.length > 20) throw new Error(`${label} is too large`);
  return BigInt(whole || '0') * DOGE_SCALE + BigInt((fraction + '00000000').slice(0, 8));
}

function dogeUnitsToString(units) {
  if (typeof units !== 'bigint') units = parseDogeAmount(units);
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const padded = abs.toString().padStart(9, '0');
  const whole = padded.slice(0, -8);
  const fraction = padded.slice(-8);
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function dogeToFixed8(value, label = 'amount') {
  if (value === null || value === undefined || value === '') return '0.00000000';
  return dogeUnitsToString(parseDogeAmount(value, label));
}

function validateBorgMUID(muid) {
  return typeof muid === 'string' && MUID_RE.test(muid);
}

function validateDogeAddress(address) {
  return typeof address === 'string' && ADDRESS_RE.test(address);
}

function canonicalJSON(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJSON(value[key])).join(',') + '}';
}

// txId and the node signature cover every field except those two metadata
// fields.  Canonical ordering keeps the hash stable across nodes.
function ledgerTxPayload(record) {
  const copy = { ...record };
  delete copy.txId;
  delete copy.originSig;
  return canonicalJSON(copy);
}

function computeLedgerTxId(record) {
  return crypto.createHash('sha256').update(ledgerTxPayload(record)).digest('hex');
}

function validateRecordEnvelope(record) {
  if (!record || typeof record !== 'object') throw new Error('ledger record is required');
  if (!Object.values(LEDGER_TYPES).includes(record.type)) throw new Error('unknown ledger transaction type');
  if (!validateBorgMUID(record.borgMUID)) throw new Error('invalid borgMUID');
  if (!record.dogeNID || typeof record.dogeNID !== 'string') throw new Error('dogeNID is required');
  if (!validateDogeAddress(record.dogeAddress)) throw new Error('invalid dogeAddress');
  if (!Number.isSafeInteger(Number(record.seq)) || Number(record.seq) < 1) throw new Error('invalid ledger sequence');
  if (!record.ref || typeof record.ref !== 'string') throw new Error('ledger ref is required');
  if (!Number.isFinite(Number(record.createdAt))) throw new Error('ledger createdAt is required');
  parseDogeAmount(record.amount, 'ledger amount');
  if (record.fee !== undefined && record.fee !== null) parseDogeAmount(record.fee, 'ledger fee');
  if (!record.txId || record.txId !== computeLedgerTxId(record)) throw new Error('ledger txId does not match record');
}

/*
 * Apply one immutable ledger record to the previous account snapshot.
 * The caller is responsible for duplicate detection; an existing account is
 * never accepted as the predecessor for another "open" record.
 */
function applyLedgerRecord(previous, record) {
  validateRecordEnvelope(record);
  const amount = parseDogeAmount(record.amount, 'ledger amount');
  const fee = parseDogeAmount(record.fee || '0', 'ledger fee');
  if (fee > amount && record.type !== LEDGER_TYPES.DEPOSIT && record.type !== LEDGER_TYPES.OPEN) {
    throw new Error('fee can not exceed withdrawal amount');
  }

  if (record.type === LEDGER_TYPES.OPEN) {
    if (previous) throw new Error('account already exists');
    if (Number(record.seq) !== 1) throw new Error('opening record must have seq 1');
    if (amount !== 0n || fee !== 0n) throw new Error('opening balance must be zero DOGE');
    if (record.ref !== record.borgMUID) throw new Error('opening ref must be the borgMUID');
    if (record.prevTx) throw new Error('opening record must not have a predecessor');
    const available = '0.00000000';
    const reserved = '0.00000000';
    if (record.availableAfter !== available || record.reservedAfter !== reserved) {
      throw new Error('opening snapshot must have zero balances');
    }
    return {
      borgMUID: record.borgMUID,
      dogeNID: record.dogeNID,
      dogeAddress: record.dogeAddress,
      nodeIp: record.nodeIp || '',
      openTx: record.txId,
      lastTx: record.txId,
      seq: 1,
      available,
      reserved,
      status: 'active',
      createdAt: Number(record.createdAt),
      updatedAt: Number(record.createdAt)
    };
  }

  if (!previous) throw new Error('account does not exist');
  if (previous.status !== 'active') throw new Error('account is not active');
  if (previous.borgMUID !== record.borgMUID ||
      previous.dogeNID !== record.dogeNID ||
      previous.dogeAddress !== record.dogeAddress) {
    throw new Error('record does not belong to this account/address');
  }
  if (Number(record.seq) !== Number(previous.seq) + 1) throw new Error('ledger sequence gap');
  if (record.prevTx !== previous.lastTx) throw new Error('ledger predecessor mismatch');

  let available = parseDogeAmount(previous.available || '0', 'available balance');
  let reserved = parseDogeAmount(previous.reserved || '0', 'reserved balance');

  switch (record.type) {
    case LEDGER_TYPES.DEPOSIT:
      if (amount <= 0n) throw new Error('deposit amount must be greater than zero');
      if (fee !== 0n) throw new Error('deposits do not carry a fee');
      available += amount;
      break;
    case LEDGER_TYPES.WITHDRAW_RESERVE:
      if (amount <= 0n) throw new Error('withdrawal amount must be greater than zero');
      if (available < amount) throw new Error('insufficient available DOGE');
      available -= amount;
      reserved += amount;
      break;
    case LEDGER_TYPES.WITHDRAW_SETTLE:
      if (amount <= 0n) throw new Error('settlement amount must be greater than zero');
      if (reserved < amount) throw new Error('reserved balance is insufficient');
      reserved -= amount;
      break;
    case LEDGER_TYPES.WITHDRAW_RELEASE:
      if (amount <= 0n) throw new Error('release amount must be greater than zero');
      if (reserved < amount) throw new Error('reserved balance is insufficient');
      reserved -= amount;
      available += amount;
      break;
    default:
      throw new Error('unsupported ledger transaction type');
  }

  const availableAfter = dogeUnitsToString(available);
  const reservedAfter = dogeUnitsToString(reserved);
  if (record.availableAfter !== undefined && record.availableAfter !== availableAfter) {
    throw new Error('availableAfter does not match transition');
  }
  if (record.reservedAfter !== undefined && record.reservedAfter !== reservedAfter) {
    throw new Error('reservedAfter does not match transition');
  }

  return {
    ...previous,
    lastTx: record.txId,
    seq: Number(record.seq),
    available: availableAfter,
    reserved: reservedAfter,
    updatedAt: Number(record.createdAt),
    nodeIp: record.nodeIp || previous.nodeIp || ''
  };
}

module.exports = {
  DOGE_DECIMALS,
  DOGE_SCALE,
  LEDGER_TYPES,
  parseDogeAmount,
  dogeUnitsToString,
  dogeToFixed8,
  validateBorgMUID,
  validateDogeAddress,
  canonicalJSON,
  ledgerTxPayload,
  computeLedgerTxId,
  validateRecordEnvelope,
  applyLedgerRecord
};
