'use strict';

/**
 * Test harness that replays one draw round the way the server tick does,
 * with the Kazena balances as an input. It calls the same engine functions in
 * the same order as the PLAYING branch of the server tick: eligibility with
 * payoutBlocked, the round plan, target pick, the line-index pools, the picker,
 * the safe-pool fallback, the empty-vault ball guard, the same-ball winner
 * scan, and the empty-vault settlement gate. Nothing here touches the
 * database or sockets.
 */

const engine = require('./index');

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

function seatPlayer(phone, id, isBot, mix, extra) {
    return Object.assign({
        phone,
        name: phone,
        isBot,
        ticketsData: [{ id, grid: engine.generateFixedCard(id, mix) }]
    }, extra || {});
}

function finishesCard(player, called) {
    return (player.ticketsData || []).some((t) => engine.checkBingo(t.grid, called) || engine.checkFourCorners(t.grid, called));
}

function stakeFlags(deposited) {
    return deposited
        ? { hasDeposited: true, totalDeposited: 500, realBetAmount: 20 }
        : { hasDeposited: false, totalDeposited: 0, realBetAmount: 0 };
}

/**
 * spec.balances: { virtualPrizePool, vaultTwoBalance, vaultThreeBalance }, or
 *   spec.balancesAt(callsMade) to change them mid-round.
 * spec.configuredForce: the admin botWinnerForce ('bots', 'real', 'mix', 'mix_dep', 'ai').
 * spec.hostile: replace the picker's ball with a human-finishing ball when one exists.
 */
function simulateRound(spec) {
    const rng = mulberry32(spec.seed);
    const mix = 3000 + spec.seed;
    const humanCount = spec.humans == null ? 3 : spec.humans;
    const botCount = spec.bots == null ? 3 : spec.bots;
    const humans = [];
    for (let i = 0; i < humanCount; i++) {
        const deposited = spec.depositors == null ? i < 2 : i < spec.depositors;
        humans.push(seatPlayer('h' + i + '-' + spec.seed, 11 + i * 60 + (spec.seed % 40), false, mix, stakeFlags(deposited)));
    }
    const bots = [];
    for (let i = 0; i < botCount; i++) {
        bots.push(seatPlayer('bot' + i + '-' + spec.seed, 500 + i * 37 + (spec.seed % 20), true, mix));
    }
    const all = humans.concat(bots);
    const activePlayers = {};
    all.forEach((p) => { activePlayers[p.phone] = p; });
    const playersByPhone = {};
    humans.forEach((p) => { playersByPhone[p.phone] = p; });

    const lineIndex = engine.buildRoundLineIndex(all);
    engine.primeDrawLookup(lineIndex, all);
    let pool = shuffled(Array.from({ length: 75 }, (_, i) => i + 1), rng);
    const called = [];
    const finishCall = 14 + Math.floor(rng() * 10);
    const balancesNow = () => (typeof spec.balancesAt === 'function' ? spec.balancesAt(called.length) : spec.balances);
    const controller = engine.createBotWinController();
    if (!spec.quotaOwed) {
        // A fresh controller still owes its three bot solos for the window and
        // forces a bot win. Settle that debt so the configured plan decides.
        for (let i = 0; i < engine.KAZENA_BOT_SOLO_QUOTA; i++) controller.recordCompletedGame(true);
    }
    const totalDeposited = {};
    const netContribution = {};
    humans.forEach((p) => { totalDeposited[p.phone] = p.totalDeposited; netContribution[p.phone] = p.totalDeposited; });

    let roundForce = null;
    let roundMixCount = 1;
    let roundWinPlan = null;
    let roundTargetPhone = null;
    const swaps = [];
    const emptyTicks = [];
    const planReasons = [];
    const result = {
        called, swaps, finishCall, planReasons, emptyTicks, humans, bots,
        plan: null, humanWon: false, botWon: false, winners: [], gate: null, endedOn: null, injected: false
    };

    for (let turn = 1; turn <= (spec.maxCalls || 75); turn++) {
        const balances = balancesNow();
        const payoutBlocked = engine.humanPayoutBlocked(balances, spec.prize == null ? 100 : spec.prize);
        emptyTicks.push(payoutBlocked);
        const eligCtx = {
            allowBonusWin: spec.allowBonusWin !== false,
            payoutBlocked,
            activeCooldowns: {},
            timeBans: {},
            now: Date.now(),
            totalDeposited,
            netContribution
        };
        humans.forEach((p) => engine.attachEligibility(p, eligCtx));
        const eligSets = engine.buildEligibilitySets(humans, eligCtx);

        if (!roundForce) {
            const plan = engine.planRoundWinner({
                configuredForce: spec.configuredForce || 'bots',
                mixBotCount: 1,
                virtualPrizePool: balances.virtualPrizePool,
                vaultTwoBalance: balances.vaultTwoBalance,
                vaultThreeBalance: balances.vaultThreeBalance,
                finalTotalPrize: spec.prize == null ? 100 : spec.prize,
                decoyChance: 0,
                depositorCount: eligSets.depositorPhones.length,
                eligibleBonusCount: eligSets.eligibleBonusPhones.length,
                eligibleRealCount: eligSets.eligibleRealPhones.length,
                botCount: bots.length,
                humanLocked: false,
                soloBotWinPercent: 0,
                rng
            }, controller);
            roundForce = plan.forceWinner;
            roundMixCount = plan.mixBotCount;
            result.plan = plan;
        }
        const forceWinner = roundForce;
        planReasons.push(forceWinner);

        const targetPhones = ((forceWinner === 'mix_dep')
            ? eligSets.depositorPhones
            : (forceWinner === 'bots'
                ? (eligSets.depositorPhones.length ? eligSets.depositorPhones : eligSets.eligibleRealPhones)
                : eligSets.eligibleRealPhones)
        ).filter((phone) => engine.canTargetForWin(activePlayers[phone], eligCtx));
        if (!roundTargetPhone || !activePlayers[roundTargetPhone] || !engine.canTargetForWin(activePlayers[roundTargetPhone], eligCtx)) {
            const steered = engine.pickPriorityWinnerPhone(targetPhones, playersByPhone, eligCtx);
            roundTargetPhone = steered || targetPhones[0] || null;
        }
        const targetPlayer = roundTargetPhone ? activePlayers[roundTargetPhone] : null;

        lineIndex.syncCalled(called);
        const classified = lineIndex.classifyPools(pool, {
            blockedPhones: eligSets.blockedPhones,
            eligibleRealPhones: eligSets.eligibleRealPhones,
            depositorPhones: eligSets.depositorPhones
        });
        const winForBots = classified.winForBots;
        const winForBlocked = classified.winForBlocked.slice();
        const winForEligibleReal = classified.winForEligibleReal;
        const winForDepositor = classified.winForDepositor;
        const restrictedHits = engine.collectRestrictedCompletingNumbers(activePlayers, called, pool, eligCtx, lineIndex);
        restrictedHits.blocked.forEach((n) => { if (winForBlocked.indexOf(n) === -1) winForBlocked.push(n); });
        const safePool = pool.filter((n) => restrictedHits.fourCorner.indexOf(n) === -1);

        const bonusRelease = new Set(engine.allowedBonusReleaseNumbers(
            activePlayers, called, pool, eligCtx, lineIndex, winForBots.concat(winForBlocked)
        ).map((n) => Number(n)));
        const completingAvoid = winForBots.concat(winForEligibleReal, winForBlocked, winForDepositor).filter((n) => !bonusRelease.has(Number(n)));
        const userCompletingAvoid = winForEligibleReal.concat(winForDepositor).filter((n) => !bonusRelease.has(Number(n)));
        const otherReals = humans.filter((p) => !targetPlayer || p.phone !== targetPlayer.phone);

        let choice = engine.chooseDrawnBall({
            currentTurn: turn,
            finishCall,
            forceWinner,
            botCount: roundMixCount,
            called,
            pool,
            targetPlayers: targetPlayer ? [targetPlayer] : [],
            botPlayers: bots,
            others: otherReals,
            fullPrize: spec.prize == null ? 100 : spec.prize,
            depositor: forceWinner === 'mix_dep' || !!(targetPlayer && targetPlayer.hasDeposited),
            vaultTwo: balances.vaultTwoBalance,
            virtualPool: balances.virtualPrizePool,
            gridOf: (ticket) => ticket.grid,
            fourCorner: restrictedHits.fourCorner,
            blockedCompleting: winForBlocked.filter((n) => !bonusRelease.has(Number(n))),
            completing: completingAvoid,
            botCompleting: winForBots,
            userCompleting: userCompletingAvoid,
            lineIndex,
            useEarlyMap: turn <= engine.SCATTER_CALL_END,
            soloBotChance: 0,
            rng
        });
        if (choice && choice.useMixedPicker) {
            const mixed = engine.chooseMixedCall(choice.mixedCtx);
            if (mixed && mixed.num != null && mixed.plan !== 'build') {
                choice = Object.assign({}, choice, { num: mixed.num, plan: mixed.plan });
            }
        }
        if (choice && choice.plan) roundWinPlan = choice.plan;
        let num = choice && choice.num != null ? choice.num : null;
        const completesFiveLine = winForBots.includes(num) || winForEligibleReal.includes(num) || winForBlocked.includes(num) || winForDepositor.includes(num);
        if (!completesFiveLine && (num === null || restrictedHits.fourCorner.includes(num))) {
            num = safePool.length > 0 ? safePool[0] : (pool.filter((n) => !restrictedHits.fourCorner.includes(n))[0] || pool[0]);
        }
        if (spec.hostile && payoutBlocked) {
            const hits = engine.collectRestrictedCompletingNumbers(activePlayers, called, pool, eligCtx, lineIndex).blocked
                .concat(winForBlocked);
            if (hits.length) num = hits[Math.floor(rng() * hits.length)];
        }
        const pickedByPicker = num;

        if (payoutBlocked) {
            const humanFinishing = new Set(winForBlocked.concat(winForEligibleReal, winForDepositor, restrictedHits.fourCorner).map((n) => Number(n)));
            const steered = engine.steerAwayFromHumanCompletion(num, {
                payoutBlocked: true,
                pool,
                botCompleting: winForBots,
                mustClose: turn >= engine.HARD_CAP_CALLS,
                completesHuman: (n) => humanFinishing.has(Number(n)) || humans.some((p) => finishesCard(p, called.concat([Number(n)]))),
                rng
            });
            if (steered.swapped) {
                swaps.push({ call: turn, from: pickedByPicker, to: steered.num });
                num = steered.num;
            }
            if (steered.unavoidable) result.unavoidable = true;
        }

        pool = pool.filter((n) => n !== num);
        called.push(num);
        lineIndex.noteCalled(num);

        let winners = [];
        humans.concat(bots).forEach((p) => {
            if (finishesCard(p, called)) winners.push({ player: p, ticket: p.ticketsData[0], authenticClose: true });
        });
        if (engine.mustCloseOnBot({ payoutBlocked, winnerCount: winners.length, calledCount: called.length })) {
            winners.push({ player: seatPlayer('cap-' + turn, 9500 + turn, true, mix), ticket: { id: 9500 + turn }, syntheticClose: true });
            result.capClosed = true;
        }
        if (!winners.length) continue;

        if (payoutBlocked) {
            const humanHit = winners.some((w) => !w.player.isBot);
            const gate = engine.withholdHumanWinners(winners, {
                payoutBlocked: true,
                injectBot: (list) => {
                    list.push({ player: seatPlayer('house-' + turn, 9000 + turn, true, mix), ticket: { id: 9000 + turn }, syntheticClose: true });
                    return true;
                }
            });
            result.gate = { humanHit, withheld: gate.withheld.length, blocked: gate.blocked };
            result.injected = humanHit && gate.winners.every((w) => w.syntheticClose);
            winners = gate.winners;
        }
        if (!payoutBlocked && winners.some((w) => !w.player.isBot)) {
            const composed = composeHumanRound(winners, {
                plan: roundWinPlan,
                forceWinner,
                mixCount: roundMixCount,
                calledCount: called.length,
                prize: spec.prize == null ? 100 : spec.prize,
                balances,
                eligCtx,
                bots,
                mix
            });
            winners = composed.winners;
            const capacity = engine.enforceVaultCapacity(winners, {
                balances,
                pot: spec.prize == null ? 100 : spec.prize,
                isDepositor: (w) => !!w.player.hasDeposited,
                injectBot: (list) => { list.push(syntheticBotWinner(mix)); return true; }
            });
            result.capacity = { blocked: capacity.blocked, added: capacity.added, plan: capacity.plan };
            winners = capacity.winners;
        }
        result.winners = winners;
        result.payout = settleRoundMoney({
            prize: spec.prize == null ? 100 : spec.prize,
            winners,
            balances
        });
        result.roundWinPlan = roundWinPlan;
        result.humanWon = winners.some((w) => !w.player.isBot);
        result.botWon = winners.some((w) => w.player.isBot);
        result.endedOn = called.length;
        return result;
    }
    return result;
}


let syntheticSeq = 0;
function syntheticBotWinner(mix) {
    syntheticSeq += 1;
    return { player: seatPlayer('syn-' + syntheticSeq, 8000 + syntheticSeq, true, mix), ticket: { id: 8000 + syntheticSeq }, syntheticClose: true };
}

/**
 * The server's winner composition once a human has closed (the branch below
 * `if (winnersThisRound.length > 0)` in the tick): an unplanned human close
 * goes through the panic shield, a planned synthetic close tops the bots up
 * to mixBotCount, an authentic close is left as the cards finished, anything
 * else in a mix mode is topped up, and a lone human with a negative net
 * contribution is given one bot. The cap is five paid winners.
 */
function composeHumanRound(winners, ctx) {
    const cap = 5;
    const plannedAuthentic = ctx.plan === 'shared' || ctx.plan === 'solo';
    const plannedSynthetic = ctx.plan === 'synthetic';
    const isEarlyWin = ctx.calledCount < engine.FINISH_CALL_MIN;
    const plannedClose = (plannedAuthentic || plannedSynthetic) && !isEarlyWin;
    const humanWinners = winners.filter((w) => !w.player.isBot);
    const blocked = humanWinners.some((w) => engine.isRestrictedFromWinning(w.player, ctx.eligCtx));
    const unexpectedHuman = isEarlyWin || !plannedClose || blocked;
    const addBot = (list) => { list.push(syntheticBotWinner(ctx.mix)); return true; };
    let list = winners.slice();
    if (unexpectedHuman) {
        const soleHuman = humanWinners.length === 1 && list.length === 1;
        const shield = engine.applyPanicShield(list, {
            calledCount: ctx.calledCount,
            plannedClose,
            blocked,
            fullPrize: ctx.prize,
            depositor: soleHuman && !!humanWinners[0].player.hasDeposited,
            vaultTwo: ctx.balances.vaultTwoBalance,
            virtualPool: ctx.balances.virtualPrizePool,
            injectBot: addBot
        });
        list = shield.winners;
    } else if (plannedSynthetic) {
        const mixCount = ctx.mixCount === 0 ? 0 : (ctx.mixCount || 1);
        const haveBots = list.filter((w) => w.player.isBot).length;
        let need = Math.max(0, mixCount - haveBots);
        if (list.length + need > cap) need = Math.max(0, cap - list.length);
        for (let i = 0; i < need; i++) addBot(list);
        list = engine.capWinnerList(list, cap);
    } else if (!plannedAuthentic) {
        if ((ctx.forceWinner === 'mix' || ctx.forceWinner === 'mix_dep') && humanWinners.length > 0) {
            const mixCount = ctx.mixCount === 0 ? 0 : (ctx.mixCount || 1);
            const toAdd = Math.min(mixCount, Math.max(0, cap - list.length));
            for (let i = 0; i < toAdd; i++) addBot(list);
        }
        list = engine.capWinnerList(list, cap);
    } else {
        list = engine.capWinnerList(list, cap);
    }
    const soloHumans = list.filter((w) => !w.player.isBot);
    const soloBots = list.filter((w) => w.player.isBot);
    if (soloHumans.length === 1 && soloBots.length === 0 && list.length < 5 && engine.minimumBotShare(soloHumans[0].player, ctx.eligCtx) > 0) {
        addBot(list);
    }
    return { winners: list };
}

/**
 * declareWinners' money step without the database: an even split of the pot,
 * cash only to humans, and the vault debit routed by settleWinnerVault. A
 * human payout always allows a negative vault in the server.
 */
function settleRoundMoney(ctx) {
    const winners = ctx.winners || [];
    const split = engine.computeEvenSplit(ctx.prize, winners.length);
    const humans = winners.filter((w) => w && w.player && !w.player.isBot);
    const bots = winners.filter((w) => w && w.player && w.player.isBot);
    const realMoneyOut = Number((split * humans.length).toFixed(2));
    const settled = engine.settleWinnerVault({
        virtualPrizePool: ctx.balances.virtualPrizePool,
        vaultTwoBalance: ctx.balances.vaultTwoBalance,
        vaultThreeBalance: ctx.balances.vaultThreeBalance
    }, {
        realMoneyOut,
        isWinnerDepositor: humans.some((w) => w.player.hasDeposited),
        realWinnersCount: humans.length,
        botWinnersCount: bots.length,
        totalWinners: winners.length
    });
    return {
        split,
        humans: humans.length,
        bots: bots.length,
        humanShare: humans.length ? split : 0,
        botShareTotal: Number((split * bots.length).toFixed(2)),
        realMoneyOut,
        charged: settled.charged,
        shortfall: settled.shortfall,
        balances: settled.balances
    };
}

module.exports = { simulateRound, finishesCard, mulberry32, composeHumanRound, settleRoundMoney, seatPlayer };
