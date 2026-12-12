'use strict';

/**
 * Runs the real declareWinners, claimSyntheticBot and claimAnyBot source
 * from server.js against in-memory stand-ins for the database, sockets and
 * round state. It is the closest a test can get to the money path without a
 * database: every credit a user receives and every vault write is recorded.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const engine = require('./index');

const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

function extractFunction(name, async) {
    const head = (async ? 'async function ' : 'function ') + name + '(';
    const start = serverSource.indexOf(head);
    if (start === -1) throw new Error('server.js has no ' + head);
    const open = serverSource.indexOf('{', serverSource.indexOf(')', start));
    let depth = 0;
    for (let i = open; i < serverSource.length; i++) {
        const ch = serverSource[i];
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) return serverSource.slice(start, i + 1);
        }
    }
    throw new Error('unbalanced ' + name);
}

const SOURCES = [
    extractFunction('claimSyntheticBot', false),
    extractFunction('claimAnyBot', false),
    extractFunction('declareWinners', true)
].join('\n\n');

let ticketSeq = 1000;
function makeSeat(spec) {
    const id = spec.ticketId || (ticketSeq += 1);
    const ticket = { id, grid: engine.generateFixedCard(id) };
    return {
        name: spec.name || spec.phone,
        phone: spec.phone,
        isBot: !!spec.isBot,
        hasDeposited: !!spec.hasDeposited,
        ticketsData: [ticket],
        realBetAmount: spec.isBot ? 0 : 10
    };
}

/**
 * spec: { balances, pot, humans: [{phone, hasDeposited}], bots, spread, shape,
 *         botsAvailable }
 * Returns what the server did: who was credited, the vault balances after the
 * round, the vault writes, and the winner list that was settled.
 */
async function settleRound(spec) {
    const users = {};
    const credits = [];
    const vaultWrites = [];
    const history = [];
    const roster = {};
    const humanSeats = (spec.humans || []).map((h) => makeSeat(Object.assign({ isBot: false }, h)));
    const botSeats = [];
    const botCount = spec.botsAvailable == null ? 6 : spec.botsAvailable;
    for (let i = 0; i < botCount; i++) botSeats.push(makeSeat({ phone: '0911' + String(100000 + i), isBot: true, name: 'Bot' + i }));
    humanSeats.concat(botSeats).forEach((p) => { roster[p.phone] = p; });
    humanSeats.forEach((p) => { users[p.phone] = { phone: p.phone, mainBalance: 0, won: 0, save: async function () {} }; });

    const called = [];
    for (let n = 1; n <= (spec.called || 18); n++) called.push(n);

    const GLOBAL_SETTINGS = Object.assign({
        virtualPrizePool: 0, vaultTwoBalance: 0, vaultThreeBalance: 0, vaultOneSpreadEnabled: false, winPopupTimer: 12, ticketPrice: 10
    }, spec.balances || {}, spec.settings || {});
    if (spec.spread) GLOBAL_SETTINGS.vaultOneSpreadEnabled = true;

    const ctx = {
        console,
        Number, Math, Date, Object, Array, Set, Map, String, JSON, Promise, Boolean,
        gameEngine: engine,
        GLOBAL_SETTINGS,
        activePlayers: roster,
        calledNumbers: called,
        gameId: 77,
        gameState: 'PLAYING',
        gameClock: 0,
        totalPrizePool: spec.pot == null ? 1000 : spec.pot,
        jackpotBoostAmount: 0,
        roundKazenaShape: spec.shape || null,
        roundSoloRecorded: false,
        botWinController: { recordCompletedGame: () => {} },
        activeCooldowns: {},
        timeBans: {},
        winHistory: [],
        syncPrizePoolFromSeats: () => ctx.totalPrizePool,
        applyFrozenGrid: () => {},
        assignedCardGrid: (ticket) => ticket && ticket.grid,
        seatRealStake: () => 10,
        captureSettlementRoster: () => roster,
        roundCacheEntries: () => [],
        roundCards: { getGrid: () => null },
        persistClosedWinner: async () => {},
        lockBotPaymentCardsAfterPayout: async () => {},
        collectParticipantPhones: () => Object.keys(roster),
        rosterForHistory: () => [],
        ensureEatDayCounters: () => {},
        applyRecordedWin: async () => {},
        getUnusedFakeTicketId: () => { ticketSeq += 1; return ticketSeq; },
        generateFixedCard: (id) => engine.generateFixedCard(id),
        penaltyMeta: () => ({}),
        savePenalty: async () => {},
        cooldownManager: { penaltyKindForWinners: () => 'none', applyWinnerPenalty: () => null },
        io: { emit: () => {} },
        bot: { sendMessage: () => {} },
        User: { findOne: async (q) => { if (typeof spec.duringCredit === 'function') spec.duringCredit(GLOBAL_SETTINGS); return users[q.phone] || null; }, updateOne: async () => ({}), find: () => ({ lean: async () => [] }) },
        Transaction: function Transaction(doc) {
            this.save = async () => { credits.push({ phone: doc.phone, amount: doc.amount, type: doc.type }); };
        },
        GameHistory: { create: async (doc) => { history.push(doc); return {}; } },
        SystemSettings: { updateOne: async (filter, update) => { vaultWrites.push(update && update.$set ? Object.assign({}, update.$set) : update); return {}; } }
    };
    const sandbox = vm.createContext(ctx);
    vm.runInContext(SOURCES + '\nthis.declareWinnersUnderTest = declareWinners;', sandbox);

    const mkWinner = (player) => ({ player, ticket: player.ticketsData[0], authenticClose: true });
    const winners = humanSeats.map(mkWinner).concat(botSeats.slice(0, spec.bots || 0).map(mkWinner));
    let error = null;
    try {
        await sandbox.declareWinnersUnderTest(winners, spec.winCtx || {});
    } catch (err) {
        error = err;
    }
    const paid = credits.filter((c) => c.type === 'win');
    return {
        error,
        gameState: sandbox.gameState,
        balances: {
            virtualPrizePool: GLOBAL_SETTINGS.virtualPrizePool,
            vaultTwoBalance: GLOBAL_SETTINGS.vaultTwoBalance,
            vaultThreeBalance: GLOBAL_SETTINGS.vaultThreeBalance
        },
        paid,
        paidTotal: Number(paid.reduce((sum, c) => sum + c.amount, 0).toFixed(2)),
        users,
        vaultWrites,
        history,
        humanPhones: humanSeats.map((p) => p.phone),
        roster
    };
}

module.exports = { settleRound, makeSeat };
