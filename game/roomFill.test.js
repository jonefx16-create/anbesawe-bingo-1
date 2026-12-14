'use strict';

// A room only starts once the required number of players (default 5) is
// seated. Until then nobody is moved into the game and no ball is called.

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

test('the default requirement is five seated players', () => {
    assert.strictEqual(engine.DEFAULT_MIN_PLAYERS_TO_START, 5);
    assert.strictEqual(engine.requiredPlayersToStart({}), 5);
    assert.strictEqual(engine.requiredPlayersToStart(null), 5);
    assert.strictEqual(engine.requiredPlayersToStart({ minPlayersToStart: 'x' }), 5);
    assert.strictEqual(engine.requiredPlayersToStart({ minPlayersToStart: 0 }), 5);
    assert.strictEqual(engine.requiredPlayersToStart({ minPlayersToStart: 3 }), 3);
    assert.strictEqual(engine.requiredPlayersToStart({ minPlayersToStart: '7' }), 7);
});

test('a room below the requirement is not filled', () => {
    for (let n = 0; n < 5; n++) assert.strictEqual(engine.roomIsFilled(n, {}), false, n + '/5');
    assert.strictEqual(engine.roomIsFilled(5, {}), true);
    assert.strictEqual(engine.roomIsFilled(9, {}), true);
    assert.strictEqual(engine.roomIsFilled(undefined, {}), false);
    assert.strictEqual(engine.roomIsFilled(2, { minPlayersToStart: 2 }), true);
    assert.strictEqual(engine.roomIsFilled(1, { minPlayersToStart: 2 }), false);
});

test('the lobby only starts the draw through the filled-room check', () => {
    const at = server.indexOf('gameState = "PLAYING"; gameClock = 4;');
    assert.ok(at !== -1);
    const before = server.slice(at - 400, at);
    assert.ok(before.includes('gameEngine.roomIsFilled(Object.keys(activePlayers).length, GLOBAL_SETTINGS)'));
    assert.ok(!before.includes('activePlayers).length > 1'));
    const after = server.slice(at, at + 3000);
    assert.ok(/gameClock = GLOBAL_SETTINGS\.gameTimer/.test(after), 'an unfilled room restarts its countdown');
    assert.strictEqual(server.split('gameState = "PLAYING"').length - 1, 1, 'no other path starts a round');
});

console.log('\n' + passed + ' tests passed');
