'use strict';

// Capacity-based payouts: a human is paid only out of one vault that holds
// the whole cash share, bots are added (up to five winners) to shrink the
// share until it fits, and a human is blocked (the round closes on a bot)
// when even pot / 5 does not fit. No vault ever goes negative.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const engine = require('./index');
const { simulateRound } = require('./vaultRoundHarness');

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
const plan = (balances, extra) => engine.planHumanPayout(Object.assign({ balances, pot: 1000, humans: 1, bots: 0, depositor: true }, extra || {}));
const noNegative = (b) => b.virtualPrizePool >= 0 && b.vaultTwoBalance >= 0 && b.vaultThreeBalance >= 0;

// 1. The five cases from the spec, pot 1000

test('Kazena 1 = 200: five ways (1 user + 4 bots), the user is paid 200', () => {
    const p = plan(K(200));
    assert.deepStrictEqual([p.ok, p.winners, p.botsToAdd, p.share, p.cash, p.vault], [true, 5, 4, 200, 200, 'virtualPrizePool']);
});

test('Kazena 1 = 350: three ways (1 user + 2 bots), the user is paid 333.33', () => {
    const p = plan(K(350));
    assert.deepStrictEqual([p.ok, p.winners, p.botsToAdd, p.share, p.cash, p.vault], [true, 3, 2, 333.33, 333.33, 'virtualPrizePool']);
});

test('Kazena 3 = 500: two ways (1 user + 1 bot), the user is paid 500 from Kazena 3', () => {
    const p = plan(K(0, 0, 500));
    assert.deepStrictEqual([p.ok, p.winners, p.botsToAdd, p.share, p.cash, p.vault], [true, 2, 1, 500, 500, 'vaultThreeBalance']);
});

test('Kazena 1 = 1000 or Kazena 2 >= 1000: the solo user is paid the full 1000, no bots', () => {
    const one = plan(K(1000));
    assert.deepStrictEqual([one.ok, one.winners, one.botsToAdd, one.cash, one.vault], [true, 1, 0, 1000, 'virtualPrizePool']);
    const two = plan(K(0, 1000));
    assert.deepStrictEqual([two.ok, two.winners, two.botsToAdd, two.cash, two.vault], [true, 1, 0, 1000, 'vaultTwoBalance']);
    const rich = plan(K(300, 2500));
    assert.deepStrictEqual([rich.winners, rich.vault], [1, 'vaultTwoBalance']);
});

test('below 200 (20, 30, 199.99): not even pot / 5 fits, so the user is blocked', () => {
    [K(20), K(30), K(199.99), K(0, 30), K(0, 0, 30), K(0, 0, 0), K(-50, -5, -1)].forEach((balances) => {
        const p = plan(balances);
        assert.strictEqual(p.ok, false, JSON.stringify(balances));
        assert.strictEqual(p.vault, null);
        assert.strictEqual(engine.humanPayoutBlocked(balances, 1000), true, JSON.stringify(balances));
    });
    [K(200), K(0, 200), K(0, 0, 200)].forEach((balances) => {
        assert.strictEqual(engine.humanPayoutBlocked(balances, 1000), false, JSON.stringify(balances));
    });
});

test('vaults are checked one at a time and never summed', () => {
    const spread = K(150, 150, 150);
    assert.ok(150 + 150 + 150 >= 200);
    assert.strictEqual(plan(spread).ok, false);
    assert.strictEqual(engine.humanPayoutBlocked(spread, 1000), true);
    assert.strictEqual(plan(K(150, 150, 200)).ok, true);
});

test('the split size follows the smallest number of winners any single vault can fund', () => {
    const table = [
        [200, 5], [249.99, 5], [250, 4], [333.32, 4], [333.33, 3], [499.99, 3], [500, 2], [999.99, 2], [1000, 1]
    ];
    table.forEach(([k1, winners]) => {
        const p = plan(K(k1));
        assert.strictEqual(p.winners, winners, 'K1 ' + k1);
        assert.ok(p.cash <= k1 + 1e-9, 'K1 ' + k1 + ' covers its own payout');
    });
});

test('a bonus winner (non-depositor) can only be paid from Kazena 1', () => {
    assert.strictEqual(plan(K(0, 1000, 500), { depositor: false }).ok, false);
    assert.strictEqual(engine.humanPayoutBlocked(K(0, 5000, 5000), 1000, { depositor: false }), true);
    const ok = plan(K(350, 1000, 500), { depositor: false });
    assert.deepStrictEqual([ok.ok, ok.winners, ok.vault], [true, 3, 'virtualPrizePool']);
});

test('two users already on the list: each cash share must fit, bots are added only to shrink it', () => {
    const p = plan(K(400), { humans: 2 });
    assert.deepStrictEqual([p.ok, p.winners, p.share, p.cash], [true, 5, 200, 400]);
    assert.strictEqual(plan(K(399), { humans: 2 }).ok, false);
    const three = plan(K(600), { humans: 3, bots: 1 });
    assert.deepStrictEqual([three.ok, three.winners, three.share, three.cash], [true, 5, 200, 600]);
    assert.strictEqual(plan(K(0), { humans: 1, bots: 0, pot: 0 }).ok, true, 'a zero pot pays nothing');
});

// 2. The gate that applies the plan to a winner list

test('enforceVaultCapacity adds exactly the bots the plan asks for and keeps every human', () => {
    [[200, 5], [350, 3], [999, 2], [1000, 1]].forEach(([k1, winners]) => {
        let seq = 0;
        const gate = engine.enforceVaultCapacity(crew(1, 0), {
            balances: K(k1), pot: 1000, injectBot: (list) => { seq += 1; list.push(bot(40 + seq)); return true; }
        });
        assert.strictEqual(gate.blocked, false);
        assert.strictEqual(gate.winners.length, winners, 'K1 ' + k1);
        assert.strictEqual(gate.winners.filter((w) => !w.player.isBot).length, 1);
        assert.strictEqual(gate.added, winners - 1);
    });
});

test('enforceVaultCapacity keeps bots already on the list and never removes any', () => {
    const gate = engine.enforceVaultCapacity(crew(1, 4), { balances: K(250), pot: 1000, injectBot: () => assert.fail('no bot needed') });
    assert.strictEqual(gate.winners.length, 5);
    assert.strictEqual(gate.added, 0);
    const wide = engine.enforceVaultCapacity(crew(1, 3), { balances: K(1000), pot: 1000, injectBot: () => assert.fail('no bot needed') });
    assert.strictEqual(wide.winners.length, 4);
});

test('enforceVaultCapacity blocks the human and closes on a bot when pot / 5 does not fit', () => {
    let injected = 0;
    const gate = engine.enforceVaultCapacity(crew(1, 0), {
        balances: K(30), pot: 1000, injectBot: (list) => { injected += 1; list.push(bot(80 + injected)); return true; }
    });
    assert.strictEqual(gate.blocked, true);
    assert.strictEqual(gate.winners.length, 1);
    assert.strictEqual(gate.winners[0].player.isBot, true);
    assert.strictEqual(gate.withheld.length, 1);
});

test('enforceVaultCapacity blocks a locked human closer too, and bots on the list stay', () => {
    const locked = Object.assign(human(1), { lockedHuman: true });
    const gate = engine.enforceVaultCapacity([locked, bot(1)], { balances: K(20), pot: 1000, injectBot: () => assert.fail('a bot is already on the list') });
    assert.strictEqual(gate.blocked, true);
    assert.deepStrictEqual(gate.winners.map((w) => w.player.phone), ['b1']);
});

test('enforceVaultCapacity blocks when the bots it needs cannot be found', () => {
    const gate = engine.enforceVaultCapacity(crew(1, 0), { balances: K(350), pot: 1000, injectBot: () => false });
    assert.strictEqual(gate.blocked, true);
    assert.strictEqual(gate.winners.filter((w) => !w.player.isBot).length, 0);
    const none = engine.enforceVaultCapacity(crew(1, 0), { balances: K(350), pot: 1000 });
    assert.strictEqual(none.blocked, true);
});

test('enforceVaultCapacity leaves bot-only lists alone', () => {
    const gate = engine.enforceVaultCapacity(crew(0, 3), { balances: K(0), pot: 1000, injectBot: () => assert.fail('nothing to add') });
    assert.strictEqual(gate.blocked, false);
    assert.strictEqual(gate.winners.length, 3);
    assert.strictEqual(gate.plan, null);
});

// 3. Settlement: no negative vaults, capacity routing

test('settleWinnerVault routes the cash to a vault that holds it and never goes negative', () => {
    const settle = (balances, shape, out) => engine.settleWinnerVault(balances, Object.assign({
        realMoneyOut: out, isWinnerDepositor: true, realWinnersCount: 1, botWinnersCount: 0, totalWinners: 1
    }, shape));
    const solo = settle(K(300, 1000, 0), {}, 1000);
    assert.deepStrictEqual([solo.charged, solo.balances], ['vaultTwoBalance', K(300, 0, 0)]);
    const pair = settle(K(300, 0, 500), { botWinnersCount: 1, totalWinners: 2 }, 500);
    assert.deepStrictEqual([pair.charged, pair.balances], ['vaultThreeBalance', K(300, 0, 0)]);
    const pairShort = settle(K(600, 0, 100), { botWinnersCount: 1, totalWinners: 2 }, 500);
    assert.deepStrictEqual([pairShort.charged, pairShort.balances], ['virtualPrizePool', K(100, 0, 100)], 'Kazena 3 is short, Kazena 1 covers');
    const bonus = settle(K(350, 1000, 500), { isWinnerDepositor: false }, 333.33);
    assert.deepStrictEqual([bonus.charged, bonus.balances.virtualPrizePool], ['virtualPrizePool', 16.67]);
});

test('settleWinnerVault drains no further than zero and reports any gap', () => {
    const short = engine.settleWinnerVault(K(300, 0, 0), { realMoneyOut: 1000, isWinnerDepositor: true, realWinnersCount: 1, botWinnersCount: 0, totalWinners: 1 });
    assert.ok(noNegative(short.balances));
    assert.strictEqual(short.shortfall, 700);
    const covered = engine.settleWinnerVault(K(5000), { realMoneyOut: 1000, isWinnerDepositor: false, realWinnersCount: 1, botWinnersCount: 0, totalWinners: 1 });
    assert.strictEqual(covered.shortfall, 0);
    const bots = engine.settleWinnerVault(K(5), { realMoneyOut: 0, isWinnerDepositor: false, realWinnersCount: 0, botWinnersCount: 2, totalWinners: 2 });
    assert.deepStrictEqual([bots.charged, bots.balances], [null, K(5)]);
});

// 4. Whole rounds, every winner mode

const MODES = ['real', 'mix', 'mix_dep', 'ai'];
const run = (balances, force, seeds, extra) => {
    const out = [];
    for (let seed = 1; seed <= (seeds || 40); seed++) {
        out.push(simulateRound(Object.assign({ seed, balances, configuredForce: force, prize: 1000, bots: 4, humans: 1, depositors: 1 }, extra || {})));
    }
    return out;
};

test('admin-forced "real" with pot 1000: Kazena 1 = 200 pays 200 in a five-way split', () => {
    run(K(200), 'real').forEach((r, i) => {
        assert.strictEqual(r.humanWon, true, 'seed ' + (i + 1));
        assert.deepStrictEqual([r.payout.humans, r.payout.bots, r.payout.split, r.payout.realMoneyOut], [1, 4, 200, 200]);
        assert.deepStrictEqual(r.payout.balances, K(0));
    });
});

test('admin-forced "real" with pot 1000: Kazena 1 = 350 pays 333.33 in a three-way split', () => {
    run(K(350), 'real').forEach((r) => {
        assert.deepStrictEqual([r.payout.humans, r.payout.bots, r.payout.split], [1, 2, 333.33]);
        assert.strictEqual(r.payout.balances.virtualPrizePool, 16.67);
    });
});

test('admin-forced "real" with pot 1000: Kazena 3 = 500 pays 500 in a two-way split from Kazena 3', () => {
    run(K(0, 0, 500), 'real').forEach((r) => {
        assert.deepStrictEqual([r.payout.humans, r.payout.bots, r.payout.split, r.payout.charged], [1, 1, 500, 'vaultThreeBalance']);
        assert.deepStrictEqual(r.payout.balances, K(0, 0, 0));
    });
});

test('admin-forced "real" with pot 1000: Kazena 1 = 1000 or Kazena 2 = 1000 pays the solo user 1000', () => {
    run(K(1000), 'real').forEach((r) => {
        assert.deepStrictEqual([r.payout.humans, r.payout.bots, r.payout.split, r.payout.charged], [1, 0, 1000, 'virtualPrizePool']);
        assert.deepStrictEqual(r.payout.balances, K(0));
    });
    run(K(0, 1000), 'real').forEach((r) => {
        assert.deepStrictEqual([r.payout.humans, r.payout.bots, r.payout.split, r.payout.charged], [1, 0, 1000, 'vaultTwoBalance']);
        assert.deepStrictEqual(r.payout.balances, K(0));
    });
});

test('pot 1000 with 20 or 30 Birr in any vault: the user is blocked and a bot closes by call 23, in every winner mode', () => {
    [K(20), K(30), K(0, 20), K(0, 30), K(0, 0, 20), K(0, 0, 30), K(199.99), K(0, 0, 199.99), K(60, 60, 60)].forEach((balances) => {
        MODES.forEach((force) => {
            run(balances, force, 25).forEach((r, i) => {
                const label = force + ' ' + JSON.stringify(balances) + ' seed ' + (i + 1);
                assert.strictEqual(r.humanWon, false, label);
                assert.strictEqual(r.botWon, true, label);
                assert.ok(r.endedOn >= engine.FINISH_CALL_MIN && r.endedOn <= engine.HARD_CAP_CALLS, label + ': ended on ' + r.endedOn);
                assert.strictEqual(r.payout.realMoneyOut, 0, label);
                assert.deepStrictEqual(r.payout.balances, balances, label + ': no vault is touched');
            });
        });
    });
});

test('no vault ever goes negative and no human share ever exceeds its vault, across modes and balances', () => {
    const balancesList = [
        K(200), K(250), K(300), K(350), K(450), K(500), K(999), K(1000), K(1500), K(5000),
        K(0, 1000), K(0, 400), K(0, 0, 500), K(0, 0, 250), K(120, 0, 500), K(0, 300, 300), K(350, 1000, 500)
    ];
    let human = 0;
    balancesList.forEach((balances) => {
        MODES.forEach((force) => {
            run(balances, force, 25).forEach((r, i) => {
                const label = force + ' ' + JSON.stringify(balances) + ' seed ' + (i + 1);
                const p = r.payout;
                assert.ok(noNegative(p.balances), label + ': ' + JSON.stringify(p.balances));
                assert.strictEqual(p.shortfall || 0, 0, label + ': shortfall');
                assert.ok(r.winners.length <= engine.PAYOUT_MAX_WINNERS, label + ': winners ' + r.winners.length);
                if (p.humans > 0) {
                    human += 1;
                    assert.ok(p.charged, label);
                    assert.ok(p.realMoneyOut <= balances[p.charged] + 1e-9, label + ': ' + p.realMoneyOut + ' from ' + p.charged);
                }
            });
        });
    });
    assert.ok(human > 200, 'human wins were exercised: ' + human);
});

test('two users on the same ball are never paid beyond one vault: the split shrinks or the humans are blocked', () => {
    [K(400), K(399), K(1000), K(250), K(0, 0, 500), K(0, 0, 1000)].forEach((balances) => {
        ['real', 'mix_dep'].forEach((force) => {
            run(balances, force, 40, { humans: 3, depositors: 3 }).forEach((r, i) => {
                const label = force + ' ' + JSON.stringify(balances) + ' seed ' + (i + 1);
                assert.ok(noNegative(r.payout.balances), label);
                assert.strictEqual(r.payout.shortfall || 0, 0, label);
                if (r.payout.humans > 0) assert.ok(r.payout.realMoneyOut <= balances[r.payout.charged] + 1e-9, label);
            });
        });
    });
});

test('a vault that drains to 30 Birr mid-round blocks a human who has not finished yet', () => {
    [4, 10, 16].forEach((drainAt) => {
        let blocked = 0;
        run(K(350), 'real', 40, { balancesAt: (n) => (n >= drainAt ? K(30) : K(350)) }).forEach((r, i) => {
            const label = 'drain at ' + drainAt + ' seed ' + (i + 1);
            assert.ok(noNegative(r.payout.balances), label);
            if (r.endedOn > drainAt) {
                blocked += 1;
                assert.strictEqual(r.humanWon, false, label);
                assert.strictEqual(r.botWon, true, label);
            }
        });
        if (drainAt <= 10) assert.ok(blocked > 0, 'drain at ' + drainAt + ' caught open rounds');
    });
});

test('the admin "ai" plan and the capacity gate agree: Kazena 1 = 300 never ends in a deficit', () => {
    run(K(300), 'ai', 100, { bots: 5, humans: 2, depositors: 2 }).forEach((r, i) => {
        assert.ok(noNegative(r.payout.balances), 'seed ' + (i + 1) + ' ' + JSON.stringify(r.payout.balances));
        assert.strictEqual(r.payout.shortfall || 0, 0);
    });
});

// 5. The server runs the same gate

test('server.js applies the capacity gate at the draw tick and again at settlement, with no negative-vault switch', () => {
    assert.ok(!server.includes('allowNegativeVault'));
    assert.ok(!/allowNegative:\s*(humanPayout|true)/.test(server));
    assert.ok(server.includes('payoutBlocked: gameEngine.humanPayoutBlocked(GLOBAL_SETTINGS, totalPrizePool + jackpotBoostAmount)'));
    const declareStart = server.indexOf('async function declareWinners');
    const declare = server.slice(declareStart, declareStart + 9000);
    assert.ok(declare.includes('gameEngine.enforceVaultCapacity('));
    assert.ok(declare.includes('gameEngine.humanPayoutBlocked(GLOBAL_SETTINGS, pot)'));
    const tickAt = server.indexOf('const capacity = gameEngine.enforceVaultCapacity(');
    const declareCall = server.indexOf('declareWinners(winnersThisRound, { eligCtx })');
    assert.ok(tickAt !== -1 && declareCall > tickAt, 'the tick tops the winners up before it declares them');
    const settleAt = server.indexOf('gameEngine.settleWinnerVault(');
    assert.ok(server.slice(settleAt, settleAt + 700).includes('totalWinners'), 'settlement routes by the final winner shape');
});

// 6. A human who finishes on the bots' count is paid or the count moves

test('humanWinWouldBeWithheld: a payable human beside four bots is a co-winner', () => {
    assert.strictEqual(engine.humanWinWouldBeWithheld(crew(1, 4), { balances: K(1000, 0, 0), pot: 1000 }), false);
});

test('humanWinWouldBeWithheld: a human the vaults cannot cover beside four bots is withheld', () => {
    assert.strictEqual(engine.humanWinWouldBeWithheld(crew(1, 4), { balances: K(50, 50, 50), pot: 1000 }), true);
});

test('humanWinWouldBeWithheld: bot-only winners are never withheld', () => {
    assert.strictEqual(engine.humanWinWouldBeWithheld(crew(0, 4), { balances: K(0, 0, 0), pot: 1000 }), false);
});

test('a ball that finishes the bots and an unpayable human is swapped for another count', () => {
    const humanBall = 7;
    const completes = (n) => Number(n) === humanBall
        && engine.humanWinWouldBeWithheld(crew(1, 4), { balances: K(50, 50, 50), pot: 1000 });
    const steered = engine.steerAwayFromHumanCompletion(humanBall, {
        payoutBlocked: true,
        pool: [7, 9, 11],
        botCompleting: [7],
        mustClose: false,
        completesHuman: completes,
        rng: () => 0.1
    });
    assert.strictEqual(steered.swapped, true);
    assert.notStrictEqual(steered.num, humanBall);
});

test('a ball that finishes the bots and a payable human is kept as a shared win', () => {
    const completes = () => engine.humanWinWouldBeWithheld(crew(1, 4), { balances: K(1000, 0, 0), pot: 1000 });
    const steered = engine.steerAwayFromHumanCompletion(7, {
        payoutBlocked: true,
        pool: [7, 9, 11],
        botCompleting: [7],
        mustClose: false,
        completesHuman: completes,
        rng: () => 0.1
    });
    assert.strictEqual(steered.swapped, false);
    assert.strictEqual(steered.num, 7);
});

test('server.js steers the drawn ball away from a human the vaults cannot pay, not only when every vault is empty', () => {
    const at = server.indexOf('const completesWithheldHuman');
    assert.ok(at !== -1);
    const block = server.slice(at - 1200, at + 1600);
    assert.ok(block.includes('gameEngine.humanWinWouldBeWithheld('));
    assert.ok(block.includes('gameEngine.steerAwayFromHumanCompletion('));
    assert.ok(!block.includes('if (!ballAlreadyCalled && eligCtx.payoutBlocked)'));
});

console.log('\n' + passed + ' tests passed');
