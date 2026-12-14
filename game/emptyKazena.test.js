'use strict';

// With Kazena 1, 2 and 3 all at 0 birr nothing can be paid out, so nobody may
// join, no bot may be seated, and no ball may be called or round started.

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

function body(startMarker, length) {
    const at = server.indexOf(startMarker);
    assert.ok(at !== -1, 'server.js has ' + startMarker);
    return server.slice(at, at + length);
}

test('kazenaEmpty is true only when every vault is at or below zero', () => {
    assert.strictEqual(engine.kazenaEmpty({ virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 0 }), true);
    assert.strictEqual(engine.kazenaEmpty({}), true);
    assert.strictEqual(engine.kazenaEmpty(null), true);
    assert.strictEqual(engine.kazenaEmpty({ virtualPrizePool: -5, vaultTwoBalance: 0, vaultThreeBalance: 0 }), true);
    assert.strictEqual(engine.kazenaEmpty({ virtualPrizePool: 'x', vaultTwoBalance: NaN, vaultThreeBalance: 0 }), true);
    assert.strictEqual(engine.kazenaEmpty({ virtualPrizePool: 1, vaultTwoBalance: 0, vaultThreeBalance: 0 }), false);
    assert.strictEqual(engine.kazenaEmpty({ virtualPrizePool: 0, vaultTwoBalance: 0.5, vaultThreeBalance: 0 }), false);
    assert.strictEqual(engine.kazenaEmpty({ virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 20 }), false);
});

test('buying a card is refused while the Kazena is empty', () => {
    const buy = body("socket.on('buy_tickets'", 3000);
    assert.ok(buy.includes('kazenaIsEmpty()'));
    assert.ok(buy.indexOf('kazenaIsEmpty()') < buy.indexOf('buyingLocks[phone] = true'));
    assert.ok(buy.includes("socket.emit('bet_error'"));
});

test('bots are not queued or seated while the Kazena is empty', () => {
    assert.ok(body('function enqueueJoinedBots', 300).includes('kazenaIsEmpty()'));
    assert.ok(body('function seatOneBotCard', 200).includes('kazenaIsEmpty()'));
    assert.ok(body('app.post(\'/api/admin/inject-live-bots\'', 700).includes('kazenaIsEmpty()'));
    assert.ok(/isBotSystemActive && !botRosterRequested[^\n]*!kazenaIsEmpty\(\)/.test(server));
});

test('the round does not start from the lobby while the Kazena is empty', () => {
    const tick = body('if (gameClock <= 0) {\n            if (kazenaIsEmpty())', 400);
    assert.ok(tick.indexOf('kazenaIsEmpty()') < tick.indexOf('gameState = "PLAYING"'));
    assert.ok(tick.includes('gameClock = GLOBAL_SETTINGS.gameTimer'));
});

test('no ball is called while the Kazena is empty', () => {
    const playing = body('} else if (gameState === "PLAYING") {', 1500);
    assert.ok(playing.includes('if (kazenaIsEmpty()) return;'));
    assert.ok(playing.indexOf('kazenaIsEmpty()') < playing.indexOf('let currentTurn'));
});

console.log('\n' + passed + ' tests passed');
