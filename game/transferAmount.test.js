'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { parseAmount, checkWithdraw, checkDeposit } = require('./transferAmount');

for (const bad of ['', '   ', null, undefined, 'abc', '12abc', NaN, Infinity, -5, 0, '0', '-10', {}, [], true]) {
    assert.strictEqual(parseAmount(bad).ok, false, `parseAmount must refuse ${String(bad)}`);
}
assert.strictEqual(parseAmount('').reason, 'empty');
assert.strictEqual(parseAmount('100').amount, 100);
assert.strictEqual(parseAmount(' 1,250.5 ').amount, 1250.5);
assert.strictEqual(parseAmount(75.456).amount, 75.46);

for (const bad of ['', undefined, null, 'x', NaN]) {
    assert.strictEqual(checkWithdraw(bad, 1000, 50, 300000).ok, false);
}
assert.strictEqual(checkWithdraw(100, 0, 50, 300000).reason, 'no_balance');
assert.strictEqual(checkWithdraw(100, undefined, 50, 300000).reason, 'no_balance');
assert.strictEqual(checkWithdraw(100, NaN, 50, 300000).reason, 'no_balance');
assert.strictEqual(checkWithdraw(100, -20, 50, 300000).reason, 'no_balance');
assert.strictEqual(checkWithdraw(500, 499.99, 50, 300000).reason, 'insufficient');
assert.strictEqual(checkWithdraw(40, 1000, 50, 300000).reason, 'below_min');
assert.strictEqual(checkWithdraw(400000, 500000, 50, 300000).reason, 'above_max');
assert.deepStrictEqual(checkWithdraw(500, 500, 50, 300000), { ok: true, amount: 500, reason: '' });
assert.strictEqual(checkWithdraw('250', 1000, 50, 300000).ok, true);

assert.strictEqual(checkDeposit('', 50).ok, false);
assert.strictEqual(checkDeposit(undefined, 50).ok, false);
assert.strictEqual(checkDeposit(49, 50).reason, 'below_min');
assert.strictEqual(checkDeposit(50, 50).ok, true);

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
assert.ok(server.includes("require('./game/transferAmount')"), 'server must load transferAmount');
const witStart = server.indexOf("else if (state.step === 'awaiting_wit_amt')");
assert.ok(witStart > 0);
const witBlock = server.slice(witStart, server.indexOf("state.step = 'idle';\n    }\n    botState[chatId] = state;\n});", witStart));
assert.ok(witBlock.includes('transferAmount.checkWithdraw'), 'bot withdraw must validate first');
assert.ok(!/user\.mainBalance\s*-=/.test(witBlock), 'bot withdraw must not subtract on a loaded document');
assert.ok(/mainBalance:\s*\{\s*\$gte:/.test(witBlock), 'bot withdraw must deduct with a balance guard');
const txStart = server.indexOf("app.post('/api/request-tx'");
const txBlock = server.slice(txStart, server.indexOf("app.post('/api/promoter/withdraw'", txStart));
assert.ok(txBlock.includes('transferAmount.checkWithdraw'), 'request-tx must validate withdraw');
assert.ok(txBlock.includes('transferAmount.checkDeposit'), 'request-tx must validate deposit');
assert.ok(!/user\.mainBalance\s*-=/.test(txBlock), 'request-tx must not subtract on a loaded document');
assert.ok(/mainBalance:\s*\{\s*\$gte:/.test(txBlock), 'request-tx must deduct with a balance guard');

console.log('transferAmount tests passed');
