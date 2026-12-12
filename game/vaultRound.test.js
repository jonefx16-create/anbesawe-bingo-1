'use strict';

/**
 * Round-level checks for the Kazena vault rules, run through the server-tick
 * replay in vaultRoundHarness.js. Each section traces one case: all three
 * vaults empty, each vault funded on its own, boundary balances, a vault
 * draining or filling mid-round, and a round with no bot seated.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const engine = require('./index');
const { simulateRound, finishesCard } = require('./vaultRoundHarness');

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

const SEEDS = 40;
const EMPTY = { virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 0 };
const FORCES = ['bots', 'real', 'mix', 'mix_dep', 'ai'];

function rounds(make, seeds) {
    const out = [];
    for (let seed = 1; seed <= (seeds || SEEDS); seed++) out.push(simulateRound(make(seed)));
    return out;
}

function humanFinished(round) {
    return round.humans.some((p) => finishesCard(p, round.called));
}

function assertClosedOnBot(round, label) {
    assert.strictEqual(round.humanWon, false, label + ': a human was settled');
    assert.strictEqual(humanFinished(round), false, label + ': a real card finished on the called list');
    assert.strictEqual(round.botWon, true, label + ': no bot closed the round');
    assert.ok(round.endedOn >= engine.FINISH_CALL_MIN && round.endedOn <= engine.HARD_CAP_CALLS, label + ': closed on call ' + round.endedOn);
    assert.strictEqual(new Set(round.called).size, round.called.length, label + ': a ball was called twice');
}

test('all three vaults empty: every admin winner mode ends on a bot between call 14 and call 23', () => {
    FORCES.forEach((force) => {
        rounds((seed) => ({ seed, balances: EMPTY, configuredForce: force })).forEach((round, i) => {
            assertClosedOnBot(round, force + ' seed ' + (i + 1));
            assert.strictEqual(round.planReasons[0], 'bots', force + ' seed ' + (i + 1) + ' plan');
            assert.strictEqual(round.winners.some((w) => !w.player.isBot), false);
        });
    });
});

test('all three vaults empty: the picker already avoids finishing balls, so no ball is swapped', () => {
    FORCES.forEach((force) => {
        rounds((seed) => ({ seed, balances: EMPTY, configuredForce: force })).forEach((round, i) => {
            assert.deepStrictEqual(round.swaps, [], force + ' seed ' + (i + 1) + ' swapped a ball');
            assert.strictEqual(round.capClosed, undefined, 'a seated bot closes on its own card');
        });
    });
});

test('all three vaults empty: a picker that hands back finishing balls is overruled on every call up to 23', () => {
    let swapped = 0;
    FORCES.forEach((force) => {
        rounds((seed) => ({ seed, balances: EMPTY, configuredForce: force, hostile: true })).forEach((round, i) => {
            const label = force + ' seed ' + (i + 1);
            assertClosedOnBot(round, label);
            round.swaps.forEach((swap) => {
                swapped += 1;
                const before = round.called.slice(0, swap.call - 1);
                assert.ok(swap.call <= engine.HARD_CAP_CALLS, label + ': swap on call ' + swap.call);
                assert.ok(round.humans.some((p) => finishesCard(p, before.concat([swap.from]))), label + ': the swapped-out ball did not finish a real card');
                assert.ok(!round.humans.some((p) => finishesCard(p, before.concat([swap.to]))), label + ': the replacement finishes a real card');
                assert.strictEqual(round.called[swap.call - 1], swap.to, label + ': the replacement is what was called');
            });
        });
    });
    assert.ok(swapped > 0, 'the hostile picker must force swaps');
});

test('each vault funded on its own, or all three: a real player is settled normally (no block, no swap)', () => {
    const funded = {
        'Kazena 1 only': { virtualPrizePool: 5000, vaultTwoBalance: 0, vaultThreeBalance: 0 },
        'Kazena 2 only': { virtualPrizePool: 0, vaultTwoBalance: 5000, vaultThreeBalance: 0 },
        'Kazena 3 only': { virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 5000 },
        'Kazena 1 + 2 + 3': { virtualPrizePool: 5000, vaultTwoBalance: 5000, vaultThreeBalance: 5000 }
    };
    Object.keys(funded).forEach((name) => {
        assert.strictEqual(engine.vaultsAreEmpty(funded[name]), false, name);
        rounds((seed) => ({ seed, balances: funded[name], configuredForce: 'real' })).forEach((round, i) => {
            const label = name + ' seed ' + (i + 1);
            assert.strictEqual(round.humanWon, true, label + ': a real player should win');
            assert.strictEqual(round.winners.every((w) => !w.player.isBot), true, label + ': real-only round also paid a bot');
            assert.strictEqual(round.gate, null, label + ': the settlement gate must not engage');
            assert.deepStrictEqual(round.swaps, [], label + ': no ball may be swapped while a vault holds Birr');
            assert.ok(round.endedOn >= engine.FINISH_CALL_MIN && round.endedOn <= engine.HARD_CAP_CALLS, label + ': closed on call ' + round.endedOn);
            assert.strictEqual(round.emptyTicks.some(Boolean), false);
        });
    });
});

test('the same real-winner setting gives a human win with any vault funded and a bot win when all are empty', () => {
    const combos = [];
    [0, 1].forEach((a) => [0, 1].forEach((b) => [0, 1].forEach((c) => combos.push([a, b, c]))));
    assert.strictEqual(combos.length, 8);
    combos.forEach((combo) => {
        const balances = { virtualPrizePool: combo[0] * 800, vaultTwoBalance: combo[1] * 800, vaultThreeBalance: combo[2] * 800 };
        const allEmpty = combo.every((flag) => flag === 0);
        assert.strictEqual(engine.vaultsAreEmpty(balances), allEmpty, JSON.stringify(combo));
        const outcome = rounds((seed) => ({ seed, balances, configuredForce: 'real' }), 15);
        outcome.forEach((round, i) => {
            assert.strictEqual(round.humanWon, !allEmpty, JSON.stringify(combo) + ' seed ' + (i + 1));
            assert.strictEqual(round.botWon, allEmpty, JSON.stringify(combo) + ' seed ' + (i + 1));
        });
    });
});

test('which vault is funded changes the admin "ai" plan, and all-empty always plans a bot win', () => {
    const plan = (balances) => simulateRound({ seed: 3, balances, configuredForce: 'ai' }).planReasons[0];
    assert.strictEqual(plan({ virtualPrizePool: 5000, vaultTwoBalance: 0, vaultThreeBalance: 0 }), 'real', 'Kazena 1 covers the pot');
    assert.strictEqual(plan({ virtualPrizePool: 0, vaultTwoBalance: 5000, vaultThreeBalance: 0 }), 'mix_dep', 'Kazena 2 covers the pot for a depositor');
    assert.strictEqual(plan({ virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 5000 }), 'mix_dep', 'Kazena 3 covers half the pot for a depositor');
    assert.strictEqual(plan(EMPTY), 'bots');
});

test('boundary balances (pot 100): a vault holding at least pot / 5 = 20 unblocks, less than that does not', () => {
    const cases = [
        [{ virtualPrizePool: 20, vaultTwoBalance: 0, vaultThreeBalance: 0 }, false],
        [{ virtualPrizePool: 19.99, vaultTwoBalance: 0, vaultThreeBalance: 0 }, true],
        [{ virtualPrizePool: 0, vaultTwoBalance: 20, vaultThreeBalance: 0 }, false],
        [{ virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 20 }, false],
        [{ virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 19.99 }, true],
        [{ virtualPrizePool: 15, vaultTwoBalance: 15, vaultThreeBalance: 15 }, true],
        [{ virtualPrizePool: -50, vaultTwoBalance: -1, vaultThreeBalance: 0 }, true],
        [{ virtualPrizePool: -50, vaultTwoBalance: 0, vaultThreeBalance: 25 }, false],
        [{ virtualPrizePool: undefined, vaultTwoBalance: null, vaultThreeBalance: 'abc' }, true]
    ];
    cases.forEach((entry) => {
        const blocked = entry[1];
        assert.strictEqual(engine.humanPayoutBlocked(entry[0], 100), blocked, JSON.stringify(entry[0]));
        rounds((seed) => ({ seed, balances: entry[0], configuredForce: 'real', prize: 100 }), 12).forEach((round, i) => {
            assert.strictEqual(round.humanWon, !blocked, JSON.stringify(entry[0]) + ' seed ' + (i + 1));
            if (!blocked) assert.strictEqual(round.payout.shortfall, 0, 'the charged vault covers the payout');
        });
    });
});

test('a seated bot count of one or many, and many humans, still closes on a bot by call 23', () => {
    [{ bots: 1, humans: 3 }, { bots: 2, humans: 8, depositors: 5 }, { bots: 5, humans: 12, depositors: 6 }].forEach((shape) => {
        rounds((seed) => Object.assign({ seed, balances: EMPTY, configuredForce: 'real' }, shape), 25).forEach((round, i) => {
            assertClosedOnBot(round, JSON.stringify(shape) + ' seed ' + (i + 1));
        });
    });
});

test('no bot seated and empty vaults: the round is closed on a bot at the 23rd call, never later and never on a human', () => {
    [false, true].forEach((hostile) => {
        rounds((seed) => ({ seed, balances: EMPTY, configuredForce: 'bots', bots: 0, hostile }), 30).forEach((round, i) => {
            const label = 'hostile=' + hostile + ' seed ' + (i + 1);
            assert.strictEqual(round.humanWon, false, label);
            assert.strictEqual(humanFinished(round), false, label + ': a real card finished');
            assert.strictEqual(round.botWon, true, label);
            assert.strictEqual(round.endedOn, engine.HARD_CAP_CALLS, label + ': ended on call ' + round.endedOn);
            assert.strictEqual(round.capClosed, true, label);
            assert.strictEqual(round.winners.every((w) => w.syntheticClose), true, label);
        });
    });
});

test('vaults drained to zero mid-round: a round that is still open is taken from the human and ends on a bot by call 23', () => {
    [5, 12, 18].forEach((drainAt) => {
        const funded = { virtualPrizePool: 0, vaultTwoBalance: 5000, vaultThreeBalance: 0 };
        let blockedRounds = 0;
        let swaps = 0;
        rounds((seed) => ({ seed, balancesAt: (n) => (n >= drainAt ? EMPTY : funded), configuredForce: 'real' })).forEach((round, i) => {
            const label = 'drain at ' + drainAt + ' seed ' + (i + 1);
            assert.strictEqual(round.planReasons[0], 'real', label + ': the round was planned for a human while funded');
            assert.ok(round.endedOn <= engine.HARD_CAP_CALLS, label + ': ended on call ' + round.endedOn);
            if (round.endedOn <= drainAt) {
                assert.strictEqual(round.humanWon, true, label + ': it finished while still funded, so the human is settled');
                assert.deepStrictEqual(round.swaps, [], label);
                return;
            }
            blockedRounds += 1;
            assert.strictEqual(round.humanWon, false, label);
            assert.strictEqual(humanFinished(round), false, label);
            assert.strictEqual(round.botWon, true, label);
            round.swaps.forEach((swap) => assert.ok(swap.call > drainAt, label + ': swapped on call ' + swap.call + ' before the vaults emptied'));
            swaps += round.swaps.length;
        });
        if (drainAt <= 12) {
            assert.ok(blockedRounds > 0, 'drain at ' + drainAt + ' should catch rounds that were still open');
            assert.ok(swaps > 0, 'drain at ' + drainAt + ' should force swaps away from the human the plan was steering to');
        }
    });
});

test('vaults funded mid-round: no ball is swapped once Birr is in a vault and a human is no longer blocked', () => {
    const funded = { virtualPrizePool: 0, vaultTwoBalance: 5000, vaultThreeBalance: 0 };
    rounds((seed) => ({ seed, balancesAt: (n) => (n >= 8 ? funded : EMPTY), configuredForce: 'real', hostile: true })).forEach((round, i) => {
        const label = 'fund at 8 seed ' + (i + 1);
        round.swaps.forEach((swap) => assert.ok(swap.call <= 8, label + ': swapped on call ' + swap.call + ' after funding'));
        assert.strictEqual(round.emptyTicks.slice(8).some(Boolean), false);
    });
});

test('mustCloseOnBot fires only at the call cap, with empty vaults and no winner', () => {
    const cap = engine.HARD_CAP_CALLS;
    assert.strictEqual(cap, 23);
    assert.strictEqual(engine.mustCloseOnBot({ payoutBlocked: true, winnerCount: 0, calledCount: cap }), true);
    assert.strictEqual(engine.mustCloseOnBot({ payoutBlocked: true, winnerCount: 0, calledCount: cap + 1 }), true, 'a failed claim keeps retrying');
    assert.strictEqual(engine.mustCloseOnBot({ payoutBlocked: true, winnerCount: 0, calledCount: cap - 1 }), false);
    assert.strictEqual(engine.mustCloseOnBot({ payoutBlocked: true, winnerCount: 1, calledCount: cap }), false);
    assert.strictEqual(engine.mustCloseOnBot({ payoutBlocked: false, winnerCount: 0, calledCount: cap }), false);
    assert.strictEqual(engine.mustCloseOnBot({ winnerCount: 0, calledCount: cap }), false);
    assert.strictEqual(engine.mustCloseOnBot(), false);
});

test('the server tick closes on a bot at the cap before it resolves winners', () => {
    const capAt = server.indexOf('gameEngine.mustCloseOnBot(');
    const winnersAt = server.indexOf('if (winnersThisRound.length > 0) {\n                const lockedAtClose');
    const seenAt = server.indexOf('const seenWinCards = new Set();');
    assert.ok(seenAt !== -1 && capAt > seenAt, 'it runs after seenWinCards exists');
    assert.ok(winnersAt > capAt, 'it runs before the winner block');
    const block = server.slice(capAt, winnersAt);
    assert.ok(block.includes('claimSyntheticBot'));
    assert.ok(block.includes('eligCtx.payoutBlocked'));
});

console.log('\n' + passed + ' tests passed');
