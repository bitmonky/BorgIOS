'use strict';

/*
 * Pure btrader helpers shared by the cell and its tests.
 *
 * Amounts and prices are stored as strings with nine decimal places.  All
 * comparisons happen on scaled integers so that matching never depends on
 * binary floating point rounding.
 */

const SCALE = 1000000000n;
const DECIMAL_RE = /^\d+(?:\.\d{1,9})?$/;

function parseUnits(value, label = 'value') {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new Error(`Invalid ${label}: must not be negative`);
    return value;
  }

  let str;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid ${label}`);
    str = value.toFixed(9);
  }
  else {
    str = value === null || value === undefined ? '' : String(value).trim();
  }

  if (!DECIMAL_RE.test(str)) {
    throw new Error(`Invalid ${label}: expected a non-negative decimal with up to 9 places`);
  }

  let [whole, fraction = ''] = str.split('.');
  whole = whole.replace(/^0+(?=\d)/, '');
  if (whole.length > 20) throw new Error(`Invalid ${label}: number is too large`);

  return BigInt(whole) * SCALE + BigInt((fraction + '000000000').slice(0, 9));
}

function unitsToString(units) {
  if (typeof units !== 'bigint') units = parseUnits(units);
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const padded = abs.toString().padStart(10, '0');
  const whole = padded.slice(0, -9);
  const fraction = padded.slice(-9);
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function toFixed9(value, label = 'value') {
  if (value === null || value === undefined || value === '') value = '0';
  return unitsToString(parseUnits(value, label));
}

function mulUnits(a, b) {
  const product = a * b;
  const quotient = product / SCALE;
  const remainder = product % SCALE;
  return remainder * 2n >= SCALE ? quotient + 1n : quotient;
}

function divUnits(a, b) {
  if (b === 0n) throw new Error('Division by zero');
  return (a * SCALE) / b;
}

function samePair(order, side, token, currency) {
  const orderToken = side === 'buy' ? order.mborToken : order.msorToken;
  const orderCurrency = side === 'buy' ? order.mborCurrency : order.msorCurrency;
  return orderToken === token && (orderCurrency || '') === (currency || '');
}

function orderId(order, side) {
  return side === 'buy' ? order.mborTranId : order.msorTranId;
}

function orderUid(order, side) {
  return side === 'buy' ? order.mborUID : order.msorUID;
}

function orderPrice(order, side) {
  return parseUnits(side === 'buy' ? order.mborMax : order.msorMin, 'price');
}

function orderAmount(order, side) {
  return parseUnits(side === 'buy' ? order.mborAmt : order.msorAmtGP, 'amount');
}

function orderFilled(order, side) {
  return parseUnits((side === 'buy' ? order.mborFillAmt : order.msorAllocated) || '0', 'filled');
}

function sortBuys(buys) {
  return [...buys].sort((a, b) => {
    const ap = orderPrice(a, 'buy');
    const bp = orderPrice(b, 'buy');
    if (ap !== bp) return ap > bp ? -1 : 1;       // highest bid first
    return Number(a.mborID || 0) - Number(b.mborID || 0);
  });
}

function sortSells(sells) {
  return [...sells].sort((a, b) => {
    const ap = orderPrice(a, 'sell');
    const bp = orderPrice(b, 'sell');
    if (ap !== bp) return ap < bp ? -1 : 1;       // lowest ask first
    return Number(a.msorID || 0) - Number(b.msorID || 0);
  });
}

function publicOrder(order, side) {
  const amount = orderAmount(order, side);
  const filled = orderFilled(order, side);
  const remaining = amount - filled;
  return {
    id      : orderId(order, side),
    userId  : orderUid(order, side),
    side,
    token   : side === 'buy' ? order.mborToken : order.msorToken,
    currency: (side === 'buy' ? order.mborCurrency : order.msorCurrency) || '',
    price   : unitsToString(orderPrice(order, side)),
    amount  : unitsToString(amount),
    filled  : unitsToString(filled),
    remaining: unitsToString(remaining > 0n ? remaining : 0n),
    filledAt: side === 'buy' ? (order.mborFilled || null) : (order.msorFilled || null)
  };
}

/*
 * Match one buy against sells already sorted by price then time.
 * Fills happen at the resting sell's ask, capped by the buy's limit.
 * Neither input is mutated; remaining sells and the updated buy are returned.
 */
function matchBuyAgainstBook(buy, sells, now = Date.now()) {
  const buyPrice = orderPrice(buy, 'buy');
  const buyAmount = orderAmount(buy, 'buy');
  const buyFilledBefore = orderFilled(buy, 'buy');
  let buyRemaining = buyAmount - buyFilledBefore;
  if (buyRemaining < 0n) buyRemaining = 0n;

  const updatedSells = [];
  const fills = [];
  const filledAt = new Date(now);

  for (const sell of sells) {
    const sellAmount = orderAmount(sell, 'sell');
    const sellFilledBefore = orderFilled(sell, 'sell');
    let sellRemaining = sellAmount - sellFilledBefore;
    if (sellRemaining < 0n) sellRemaining = 0n;
    const sellPrice = orderPrice(sell, 'sell');

    if (buyRemaining === 0n || sellRemaining === 0n || buyPrice < sellPrice) {
      updatedSells.push({ ...sell });
      continue;
    }

    const fillAmt = buyRemaining < sellRemaining ? buyRemaining : sellRemaining;
    if (fillAmt <= 0n) {
      updatedSells.push({ ...sell });
      continue;
    }

    buyRemaining -= fillAmt;
    sellRemaining -= fillAmt;
    const newSellFilled = sellAmount - sellRemaining;
    const buyDone = buyRemaining === 0n;
    const sellDone = sellRemaining === 0n;

    fills.push({
      buyId           : buy.mborTranId,
      sellId          : sell.msorTranId,
      token           : buy.mborToken,
      currency        : buy.mborCurrency,
      price           : unitsToString(sellPrice),
      baseAmt         : unitsToString(fillAmt),
      quoteAmt        : unitsToString(mulUnits(fillAmt, sellPrice)),
      newBuyRemaining : unitsToString(buyRemaining),
      newSellRemaining: unitsToString(sellRemaining),
      buyFilled       : buyDone ? filledAt : null,
      sellFilled      : sellDone ? filledAt : null,
      buyFilledAmt    : unitsToString(buyAmount - buyRemaining),
      sellFilledAmt   : unitsToString(newSellFilled)
    });

    updatedSells.push({
      ...sell,
      msorAllocated: unitsToString(newSellFilled),
      msorFilled   : sellDone ? filledAt : null
    });
  }

  return {
    updatedBuy: {
      ...buy,
      mborFillAmt: unitsToString(buyAmount - buyRemaining),
      mborFilled : buyRemaining === 0n ? filledAt : null
    },
    updatedSells,
    fills
  };
}

module.exports = {
  SCALE,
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
};
