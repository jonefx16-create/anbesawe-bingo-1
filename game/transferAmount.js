'use strict';

const { roundBirr } = require('./birrBalance');

/**
 * Strict amount parsing for anything a player types or posts.
 * Empty, blank, null, undefined, text, NaN, Infinity, zero and negative
 * values are refused. "12abc" is refused too, unlike parseFloat.
 */
function parseAmount(raw) {
    if (raw === null || raw === undefined) return { ok: false, amount: 0, reason: 'empty' };
    if (typeof raw === 'string') {
        const text = raw.trim().replace(/,/g, '');
        if (text === '') return { ok: false, amount: 0, reason: 'empty' };
        if (!/^\d+(\.\d+)?$/.test(text)) return { ok: false, amount: 0, reason: 'invalid' };
        raw = text;
    } else if (typeof raw !== 'number') {
        return { ok: false, amount: 0, reason: 'invalid' };
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) return { ok: false, amount: 0, reason: 'invalid' };
    const amount = roundBirr(n);
    if (!(amount > 0)) return { ok: false, amount: 0, reason: 'invalid' };
    return { ok: true, amount, reason: '' };
}

/**
 * Decides whether a withdrawal may be sent. Nothing is deducted by this
 * function; callers deduct only when ok is true, and only with an atomic
 * balance-guarded update.
 * reason: empty | invalid | below_min | above_max | no_balance | insufficient
 */
function checkWithdraw(rawAmount, mainBalance, minLimit, maxLimit) {
    const parsed = parseAmount(rawAmount);
    if (!parsed.ok) return { ok: false, amount: 0, reason: parsed.reason };
    const amount = parsed.amount;
    const min = Number(minLimit);
    if (Number.isFinite(min) && min > 0 && amount < min) return { ok: false, amount, reason: 'below_min' };
    const max = Number(maxLimit);
    if (Number.isFinite(max) && max > 0 && amount > max) return { ok: false, amount, reason: 'above_max' };
    const balance = roundBirr(mainBalance);
    if (!(balance > 0)) return { ok: false, amount, reason: 'no_balance' };
    if (balance < amount) return { ok: false, amount, reason: 'insufficient' };
    return { ok: true, amount, reason: '' };
}

/** Deposits only need a usable amount at or above the minimum. */
function checkDeposit(rawAmount, minLimit) {
    const parsed = parseAmount(rawAmount);
    if (!parsed.ok) return { ok: false, amount: 0, reason: parsed.reason };
    const min = Number(minLimit);
    if (Number.isFinite(min) && min > 0 && parsed.amount < min) {
        return { ok: false, amount: parsed.amount, reason: 'below_min' };
    }
    return { ok: true, amount: parsed.amount, reason: '' };
}

module.exports = { parseAmount, checkWithdraw, checkDeposit };
