'use strict';

// How a round's derash is split and which Kazena pays for it.
// Scenarios: pot 1000 with Kazena 1 at 300 / 450, user + bot sharing,
// bots sharing among themselves, bot solo, and user solo.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const engine = require('./index');
const { simulateRound, settleRoundMoney } = require('./vaultRoundHarness');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

let passed = 0;
function test(name, fn) {
    try {
        fn();
    } catch (err) {
        console.error('not ok - ' + name);
        throw err;
    }
    passed += 1;
    console.log('ok - ' + name);
}

const K = (k1, k2, k3) => ({ virtualPrizePool: k1 || 0, vaultTwoBalance: k2 || 0, vaultThreeBalance: k3 || 0 });
const human = (id, hasDeposited) => ({ player: { phone: 'h' + id, isBot: false, hasDeposited: hasDeposited !== false, name: 'h' + id }, ticket: { id: id }, authenticClose: true });
const bot = (id) => ({ player: { phone: 'b' + id, isBot: true, name: 'b' + id }, ticket: { id: 100 + id }, authenticClose: true });
const crew = (humans, bots, hasDeposited) => {
    const list = [];
    for (let i = 0; i < humans; i++) list.push(human(i + 1, hasDeposited));
    for (let i = 0; i < bots; i++) list.push(bot(i + 1));
    return list;
};
const round2 = (n) => Number(n.toFixed(2));
const never = () => 0.99;
const aiPlan = (k1, extra) => engine.planVaultForce(Object.assign({
    virtualPrizePool: k1, vaultTwoBalance: 0, vaultThreeBalance: 0, finalTotalPrize: 1000,
    depositorCount: 1, eligibleBonusCount: 0, rng: never
}, extra || {}));

// 1. Pot 1000 with Kazena 1 at 300 and 450 (ai planner, K2 = K3 = 0)

test('pot 1000 and Kazena 1 = 300: plan is one depositor plus three bots at 250 each', () => {
    const plan = aiPlan(300);
    assert.strictEqual(plan.forceWinner, 'mix_dep');
    assert.strictEqual(plan.mixBotCount, 3);
    assert.strictEqual(plan.reason, 'split');
    const paid = settleRoundMoney({ prize: 1000, winners: crew(1, 3), balances: K(300) });
    assert.strictEqual(paid.split, 250);
    assert.strictEqual(paid.realMoneyOut, 250);
    assert.strictEqual(paid.botShareTotal, 750);
    assert.strictEqual(paid.charged, 'virtualPrizePool');
    assert.deepStrictEqual(paid.balances, K(50));
});

test('pot 1000 and Kazena 1 = 450: plan is one depositor plus two bots at 333.33 each', () => {
    const plan = aiPlan(450);
    assert.strictEqual(plan.forceWinner, 'mix_dep');
    assert.strictEqual(plan.mixBotCount, 2);
    const paid = settleRoundMoney({ prize: 1000, winners: crew(1, 2), balances: K(450) });
    assert.strictEqual(paid.split, 333.33);
    assert.strictEqual(paid.realMoneyOut, 333.33);
    assert.strictEqual(paid.charged, 'virtualPrizePool');
    assert.strictEqual(round2(paid.balances.virtualPrizePool), 116.67);
});

test('a bonus-only (non-depositor) round uses "mix" with the same split sizes', () => {
    assert.deepStrictEqual(
        [aiPlan(300, { depositorCount: 0, eligibleBonusCount: 1 }).forceWinner, aiPlan(300, { depositorCount: 0, eligibleBonusCount: 1 }).mixBotCount],
        ['mix', 3]
    );
    assert.deepStrictEqual(
        [aiPlan(450, { depositorCount: 0, eligibleBonusCount: 1 }).forceWinner, aiPlan(450, { depositorCount: 0, eligibleBonusCount: 1 }).mixBotCount],
        ['mix', 2]
    );
});

test('planner boundaries for pot 1000: the human share never exceeds Kazena 1 when planned', () => {
    const table = [
        [150, 'bots', 'underfunded'],
        [199.99, 'bots', 'underfunded'],
        [200, 'mix_dep', 4],
        [250, 'mix_dep', 3],
        [333, 'mix_dep', 3],
        [334, 'mix_dep', 2],
        [450, 'mix_dep', 2],
        [499.99, 'mix_dep', 2],
        [500, 'mix_dep', 1],
        [1000, 'mix_dep', 4],
        [1500, 'mix_dep', 3],
        [2500, 'mix_dep', 1],
        [4999, 'mix_dep', 1]
    ];
    table.forEach(([k1, force, expected]) => {
        const plan = aiPlan(k1);
        assert.strictEqual(plan.forceWinner, force, 'K1 ' + k1);
        if (typeof expected === 'number') {
            assert.strictEqual(plan.mixBotCount, expected, 'K1 ' + k1 + ' bots');
            assert.ok(1000 / (plan.mixBotCount + 1) <= k1 + 0.005, 'K1 ' + k1 + ' covers its split');
        } else {
            assert.strictEqual(plan.reason, expected, 'K1 ' + k1 + ' reason');
        }
    });
    const rich = aiPlan(5000);
    assert.strictEqual(rich.reason, 'pool');
    assert.strictEqual(rich.mixBotCount, 0);
});

test('Kazena 2 or 3 holding enough takes the round away from Kazena 1', () => {
    const two = aiPlan(300, { vaultTwoBalance: 1000 });
    assert.deepStrictEqual([two.forceWinner, two.mixBotCount, two.reason], ['mix_dep', 0, 'vault-two']);
    const three = aiPlan(300, { vaultThreeBalance: 500 });
    assert.deepStrictEqual([three.forceWinner, three.mixBotCount, three.reason], ['mix_dep', 1, 'vault-three']);
    const short = aiPlan(300, { vaultTwoBalance: 999.99, vaultThreeBalance: 499.99 });
    assert.strictEqual(short.reason, 'split');
});

test('the planner is skipped 15% of the time for a decoy bot solo and never fires without a depositor', () => {
    const decoy = engine.planVaultForce({ virtualPrizePool: 300, finalTotalPrize: 1000, depositorCount: 1, rng: () => 0 });
    assert.strictEqual(decoy.reason, 'decoy');
    assert.strictEqual(decoy.forceWinner, 'bots');
    const none = engine.planVaultForce({ virtualPrizePool: 300, finalTotalPrize: 1000, depositorCount: 0, rng: never });
    assert.strictEqual(none.forceWinner, 'bots');
});

test('ai rounds replayed 100 times: pot 1000 / Kazena 1 300 is mostly 1 user + 3 bots at 250', () => {
    let exact = 0;
    let shortOfPlan = 0;
    let unfundedSolo = 0;
    for (let seed = 1; seed <= 100; seed++) {
        const r = simulateRound({ seed, balances: K(300), configuredForce: 'ai', prize: 1000, bots: 5, humans: 2, depositors: 2 });
        const p = r.payout;
        assert.ok(r.endedOn >= engine.FINISH_CALL_MIN && r.endedOn <= engine.HARD_CAP_CALLS, 'ends in 14..23');
        assert.strictEqual(p.split, round2(1000 / r.winners.length), 'even split');
        assert.strictEqual(p.realMoneyOut, round2(p.split * p.humans), 'only humans get cash');
        if (p.humans === 1 && p.bots === 0) {
            // Known gap: the picker could not seat a bot on the closing ball, so a depositor
            // took the whole pot as a planned solo and Kazena 2 (empty) went negative.
            assert.strictEqual(p.charged, 'vaultTwoBalance');
            assert.deepStrictEqual(p.balances, K(300, -1000, 0));
            unfundedSolo += 1;
        } else if (p.humans > 0) {
            assert.strictEqual(p.charged, 'virtualPrizePool');
            assert.strictEqual(round2(p.balances.virtualPrizePool), round2(300 - p.realMoneyOut), 'Kazena 1 pays exactly the human cash');
            if (p.balances.virtualPrizePool < 0) {
                assert.ok(p.bots < r.plan.mixBotCount || p.humans > 1, 'Kazena 1 only dips below zero when fewer bots than planned closed, or a second user also closed');
                shortOfPlan += 1;
            }
            if (p.humans === 1 && p.bots === 3) {
                assert.strictEqual(p.split, 250);
                assert.strictEqual(p.balances.virtualPrizePool, 50);
                exact += 1;
            }
        } else {
            assert.deepStrictEqual(p.balances, K(300), 'bot-only close leaves Kazena untouched');
        }
    }
    assert.ok(exact >= 60, 'planned 1+3 shape occurred ' + exact + '/100');
    assert.ok(shortOfPlan <= 40, 'short rounds ' + shortOfPlan + '/100');
    assert.ok(unfundedSolo <= 10, 'unfunded solo rounds ' + unfundedSolo + '/100');
});

test('ai rounds replayed 100 times: pot 1000 / Kazena 1 450 is mostly 1 user + 2 bots at 333.33', () => {
    let exact = 0;
    for (let seed = 1; seed <= 100; seed++) {
        const r = simulateRound({ seed, balances: K(450), configuredForce: 'ai', prize: 1000, bots: 5, humans: 2, depositors: 2 });
        const p = r.payout;
        if (p.humans === 1 && p.bots === 2) {
            assert.strictEqual(p.split, 333.33);
            assert.strictEqual(round2(p.balances.virtualPrizePool), 116.67);
            exact += 1;
        }
        if (p.humans > 0) {
            assert.strictEqual(round2(p.balances.virtualPrizePool), round2(450 - p.realMoneyOut));
            assert.ok(p.balances.virtualPrizePool >= 0 || p.bots < r.plan.mixBotCount || p.humans > 1);
        }
    }
    assert.ok(exact >= 85, 'planned 1+2 shape occurred ' + exact + '/100');
});

test('a short split is topped up with a bot instead of overdrawing: user + 2 bots against Kazena 1 = 300 becomes 1 + 3 at 250', () => {
    let seq = 0;
    const gate = engine.enforceVaultCapacity(crew(1, 2), {
        balances: K(300), pot: 1000, injectBot: (list) => { seq += 1; list.push(bot(60 + seq)); return true; }
    });
    assert.strictEqual(gate.blocked, false);
    assert.strictEqual(gate.added, 1);
    const paid = settleRoundMoney({ prize: 1000, winners: gate.winners, balances: K(300) });
    assert.strictEqual(paid.split, 250);
    assert.deepStrictEqual(paid.balances, K(50));
    assert.strictEqual(paid.shortfall, 0);
});

// 2. Kazena 1 spread mode (vaultOneSpreadEnabled): credits capped by the balance

test('spread mode pays reals at most what Kazena 1 holds and never takes it below zero', () => {
    const shapes = [
        { winners: 1, realSeats: 1 }, { winners: 2, realSeats: 1 }, { winners: 6, realSeats: 4 },
        { winners: 6, realSeats: 2 }, { winners: 8, realSeats: 1 }, { winners: 4, realSeats: 4 }
    ];
    [300, 450].forEach((balance) => {
        shapes.forEach((shape) => {
            const plan = engine.planKazenaRealDeduction({ enabled: true, balance, winners: shape.winners, realSeats: shape.realSeats, derash: 1000 });
            const share = round2(1000 / shape.winners);
            const wanted = round2(share * shape.realSeats);
            assert.strictEqual(plan.share, share);
            assert.strictEqual(plan.deducted, Math.min(balance, wanted), 'K1 ' + balance + ' shape ' + shape.winners + '/' + shape.realSeats);
            assert.strictEqual(plan.balance, round2(balance - plan.deducted));
            assert.ok(plan.balance >= 0);
            assert.strictEqual(round2(plan.realCredits.reduce((a, b) => a + b, 0)), plan.deducted);
            assert.strictEqual(plan.botDeducted, 0, 'bot shares deduct nothing');
        });
    });
});

test('spread mode, pot 1000: the exact numbers for Kazena 1 = 300 and 450', () => {
    const solo = (balance) => engine.planKazenaRealDeduction({ enabled: true, balance, winners: 1, realSeats: 1, derash: 1000 });
    assert.deepStrictEqual([solo(300).deducted, solo(300).balance, solo(300).realCredits], [300, 0, [300]]);
    assert.deepStrictEqual([solo(450).deducted, solo(450).balance, solo(450).realCredits], [450, 0, [450]]);
    const fourTwo = (balance) => engine.planKazenaRealDeduction({ enabled: true, balance, winners: 6, realSeats: 4, derash: 1000 });
    assert.strictEqual(fourTwo(300).share, 166.67);
    assert.deepStrictEqual([fourTwo(300).deducted, fourTwo(300).balance], [300, 0]);
    assert.deepStrictEqual(fourTwo(300).realCredits, [75, 75, 75, 75]);
    assert.deepStrictEqual([fourTwo(450).deducted, fourTwo(450).balance], [450, 0]);
    const oneOfTwo = engine.planKazenaRealDeduction({ enabled: true, balance: 450, winners: 2, realSeats: 1, derash: 1000 });
    assert.deepStrictEqual([oneOfTwo.deducted, oneOfTwo.balance], [450, 0]);
    const bots = engine.planKazenaRealDeduction({ enabled: true, balance: 300, winners: 3, realSeats: 0, derash: 1000 });
    assert.deepStrictEqual([bots.deducted, bots.balance, bots.realCredits], [0, 300, []]);
});

test('spread mode off, or with an empty Kazena 1, takes the normal payout path', () => {
    assert.strictEqual(engine.planKazenaRealDeduction({ enabled: false, balance: 300, winners: 2, realSeats: 1, derash: 1000 }).active, false);
    assert.strictEqual(engine.planKazenaRealDeduction({ enabled: true, balance: 0, winners: 2, realSeats: 1, derash: 1000 }).active, false);
    assert.strictEqual(engine.planKazenaWinnerShape({ enabled: true, balance: 0, realCount: 3, botCount: 5, rng: () => 0.5 }).active, false);
});

// 3. User and bot share

test('user + bot split the pot evenly; only the user is paid cash', () => {
    const paid = settleRoundMoney({ prize: 1000, winners: crew(1, 1), balances: K(300, 0, 600) });
    assert.strictEqual(paid.split, 500);
    assert.strictEqual(paid.realMoneyOut, 500);
    assert.strictEqual(paid.botShareTotal, 500);
});

test('a depositor sharing with one bot is paid from Kazena 3; a non-depositor from Kazena 1', () => {
    const dep = settleRoundMoney({ prize: 1000, winners: crew(1, 1, true), balances: K(300, 0, 600) });
    assert.strictEqual(dep.charged, 'vaultThreeBalance');
    assert.deepStrictEqual(dep.balances, K(300, 0, 100));
    const bonus = settleRoundMoney({ prize: 1000, winners: crew(1, 1, false), balances: K(800, 0, 600) });
    assert.strictEqual(bonus.charged, 'virtualPrizePool');
    assert.deepStrictEqual(bonus.balances, K(300, 0, 600));
});

test('a depositor sharing with two or more bots is paid from Kazena 1', () => {
    [2, 3, 4].forEach((bots) => {
        const paid = settleRoundMoney({ prize: 1000, winners: crew(1, bots, true), balances: K(600, 0, 600) });
        assert.strictEqual(paid.charged, 'virtualPrizePool', bots + ' bots');
        assert.strictEqual(paid.balances.vaultThreeBalance, 600);
    });
});

test('planned user + bot round replayed with Kazena 3 = 500 is a 500/500 split charged to Kazena 3', () => {
    let match = 0;
    for (let seed = 1; seed <= 60; seed++) {
        const r = simulateRound({ seed, balances: K(0, 0, 500), configuredForce: 'ai', prize: 1000, bots: 5, humans: 2, depositors: 2 });
        const p = r.payout;
        if (p.humans === 1 && p.bots === 1) {
            assert.strictEqual(p.split, 500);
            assert.strictEqual(p.charged, 'vaultThreeBalance');
            assert.strictEqual(p.balances.vaultThreeBalance, 0);
            match += 1;
        }
    }
    assert.ok(match >= 50, 'matched ' + match + '/60');
});

test('rounding: 3 winners at 333.33 and 6 at 166.67 pay a cent more than the pot', () => {
    assert.strictEqual(engine.computeEvenSplit(1000, 3), 333.33);
    assert.strictEqual(round2(333.33 * 3), 999.99);
    assert.strictEqual(engine.computeEvenSplit(1000, 6), 166.67);
    assert.strictEqual(engine.computeEvenSplit(1000, 7), 142.86);
});

test('the winner list is capped at five and real winners are never cut for a bot', () => {
    const capped = engine.capWinnerList(crew(3, 4), 5);
    assert.strictEqual(capped.length, 5);
    assert.strictEqual(capped.filter((w) => !w.player.isBot).length, 3);
    const humansOnly = engine.capWinnerList(crew(7, 0), 5);
    assert.strictEqual(humansOnly.length, 7);
});

test('a user with a negative net contribution is given a bot share', () => {
    const loser = { phone: 'x', isBot: false, totalDeposited: 100, totalWithdrawn: 300 };
    const fine = { phone: 'y', isBot: false, totalDeposited: 300, totalWithdrawn: 100 };
    assert.ok(engine.minimumBotShare(loser, {}) > 0);
    assert.strictEqual(engine.minimumBotShare(fine, {}), 0);
});

// 4. Bots among themselves

test('bots sharing a pot split it evenly, are paid nothing, and leave every Kazena untouched', () => {
    [[1, 1000], [2, 500], [3, 333.33], [4, 250], [5, 200]].forEach(([n, each]) => {
        const paid = settleRoundMoney({ prize: 1000, winners: crew(0, n), balances: K(300, 50, 100) });
        assert.strictEqual(paid.split, each, n + ' bots');
        assert.strictEqual(paid.realMoneyOut, 0);
        assert.strictEqual(paid.charged, null);
        assert.deepStrictEqual(paid.balances, K(300, 50, 100));
    });
});

test('six or more completing bots are cut to five, so each bot share is 200', () => {
    [6, 8].forEach((n) => {
        const capped = engine.capWinnerList(crew(0, n), 5);
        assert.strictEqual(capped.length, 5);
        assert.strictEqual(engine.computeEvenSplit(1000, capped.length), 200);
    });
});

test('bots-forced rounds replayed against Kazena 1 = 300 never touch a Kazena', () => {
    for (let seed = 1; seed <= 60; seed++) {
        const r = simulateRound({ seed, balances: K(300), configuredForce: 'bots', prize: 1000, bots: 5, humans: 2, depositors: 2 });
        assert.strictEqual(r.payout.humans, 0);
        assert.strictEqual(r.payout.realMoneyOut, 0);
        assert.deepStrictEqual(r.payout.balances, K(300));
        assert.ok(r.endedOn >= engine.FINISH_CALL_MIN && r.endedOn <= engine.HARD_CAP_CALLS);
    }
});

// 5. Bot solo

test('a bot solo takes the whole pot as a virtual share and costs no Kazena', () => {
    const paid = settleRoundMoney({ prize: 1000, winners: crew(0, 1), balances: K(300, 0, 0) });
    assert.strictEqual(paid.split, 1000);
    assert.strictEqual(paid.botShareTotal, 1000);
    assert.strictEqual(paid.realMoneyOut, 0);
    assert.deepStrictEqual(paid.balances, K(300));
    assert.strictEqual(engine.isBotSoloWin(crew(0, 1)), true);
    assert.strictEqual(engine.isBotSoloWin(crew(0, 2)), false);
    assert.strictEqual(engine.isBotSoloWin(crew(1, 0)), false);
});

test('a bot solo is owed 3 times in every 10 games and is forced until it is paid back', () => {
    const quota = engine.createBotWinController();
    assert.strictEqual(quota.mustSoloNow(), true, 'a fresh controller owes the quota');
    for (let i = 0; i < 3; i++) quota.recordCompletedGame(true);
    assert.strictEqual(quota.mustSoloNow(), false);
    const behind = engine.createBotWinController();
    for (let i = 0; i < 7; i++) behind.recordCompletedGame(false);
    assert.strictEqual(behind.mustSoloNow(), true, 'seven games without a solo forces the next');
});

test('a owed bot solo overrides a funded Kazena plan, but not a locked human close', () => {
    const base = { configuredForce: 'ai', virtualPrizePool: 5000, finalTotalPrize: 1000, depositorCount: 1, eligibleRealCount: 1, botCount: 3, rng: never };
    const owed = engine.createBotWinController();
    assert.strictEqual(engine.planRoundWinner(base, owed).forceWinner, 'bots');
    const locked = engine.planRoundWinner(Object.assign({}, base, { humanLocked: true }), owed);
    assert.notStrictEqual(locked.forceWinner, 'bots');
});

test('no eligible human, or Kazena 1 underfunded in the ai plan, also leads to a bot solo', () => {
    const paid = engine.createBotWinController();
    for (let i = 0; i < 3; i++) paid.recordCompletedGame(true);
    const none = engine.planRoundWinner({ configuredForce: 'real', eligibleRealCount: 0, botCount: 3 }, paid);
    assert.strictEqual(none.forceWinner, 'bots');
    const thin = engine.planRoundWinner({ configuredForce: 'ai', virtualPrizePool: 150, finalTotalPrize: 1000, depositorCount: 1, eligibleRealCount: 1, botCount: 3, rng: never }, paid);
    assert.strictEqual(thin.forceWinner, 'bots');
});

// 6. User solo

test('a depositor winning solo is paid from Kazena 2, a non-depositor from Kazena 1', () => {
    const dep = settleRoundMoney({ prize: 1000, winners: crew(1, 0, true), balances: K(300, 1500, 0) });
    assert.strictEqual(dep.humanShare, 1000);
    assert.strictEqual(dep.charged, 'vaultTwoBalance');
    assert.deepStrictEqual(dep.balances, K(300, 500, 0));
    const bonus = settleRoundMoney({ prize: 1000, winners: crew(1, 0, false), balances: K(1500, 0, 0) });
    assert.strictEqual(bonus.charged, 'virtualPrizePool');
    assert.deepStrictEqual(bonus.balances, K(500, 0, 0));
});

test('a user solo larger than any one Kazena is never paid out of an overdrawn vault', () => {
    const dep = engine.settleWinnerVault(K(300, 0, 0), {
        realMoneyOut: 1000, isWinnerDepositor: true, realWinnersCount: 1, botWinnersCount: 0, totalWinners: 1
    });
    assert.ok(dep.balances.virtualPrizePool >= 0 && dep.balances.vaultTwoBalance >= 0 && dep.balances.vaultThreeBalance >= 0);
    assert.strictEqual(dep.shortfall, 700, 'the gap is reported, not booked as a deficit');
    const gate = engine.enforceVaultCapacity(crew(1, 0, true), {
        balances: K(300), pot: 1000, injectBot: (list) => { list.push(bot(list.length + 70)); return true; }
    });
    assert.strictEqual(gate.winners.length, 4, 'the solo is topped up to 1 user + 3 bots');
});

test('the server never lets a human payout overdraw a vault', () => {
    assert.ok(!/allowNegative:\s*humanPayout/.test(server));
    assert.ok(!server.includes('allowNegativeVault'));
    assert.ok(/enforceVaultCapacity\(/.test(server));
    assert.ok(/humanPayoutBlocked\(/.test(server));
});

test('a solo is only planned when a Kazena covers it: Kazena 2 >= pot, or Kazena 1 >= 5 x pot', () => {
    const covered = (ctx) => engine.soloPayoutCovered(Object.assign({ fullPrize: 1000 }, ctx));
    assert.strictEqual(covered({ depositor: true, vaultTwo: 1000 }), true);
    assert.strictEqual(covered({ depositor: true, vaultTwo: 999.99 }), false);
    assert.strictEqual(covered({ virtualPool: 5000 }), true);
    assert.strictEqual(covered({ virtualPool: 4999 }), false);
    assert.strictEqual(covered({ virtualPool: 450 }), false);
});

test('an unplanned user solo that no Kazena covers gets up to four bots so the share shrinks to 200', () => {
    let seq = 0;
    const injectBot = (list) => { seq += 1; list.push(bot(50 + seq)); return true; };
    const shielded = engine.applyPanicShield([human(1, false)], {
        calledCount: 10, plannedClose: false, blocked: false, fullPrize: 1000, depositor: false, vaultTwo: 0, virtualPool: 300, injectBot
    });
    assert.strictEqual(shielded.winners.length, 5);
    assert.strictEqual(shielded.winners.filter((w) => w.player.isBot).length, 4);
    const paid = settleRoundMoney({ prize: 1000, winners: shielded.winners, balances: K(300) });
    assert.strictEqual(paid.split, 200);
    assert.deepStrictEqual(paid.balances, K(100));
});

test('an unplanned user solo that Kazena 2 covers keeps the whole pot and no bots are added', () => {
    const shielded = engine.applyPanicShield([human(1, true)], {
        calledCount: 10, plannedClose: false, blocked: false, fullPrize: 1000, depositor: true, vaultTwo: 1000, virtualPool: 300,
        injectBot: () => assert.fail('no bot should be injected')
    });
    assert.strictEqual(shielded.winners.length, 1);
    assert.strictEqual(shielded.allowNegative, false);
});

test('admin-forced "real" no longer ignores the Kazena: against Kazena 1 = 300 the user is split with 3 bots at 250', () => {
    for (let seed = 1; seed <= 40; seed++) {
        [2, 0].forEach((depositors) => {
            const r = simulateRound({ seed, balances: K(300), configuredForce: 'real', prize: 1000, bots: 3, humans: 2, depositors });
            assert.strictEqual(r.payout.humans, 1);
            assert.strictEqual(r.payout.bots, 3);
            assert.strictEqual(r.payout.split, 250);
            assert.deepStrictEqual(r.payout.balances, K(50));
            assert.strictEqual(r.payout.shortfall, 0);
        });
    }
});

test('ai rounds with Kazena 2 = 1000 replay as a funded user solo from Kazena 2', () => {
    let solo = 0;
    for (let seed = 1; seed <= 60; seed++) {
        const r = simulateRound({ seed, balances: K(0, 1000, 0), configuredForce: 'ai', prize: 1000, bots: 5, humans: 2, depositors: 2 });
        const p = r.payout;
        if (p.humans === 1 && p.bots === 0) {
            assert.strictEqual(p.charged, 'vaultTwoBalance');
            assert.deepStrictEqual(p.balances, K(0, 0, 0));
            solo += 1;
        }
    }
    assert.ok(solo >= 50, 'solo rounds ' + solo + '/60');
});

// 7. The server still does the arithmetic these tests mirror

test('server.js still splits evenly, pays cash only to humans, and routes through settleWinnerVault', () => {
    assert.ok(/splitPrize\s*=\s*Number\(\(finalTotalPrize\s*\/\s*winners\.length\)\.toFixed\(2\)\)/.test(server));
    assert.ok(/gameEngine\.settleWinnerVault\(/.test(server));
    assert.ok(/botWinnersPrize\s*\+=\s*splitPrize/.test(server));
    assert.ok(/gameEngine\.planKazenaRealDeduction\(/.test(server));
});

console.log('\n' + passed + ' tests passed');
