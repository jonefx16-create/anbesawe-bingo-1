'use strict';

/**
 * Deposit split into the house wallet and the three vaults.
 * The casino switch does not apply here. Every deposit uses the admin
 * percents: Vault 2 and Vault 3 take their rates, Vault 1 takes the
 * remainder after the admin cut, and the Vault 1 + Vault 3 pair is recorded
 * on the transferred counter. Nothing from a deposit is blocked.
 */
function planDepositVaultTransfer(amount, settings) {
    settings = settings || {};
    const actual = Number(amount) || 0;
    const adminRate = settings.adminProfitPercent || 30;
    const vaultTwoRate = settings.vaultTwoPercent !== undefined ? Number(settings.vaultTwoPercent) : 10;
    const vaultThreeRate = settings.vaultThreePercent !== undefined ? Number(settings.vaultThreePercent) : 10;
    const adminCut = actual * (adminRate / 100);
    const vaultTwoCut = actual * (vaultTwoRate / 100);
    const vaultThreeCut = actual * (vaultThreeRate / 100);
    const vaultOneCut = actual - adminCut - vaultTwoCut - vaultThreeCut;
    return {
        allow: true,
        adminCut: adminCut,
        vaultOneCut: vaultOneCut,
        vaultTwoCut: vaultTwoCut,
        vaultThreeCut: vaultThreeCut,
        transferred: vaultOneCut + vaultThreeCut,
        blocked: 0,
        mainWalletCut: adminCut
    };
}

/**
 * Apply one deposit to the vault balances and the transferred ledger.
 * The blocked counter is left unchanged. The casino switch is ignored.
 */
function applyDepositVaultSplit(state, amount, settings) {
    const plan = planDepositVaultTransfer(amount, settings);
    const current = state || {};
    const inc = {
        vaultTwoBalance: plan.vaultTwoCut,
        vaultTransferredAmount: plan.transferred,
        vaultBlockedAmount: plan.blocked
    };
    if (plan.vaultOneCut) inc.virtualPrizePool = plan.vaultOneCut;
    if (plan.vaultThreeCut) inc.vaultThreeBalance = plan.vaultThreeCut;
    return {
        plan: plan,
        inc: inc,
        next: {
            virtualPrizePool: (Number(current.virtualPrizePool) || 0) + plan.vaultOneCut,
            vaultTwoBalance: (Number(current.vaultTwoBalance) || 0) + plan.vaultTwoCut,
            vaultThreeBalance: (Number(current.vaultThreeBalance) || 0) + plan.vaultThreeCut,
            vaultTransferredAmount: (Number(current.vaultTransferredAmount) || 0) + plan.transferred,
            vaultBlockedAmount: (Number(current.vaultBlockedAmount) || 0) + plan.blocked,
            dailyHouseProfit: (Number(current.dailyHouseProfit) || 0) + plan.mainWalletCut
        }
    };
}

/**
 * How a card purchase may draw on the two wallets.
 * Play balance is used first. A shortfall comes from the main wallet in
 * either switch position. While the switch is on, that main-wallet amount
 * enters Vault 1 and Vault 3. While it is off, the same amount is blocked
 * and does not enter those vaults.
 */
function cardStakeFromWallets(playBalance, mainBalance, betAmount, transferEnabled) {
    const bet = Number(betAmount) || 0;
    const play = Math.max(0, Number(playBalance) || 0);
    const main = Math.max(0, Number(mainBalance) || 0);
    const allowMain = transferEnabled !== false;
    const available = play + main;
    if (!(bet > 0) || available + 1e-9 < bet) {
        return { ok: false, allowMain: allowMain, blocked: false, playDeducted: 0, mainDeducted: 0 };
    }
    const playDeducted = Math.min(play, bet);
    const mainDeducted = Number((bet - playDeducted).toFixed(2));
    return {
        ok: true,
        allowMain: allowMain,
        blocked: !allowMain && mainDeducted > 0,
        playDeducted: playDeducted,
        mainDeducted: mainDeducted
    };
}

const KAZENA_MAX_WINNERS = 8;
const KAZENA_SOLO_CHANCE = 0.30;
const KAZENA_REAL_FAVOR_SEATS = 4;
const KAZENA_REAL_FAVOR_BOTS = 2;
const KAZENA_BOT_SOLO_WINDOW = 10;
const KAZENA_BOT_SOLO_QUOTA = 3;
const KAZENA_ROTATION_INTERVALS = [2, 5, 7];
const KAZENA_PATTERNS = [
    { id: 'mix-4-2', realSeats: KAZENA_REAL_FAVOR_SEATS, botSeats: KAZENA_REAL_FAVOR_BOTS },
    { id: 'mix-2-4', realSeats: 2, botSeats: 4 },
    { id: 'mix-1-7', realSeats: 1, botSeats: 7 }
];

function roundKazena(amount) {
    return Math.round((Number(amount) || 0) * 100) / 100;
}

function idleKazena(state) {
    return {
        active: false,
        winners: 0,
        realSeats: 0,
        botSeats: 0,
        realPhones: [],
        pattern: null,
        state: state == null ? null : state
    };
}

function uniquePhones(list) {
    const out = [];
    const seen = new Set();
    (list || []).forEach((phone) => {
        const key = String(phone || '').trim();
        if (!key || seen.has(key)) return;
        seen.add(key);
        out.push(key);
    });
    return out;
}

function pickKazenaInterval(rng) {
    const roll = rng();
    const index = Math.floor(roll * KAZENA_ROTATION_INTERVALS.length);
    const safe = Math.min(KAZENA_ROTATION_INTERVALS.length - 1, Math.max(0, index));
    return KAZENA_ROTATION_INTERVALS[safe];
}

function normalizeKazenaRotation(state, rng) {
    const blank = !state || typeof state !== 'object';
    const patternIndex = blank ? 0 : (Math.abs(Math.floor(Number(state.patternIndex) || 0)) % KAZENA_PATTERNS.length);
    let interval = blank ? 0 : Math.floor(Number(state.interval) || 0);
    if (KAZENA_ROTATION_INTERVALS.indexOf(interval) === -1) interval = pickKazenaInterval(rng);
    const soloPlayed = blank ? 0 : Math.max(0, Math.floor(Number(state.soloPlayed) || 0));
    const soloWins = blank ? 0 : Math.max(0, Math.floor(Number(state.soloWins) || 0));
    const soloCarry = blank ? 0 : Math.max(0, Math.min(KAZENA_BOT_SOLO_QUOTA, Math.floor(Number(state.soloCarry) || 0)));
    return {
        patternIndex: patternIndex,
        interval: interval,
        used: blank ? 0 : Math.max(0, Math.floor(Number(state.used) || 0)),
        cursor: blank ? 0 : Math.max(0, Math.floor(Number(state.cursor) || 0)),
        soloPlayed: soloPlayed >= KAZENA_BOT_SOLO_WINDOW ? 0 : soloPlayed,
        soloWins: soloWins,
        soloCarry: soloCarry
    };
}

// Three bot solos in every 10 rounds that actually have bots, spaced across
// the window (rounds 1, 4, and 7) instead of piled at the end.
function kazenaBotSoloDue(state, botCount) {
    if (!(botCount > 0)) return false;
    const need = KAZENA_BOT_SOLO_QUOTA + (Number(state.soloCarry) || 0);
    const left = KAZENA_BOT_SOLO_WINDOW - state.soloPlayed;
    if (left <= 0) return false;
    const deficit = need - state.soloWins;
    if (deficit <= 0) return false;
    if (deficit >= left) return true;
    const ideal = Math.ceil(((state.soloPlayed + 1) * need) / KAZENA_BOT_SOLO_WINDOW);
    return state.soloWins < Math.min(state.soloPlayed + 1, ideal);
}

function clampKazenaSeats(realWant, botWant, realCount, botCount) {
    let realSeats = Math.min(Math.max(0, realWant), realCount);
    let botSeats = Math.min(Math.max(0, botWant), botCount);
    if (realSeats + botSeats > KAZENA_MAX_WINNERS) {
        let overflow = realSeats + botSeats - KAZENA_MAX_WINNERS;
        const fromBots = Math.min(botSeats, overflow);
        botSeats -= fromBots;
        overflow -= fromBots;
        realSeats = Math.max(0, realSeats - overflow);
    }
    if (realSeats + botSeats <= 0) {
        if (realCount > 0) realSeats = 1;
        else if (botCount > 0) botSeats = 1;
    }
    return { realSeats: realSeats, botSeats: botSeats };
}

function takeRealPhones(phones, cursor, count) {
    const out = [];
    if (!phones.length || !(count > 0)) return out;
    const start = ((cursor % phones.length) + phones.length) % phones.length;
    for (let i = 0; i < phones.length && out.length < count; i++) {
        const phone = phones[(start + i) % phones.length];
        if (out.indexOf(phone) === -1) out.push(phone);
    }
    return out;
}

function stepKazenaRotation(state, realAdvance, rng, wasBotSolo, botsPresent) {
    let soloPlayed = state.soloPlayed;
    let soloWins = state.soloWins;
    let soloCarry = state.soloCarry;
    if (botsPresent) {
        soloPlayed += 1;
        if (wasBotSolo) soloWins += 1;
        if (soloPlayed >= KAZENA_BOT_SOLO_WINDOW) {
            const need = KAZENA_BOT_SOLO_QUOTA + soloCarry;
            const short = Math.max(0, need - soloWins);
            soloCarry = Math.min(KAZENA_BOT_SOLO_QUOTA, short);
            soloPlayed = 0;
            soloWins = 0;
        }
    }
    const used = state.used + 1;
    const next = {
        soloPlayed: soloPlayed,
        soloWins: soloWins,
        soloCarry: soloCarry
    };
    if (used < state.interval) {
        return {
            patternIndex: state.patternIndex,
            interval: state.interval,
            used: used,
            cursor: state.cursor,
            soloPlayed: next.soloPlayed,
            soloWins: next.soloWins,
            soloCarry: next.soloCarry
        };
    }
    return {
        patternIndex: (state.patternIndex + 1) % KAZENA_PATTERNS.length,
        interval: pickKazenaInterval(rng),
        used: 0,
        cursor: state.cursor + Math.max(0, realAdvance),
        soloPlayed: next.soloPlayed,
        soloWins: next.soloWins,
        soloCarry: next.soloCarry
    };
}

function ensureMixedKazenaSeats(seats, realCount, botCount) {
    let realSeats = seats.realSeats;
    let botSeats = seats.botSeats;
    if (realCount > 0 && botCount > 0) {
        if (realSeats <= 0) realSeats = 1;
        if (botSeats <= 0) botSeats = 1;
        if (realSeats + botSeats > KAZENA_MAX_WINNERS) {
            if (botSeats > 1) botSeats -= 1;
            else if (realSeats > 1) realSeats -= 1;
        }
    }
    return { realSeats: realSeats, botSeats: botSeats };
}

// Casino 1 on: every ordinary round pays a mix of real users and bots
// (4+2, 2+4, or 1+7, clamped to who is seated) and holds that group for
// 2, 5, or 7 rounds before the next real users rotate in. Bot solo wins
// are placed on their own rounds, three times in every 10 rounds that
// have bots. Casino 1 off does not call this, and a disabled call returns
// the rotation unchanged.
function planKazenaRotation(opts, realPhones, realCount, botCount) {
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
    const state = normalizeKazenaRotation(opts.state, rng);
    const pattern = KAZENA_PATTERNS[state.patternIndex];
    const planned = ensureMixedKazenaSeats(
        clampKazenaSeats(pattern.realSeats, pattern.botSeats, realCount, botCount),
        realCount,
        botCount
    );
    let realSeats = planned.realSeats;
    let botSeats = planned.botSeats;
    let patternId = pattern.id;
    const botSolo = kazenaBotSoloDue(state, botCount) || (opts.botSolo === true && botCount > 0);
    if (botSolo) {
        realSeats = 0;
        botSeats = 1;
        patternId = 'solo-bot';
    }
    if (realSeats + botSeats <= 0) return idleKazena(opts.state);
    return {
        active: true,
        winners: realSeats + botSeats,
        realSeats: realSeats,
        botSeats: botSeats,
        realPhones: takeRealPhones(realPhones, state.cursor, realSeats),
        pattern: patternId,
        interval: state.interval,
        state: stepKazenaRotation(state, planned.realSeats, rng, patternId === 'solo-bot', botCount > 0)
    };
}

// While Kazena 1 is on and still has money, rotate:true pays mixed groups
// and a 3-in-10 bot solo schedule. Without rotate, each seat still follows
// the room in proportion to who is seated. Kazena 1 off (enabled not
// strictly true) leaves the original payout and does not advance rotation.
function planKazenaWinnerShape(options) {
    const opts = options || {};
    if (opts.enabled !== true) return idleKazena(opts.state);
    if (!(Number(opts.balance) > 0)) return idleKazena(opts.state);
    const realPhones = uniquePhones(opts.realPhones);
    const realCount = realPhones.length
        ? realPhones.length
        : Math.max(0, Math.floor(Number(opts.realCount) || 0));
    const botCount = Math.max(0, Math.floor(Number(opts.botCount) || 0));
    if (realCount + botCount <= 0) return idleKazena(opts.state);
    if (opts.rotate === true) return planKazenaRotation(opts, realPhones, realCount, botCount);
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
    const solo = rng() < KAZENA_SOLO_CHANCE;
    let count = solo ? 1 : (2 + Math.floor(rng() * (KAZENA_MAX_WINNERS - 1)));
    count = Math.min(count, realCount + botCount, KAZENA_MAX_WINNERS);
    let realSeats = 0;
    let botSeats = 0;
    for (let i = 0; i < count; i++) {
        const realsLeft = realCount - realSeats;
        const botsLeft = botCount - botSeats;
        if (realsLeft <= 0) botSeats += 1;
        else if (botsLeft <= 0) realSeats += 1;
        else if (rng() < realsLeft / (realsLeft + botsLeft)) realSeats += 1;
        else botSeats += 1;
    }
    return { active: true, winners: realSeats + botSeats, realSeats: realSeats, botSeats: botSeats, realPhones: [], pattern: null, state: null };
}

// Derash is split across the winners. Kazena 1 pays only the real credits,
// and only up to the balance still in the vault. Bot shares deduct nothing.
function planKazenaRealDeduction(options) {
    const opts = options || {};
    const balance = roundKazena(opts.balance);
    const idle = { active: false, deducted: 0, balance: balance, share: 0, realCredits: [], botDeducted: 0 };
    if (opts.enabled !== true || !(balance > 0)) return idle;
    const winners = Math.max(0, Math.floor(Number(opts.winners) || 0));
    const realSeats = Math.max(0, Math.floor(Number(opts.realSeats) || 0));
    const derash = roundKazena(opts.derash);
    const share = winners > 0 && derash > 0 ? Number((derash / winners).toFixed(2)) : 0;
    if (realSeats <= 0 || winners <= 0 || !(share > 0)) {
        return { active: true, deducted: 0, balance: balance, share: share, realCredits: [], botDeducted: 0 };
    }
    const wantedCents = Math.round(share * 100) * realSeats;
    const deductCents = Math.min(Math.round(balance * 100), wantedCents);
    const base = Math.floor(deductCents / realSeats);
    let leftover = deductCents - (base * realSeats);
    const realCredits = [];
    for (let i = 0; i < realSeats; i++) {
        let piece = base;
        if (leftover > 0) {
            piece += 1;
            leftover -= 1;
        }
        realCredits.push(piece / 100);
    }
    const deducted = roundKazena(realCredits.reduce((sum, amount) => sum + amount, 0));
    return {
        active: true,
        deducted: deducted,
        balance: roundKazena(balance - deducted),
        share: share,
        realCredits: realCredits,
        botDeducted: 0
    };
}

function orderedKazenaRoster(roster, realPhones) {
    const list = roster || [];
    const rank = new Map();
    (realPhones || []).forEach((phone, index) => {
        const key = String(phone || '');
        if (key && !rank.has(key)) rank.set(key, index);
    });
    if (!rank.size) return list.slice();
    return list.map((player, index) => ({ player: player, index: index })).sort((a, b) => {
        const ar = rank.has(String(a.player && a.player.phone)) ? rank.get(String(a.player.phone)) : 100000;
        const br = rank.has(String(b.player && b.player.phone)) ? rank.get(String(b.player.phone)) : 100000;
        if (ar !== br) return ar - br;
        return a.index - b.index;
    }).map((row) => row.player);
}

// Keep winners already on the list. Fill toward the planned mix. Named real
// phones, when the rotation supplied them, are seated before the rest.
function applyKazenaWinnerShape(winners, roster, shape) {
    if (!shape || shape.active !== true) return (winners || []).slice();
    const list = (winners || []).slice();
    const pool = orderedKazenaRoster(roster, shape.realPhones);
    const usedPhones = new Set();
    const usedTickets = new Set();
    list.forEach((winner) => {
        const phone = winner && winner.player ? winner.player.phone : winner && winner.phone;
        if (phone != null) usedPhones.add(String(phone));
        const id = Number(winner && winner.ticket && winner.ticket.id);
        if (Number.isFinite(id)) usedTickets.add(id);
    });
    function isBot(winner) {
        if (winner && winner.player) return !!winner.player.isBot;
        return !!(winner && winner.isBot);
    }
    function addKind(wantBot, need) {
        if (!(need > 0)) return;
        for (let i = 0; i < pool.length && need > 0 && list.length < KAZENA_MAX_WINNERS; i++) {
            const player = pool[i];
            if (!player || !!player.isBot !== wantBot) continue;
            if (usedPhones.has(String(player.phone))) continue;
            const tickets = player.ticketsData || [];
            let ticket = null;
            for (let t = 0; t < tickets.length; t++) {
                const id = Number(tickets[t] && tickets[t].id);
                if (Number.isFinite(id) && usedTickets.has(id)) continue;
                ticket = tickets[t];
                break;
            }
            if (!ticket) continue;
            usedPhones.add(String(player.phone));
            const id = Number(ticket.id);
            if (Number.isFinite(id)) usedTickets.add(id);
            list.push({ player: player, ticket: ticket, kazenaSeat: true });
            need -= 1;
        }
    }
    const haveReal = list.filter((winner) => !isBot(winner)).length;
    const haveBot = list.filter((winner) => isBot(winner)).length;
    addKind(false, Math.max(0, (Number(shape.realSeats) || 0) - haveReal));
    addKind(true, Math.max(0, (Number(shape.botSeats) || 0) - haveBot));
    return list.slice(0, KAZENA_MAX_WINNERS);
}

function kazenaBotSoloShape(shape) {
    return !!(shape && shape.active === true && (Number(shape.realSeats) || 0) <= 0 && (Number(shape.botSeats) || 0) > 0);
}

/**
 * Kazena 1 on, and the planned round still needs a bot: keep drawing.
 * The user's completed card does not end the round, so a bot can match
 * the same game and take its share. The hard cap still closes the round.
 * Kazena 1 off (no active shape) never holds the round open.
 */
function kazenaRoundStillOpen(shape, winners, calledCount, hardCap) {
    if (!shape || shape.active !== true) return false;
    const cap = hardCap == null ? 23 : Number(hardCap);
    if ((Number(calledCount) || 0) >= cap) return false;
    if ((Number(shape.botSeats) || 0) <= 0) return false;
    const botWins = (winners || []).filter((w) => w && w.player && w.player.isBot).length;
    return botWins <= 0;
}

/**
 * A Kazena bot-solo round pays the bot. The user's card was left unlocked
 * so that bot could finish; once a bot is seated, the user is not paid.
 * A mix round keeps every winner already on the list.
 */
function keepKazenaPayoutWinners(winners, shape) {
    const list = (winners || []).slice();
    if (!kazenaBotSoloShape(shape)) return list;
    const bots = list.filter((w) => w && w.player && w.player.isBot);
    return bots.length ? bots : list;
}

module.exports = {
    planDepositVaultTransfer: planDepositVaultTransfer,
    applyDepositVaultSplit: applyDepositVaultSplit,
    cardStakeFromWallets: cardStakeFromWallets,
    planKazenaWinnerShape: planKazenaWinnerShape,
    planKazenaRealDeduction: planKazenaRealDeduction,
    applyKazenaWinnerShape: applyKazenaWinnerShape,
    kazenaBotSoloShape: kazenaBotSoloShape,
    kazenaRoundStillOpen: kazenaRoundStillOpen,
    keepKazenaPayoutWinners: keepKazenaPayoutWinners,
    KAZENA_MAX_WINNERS: KAZENA_MAX_WINNERS,
    KAZENA_SOLO_CHANCE: KAZENA_SOLO_CHANCE,
    KAZENA_REAL_FAVOR_SEATS: KAZENA_REAL_FAVOR_SEATS,
    KAZENA_REAL_FAVOR_BOTS: KAZENA_REAL_FAVOR_BOTS,
    KAZENA_BOT_SOLO_WINDOW: KAZENA_BOT_SOLO_WINDOW,
    KAZENA_BOT_SOLO_QUOTA: KAZENA_BOT_SOLO_QUOTA,
    KAZENA_ROTATION_INTERVALS: KAZENA_ROTATION_INTERVALS,
    KAZENA_PATTERNS: KAZENA_PATTERNS
};
