'use strict';

// End to end through the real declareWinners from server.js: whenever no
// Kazena can cover a human's payout, nobody is credited; otherwise the
// credit is covered by one vault; and no vault is ever overdrawn.

const assert = require('assert');
const engine = require('./index');
const { settleRound } = require('./settlementServer.harness');

let passed = 0;
async function test(name, fn) {
    try {
        await fn();
    } catch (err) {
        console.error('not ok - ' + name);
        throw err;
    }
    passed += 1;
    console.log('ok - ' + name);
}

const K = (k1, k2, k3) => ({ virtualPrizePool: k1 || 0, vaultTwoBalance: k2 || 0, vaultThreeBalance: k3 || 0 });
const dep = (n) => ({ phone: '09000000' + String(10 + n), hasDeposited: true });
const bonus = (n) => ({ phone: '09000000' + String(50 + n), hasDeposited: false });
const total = (b) => Number((b.virtualPrizePool + b.vaultTwoBalance + b.vaultThreeBalance).toFixed(2));
const nonNegative = (b) => b.virtualPrizePool >= 0 && b.vaultTwoBalance >= 0 && b.vaultThreeBalance >= 0;
const POT = 1000;

async function run(balances, humans, bots, extra) {
    const out = await settleRound(Object.assign({ balances, pot: POT, humans, bots: bots || 0 }, extra || {}));
    assert.strictEqual(out.error, null, out.error && out.error.stack);
    return out;
}

(async () => {
    await test('Kazena 1 = 200: one depositor is paid 200 in a five-way split and Kazena 1 reaches 0', async () => {
        const r = await run(K(200), [dep(1)]);
        assert.deepStrictEqual(r.paid.map((c) => c.amount), [200]);
        assert.deepStrictEqual(r.balances, K(0));
        assert.strictEqual(r.history[0].winnerPhoneList.length, 5);
    });

    await test('Kazena 1 = 350: paid 333.33 three ways; Kazena 3 = 500: paid 500 two ways; Kazena 1 or 2 = 1000: paid 1000 solo', async () => {
        const a = await run(K(350), [dep(1)]);
        assert.deepStrictEqual([a.paidTotal, a.history[0].winnerPhoneList.length, a.balances.virtualPrizePool], [333.33, 3, 16.67]);
        const b = await run(K(0, 0, 500), [dep(1)]);
        assert.deepStrictEqual([b.paidTotal, b.history[0].winnerPhoneList.length, b.balances.vaultThreeBalance], [500, 2, 0]);
        const c = await run(K(1000), [dep(1)]);
        assert.deepStrictEqual([c.paidTotal, c.history[0].winnerPhoneList.length, c.balances.virtualPrizePool], [1000, 1, 0]);
        const d = await run(K(0, 1000), [dep(1)]);
        assert.deepStrictEqual([d.paidTotal, d.history[0].winnerPhoneList.length, d.balances.vaultTwoBalance], [1000, 1, 0]);
    });

    await test('20, 30, 199.99 or nothing: no user is credited, no vault is touched, the round closes on a bot', async () => {
        const cases = [K(20), K(30), K(199.99), K(0, 30), K(0, 0, 30), K(0, 0, 0), K(150, 150, 150), K(0, 199.99, 0)];
        for (const balances of cases) {
            const r = await run(balances, [dep(1)]);
            const label = JSON.stringify(balances);
            assert.strictEqual(r.paidTotal, 0, label);
            assert.deepStrictEqual(r.balances, balances, label);
            assert.deepStrictEqual(r.vaultWrites, [], label);
            assert.strictEqual(r.users[r.humanPhones[0]].mainBalance, 0, label);
            assert.strictEqual(r.history.length, 1, label + ': a round was still recorded');
            assert.ok(!r.history[0].winnerPhoneList.includes(r.humanPhones[0]), label + ': the human is not a winner');
            assert.strictEqual(r.gameState, 'FINISHED', label);
        }
    });

    await test('a user already sharing with bots is blocked too when the vault cannot cover even five ways', async () => {
        for (const bots of [1, 2, 4]) {
            const r = await run(K(30, 30, 30), [dep(1)], bots);
            assert.strictEqual(r.paidTotal, 0, bots + ' bots');
            assert.deepStrictEqual(r.balances, K(30, 30, 30));
        }
    });

    await test('a bonus winner is paid only from Kazena 1: funded Kazena 2 and 3 do not pay them', async () => {
        const blocked = await run(K(0, 5000, 5000), [bonus(1)]);
        assert.strictEqual(blocked.paidTotal, 0);
        assert.deepStrictEqual(blocked.balances, K(0, 5000, 5000));
        const paid = await run(K(350, 5000, 5000), [bonus(1)]);
        assert.deepStrictEqual([paid.paidTotal, paid.balances.virtualPrizePool, paid.balances.vaultTwoBalance], [333.33, 16.67, 5000]);
    });

    await test('two users on one card finish: both are paid or neither is, never beyond one vault', async () => {
        const fit = await run(K(400), [dep(1), dep(2)]);
        assert.deepStrictEqual([fit.paidTotal, fit.history[0].winnerPhoneList.length, fit.balances.virtualPrizePool], [400, 5, 0]);
        const short = await run(K(399), [dep(1), dep(2)]);
        assert.strictEqual(short.paidTotal, 0);
        assert.deepStrictEqual(short.balances, K(399));
        const split = await run(K(0, 0, 1000), [dep(1), dep(2)]);
        assert.ok(nonNegative(split.balances));
        assert.ok(split.paidTotal <= 1000);
    });

    await test('matrix: every balance x winner shape x spread setting keeps vaults non-negative and credits only what a vault held', async () => {
        const balanceList = [
            K(), K(20), K(30), K(199.99), K(200), K(250), K(333.33), K(350), K(499.99), K(500), K(999.99), K(1000), K(5000),
            K(0, 20), K(0, 199.99), K(0, 200), K(0, 500), K(0, 999.99), K(0, 1000),
            K(0, 0, 20), K(0, 0, 199.99), K(0, 0, 200), K(0, 0, 499.99), K(0, 0, 500), K(0, 0, 1000),
            K(120, 400, 250), K(30, 30, 1000), K(350, 0, 500), K(150, 150, 150)
        ];
        const shapes = [
            { name: '1 depositor', humans: [dep(1)], bots: 0 },
            { name: '1 bonus', humans: [bonus(1)], bots: 0 },
            { name: '1 depositor + 1 bot', humans: [dep(1)], bots: 1 },
            { name: '1 depositor + 3 bots', humans: [dep(1)], bots: 3 },
            { name: '2 depositors', humans: [dep(1), dep(2)], bots: 0 },
            { name: 'depositor + bonus + 1 bot', humans: [dep(1), bonus(2)], bots: 1 },
            { name: '3 bots', humans: [], bots: 3 }
        ];
        const spreadShapes = [null, { active: true, winners: 6, realSeats: 4, botSeats: 2, realPhones: [], pattern: 'mix-4-2', state: null }];
        let paidRounds = 0;
        let blockedRounds = 0;
        for (const balances of balanceList) {
            for (const shape of shapes) {
                for (const spreadShape of spreadShapes) {
                    const label = JSON.stringify(balances) + ' ' + shape.name + (spreadShape ? ' spread' : '');
                    const r = await run(balances, shape.humans, shape.bots, spreadShape ? { spread: true, shape: spreadShape } : {});
                    assert.ok(nonNegative(r.balances), label + ' ' + JSON.stringify(r.balances));
                    assert.ok(r.history.length === 1, label + ': settled once');
                    const taken = Number((total(balances) - total(r.balances)).toFixed(2));
                    r.paid.forEach((c) => assert.ok(r.humanPhones.includes(c.phone), label + ': only humans are credited'));
                    assert.ok(Math.abs(taken - r.paidTotal) < 0.011, label + ': vaults gave ' + taken + ' for ' + r.paidTotal + ' credited');
                    if (r.paidTotal > 0) {
                        paidRounds += 1;
                        const donors = ['virtualPrizePool', 'vaultTwoBalance', 'vaultThreeBalance'].filter((f) => r.balances[f] !== balances[f]);
                        assert.strictEqual(donors.length, 1, label + ': exactly one vault pays');
                        assert.ok(balances[donors[0]] >= r.paidTotal - 0.011, label + ': ' + donors[0] + ' held ' + balances[donors[0]] + ' for ' + r.paidTotal);
                    } else if (shape.humans.length) {
                        blockedRounds += 1;
                        assert.deepStrictEqual(r.balances, balances, label + ': a blocked human leaves the vaults alone');
                        assert.ok(shape.humans.every((h) => !r.history[0].winnerPhoneList.includes(h.phone)), label + ': a blocked human is not a winner');
                    }
                    if (!spreadShape && shape.humans.length) {
                        const plan = engine.planHumanPayout({
                            balances, pot: POT, humans: shape.humans.length, bots: shape.bots, depositor: shape.humans.some((h) => h.hasDeposited)
                        });
                        assert.strictEqual(r.paidTotal > 0, plan.ok, label + ': paid exactly when the capacity plan says a vault can cover');
                        if (plan.ok) assert.strictEqual(r.paidTotal, plan.cash, label + ': credited cash equals the plan');
                    }
                }
            }
        }
        assert.ok(paidRounds > 150 && blockedRounds > 100, 'both outcomes were exercised: ' + paidRounds + ' paid, ' + blockedRounds + ' blocked');
    });

    await test('Kazena 1 spread mode only pays when Kazena 1 holds the whole cash share, else it falls back to the capacity rules', async () => {
        const shape = { active: true, winners: 6, realSeats: 4, botSeats: 2, realPhones: [], pattern: 'mix-4-2', state: null };
        const fits = await run(K(5000), [dep(1)], 0, { spread: true, shape });
        assert.ok(fits.paidTotal > 0 && nonNegative(fits.balances));
        assert.ok(fits.balances.virtualPrizePool >= 5000 - fits.paidTotal - 0.011);
        const small = await run(K(300), [dep(1)], 0, { spread: true, shape });
        assert.ok(nonNegative(small.balances));
        assert.ok(small.paidTotal === 0 || small.paidTotal <= 300, 'paid ' + small.paidTotal + ' from 300');
        const tiny = await run(K(150), [dep(1)], 0, { spread: true, shape });
        assert.strictEqual(tiny.paidTotal, 0);
        assert.deepStrictEqual(tiny.balances, K(150));
    });

    await test('a withdrawal cut during settlement cannot leave a credited user unfunded or a vault negative', async () => {
        let cut = false;
        const errors = [];
        const originalError = console.error;
        console.error = (...args) => { errors.push(args.join(' ')); };
        let r;
        try {
            r = await run(K(350), [dep(1)], 0, {
            duringCredit: (settings) => {
                if (cut) return;
                cut = true;
                settings.virtualPrizePool = Math.max(0, settings.virtualPrizePool - 100);
            }
            });
        } finally {
            console.error = originalError;
        }
        assert.deepStrictEqual(errors, [], 'the payout was already reserved, so no shortfall is logged');
        assert.strictEqual(cut, true);
        assert.strictEqual(r.paidTotal, 333.33);
        assert.ok(nonNegative(r.balances));
        assert.strictEqual(r.balances.virtualPrizePool, 0, 'the cut only touched what was left after the payout reserve');
    });

    await test('bot-only rounds never touch a vault, even an empty one', async () => {
        for (const balances of [K(), K(30), K(5000, 5000, 5000)]) {
            const r = await run(balances, [], 2);
            assert.strictEqual(r.paidTotal, 0);
            assert.deepStrictEqual(r.balances, balances);
            assert.deepStrictEqual(r.vaultWrites, []);
        }
    });

    console.log('\n' + passed + ' tests passed');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
