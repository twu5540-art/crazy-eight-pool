// Automated Deck Balance & Match Stability Simulator (Pure Node.js Headless CLI)
// Usage: node tools/balance-sim.js [--deals=2000] [--matches=120]
import { CARD_DEFS, CARD_MAP, getActiveBallCount } from '../src/engine/cards.js';
import { applyCommand, createGame, getCardPlayBlockReason, runSimulationToRest } from '../src/engine/engine.js';
import { computeNextAiAction } from '../src/engine/ai.js';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, Number(v)];
  })
);

const DEAL_RUNS = args.deals || 2000;
const MATCH_RUNS = args.matches || 40;

function runDealCurveAnalysis(runs) {
  let deadTurn1 = 0;
  let dead2Consecutive = 0;
  let dead3Consecutive = 0;
  let earlyManaWasteSum = 0;
  let earlyManaTotal = 0;

  for (let i = 0; i < runs; i++) {
    const { state } = createGame({ mode: 'pvp', seed: 10000 + i });
    // Simulate turns 1..5 for P1 (assuming faction gets assigned on Turn 2)
    let streak = 0;
    let maxStreak = 0;

    for (let turnIdx = 1; turnIdx <= 5; turnIdx++) {
      if (turnIdx === 2) {
        state.sides.p1.faction = 'solid';
        state.sides.p2.faction = 'stripe';
      }
      const s = state.sides.p1;
      const playable = s.hand.filter(cid => getCardPlayBlockReason(state, 'p1', cid) === null);
      if (playable.length === 0) {
        if (turnIdx === 1) deadTurn1++;
        streak++;
        if (streak > maxStreak) maxStreak = streak;
      } else {
        streak = 0;
      }

      if (turnIdx <= 3) {
        earlyManaTotal += s.mana;
        // Greedy spend check for curve smoothness
        const costs = playable.map(cid => CARD_MAP[cid].cost).sort((a, b) => b - a);
        let rem = s.mana;
        for (const c of costs) {
          if (c <= rem) rem -= c;
        }
        earlyManaWasteSum += rem;
      }

      // Advance to next P1 turn cleanly (simulate 1 dummy shot taken)
      state.shotsTakenThisTurn = 1;
      state.shotsRemaining = 0;
      applyCommand(state, { type: 'end_turn', side: 'p1' });
      state.shotsTakenThisTurn = 1;
      state.shotsRemaining = 0;
      applyCommand(state, { type: 'end_turn', side: 'p2' });
    }

    if (maxStreak >= 2) dead2Consecutive++;
    if (maxStreak >= 3) dead3Consecutive++;
  }

  return {
    runs,
    deadTurn1Pct: (deadTurn1 / runs) * 100,
    dead2ConsecutivePct: (dead2Consecutive / runs) * 100,
    dead3ConsecutivePct: (dead3Consecutive / runs) * 100,
    earlyManaUtilPct: (1 - earlyManaWasteSum / Math.max(1, earlyManaTotal)) * 100,
  };
}

function runAiMatches(runs) {
  let p1Wins = 0;
  let p2Wins = 0;
  let timeouts = 0;
  let softlocks = 0;
  let totalRounds = 0;
  let maxBallsEver = 16;
  let shieldBounces = 0;
  let crashes = 0;
  const cardPlays = Object.fromEntries(CARD_DEFS.map(c => [c.id, 0]));
  const cardWinPlays = Object.fromEntries(CARD_DEFS.map(c => [c.id, 0]));

  for (let i = 0; i < runs; i++) {
    const { state } = createGame({ mode: 'pvp', seed: 50000 + i });
    const playedInMatch = { p1: new Set(), p2: new Set() };
    let cardsThisStep = 0;
    let safetyActions = 0;
    let aborted = false;

    try {
      while (state.phase !== 'gameover' && state.roundNumber <= 40 && safetyActions < 600) {
        safetyActions++;
        const side = state.turn;
        const cmd = computeNextAiAction(state, side, cardsThisStep);
        if (!cmd) { aborted = true; break; }

        if (cmd.type === 'play_card') {
          const cid = state.sides[side].hand[cmd.handIndex];
          const res = applyCommand(state, cmd);
          if (res.ok && cid) {
            cardPlays[cid]++;
            playedInMatch[side].add(cid);
            cardsThisStep++;
          } else {
            cardsThisStep = 99;
          }
        } else {
          cardsThisStep = 0;
          const res = applyCommand(state, cmd);
          if (!res.ok) { aborted = true; break; }
        }

        if (state.phase === 'simulating') {
          const sim = runSimulationToRest(state, 950);
          for (const ev of sim.events) {
            if (ev.type === 'eight_shield_bounce') shieldBounces++;
          }
          const cnt = getActiveBallCount(state);
          if (cnt > maxBallsEver) maxBallsEver = cnt;
        }
      }
    } catch (err) {
      crashes++;
      console.error(`Match #${i} crashed:`, err);
    }

    totalRounds += state.roundNumber;
    if (state.winner === 'p1') {
      p1Wins++;
      for (const cid of playedInMatch.p1) cardWinPlays[cid]++;
    } else if (state.winner === 'p2') {
      p2Wins++;
      for (const cid of playedInMatch.p2) cardWinPlays[cid]++;
    } else if (aborted) {
      softlocks++;
    } else {
      timeouts++;
    }
  }

  return {
    runs,
    p1Wins,
    p2Wins,
    timeouts,
    softlocks,
    crashes,
    avgRounds: totalRounds / runs,
    maxBallsEver,
    shieldBounces,
    cardPlays,
    cardWinPlays,
  };
}

const t0 = Date.now();
console.log('==================================================================');
console.log('🎱 《疯癫中八台球》自动卡组平衡与稳定性检测报告');
console.log('==================================================================');

// 1. Mana Curve Histogram
const costBuckets = {};
for (const c of CARD_DEFS) {
  costBuckets[c.cost] = (costBuckets[c.cost] || 0) + 1;
}
console.log('\n[1] 卡池费率分布 (共 ' + CARD_DEFS.length + ' 种 / ' + CARD_DEFS.length + ' 张单张牌库):');
for (let cost = 0; cost <= 10; cost++) {
  const n = costBuckets[cost] || 0;
  const bar = '█'.repeat(n * 2) || '· (空档)';
  console.log(`  ${String(cost).padStart(2)}费: ${String(n).padStart(2)} 种 | ${bar}`);
}

// 2. Deal Curve Simulation
const dealRes = runDealCurveAnalysis(DEAL_RUNS);
console.log(`\n[2] ${dealRes.runs} 局发牌曲线与卡手率检测 (前 5 回合):`);
console.log(`  · 第 1 回合完全无牌可下: ${dealRes.deadTurn1Pct.toFixed(2)}%`);
console.log(`  · 连续 2 回合无牌可下:   ${dealRes.dead2ConsecutivePct.toFixed(2)}%  (目标 < 8%)`);
console.log(`  · 连续 3 回合无牌可下:   ${dealRes.dead3ConsecutivePct.toFixed(2)}%  (目标 < 2%)`);
console.log(`  · 前 3 回合费用利用率:   ${dealRes.earlyManaUtilPct.toFixed(1)}%`);

// 3. Full AI vs AI Headless Match Simulation
const matchRes = runAiMatches(MATCH_RUNS);
console.log(`\n[3] ${matchRes.runs} 局纯引擎 AI vs AI 完整对局压测:`);
console.log(`  · 胜负分布: P1(先手) ${matchRes.p1Wins} 胜 (${((matchRes.p1Wins / matchRes.runs) * 100).toFixed(1)}%) | P2(后手) ${matchRes.p2Wins} 胜 (${((matchRes.p2Wins / matchRes.runs) * 100).toFixed(1)}%) | 超时(>40轮) ${matchRes.timeouts} | 软锁中断 ${matchRes.softlocks}`);
console.log(`  · 平均对局轮数: ${matchRes.avgRounds.toFixed(1)} 轮 | 单局最高同屏球数: ${matchRes.maxBallsEver} / 45 | 崩溃数: ${matchRes.crashes}`);
console.log(`  · 黑 8 未解封护盾触发总计: ${matchRes.shieldBounces} 次 (平均 ${(matchRes.shieldBounces / matchRes.runs).toFixed(2)} 次/局)`);

// 4. Top / Bottom Card Usage
const sortedCards = CARD_DEFS.map(c => ({
  id: c.id,
  name: c.name,
  cost: c.cost,
  plays: matchRes.cardPlays[c.id],
})).sort((a, b) => b.plays - a.plays);

console.log('\n[4] 单卡出场频次 Top 6 / Bottom 6:');
console.log('  最常打出:', sortedCards.slice(0, 6).map(c => `${c.name}(${c.cost}费:${c.plays}次)`).join(' · '));
console.log('  最少打出:', sortedCards.slice(-6).reverse().map(c => `${c.name}(${c.cost}费:${c.plays}次)`).join(' · '));
console.log(`\n耗时: ${((Date.now() - t0) / 1000).toFixed(2)}s`);

if (matchRes.crashes > 0 || matchRes.softlocks > 0) process.exit(1);
