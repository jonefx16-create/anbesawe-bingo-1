'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const engine = require('./index');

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

const human = (phone, extra) => ({ player: { phone, isBot: false, name: phone }, ticket: { id: 1 }, authenticClose: true, ...extra });
const bot = (phone) => ({ player: { phone, isBot: true, name: phone }, ticket: { id: 2 }, syntheticClose: true });

test('vaultsAreEmpty is true only when Kazena 1, 2, and 3 all hold nothing', () => {
    assert.strictEqual(engine.vaultsAreEmpty({ virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 0 }), true);
    assert.strictEqual(engine.vaultsAreEmpty({}), true);
    assert.strictEqual(engine.vaultsAreEmpty(null), true);
    assert.strictEqual(engine.vaultsAreEmpty({ virtualPrizePool: 'x', vaultTwoBalance: NaN }), true);
    assert.strictEqual(engine.vaultsAreEmpty({ virtualPrizePool: -40, vaultTwoBalance: 0, vaultThreeBalance: -5 }), true, 'a deficit is not money');
    assert.strictEqual(engine.vaultsAreEmpty({ virtualPrizePool: 0.01, vaultTwoBalance: 0, vaultThreeBalance: 0 }), false);
    assert.strictEqual(engine.vaultsAreEmpty({ virtualPrizePool: 0, vaultTwoBalance: 10, vaultThreeBalance: 0 }), false);
    assert.strictEqual(engine.vaultsAreEmpty({ virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 3 }), false);
});

test('empty Kazena vaults block every real player and leave bots alone', () => {
    const open = { allowBonusWin: true, activeCooldowns: {}, timeBans: {} };
    const empty = Object.assign({ payoutBlocked: true }, open);
    const depositor = { phone: '0911', isBot: false, hasDeposited: true, realBetAmount: 20 };
    const botPlayer = { phone: 'bot1', isBot: true };

    assert.strictEqual(engine.classifyPlayer(depositor, open).blocked, false);
    const blocked = engine.classifyPlayer(depositor, empty);
    assert.strictEqual(blocked.blocked, true);
    assert.strictEqual(blocked.isStandard, false);
    assert.strictEqual(blocked.tier, engine.TIER.STANDARD);
    assert.strictEqual(engine.classifyPlayer(botPlayer, empty).blocked, false);
    assert.strictEqual(engine.classifyPlayer(depositor, Object.assign({ payoutBlocked: false }, open)).blocked, false);

    assert.strictEqual(engine.isRestrictedFromWinning(depositor, empty), true);
    assert.strictEqual(engine.isRestrictedFromWinning(depositor, open), false);
    assert.strictEqual(engine.isRestrictedFromWinning(botPlayer, empty), false);
    assert.strictEqual(engine.isPrimaryTargetEligible(depositor, empty), false);

    const sets = engine.buildEligibilitySets([depositor, { phone: '0912', hasDeposited: true }], empty);
    assert.deepStrictEqual(sets.eligibleRealPhones, []);
    assert.deepStrictEqual(sets.depositorPhones, []);
    assert.deepStrictEqual(sets.blockedPhones.sort(), ['0911', '0912']);

    const plan = engine.planRoundWinner({
        configuredForce: 'real',
        eligibleRealCount: sets.eligibleRealPhones.length,
        depositorCount: sets.depositorPhones.length,
        botCount: 3
    }, engine.createBotWinController());
    assert.strictEqual(plan.forceWinner, 'bots', 'an empty-vault round is steered to a bot win');
});

test('withholdHumanWinners passes everyone through while the vaults hold Birr', () => {
    const list = [human('0911'), bot('b1')];
    const out = engine.withholdHumanWinners(list, { payoutBlocked: false });
    assert.deepStrictEqual(out.winners, list);
    assert.strictEqual(out.blocked, false);
    assert.deepStrictEqual(engine.withholdHumanWinners(list).winners, list);
    assert.deepStrictEqual(engine.withholdHumanWinners(list, { payoutBlocked: 'yes' }).winners, list);
});

test('withholdHumanWinners drops every human, locked closers included, and keeps bots', () => {
    const closer = human('0911', { ticket: { id: 7, isClosed: true, status: 'won' } });
    assert.strictEqual(engine.isLockedHumanWinner(closer), true);
    const mixed = [closer, bot('b1'), human('0912')];
    const out = engine.withholdHumanWinners(mixed, { payoutBlocked: true });
    assert.strictEqual(out.blocked, true);
    assert.strictEqual(out.withheld.length, 2);
    assert.deepStrictEqual(out.winners.map((w) => w.player.phone), ['b1']);
});

test('withholdHumanWinners closes a human-only round on an injected bot', () => {
    let calls = 0;
    const out = engine.withholdHumanWinners([human('0911')], {
        payoutBlocked: true,
        injectBot: (list) => { calls += 1; list.push(bot('house')); return true; }
    });
    assert.strictEqual(calls, 1);
    assert.deepStrictEqual(out.winners.map((w) => w.player.phone), ['house']);
    assert.strictEqual(out.winners.some((w) => !w.player.isBot), false);

    const retried = engine.withholdHumanWinners([human('0911')], {
        payoutBlocked: true,
        injectBot: (list) => {
            calls += 1;
            if (calls < 4) return false;
            list.push(bot('house'));
            return true;
        }
    });
    assert.strictEqual(retried.winners.length, 1, 'a failed bot claim is retried');

    const none = engine.withholdHumanWinners([human('0911')], { payoutBlocked: true, injectBot: () => false });
    assert.deepStrictEqual(none.winners, [], 'a human is never left on the list when no bot can be claimed');
});

test('a bot-only list is untouched and no extra bot is injected', () => {
    let calls = 0;
    const out = engine.withholdHumanWinners([bot('b1'), bot('b2')], {
        payoutBlocked: true,
        injectBot: () => { calls += 1; return true; }
    });
    assert.strictEqual(calls, 0);
    assert.strictEqual(out.blocked, false);
    assert.strictEqual(out.winners.length, 2);
});

test('with empty vaults a bot-only settlement debits nothing from any vault', () => {
    const balances = { virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 0 };
    const settled = engine.settleWinnerVault(balances, {
        realMoneyOut: 0,
        isWinnerDepositor: false,
        realWinnersCount: 0,
        botWinnersCount: 1,
        totalWinners: 1,
        allowNegative: false
    });
    assert.strictEqual(settled.charged, null);
    assert.deepStrictEqual(settled.balances, balances);
});


function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function shuffled(list, rng) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
    }
    return arr;
}

function seat(phone, id, isBot, mix, extra) {
    return Object.assign({ phone, name: phone, isBot, ticketsData: [{ id, grid: engine.generateFixedCard(id, mix) }] }, extra || {});
}

function finishes(player, called) {
    return (player.ticketsData || []).some((t) => engine.checkBingo(t.grid, called) || engine.checkFourCorners(t.grid, called));
}

function finishers(players, called, pool) {
    return pool.filter((n) => {
        const next = called.concat([n]);
        return players.some((p) => finishes(p, next));
    });
}

// Mirrors the server tick while the Kazena vaults are empty: every human is
// blocked, nobody is targeted, the picker runs, then the final ball guard.
// hostile replaces the picker's choice with a human-finishing ball whenever
// one exists, to stand in for its emergency fallbacks.
function simulateEmptyVaultRound(seed, hostile) {
    const rng = mulberry32(seed);
    const mix = 2000 + seed;
    const humans = [
        seat('h1-' + seed, 11 + (seed % 40), false, mix, { hasDeposited: true }),
        seat('h2-' + seed, 130 + (seed % 40), false, mix, { hasDeposited: true }),
        seat('h3-' + seed, 260 + (seed % 40), false, mix, { hasDeposited: false })
    ];
    const bots = [0, 1, 2].map((i) => seat('bot-' + seed + '-' + i, 400 + i * 37 + (seed % 20), true, mix));
    const all = humans.concat(bots);
    const lineIndex = engine.buildRoundLineIndex(all);
    engine.primeDrawLookup(lineIndex, all);
    let pool = shuffled(Array.from({ length: 75 }, (_, i) => i + 1), rng);
    const called = [];
    const finishCall = 14 + Math.floor(rng() * 10);
    let swaps = 0;
    for (let turn = 1; turn <= 75; turn++) {
        const humanHits = finishers(humans, called, pool);
        const botHits = finishers(bots, called, pool);
        lineIndex.syncCalled(called);
        const choice = engine.chooseDrawnBall({
            currentTurn: turn,
            finishCall,
            forceWinner: 'bots',
            botCount: 0,
            called,
            pool,
            targetPlayers: [],
            botPlayers: bots,
            others: humans,
            completing: finishers(all, called, pool),
            botCompleting: botHits,
            userCompleting: [],
            fourCorner: [],
            blockedCompleting: humanHits,
            lineIndex,
            rng,
            fullPrize: 100,
            depositor: false,
            vaultTwo: 0,
            virtualPool: 0
        });
        let num = choice && choice.num != null ? choice.num : pool[0];
        if (hostile && humanHits.length) num = humanHits[Math.floor(rng() * humanHits.length)];
        const steered = engine.steerAwayFromHumanCompletion(num, {
            payoutBlocked: true,
            pool,
            botCompleting: botHits,
            mustClose: turn >= engine.HARD_CAP_CALLS,
            completesHuman: (n) => humans.some((p) => finishes(p, called.concat([n]))),
            rng
        });
        if (steered.swapped) swaps += 1;
        num = steered.num;
        pool = pool.filter((n) => n !== num);
        called.push(num);
        lineIndex.noteCalled(num);
        const humanWon = humans.some((p) => finishes(p, called));
        const botWon = bots.some((p) => finishes(p, called));
        if (humanWon) return { humanWon: true, botWon, calls: called.length, swaps };
        if (botWon) return { humanWon: false, botWon: true, calls: called.length, swaps };
    }
    return { humanWon: false, botWon: false, calls: called.length, swaps };
}

test('empty vaults: across 80 seeded rounds no real card finishes and a bot closes inside the call cap', () => {
    for (let seed = 1; seed <= 80; seed++) {
        const round = simulateEmptyVaultRound(seed, false);
        assert.strictEqual(round.humanWon, false, 'seed ' + seed + ' finished a real card on call ' + round.calls);
        assert.strictEqual(round.botWon, true, 'seed ' + seed + ' never closed on a bot');
        assert.ok(round.calls >= engine.FINISH_CALL_MIN && round.calls <= engine.HARD_CAP_CALLS, 'seed ' + seed + ' closed on call ' + round.calls);
    }
});

test('empty vaults: even when the picker hands back a finishing ball every time, the guard keeps real cards open', () => {
    let swapsSeen = 0;
    for (let seed = 1; seed <= 80; seed++) {
        const round = simulateEmptyVaultRound(seed, true);
        assert.strictEqual(round.humanWon, false, 'seed ' + seed + ' finished a real card on call ' + round.calls + ' despite the guard');
        swapsSeen += round.swaps;
    }
    assert.ok(swapsSeen > 0, 'the hostile picker must have forced at least one swap');
});

test('steerAwayFromHumanCompletion leaves a safe ball and a funded round alone', () => {
    const completesHuman = (n) => n === 7;
    const base = { pool: [7, 8, 9], completesHuman };
    assert.deepStrictEqual(engine.steerAwayFromHumanCompletion(8, Object.assign({ payoutBlocked: true }, base)), { num: 8, swapped: false, unavoidable: false });
    assert.deepStrictEqual(engine.steerAwayFromHumanCompletion(7, Object.assign({ payoutBlocked: false }, base)), { num: 7, swapped: false, unavoidable: false });
    assert.deepStrictEqual(engine.steerAwayFromHumanCompletion(7, base), { num: 7, swapped: false, unavoidable: false });
    assert.strictEqual(engine.steerAwayFromHumanCompletion(null, Object.assign({ payoutBlocked: true }, base)).swapped, false);
});

test('steerAwayFromHumanCompletion swaps a finishing ball and picks the right kind of replacement', () => {
    const completesHuman = (n) => n === 7 || n === 8;
    const ctx = { payoutBlocked: true, pool: [7, 8, 9, 10], completesHuman, botCompleting: [10], rng: () => 0.3 };
    const early = engine.steerAwayFromHumanCompletion(7, ctx);
    assert.strictEqual(early.swapped, true);
    assert.strictEqual(early.num, 9, 'a neutral ball is preferred before the call cap');
    const capped = engine.steerAwayFromHumanCompletion(7, Object.assign({ mustClose: true }, ctx));
    assert.strictEqual(capped.num, 10, 'a bot-finishing ball is preferred at the call cap');
    for (let i = 0; i < 20; i++) {
        const out = engine.steerAwayFromHumanCompletion(7, Object.assign({}, ctx, { rng: Math.random }));
        assert.ok(!completesHuman(out.num), 'the replacement never finishes a real card');
    }
});

test('steerAwayFromHumanCompletion reports when every remaining ball finishes a real card', () => {
    const out = engine.steerAwayFromHumanCompletion(7, { payoutBlocked: true, pool: [7, 8], completesHuman: () => true });
    assert.deepStrictEqual(out, { num: 7, swapped: false, unavoidable: true });
});

test('the round loop and declareWinners both route human winners through the vault gate', () => {
    assert.ok(server.includes('payoutBlocked: gameEngine.humanPayoutBlocked(GLOBAL_SETTINGS, totalPrizePool + jackpotBoostAmount)'), 'eligCtx carries the live balances');

    const declareStart = server.indexOf('async function declareWinners');
    const declareEnd = server.indexOf('\nasync function ', declareStart + 10) === -1
        ? server.length
        : server.indexOf('\nasync function ', declareStart + 10);
    const declare = server.slice(declareStart, declareEnd);
    const restoreAt = declare.indexOf('restoreLockedHumanWinners(winners, submittedWinners)');
    const gateAt = declare.indexOf('winners = withholdHumans(winners)');
    const lockAt = declare.indexOf('gameState = "FINISHED"');
    assert.ok(restoreAt !== -1 && gateAt > restoreAt, 'the gate runs after the locked-closer restore');
    assert.ok(lockAt > gateAt, 'the gate runs before the round is locked or any ticket is closed');
    assert.ok(declare.indexOf('closeWinningTicket') > gateAt);
    const absorbs = declare.split('withholdHumans(gameEngine.absorbMissedRealWinners(').length - 1;
    assert.strictEqual(absorbs, 2, 'both absorbMissedRealWinners calls are gated');
    assert.ok(!/[^(]gameEngine\.absorbMissedRealWinners\(/.test(declare), 'no ungated absorb call is left');

    const tickGate = server.indexOf('if (eligCtx.payoutBlocked) {');
    const tickDeclare = server.indexOf('declareWinners(winnersThisRound, { eligCtx })');
    assert.ok(tickGate !== -1 && tickDeclare > tickGate, 'the draw loop gates humans before it declares');
    const tickBlock = server.slice(tickGate, tickDeclare);
    assert.ok(tickBlock.includes('withholdHumanWinners'));
    assert.ok(tickBlock.includes('claimAnyBot'), 'a human-only round closes on a bot');
    assert.ok(!server.includes('allowNegativeVault'), 'no human payout may overdraw a vault');
    assert.ok(tickBlock.includes('if (!winnersThisRound.length) return;'));
    const restoreInTick = tickBlock.indexOf('restoreLockedHumanWinners');
    assert.ok(restoreInTick === -1 || tickBlock.indexOf('} else {') < restoreInTick, 'the locked-closer restore only runs when a vault can pay');
    assert.ok(tickBlock.includes('enforceVaultCapacity'), 'a payable round is topped up with bots to fit the vault');
});

test('the ball guard sits after every picker fallback and before the ball is called', () => {
    const swapAt = server.indexOf('steerAwayFromHumanCompletion(numToCall');
    const safetyAt = server.indexOf('a ball that completes a 5-line is never swapped out');
    const pushAt = server.indexOf('calledNumbers.push(numToCall)');
    assert.ok(safetyAt !== -1 && swapAt > safetyAt, 'it runs after the safe-pool fallback');
    assert.ok(pushAt > swapAt, 'it runs before the ball is called');
    const block = server.slice(server.lastIndexOf('if (!ballAlreadyCalled && eligCtx.payoutBlocked)', swapAt), pushAt);
    assert.ok(block.includes('winForBlocked') && block.includes('winForEligibleReal') && block.includes('winForDepositor') && block.includes('restrictedHits.fourCorner'));
    assert.ok(block.includes('collectSameBallWinners'), 'it also asks the same check settlement uses');
    assert.ok(block.includes('if (steered.swapped) numToCall = steered.num'));
});

console.log('\n' + passed + ' tests passed');
