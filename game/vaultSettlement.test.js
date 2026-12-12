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
    const empty = Object.assign({ vaultsEmpty: true }, open);
    const depositor = { phone: '0911', isBot: false, hasDeposited: true, realBetAmount: 20 };
    const botPlayer = { phone: 'bot1', isBot: true };

    assert.strictEqual(engine.classifyPlayer(depositor, open).blocked, false);
    const blocked = engine.classifyPlayer(depositor, empty);
    assert.strictEqual(blocked.blocked, true);
    assert.strictEqual(blocked.isStandard, false);
    assert.strictEqual(blocked.tier, engine.TIER.STANDARD);
    assert.strictEqual(engine.classifyPlayer(botPlayer, empty).blocked, false);
    assert.strictEqual(engine.classifyPlayer(depositor, Object.assign({ vaultsEmpty: false }, open)).blocked, false);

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
    const out = engine.withholdHumanWinners(list, { vaultsEmpty: false });
    assert.deepStrictEqual(out.winners, list);
    assert.strictEqual(out.blocked, false);
    assert.deepStrictEqual(engine.withholdHumanWinners(list).winners, list);
    assert.deepStrictEqual(engine.withholdHumanWinners(list, { vaultsEmpty: 'yes' }).winners, list);
});

test('withholdHumanWinners drops every human, locked closers included, and keeps bots', () => {
    const closer = human('0911', { ticket: { id: 7, isClosed: true, status: 'won' } });
    assert.strictEqual(engine.isLockedHumanWinner(closer), true);
    const mixed = [closer, bot('b1'), human('0912')];
    const out = engine.withholdHumanWinners(mixed, { vaultsEmpty: true });
    assert.strictEqual(out.blocked, true);
    assert.strictEqual(out.withheld.length, 2);
    assert.deepStrictEqual(out.winners.map((w) => w.player.phone), ['b1']);
});

test('withholdHumanWinners closes a human-only round on an injected bot', () => {
    let calls = 0;
    const out = engine.withholdHumanWinners([human('0911')], {
        vaultsEmpty: true,
        injectBot: (list) => { calls += 1; list.push(bot('house')); return true; }
    });
    assert.strictEqual(calls, 1);
    assert.deepStrictEqual(out.winners.map((w) => w.player.phone), ['house']);
    assert.strictEqual(out.winners.some((w) => !w.player.isBot), false);

    const retried = engine.withholdHumanWinners([human('0911')], {
        vaultsEmpty: true,
        injectBot: (list) => {
            calls += 1;
            if (calls < 4) return false;
            list.push(bot('house'));
            return true;
        }
    });
    assert.strictEqual(retried.winners.length, 1, 'a failed bot claim is retried');

    const none = engine.withholdHumanWinners([human('0911')], { vaultsEmpty: true, injectBot: () => false });
    assert.deepStrictEqual(none.winners, [], 'a human is never left on the list when no bot can be claimed');
});

test('a bot-only list is untouched and no extra bot is injected', () => {
    let calls = 0;
    const out = engine.withholdHumanWinners([bot('b1'), bot('b2')], {
        vaultsEmpty: true,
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

test('the round loop and declareWinners both route human winners through the vault gate', () => {
    assert.ok(server.includes('vaultsEmpty: gameEngine.vaultsAreEmpty(GLOBAL_SETTINGS)'), 'eligCtx carries the live balances');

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

    const tickGate = server.indexOf('if (eligCtx.vaultsEmpty) {');
    const tickDeclare = server.indexOf('declareWinners(winnersThisRound, { allowNegativeVault, eligCtx })');
    assert.ok(tickGate !== -1 && tickDeclare > tickGate, 'the draw loop gates humans before it declares');
    const tickBlock = server.slice(tickGate, tickDeclare);
    assert.ok(tickBlock.includes('withholdHumanWinners'));
    assert.ok(tickBlock.includes('claimSyntheticBot'), 'a human-only round closes on a bot');
    assert.ok(tickBlock.includes('allowNegativeVault = false'));
    assert.ok(tickBlock.includes('if (!winnersThisRound.length) return;'));
    const restoreInTick = tickBlock.indexOf('restoreLockedHumanWinners');
    assert.ok(restoreInTick === -1 || tickBlock.indexOf('} else {') < restoreInTick, 'the locked-closer restore only runs when the vaults are funded');
});

console.log('\n' + passed + ' tests passed');
