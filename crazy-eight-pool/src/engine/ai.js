// Zero-Cheat Pure AI Decision Engine (returns ONE step command at a time for smooth UI presentation!)
import { CONST } from './constants.js';
import {
  CARD_MAP,
  canShootNow,
  getActiveShooterBall,
  getAllPockets,
  getCueBall,
  getEffectiveBaseBallRadius,
  getEightBall,
  getGoldBall,
  getOpponent,
  getPlayBounds,
  getRemainingOwnBalls,
  getStandardPockets,
  isBloatedBall,
  isEggBall,
  isFrozenBall,
  isOpenTable,
  isSnookerActive,
} from './cards.js';
import {
  findSafeSpot,
  getPaintBombTargets,
  getStarLaserTargets,
  isLegalCueSpot,
  pickAutoPayloadForCard,
} from './helpers.js';
import { getCardPlayBlockReason } from './engine.js';

function isSegmentClear(state, x1, y1, x2, y2, ignoreIds, clearanceR = CONST.BALL_R * 1.92) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1) return true;
  for (const b of state.balls) {
    if (b.pocketed || ignoreIds.has(b.id)) continue;
    const t = Math.max(0, Math.min(1, ((b.x - x1) * vx + (b.y - y1) * vy) / lenSq));
    if (Math.hypot(b.x - (x1 + t * vx), b.y - (y1 + t * vy)) < Math.max(clearanceR, b.r + CONST.BALL_R * 0.92)) {
      return false;
    }
  }
  if (state.bumpers && state.bumpers.length > 0) {
    for (const bp of state.bumpers) {
      const t = Math.max(0, Math.min(1, ((bp.x - x1) * vx + (bp.y - y1) * vy) / lenSq));
      if (Math.hypot(bp.x - (x1 + t * vx), bp.y - (y1 + t * vy)) < bp.r + CONST.BALL_R * 0.95) {
        return false;
      }
    }
  }
  return true;
}

export function evaluateShotsForAI(state, side, fromCueX, fromCueY) {
  const blindActive = !!(state.blindBox && state.blindBox.turnsLeft > 0);
  const pockets = getAllPockets(state);
  const cue = getCueBall(state);
  const cueR = cue ? cue.r : CONST.BALL_R;
  const gold = getGoldBall(state);

  // Zero cheating: during Blind Box, AI NEVER peeks at masked ball identity!
  let targets;
  if (blindActive) {
    targets = state.balls.filter(b => !b.pocketed && b.type !== 'cue');
  } else if (isOpenTable(state)) {
    targets = state.balls.filter(b => !b.pocketed && (b.type === 'object' || b.type === 'gold_ball'));
  } else {
    const ownBalls = getRemainingOwnBalls(state, side);
    targets = ownBalls.length > 0 ? [...ownBalls] : [getEightBall(state)].filter(b => b && !b.pocketed);
    if (gold) targets.push(gold);
  }

  const candidates = [];
  for (const tBall of targets) {
    if (isFrozenBall(state, tBall)) continue;
    const tBloated = !blindActive && !state.blackHolePartyTurn && isBloatedBall(state, tBall);
    if (tBloated) continue;

    for (const p of pockets) {
      const isPortal = state.portals.some(pt => pt.uidA === p.uid || pt.uidB === p.uid);
      if (isPortal) continue;

      const toPx = p.x - tBall.x;
      const toPy = p.y - tBall.y;
      const distTP = Math.hypot(toPx, toPy);
      if (distTP < 1) continue;
      const tpUx = toPx / distTP;
      const tpUy = toPy / distTP;

      const gx = tBall.x - tpUx * (cueR + tBall.r);
      const gy = tBall.y - tpUy * (cueR + tBall.r);

      const toGx = gx - fromCueX;
      const toGy = gy - fromCueY;
      const distCG = Math.hypot(toGx, toGy);
      if (distCG < 4) continue;
      const cgUx = toGx / distCG;
      const cgUy = toGy / distCG;

      const cosTheta = cgUx * tpUx + cgUy * tpUy;
      if (cosTheta < 0.25) continue;

      const ignore = new Set([0, tBall.id]);
      if (!isSegmentClear(state, fromCueX, fromCueY, gx, gy, ignore, cueR + CONST.BALL_R * 0.92)) continue;
      if (!isSegmentClear(state, tBall.x, tBall.y, p.x, p.y, ignore, tBall.r + CONST.BALL_R * 0.9)) continue;

      const bhBonus = state.blackHolePartyTurn ? 28 : 0;
      const holeBonus = p.isHole ? 8 : 0;
      const goldBonus = tBall.type === 'gold_ball' ? 32 : 0;
      const timidPenalty = !blindActive && tBall.type === 'eight' && state.timidEight ? 35 : 0;
      const score = cosTheta * 100 - distCG * 0.052 - distTP * 0.08 + bhBonus + holeBonus + goldBonus - timidPenalty;
      candidates.push({ tBall, pocket: p, gx, gy, dirX: cgUx, dirY: cgUy, cosTheta, distCG, distTP, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function findBestFreeBallSpot(state, side) {
  const cue = getCueBall(state);
  const b = getPlayBounds(state);
  if (state.kitchenOnlyPlacement) {
    // Opening break: pick a strong break position inside left kitchen
    const bx = b.left + b.width * 0.24;
    const by = CONST.TABLE_CY + (state.rng.next() - 0.5) * 60;
    return findSafeSpot(state, bx, by, cue.r, { ignoreBallId: 0, kitchenOnly: true });
  }
  const blindActive = !!(state.blindBox && state.blindBox.turnsLeft > 0);
  const pockets = getAllPockets(state);

  const targets = blindActive
    ? state.balls.filter(ball => !ball.pocketed && ball.type !== 'cue')
    : isOpenTable(state)
      ? state.balls.filter(ball => !ball.pocketed && (ball.type === 'object' || ball.type === 'gold_ball'))
      : getRemainingOwnBalls(state, side).length > 0
        ? getRemainingOwnBalls(state, side)
        : [getEightBall(state)].filter(ball => ball && !ball.pocketed);

  let bestSpot = null;
  let bestScore = -1e9;
  for (const tBall of targets) {
    for (const p of pockets) {
      const dx = p.x - tBall.x;
      const dy = p.y - tBall.y;
      const d = Math.hypot(dx, dy);
      if (d < 1) continue;
      const ux = dx / d;
      const uy = dy / d;
      const ignore = new Set([0, tBall.id]);
      if (!isSegmentClear(state, tBall.x, tBall.y, p.x, p.y, ignore)) continue;
      for (const backDist of [75, 118, 160]) {
        const cx = tBall.x - ux * (CONST.BALL_R * 2 + backDist);
        const cy = tBall.y - uy * (CONST.BALL_R * 2 + backDist);
        if (!isLegalCueSpot(state, cx, cy)) continue;
        if (!isSegmentClear(state, cx, cy, tBall.x - ux * CONST.BALL_R * 2, tBall.y - uy * CONST.BALL_R * 2, ignore)) continue;
        const sc = 135 - d * 0.1 - backDist * 0.05;
        if (sc > bestScore) { bestScore = sc; bestSpot = { x: cx, y: cy }; }
      }
    }
  }
  return bestSpot || findSafeSpot(state, b.left + b.width * 0.3, CONST.TABLE_CY, cue.r, { ignoreBallId: 0 });
}

function findBestStarLaser(state, side) {
  if (state.blindBox && state.blindBox.turnsLeft > 0) return null;
  const cue = getCueBall(state);
  if (!cue || cue.pocketed) return null;
  let best = null;
  let bestScore = 0;
  for (let k = 0; k < 24; k++) {
    const ang = (k / 24) * Math.PI * 2;
    const dirX = Math.cos(ang) * 140;
    const dirY = Math.sin(ang) * 140;
    const res = getStarLaserTargets(state, side, dirX, dirY);
    const sc = res.harvestBalls.length * 65 + res.knockEnemyBalls.length * 8;
    if (sc > bestScore) {
      bestScore = sc;
      best = { dirX, dirY, count: res.harvestBalls.length };
    }
  }
  return best;
}

function findBestPaintBomb(state, side) {
  if (state.blindBox && state.blindBox.turnsLeft > 0) return null;
  const ownBalls = getRemainingOwnBalls(state, side);
  let best = null;
  let bestCnt = 0;
  for (const anchor of ownBalls) {
    const { own } = getPaintBombTargets(state, side, anchor.x, anchor.y);
    if (own.length > bestCnt) {
      bestCnt = own.length;
      best = { x: anchor.x, y: anchor.y, count: own.length };
    }
  }
  return best;
}

function pickCardCommand(state, side, isPostShot) {
  const ai = state.sides[side];
  const opp = getOpponent(side);
  const cue = getCueBall(state);
  const blindActive = !!(state.blindBox && state.blindBox.turnsLeft > 0);
  const open = isOpenTable(state);
  const aiBalls = getRemainingOwnBalls(state, side);
  const oppBalls = getRemainingOwnBalls(state, opp);
  const shots = evaluateShotsForAI(state, side, cue.x, cue.y);
  const bestShot = shots[0] || null;
  const oppCloseToWin = !open && oppBalls.length <= 2;

  const options = [];
  for (let i = 0; i < ai.hand.length; i++) {
    const cid = ai.hand[i];
    if (getCardPlayBlockReason(state, side, cid)) continue;

    if (cid === 'swap_factions' && !blindActive && aiBalls.length - oppBalls.length >= 2) {
      options.push({ idx: i, prio: 98, payload: {} });
    } else if (cid === 'star_laser') {
      const band = findBestStarLaser(state, side);
      if (band && band.count >= (aiBalls.length <= 2 ? 1 : 2)) {
        options.push({ idx: i, prio: 96, payload: { dirX: band.dirX, dirY: band.dirY } });
      }
    } else if (cid === 'airdrop_balls') {
      options.push({ idx: i, prio: oppCloseToWin ? 97 : 78, payload: {} });
    } else if (cid === 'timid_eight' && !state.timidEight && (open || aiBalls.length > 0)) {
      options.push({ idx: i, prio: oppCloseToWin ? 95 : 64, payload: {} });
    } else if (cid === 'bloat_enemy') {
      options.push({ idx: i, prio: oppCloseToWin ? 96 : 85, payload: {} });
    } else if (cid === 'egg_enemy') {
      options.push({ idx: i, prio: oppCloseToWin ? 97 : 87, payload: {} });
    } else if (cid === 'double_cast') {
      const hasPartner = ai.hand.some((other, oi) => {
        if (oi === i || other === 'double_cast' || other === 'chaos_lottery' || other === 'swap_factions' || other === 'wash_hands') return false;
        const oDef = CARD_MAP[other];
        return oDef && oDef.cost <= ai.mana - 2 && !getCardPlayBlockReason(state, side, other);
      });
      if (hasPartner) options.push({ idx: i, prio: 94, payload: {} });
    } else if (cid === 'fate_tether' && (!state.tethers || state.tethers.length < CONST.MAX_TETHERS)) {
      const autoP = pickAutoPayloadForCard(state, side, 'fate_tether');
      if (autoP) options.push({ idx: i, prio: 84, payload: autoP });
    } else if (cid === 'powder_keg' && (!state.powderKegs || state.powderKegs.length < CONST.MAX_POWDER_KEGS)) {
      const autoP = pickAutoPayloadForCard(state, side, 'powder_keg');
      if (autoP) options.push({ idx: i, prio: 86, payload: autoP });
    } else if (cid === 'cue_gatling' && !isPostShot && state.shotsRemaining > 0 && (bestShot || aiBalls.length >= 2)) {
      options.push({ idx: i, prio: 91, payload: {} });
    } else if (cid === 'meteor_shower') {
      const autoP = pickAutoPayloadForCard(state, side, 'meteor_shower');
      if (autoP) options.push({ idx: i, prio: 95, payload: autoP });
    } else if (cid === 'wash_hands' && !blindActive && aiBalls.length >= 3 && oppBalls.length >= 3 && (!bestShot || bestShot.score < 55)) {
      options.push({ idx: i, prio: 91, payload: {} });
    } else if (cid === 'paint_bomb') {
      const bomb = findBestPaintBomb(state, side);
      if (bomb && (bomb.count >= 2 || (aiBalls.length <= 2 && bomb.count >= 1))) {
        options.push({ idx: i, prio: 88, payload: { x: bomb.x, y: bomb.y } });
      }
    } else if (cid === 'blind_box' && !state.blindBox && (oppCloseToWin || (!open && oppBalls.length < aiBalls.length))) {
      options.push({ idx: i, prio: 86, payload: {} });
    } else if (cid === 'call_pocket' && !isPostShot && bestShot && bestShot.score >= 70 && bestShot.tBall.type === 'object') {
      options.push({ idx: i, prio: 85, payload: { pocketUid: bestShot.pocket.uid } });
    } else if (cid === 'gold_ball' && !isPostShot && state.shotsRemaining > 0) {
      // Summon Golden Ball in legal anti-pocket-camp zone (away from pockets & cue ball)
      const targetX = cue.x < CONST.TABLE_CX ? CONST.TABLE_CX + 135 : CONST.TABLE_CX - 135;
      const targetY = CONST.TABLE_CY + (state.rng.next() - 0.5) * 140;
      const spot = findSafeSpot(state, targetX, targetY, getEffectiveBaseBallRadius(state), {
        strict: true,
        minCueDist: CONST.GOLD_BALL_MIN_CUE_DIST,
        minPocketDist: CONST.GOLD_BALL_MIN_POCKET_DIST,
        pocketPadding: 20,
        ballPadding: 6,
      });
      if (spot) options.push({ idx: i, prio: 82, payload: spot });
    } else if (cid === 'black_hole_party' && !isPostShot && state.shotsRemaining > 0 && bestShot) {
      const cueNearP = getAllPockets(state).some(p => Math.hypot(cue.x - p.x, cue.y - p.y) < 78);
      if (!cueNearP) options.push({ idx: i, prio: 82, payload: {} });
    } else if (cid === 'cue_bowling' && !isPostShot && state.shotsRemaining > 0 && (bestShot || state.totalShots <= 1)) {
      options.push({ idx: i, prio: 77, payload: {} });
    } else if (cid === 'cue_shovel' && !isPostShot && state.shotsRemaining > 0 && aiBalls.length >= 2) {
      options.push({ idx: i, prio: 81, payload: {} });
    } else if (cid === 'snowball' && aiBalls.length >= 2) {
      const targets = blindActive ? state.balls.filter(b => !b.pocketed && b.type !== 'cue') : aiBalls;
      const pick = state.rng.pick(targets);
      if (pick) options.push({ idx: i, prio: 75, payload: { dirX: pick.x - cue.x, dirY: pick.y - cue.y } });
    } else if (cid === 'overpass' && state.overpasses.length < CONST.MAX_OVERPASSES && aiBalls.length > 0 && !blindActive) {
      const targetB = aiBalls[0];
      const pks = getAllPockets(state);
      const nearP = pks.reduce((a, c) =>
        Math.hypot(targetB.x - c.x, targetB.y - c.y) < Math.hypot(targetB.x - a.x, targetB.y - a.y) ? c : a
      );
      const spot = findSafeSpot(
        state,
        (targetB.x + nearP.x) * 0.5,
        (targetB.y + nearP.y) * 0.5,
        CONST.OVERPASS_ENTRY_R,
        { strict: true, pocketPadding: 14, ballPadding: 6 }
      );
      if (spot) options.push({ idx: i, prio: 72, payload: { entryX: spot.x, entryY: spot.y, exitUid: nearP.uid } });
    } else if (cid === 'mole_holes' && state.moleHoles.length < 3) {
      options.push({ idx: i, prio: 73, payload: {} });
    } else if (cid === 'shrink_table' && !state.shrink) {
      options.push({ idx: i, prio: state.snookerTable ? 78 : 68, payload: {} });
    } else if (cid === 'snooker_table' && !state.snookerTable) {
      options.push({ idx: i, prio: oppCloseToWin || state.shrink ? 88 : 78, payload: {} });
    } else if (cid === 'snowball_trio' && (aiBalls.length >= 2 || blindActive)) {
      const targets = blindActive ? state.balls.filter(b => !b.pocketed && b.type !== 'cue') : aiBalls;
      const pick = state.rng.pick(targets);
      if (pick) options.push({ idx: i, prio: 91, payload: { dirX: pick.x - cue.x, dirY: pick.y - cue.y } });
    } else if (cid === 'tornado_sweep') {
      const autoP = pickAutoPayloadForCard(state, side, 'tornado_sweep');
      if (autoP) options.push({ idx: i, prio: !bestShot ? 90 : 83, payload: autoP });
    } else if (cid === 'ball_cannon') {
      const autoP = pickAutoPayloadForCard(state, side, 'ball_cannon');
      if (autoP) options.push({ idx: i, prio: !bestShot ? 81 : 73, payload: autoP });
    } else if (cid === 'freeze_balls') {
      const oppUnfrozen = oppBalls.filter(b => !isFrozenBall(state, b));
      if (oppUnfrozen.length >= 2) {
        const pks = getAllPockets(state);
        const scored = oppUnfrozen
          .map(b => ({
            b,
            nearD: Math.min(...pks.map(p => Math.hypot(b.x - p.x, b.y - p.y))),
          }))
          .sort((a, b) => a.nearD - b.nearD);
        const maxF = Math.min(CONST.FREEZE_MAX_TARGETS, oppUnfrozen.length - 1);
        options.push({
          idx: i,
          prio: oppCloseToWin ? 93 : 82,
          payload: { ballIds: scored.slice(0, maxF).map(x => x.b.id) },
        });
      }
    } else if (cid === 'copy_homework') {
      const oppLast = state.sides[opp]?.prevTurnLastCard;
      if (oppLast && CARD_MAP[oppLast]) {
        const autoP = pickAutoPayloadForCard(state, side, oppLast);
        if (autoP !== null) {
          const basePrio = CARD_MAP[oppLast].cost >= 5 ? 92 : 79;
          options.push({ idx: i, prio: basePrio, payload: autoP });
        }
      }
    } else if (cid === 'portal_pockets' && state.portals.length === 0) {
      const std = getStandardPockets(state);
      const a = std[state.rng.nextInt(0, 2)];
      const b = std[state.rng.nextInt(3, 5)];
      options.push({ idx: i, prio: 67, payload: { uidA: a.uid, uidB: b.uid } });
    } else if (cid === 'loan_shark' && !isPostShot && state.shotsRemaining > 0 && bestShot && bestShot.score >= 58 && ai.hand.length <= 7) {
      options.push({ idx: i, prio: 83, payload: {} });
    } else if (cid === 'roulette_coin' && ai.hand.length <= 7 && ai.mana <= 6) {
      options.push({ idx: i, prio: 74, payload: {} });
    } else if (cid === 'chaos_lottery') {
      options.push({ idx: i, prio: isPostShot ? 97 : 86, payload: {} });
    } else if (cid === 'pickpocket') {
      options.push({ idx: i, prio: 87, payload: {} });
    } else if (cid === 'table_sweep') {
      const clutter =
        state.moleHoles.length +
        state.overpasses.length +
        state.portals.length +
        (state.bumpers ? state.bumpers.length : 0) +
        (state.tethers ? state.tethers.length : 0) +
        (state.powderKegs ? state.powderKegs.length : 0) +
        (state.shrink ? 1 : 0) +
        (state.snookerTable ? 1 : 0) +
        (state.timidEight ? 1 : 0) +
        (state.bloatDebuff ? 1 : 0) +
        (state.eggDebuff ? 1 : 0) +
        (state.frozenBalls && state.frozenBalls.length > 0 ? 1 : 0);
      const hurtByBloat = !!(state.bloatDebuff && state.bloatDebuff.targetSide === side);
      const hurtByEgg = !!(state.eggDebuff && state.eggDebuff.targetSide === side);
      const hurtByFrozen = !!(state.frozenBalls && state.frozenBalls.some(f => f.targetSide === side));
      const hurtByTimid = !!(state.timidEight && !open && aiBalls.length <= 1);
      if (hurtByBloat || hurtByEgg || hurtByFrozen || hurtByTimid || clutter >= 2) {
        options.push({ idx: i, prio: hurtByBloat || hurtByEgg || hurtByFrozen || hurtByTimid ? 92 : 80, payload: {} });
      }
    } else if (cid === 'cue_twin' && !isPostShot && state.shotsRemaining > 0 && aiBalls.length >= 2) {
      options.push({ idx: i, prio: 88, payload: {} });
    } else if (cid === 'cue_magnet' && !isPostShot && state.shotsRemaining > 0 && aiBalls.length >= 1) {
      options.push({ idx: i, prio: 84, payload: {} });
    } else if (cid === 'cue_brake' && !isPostShot && state.shotsRemaining > 0 && bestShot) {
      options.push({ idx: i, prio: 79, payload: {} });
    } else if (cid === 'ice_table' && !isPostShot && state.shotsRemaining > 0 && ai.hand.length <= 7) {
      options.push({ idx: i, prio: 77, payload: {} });
    } else if (cid === 'super_bounce' && !isPostShot && state.shotsRemaining > 0 && (!bestShot || aiBalls.length >= 3)) {
      options.push({ idx: i, prio: 75, payload: {} });
    } else if (cid === 'pinball_bumpers' && (!state.bumpers || state.bumpers.length < CONST.MAX_BUMPERS)) {
      const autoP = pickAutoPayloadForCard(state, side, 'pinball_bumpers');
      if (autoP) options.push({ idx: i, prio: 80, payload: autoP });
    } else if (cid === 'wind_gust' && ai.hand.length <= 7) {
      const pool = blindActive
        ? state.balls.filter(b => !b.pocketed && b.type !== 'cue')
        : aiBalls.length > 0
          ? aiBalls
          : state.balls.filter(b => !b.pocketed && b.type !== 'cue');
      if (pool.length > 0) {
        const pks = getAllPockets(state);
        let bestTarget = null;
        let bestDist = Infinity;
        let bestPocket = pks[0];
        for (const tb of pool) {
          for (const p of pks) {
            const d = Math.hypot(p.x - tb.x, p.y - tb.y);
            if (d < bestDist) { bestDist = d; bestTarget = tb; bestPocket = p; }
          }
        }
        if (bestTarget && bestPocket) {
          const dx = bestPocket.x - bestTarget.x;
          const dy = bestPocket.y - bestTarget.y;
          const l = Math.hypot(dx, dy) || 1;
          const bounds = getPlayBounds(state);
          const gx = Math.max(bounds.left + 20, Math.min(bounds.right - 20, bestTarget.x - (dx / l) * 26));
          const gy = Math.max(bounds.top + 20, Math.min(bounds.bottom - 20, bestTarget.y - (dy / l) * 26));
          options.push({ idx: i, prio: bestDist < 120 ? 84 : 76, payload: { x: gx, y: gy } });
        }
      }
    } else if (cid === 'table_quake') {
      const pool = blindActive ? state.balls.filter(b => !b.pocketed && b.type !== 'cue') : aiBalls;
      const pks = getAllPockets(state);
      let dirX = 1;
      let dirY = 0;
      if (pool.length > 0 && pks.length > 0) {
        let bestPair = null;
        let bestD = Infinity;
        for (const tb of pool) {
          for (const p of pks) {
            const d = Math.hypot(p.x - tb.x, p.y - tb.y);
            if (d < bestD) { bestD = d; bestPair = { tb, p }; }
          }
        }
        if (bestPair) {
          dirX = bestPair.p.x - bestPair.tb.x;
          dirY = bestPair.p.y - bestPair.tb.y;
        }
      }
      if (Math.hypot(dirX, dirY) < 2) { dirX = 100; dirY = 0; }
      options.push({ idx: i, prio: !bestShot ? 90 : 82, payload: { dirX, dirY } });
    } else if (cid === 'gravity_well') {
      const active = state.balls.filter(b => !b.pocketed && b.type !== 'cue');
      let bestSpot = null;
      let bestCnt = 0;
      for (const anchor of active) {
        const cnt = active.filter(o => Math.hypot(o.x - anchor.x, o.y - anchor.y) < CONST.GRAVITY_PULL_R * 0.85).length;
        if (cnt > bestCnt) { bestCnt = cnt; bestSpot = { x: anchor.x, y: anchor.y }; }
      }
      if (bestSpot && bestCnt >= 2) {
        options.push({ idx: i, prio: !bestShot ? 89 : 81, payload: bestSpot });
      }
    } else if (CARD_MAP[cid].category === 'secret') {
      const base = cid === 'secret_counter' || cid === 'secret_weld' || cid === 'secret_matryoshka' ? 86 : 77;
      options.push({ idx: i, prio: base + state.rng.next() * 8, payload: {} });
    }
  }

  if (options.length === 0) return null;
  options.sort((a, b) => b.prio - a.prio);
  const pick = options[0];
  if (pick.prio < 58 && ai.mana < 6 && state.rng.next() < 0.3) return null;
  return { type: 'play_card', side, handIndex: pick.idx, payload: pick.payload };
}

function shouldStopForOverheat(state, side) {
  if (state.shotsTakenThisTurn < 1) return false;
  if (state.shotsRemaining <= 0) return true;

  const cue = getCueBall(state);
  const shots = evaluateShotsForAI(state, side, cue.x, cue.y);
  const best = shots[0] || null;
  const aiBalls = getRemainingOwnBalls(state, side);

  // Match point: take a decent shot to win, but respect tough cuts
  if (!isOpenTable(state) && aiBalls.length === 0 && best && best.score > 46) return false;

  // M5 pacing: relax AI chain-pot ruthlessness so matches breathe & reach high-cost chaos!
  if (state.shotsTakenThisTurn >= CONST.OVERHEAT_DRAW_START_SHOT - 1) {
    if (!best || best.score < 74) return true;
  } else if (state.shotsTakenThisTurn >= CONST.OVERHEAT_START_SHOT - 1) {
    if (!best || best.score < 62) return true;
  } else if (state.shotsTakenThisTurn >= 1) {
    if (!best || (best.score < 54 && state.rng.next() < 0.45)) return true;
  }
  return false;
}

function pickShotCommand(state, side) {
  const shooter = getActiveShooterBall(state);
  const cue = shooter || getCueBall(state);
  const blindActive = !!(state.blindBox && state.blindBox.turnsLeft > 0);
  const candidates = evaluateShotsForAI(state, side, cue.x, cue.y);
  let dirX = 1;
  let dirY = 0;
  let power = 0.65;
  let spinY = 0;

  if (state.totalShots === 0) {
    const apex = state.balls.find(b => !b.pocketed && b.type !== 'cue');
    if (apex) {
      const dx = apex.x - cue.x;
      const dy = apex.y - cue.y;
      const l = Math.hypot(dx, dy) || 1;
      dirX = dx / l;
      dirY = dy / l;
      power = 0.98;
    }
  } else if (candidates.length > 0) {
    const best = candidates[0];
    // M5 casual human-parlor AI accuracy: reliable on short tap-ins, realistic misses on medium/long cuts!
    const totalDist = best.distCG + best.distTP;
    const distFactor = Math.min(1.8, totalDist / 420);
    const baseErr = best.cosTheta > 0.78 ? 3.5 : best.cosTheta > 0.52 ? 5.6 : 7.8;
    const snookerPenalty = isSnookerActive(state) ? 1.35 : 1.0;
    const eggPenalty = isEggBall(state, best.tBall) ? 1.3 : 1.0;
    const errDeg = (state.rng.next() - 0.5) * baseErr * (0.62 + distFactor * 0.52) * snookerPenalty * eggPenalty;
    const baseAngle = Math.atan2(best.dirY, best.dirX) + (errDeg * Math.PI) / 180;
    dirX = Math.cos(baseAngle);
    dirY = Math.sin(baseAngle);
    const cutBoost = 1 / Math.max(0.45, best.cosTheta);
    // Tuned for weightier cloth speed (MAX_SHOT_POWER 33.5)
    power = Math.max(0.36, Math.min(0.92, (totalDist / 720) * cutBoost * 0.72 + 0.24));
    spinY = best.cosTheta > 0.85 ? (state.rng.next() - 0.5) * 0.45 : 0;
  } else {
    // If holding Big Shovel with no direct pot, smash straight into densest own ball cluster!
    const targets = blindActive
      ? state.balls.filter(b => !b.pocketed && b.type !== 'cue')
      : isOpenTable(state)
        ? state.balls.filter(b => !b.pocketed && (b.type === 'object' || b.type === 'gold_ball'))
        : getRemainingOwnBalls(state, side).length > 0
          ? getRemainingOwnBalls(state, side)
          : [getEightBall(state)].filter(b => b && !b.pocketed);

    let chosen = targets[0];
    let bestDirect = -1e9;
    for (const tb of targets) {
      const d = Math.hypot(tb.x - cue.x, tb.y - cue.y);
      const clear = isSegmentClear(state, cue.x, cue.y, tb.x, tb.y, new Set([0, tb.id]));
      const clusterBonus = state.activeCueCard === 'cue_shovel'
        ? targets.filter(o => o.id !== tb.id && Math.hypot(o.x - tb.x, o.y - tb.y) < 130).length * 35
        : 0;
      const sc = (clear ? 110 : 0) + clusterBonus - d * 0.1;
      if (sc > bestDirect) { bestDirect = sc; chosen = tb; }
    }
    if (chosen) {
      const dx = chosen.x - cue.x;
      const dy = chosen.y - cue.y;
      const l = Math.hypot(dx, dy) || 1;
      dirX = dx / l;
      dirY = dy / l;
      power = state.activeCueCard === 'cue_shovel'
        ? 0.92
        : Math.max(0.38, Math.min(0.82, l / 620 + 0.30));
    }
  }

  return {
    type: 'shoot',
    side,
    angle: Math.atan2(dirY, dirX),
    power,
    spinX: 0,
    spinY,
    elevation: 0,
  };
}

/**
 * Returns the single next legal command for `side` (AI), so the UI can pace
 * each card play / shot cleanly behind the PresentationQueue!
 */
export function computeNextAiAction(state, side, cardsPlayedThisStep = 0) {
  if (state.phase === 'gameover' || state.phase === 'simulating' || state.turn !== side) return null;

  if (state.phase === 'placing' && state.shotsRemaining > 0) {
    const spot = findBestFreeBallSpot(state, side);
    return { type: 'place_cue', side, x: spot.x, y: spot.y };
  }

  // Always take free shadow-clone phantom shots (zero overheat, zero scratch risk!)
  if (state.pendingPhantomCues && state.pendingPhantomCues.length > 0) {
    return pickShotCommand(state, side);
  }

  const stopShooting = state.shotsRemaining <= 0 || shouldStopForOverheat(state, side);

  if (cardsPlayedThisStep < 3) {
    const cardCmd = pickCardCommand(state, side, stopShooting);
    if (cardCmd) return cardCmd;
  }

  if (!stopShooting && canShootNow(state)) {
    return pickShotCommand(state, side);
  }

  return { type: 'end_turn', side };
}
