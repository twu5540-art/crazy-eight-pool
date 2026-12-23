// Deterministic Fixed-Timestep 2D Pool Physics Engine (Spin + Massé + Safe Eject + Shovel Fan + Black 8 Shield)
import { CONST } from './constants.js';
import {
  factionLabel,
  findPocketByUid,
  getAllPockets,
  getBallMass,
  getBallOwner,
  getCueBall,
  getEffectiveBaseBallRadius,
  getEightBall,
  getPlayBounds,
  getPocketCaptureRadius,
  isBloatedBall,
  isEggBall,
  isFrozenBall,
  isMaskedBall,
  isOpenTable,
  isPowderKegBall,
  sideLabel,
} from './cards.js';
import {
  addLog,
  checkTimidEightAutoClear,
  checkTrapSwapAutoDestroy,
  clampBallSpeed,
  cleanupOrphanedLinks,
  clearCueSpin,
  computeSafeEjectVector,
  detonatePowderKeg,
  drawCard,
  emit,
  findSafeSpot,
  isLegalCircleSpot,
  revealSingleBlindBall,
  snapTethersForBall,
  tryTriggerSecretMatryoshka,
  tryTriggerSecretSwap,
  tryTriggerSecretWeld,
  tryTriggerSecretWeldForShovel,
} from './helpers.js';

// =========================================================================
// PORTAL TELEPORT & OVERSIZED BOUNCE (USING ANTI-SNIPE SAFE EJECT!)
// =========================================================================
function tryPortalTeleport(state, events, ball, pocket) {
  if (!state.portals || state.portals.length === 0) return false;
  if ((ball.portalCount || 0) >= 2) return false;

  for (const portal of state.portals) {
    let destUid = null;
    if (portal.uidA === pocket.uid) destUid = portal.uidB;
    else if (portal.uidB === pocket.uid) destUid = portal.uidA;
    if (!destUid) continue;

    const destP = findPocketByUid(state, destUid);
    if (!destP) continue;

    const b = getPlayBounds(state);
    // Anti-snipe safe ejection with controlled lively speed (9~14) instead of opposite-pocket railgun!
    const { nx, ny, speed } = computeSafeEjectVector(state, destP, 9.0, 14.0);
    const ejectDist = getPocketCaptureRadius(state, destP) + ball.r + 10;

    const oldX = pocket.x;
    const oldY = pocket.y;
    ball.x = Math.max(b.left + ball.r + 4, Math.min(b.right - ball.r - 4, destP.x + nx * ejectDist));
    ball.y = Math.max(b.top + ball.r + 4, Math.min(b.bottom - ball.r - 4, destP.y + ny * ejectDist));
    ball.vx = nx * speed;
    ball.vy = ny * speed;
    clearCueSpin(ball);
    ball.portalCount = (ball.portalCount || 0) + 1;
    ball.immunePocketUid = destP.uid;
    ball.immuneTimer = 0.34;
    ball.overpassRide = null;

    emit(events, {
      type: 'portal_teleport',
      fromX: oldX,
      fromY: oldY,
      toX: destP.x,
      toY: destP.y,
      fromName: pocket.name,
      toName: destP.name,
    });
    addLog(state, events, 'sys', `🚪 传送球袋激活！球从 ${pocket.name} 安全偏折喷出 ${destP.name}！`);
    return true;
  }
  return false;
}

function bounceOversizedFromPocket(state, events, ball, pocket, labelText) {
  const b = getPlayBounds(state);
  const capR = getPocketCaptureRadius(state, pocket);
  const { nx, ny, speed } = computeSafeEjectVector(state, pocket, 6.2, 10.2);
  const ejectDist = capR + ball.r + 6;
  ball.x = Math.max(b.left + ball.r + 3, Math.min(b.right - ball.r - 3, pocket.x + nx * ejectDist));
  ball.y = Math.max(b.top + ball.r + 3, Math.min(b.bottom - ball.r - 3, pocket.y + ny * ejectDist));
  ball.vx = nx * speed;
  ball.vy = ny * speed;
  clearCueSpin(ball);
  ball.immunePocketUid = pocket.uid;
  ball.immuneTimer = 0.28;
  ball.overpassRide = null;

  emit(events, { type: 'oversized_bounce', x: pocket.x, y: pocket.y, label: labelText, capR });
}

// =========================================================================
// BIG SHOVEL FIRST-IMPACT CONE BLAST (SHATTERS <=3 OWN BALLS + HUGE KNOCKBACK!)
// =========================================================================
function triggerShovelImpactBlast(state, events, hitX, hitY, inUx, inUy, inSpeed, firstTarget) {
  const tracker = state.shotTracker;
  tracker.shovelTriggered = true;

  const reach = CONST.SHOVEL_FAN_REACH;
  const maxShatter = CONST.SHOVEL_MAX_SHATTER;
  const cosHalf = Math.cos(CONST.SHOVEL_FAN_HALF_ANGLE);
  // Massively punchier knockback speed so remaining balls fly dramatically!
  const baseSpeed = Math.min(CONST.MAX_BALL_SPEED * 0.98, Math.max(29, inSpeed * 1.48));
  const actor = state.turn;
  const open = isOpenTable(state);

  const fanBalls = [];
  for (const b of state.balls) {
    if (b.pocketed || b.type === 'cue' || b.overpassRide) continue;
    const dx = b.x - hitX;
    const dy = b.y - hitY;
    const dist = Math.hypot(dx, dy);
    const isPrimary = firstTarget && b.id === firstTarget.id;

    if (!isPrimary) {
      if (dist > reach + b.r || dist < 0.01) continue;
      const dot = (dx / dist) * inUx + (dy / dist) * inUy;
      if (dot < cosHalf) continue;
    }
    fanBalls.push({ ball: b, dx, dy, dist, isPrimary });
  }

  // Sort nearest-first so primary/closest own balls shatter first
  fanBalls.sort((a, b) => (a.isPrimary ? -1 : b.isPrimary ? 1 : a.dist - b.dist));

  let shatteredCount = 0;
  let blastedCount = 0;
  let openLockedFaction = null;
  const shatteredIds = new Set();

  for (const item of fanBalls) {
    const b = item.ball;
    if (shatteredCount >= maxShatter) break;
    if (b.type !== 'object' || isFrozenBall(state, b)) continue;

    let canShatter = false;
    if (open) {
      if (!openLockedFaction) {
        openLockedFaction = b.faction;
        canShatter = true;
      } else if (b.faction === openLockedFaction) {
        canShatter = true;
      }
    } else if (getBallOwner(state, b) === actor) {
      canShatter = true;
    }

    if (!canShatter) continue;

    if (isMaskedBall(state, b)) {
      revealSingleBlindBall(state, events, b, { x: b.x, y: b.y, uid: 'shovel', name: '大铁锹' });
    }
    if (tryTriggerSecretWeldForShovel(state, events, b, hitX, hitY)) {
      continue;
    }

    b.pocketed = true;
    b.vx = 0;
    b.vy = 0;
    clearCueSpin(b);
    b.overpassRide = null;
    snapTethersForBall(state, events, b, { x: b.x, y: b.y });
    if (isPowderKegBall(state, b)) detonatePowderKeg(state, events, b);
    shatteredIds.add(b.id);
    shatteredCount++;

    tracker.pocketedBalls.push({ ball: b, pocketUid: 'shovel', pocketName: '大铁锹拍碎' });
    if (state.loanSharkDebts && state.loanSharkDebts.length > 0) {
      state.loanSharkDebts.forEach(d => { d.cleared = true; });
    }

    emit(events, {
      type: 'ball_pocketed',
      ballId: b.id,
      ballType: b.type,
      color: b.color || '#ffffff',
      x: b.x,
      y: b.y,
      pocketUid: 'shovel',
      pocketName: '大铁锹拍碎',
    });
    emit(events, {
      type: 'shovel_shatter',
      ballId: b.id,
      x: b.x,
      y: b.y,
      color: b.color || '#fbbf24',
    });

    if (!open && getBallOwner(state, b) === actor) {
      tryTriggerSecretMatryoshka(state, events, actor);
    }
  }

  for (const item of fanBalls) {
    const b = item.ball;
    if (shatteredIds.has(b.id) || b.pocketed || isFrozenBall(state, b)) continue;
    let dirX = inUx;
    let dirY = inUy;
    if (item.dist > 2) {
      dirX = inUx * 0.62 + (item.dx / item.dist) * 0.38;
      dirY = inUy * 0.62 + (item.dy / item.dist) * 0.38;
    }
    const dl = Math.hypot(dirX, dirY) || 1;
    const distFalloff = item.isPrimary ? 1.0 : Math.max(0.76, 1 - (item.dist / (reach + 40)) * 0.24);
    b.vx = (dirX / dl) * baseSpeed * distFalloff;
    b.vy = (dirY / dl) * baseSpeed * distFalloff;
    clearCueSpin(b);
    clampBallSpeed(b);
    blastedCount++;
  }

  checkTrapSwapAutoDestroy(state, events);
  checkTimidEightAutoClear(state, events);

  emit(events, {
    type: 'shovel_blast',
    x: hitX,
    y: hitY,
    ux: inUx,
    uy: inUy,
    reach,
    halfAngle: CONST.SHOVEL_FAN_HALF_ANGLE,
    hitCount: blastedCount,
    shatteredCount,
  });
  addLog(
    state,
    events,
    state.turn,
    `🪓 【万宁大铁锹】惊天一拍！当场拍碎 ${shatteredCount} 颗己球（算进球），暴力轰飞 ${blastedCount} 颗球！`
  );
}

// =========================================================================
// POCKET ENTRY RESOLUTION (SHIELDED BLACK 8 + GOLD BALL + DURABILITY!)
// =========================================================================
export function processPocketEntry(state, events, ball, pocket) {
  const tracker = state.shotTracker;
  const activeSimMode = (state.simMode === 'lottery' && state.lotteryQueue && state.lotteryQueue.subSimMode)
    ? state.lotteryQueue.subSimMode
    : state.simMode;

  // 0. Frozen balls cannot enter any pocket!
  if (isFrozenBall(state, ball)) return;

  // 1. Laser knockback strictly protects cue ball, Black 8 & Golden Ball
  if (activeSimMode === 'laser_knockback' && (ball.type === 'eight' || ball.type === 'cue' || ball.type === 'gold_ball')) {
    bounceOversizedFromPocket(state, events, ball, pocket, '激光保护!');
    return;
  }

  // 1b. Ball Cannon projectile itself NEVER pots!
  if (activeSimMode === 'cannon' && state.cannonBallId != null && ball.id === state.cannonBallId) {
    bounceOversizedFromPocket(state, events, ball, pocket, '炮弹不进袋!');
    return;
  }

  // 2. Portal Pocket teleport (takes priority over pocketing, max 2 times/ball/shot)
  if (tryPortalTeleport(state, events, ball, pocket)) {
    return;
  }

  // 3. Oversized & Egg-Shape check (Giant Bowling / Bloated bounce; Egg sideways pocket jam!)
  if (!state.blackHolePartyTurn) {
    if (ball.type === 'cue' && state.activeCueCard === 'cue_bowling') {
      bounceOversizedFromPocket(state, events, ball, pocket, '保龄球太大!');
      return;
    }
    if (isBloatedBall(state, ball)) {
      bounceOversizedFromPocket(state, events, ball, pocket, '太胖卡住!');
      return;
    }
    if (isEggBall(state, ball)) {
      const pAng = Math.atan2(pocket.y - ball.y, pocket.x - ball.x);
      const align = Math.abs(Math.cos((ball.eggAngle || 0) - pAng));
      const sp = Math.hypot(ball.vx, ball.vy);
      if (align < CONST.EGG_POCKET_JAM_COS && sp < CONST.EGG_POCKET_JAM_MAX_SPEED) {
        ball.eggAngle = ((ball.eggAngle || 0) + 0.65) % (Math.PI * 2);
        bounceOversizedFromPocket(state, events, ball, pocket, '🥚横卡袋口!');
        return;
      }
    }
  }

  // 4. Blind Box redline: reveal true identity FIRST upon pocket entry!
  if (isMaskedBall(state, ball)) {
    revealSingleBlindBall(state, events, ball, pocket);
  }

  // 5. Table Secret: 临时焊袋 (checks real identity after blind reveal!)
  if (tryTriggerSecretWeld(state, events, ball, pocket)) {
    return;
  }

  // 6. Black 8 "Unsealed Shield" Rule: if current actor is NOT on match point, bounce back to center + foul!
  if (ball.type === 'eight' && (tracker.wasOpenBeforeShot || tracker.ownRemainingBefore > 0)) {
    const spot = findSafeSpot(state, CONST.TABLE_CX, CONST.TABLE_CY, ball.r, {
      ignoreBallId: ball.id,
      pocketPadding: 18,
      ballPadding: 5,
    });
    ball.x = spot.x;
    ball.y = spot.y;
    ball.vx = 0;
    ball.vy = 0;
    ball.overpassRide = null;
    ball.immunePocketUid = pocket.uid;
    ball.immuneTimer = 0.45;
    tracker.eightShieldTriggered = true;

    emit(events, {
      type: 'eight_shield_bounce',
      fromX: pocket.x,
      fromY: pocket.y,
      toX: spot.x,
      toY: spot.y,
      pocketName: pocket.name,
    });
    addLog(state, events, 'foul', `🛡️ 黑 8 尚未解封！落入 ${pocket.name} 触发护盾弹回桌心置点（判犯规，不直接判负）！`);
    return;
  }

  // 7. Legally pocket the ball!
  snapTethersForBall(state, events, ball, pocket);
  if (isPowderKegBall(state, ball)) {
    detonatePowderKeg(state, events, ball);
  }
  ball.pocketed = true;
  ball.vx = 0;
  ball.vy = 0;
  clearCueSpin(ball);
  ball.overpassRide = null;

  emit(events, {
    type: 'ball_pocketed',
    ballId: ball.id,
    ballType: ball.type,
    color: ball.color || '#ffffff',
    x: pocket.x,
    y: pocket.y,
    pocketUid: pocket.uid,
    pocketName: pocket.name,
  });

  // Decrement Mole Hole durability (2 uses -> collapse & cleanup orphaned links!)
  if (pocket.isHole) {
    const hole = state.moleHoles.find(h => `h${h.id}` === pocket.uid);
    if (hole) {
      hole.usesLeft--;
      if (hole.usesLeft <= 0) {
        state.moleHoles = state.moleHoles.filter(h => h.id !== hole.id);
        emit(events, { type: 'terrain_expired', kind: 'mole_hole', x: hole.x, y: hole.y });
        addLog(state, events, 'sys', `🐹 ${pocket.name} 吞满 ${hole.maxUses} 球后自动填平消失！`);
        cleanupOrphanedLinks(state, events);
      }
    }
  }

  if (ball.type === 'cue') {
    tracker.cueScratched = true;
    addLog(state, events, 'foul', `💦 白球落入 ${pocket.name}（洗袋）！`);
    return;
  }

  if (ball.type === 'gold_ball') {
    tracker.pocketedGoldBall = true;
    tracker.pocketedBalls.push({ ball, pocketUid: pocket.uid, pocketName: pocket.name });
    const actorSide = state.sides[state.turn];
    actorSide.mana += 3;
    drawCard(state, events, state.turn, '【财神金球】');
    drawCard(state, events, state.turn, '【财神金球】');
    // Also clears pending Loan Shark debts!
    if (state.loanSharkDebts && state.loanSharkDebts.length > 0) {
      state.loanSharkDebts.forEach(d => { d.cleared = true; });
    }
    emit(events, {
      type: 'gold_ball_pocketed',
      side: state.turn,
      x: pocket.x,
      y: pocket.y,
      pocketName: pocket.name,
      title: `🌕 ${sideLabel(state, state.turn)}抢进财神金球！`,
      subtitle: '+3 临时费 · 抽 2 牌 · 返还出杆权',
    });
    addLog(state, events, state.turn, `🌕 ${sideLabel(state, state.turn)}将【财神金球】打入 ${pocket.name}！立刻 +3 临时费 +2 牌！`);
    return;
  }

  // Standard colored ball or Match-Point Black 8
  tracker.pocketedBalls.push({ ball, pocketUid: pocket.uid, pocketName: pocket.name });
  const owner = getBallOwner(state, ball);
  const label =
    ball.type === 'eight'
      ? '⚫ 黑 8'
      : `${ball.isExtra ? '★' : ball.num + '号'}球(${factionLabel(ball.faction)})`;
  addLog(state, events, owner === 'p1' ? 'p1' : owner === 'p2' ? 'p2' : 'sys', `🕳️ ${label} 落入 ${pocket.name}！`);

  // Check own colored ball (or any colored ball during Open Table)
  const countsAsActorBall =
    ball.type === 'object' && (isOpenTable(state) || owner === state.turn);

  if (countsAsActorBall) {
    if (state.loanSharkDebts && state.loanSharkDebts.length > 0) {
      let cleared = 0;
      for (const d of state.loanSharkDebts) {
        if (!d.cleared) { d.cleared = true; cleared++; }
      }
      if (cleared > 0) {
        addLog(state, events, state.turn, '💸 【高利贷】还款成功！进袋目标球免除债主塞球惩罚！');
      }
    }

    // Call Pocket immediate jackpot (+4 mana + 2 cards; doubled -> +6 mana + 3 cards!)
    if (
      state.simMode === 'shot' &&
      state.callPocketBet &&
      !state.callPocketBet.resolved &&
      state.callPocketBet.pocketUid === pocket.uid
    ) {
      state.callPocketBet.resolved = true;
      state.callPocketBet.won = true;
      const dbl = !!state.callPocketBet.doubled;
      const mReward = dbl ? 6 : 4;
      const dReward = dbl ? 3 : 2;
      const actorSide = state.sides[state.turn];
      actorSide.mana += mReward;
      for (let di = 0; di < dReward; di++) {
        drawCard(state, events, state.turn, '【叫袋梭哈】');
      }
      emit(events, {
        type: 'banner',
        text: `🎯 叫袋梭哈命中 ${pocket.name}！+${mReward} 临时费 +${dReward} 牌！`,
        color: '#fbbf24',
        sfx: 'coin',
      });
      addLog(state, events, state.turn, `🎯 ${sideLabel(state, state.turn)}【叫袋梭哈】神准命中 ${pocket.name}！立刻 +${mReward} 临时费并抽 ${dReward} 张牌！`);
    }

    // Table Secret Priority 5: 套娃诅咒 (triggers on opponent pocketing their own colored ball!)
    if (!isOpenTable(state) && owner === state.turn) {
      tryTriggerSecretMatryoshka(state, events, state.turn);
    }
  }

  checkTrapSwapAutoDestroy(state, events);
  checkTimidEightAutoClear(state, events);
}

// =========================================================================
// TIMID BLACK 8 STEERING (HARD ANTI-SUICIDE POCKET/HOLE AVOIDANCE)
// =========================================================================
function applyTimidEightForce(state, eightBall, subScale, pockets, bounds) {
  if (!state.timidEight || state.timidEight.roundsLeft <= 0) return;
  if (!eightBall || eightBall.pocketed || eightBall.overpassRide) return;

  let threatX = 0;
  let threatY = 0;
  let hasThreat = false;

  for (const other of state.balls) {
    if (other.pocketed || other.id === eightBall.id || other.overpassRide) continue;
    const otherSp = Math.hypot(other.vx, other.vy);
    if (otherSp < 0.35) continue;
    const dx = eightBall.x - other.x;
    const dy = eightBall.y - other.y;
    const d = Math.hypot(dx, dy);
    if (d > 1 && d < CONST.TIMID_SENSE_R) {
      const w = (1 - d / CONST.TIMID_SENSE_R) * (0.65 + Math.min(1.2, otherSp / 16));
      threatX += (dx / d) * w;
      threatY += (dy / d) * w;
      hasThreat = true;
    }
  }
  if (state.snowballs && state.snowballs.length > 0) {
    for (const sb of state.snowballs) {
      if (!sb.active) continue;
      const dx = eightBall.x - sb.x;
      const dy = eightBall.y - sb.y;
      const d = Math.hypot(dx, dy);
      if (d > 1 && d < CONST.TIMID_SENSE_R + sb.r) {
        const w = (1 - d / (CONST.TIMID_SENSE_R + sb.r)) * 1.6;
        threatX += (dx / d) * w;
        threatY += (dy / d) * w;
        hasThreat = true;
      }
    }
  }
  if (state.tornado && state.tornado.active) {
    const tn = state.tornado;
    const dx = eightBall.x - tn.x;
    const dy = eightBall.y - tn.y;
    const d = Math.hypot(dx, dy);
    if (d > 1 && d < CONST.TIMID_SENSE_R + tn.r) {
      const w = (1 - d / (CONST.TIMID_SENSE_R + tn.r)) * 1.7;
      threatX += (dx / d) * w;
      threatY += (dy / d) * w;
      hasThreat = true;
    }
  }

  if (!hasThreat) {
    if ((eightBall.timidFleeTimer || 0) > 0) {
      for (const p of pockets) {
        const dx = p.x - eightBall.x;
        const dy = p.y - eightBall.y;
        const d = Math.hypot(dx, dy);
        const guardR = getPocketCaptureRadius(state, p) + 92;
        if (d < guardR && d > 0.1) {
          const toPx = dx / d;
          const toPy = dy / d;
          const vToward = eightBall.vx * toPx + eightBall.vy * toPy;
          if (vToward > 0) {
            eightBall.vx -= toPx * vToward * 1.45;
            eightBall.vy -= toPy * vToward * 1.45;
            const cx = CONST.TABLE_CX - eightBall.x;
            const cy = CONST.TABLE_CY - eightBall.y;
            const cl = Math.hypot(cx, cy) || 1;
            eightBall.vx += (cx / cl) * 0.65 * subScale;
            eightBall.vy += (cy / cl) * 0.65 * subScale;
          }
        }
      }
    }
    return;
  }

  eightBall.timidFleeTimer = 1.6;
  let fx = threatX;
  let fy = threatY;
  const fl = Math.hypot(fx, fy) || 1;
  fx /= fl;
  fy /= fl;

  const margin = 58;
  if (eightBall.x < bounds.left + margin) fx += ((bounds.left + margin - eightBall.x) / margin) * 1.3;
  if (eightBall.x > bounds.right - margin) fx -= ((eightBall.x - (bounds.right - margin)) / margin) * 1.3;
  if (eightBall.y < bounds.top + margin) fy += ((bounds.top + margin - eightBall.y) / margin) * 1.3;
  if (eightBall.y > bounds.bottom - margin) fy -= ((eightBall.y - (bounds.bottom - margin)) / margin) * 1.3;

  for (const p of pockets) {
    const dx = eightBall.x - p.x;
    const dy = eightBall.y - p.y;
    const d = Math.hypot(dx, dy);
    const dangerR = getPocketCaptureRadius(state, p) + 115;
    if (d < dangerR && d > 0.1) {
      const awayX = dx / d;
      const awayY = dy / d;
      const urgency = Math.pow(1 - d / dangerR, 1.4) * 3.8;
      fx += awayX * urgency;
      fy += awayY * urgency;
      const towardDot = fx * -awayX + fy * -awayY;
      if (towardDot > 0) {
        fx += awayX * (towardDot + 0.5);
        fy += awayY * (towardDot + 0.5);
      }
    }
  }

  const finalLen = Math.hypot(fx, fy);
  if (finalLen > 0.01) {
    const accel = 0.72 * subScale;
    let nvx = eightBall.vx + (fx / finalLen) * accel;
    let nvy = eightBall.vy + (fy / finalLen) * accel;

    for (const p of pockets) {
      const dx = p.x - eightBall.x;
      const dy = p.y - eightBall.y;
      const d = Math.hypot(dx, dy);
      const guardR = getPocketCaptureRadius(state, p) + 75;
      if (d < guardR && d > 0.1) {
        const toPx = dx / d;
        const toPy = dy / d;
        const vToward = nvx * toPx + nvy * toPy;
        if (vToward > 0) {
          nvx -= toPx * vToward * 1.35;
          nvy -= toPy * vToward * 1.35;
        }
      }
    }

    eightBall.vx = nvx;
    eightBall.vy = nvy;
    const sp = Math.hypot(eightBall.vx, eightBall.vy);
    if (sp > 16) {
      eightBall.vx *= 16 / sp;
      eightBall.vy *= 16 / sp;
    }
  }
}

// =========================================================================
// MAIN FIXED-TIMESTEP PHYSICS TICK (60Hz DETERMINISTIC)
// Returns true if simulation has completely settled!
// =========================================================================
export function stepPhysicsTick(state, events) {
  const dtSec = CONST.FIXED_DT;
  const tracker = state.shotTracker;
  tracker.simElapsed += dtSec;
  tracker.simTicks = (tracker.simTicks || 0) + 1;

  const frameScale = 1.0; // Strictly fixed 60Hz!
  const balls = state.balls;
  const bounds = getPlayBounds(state);
  const pockets = getAllPockets(state);
  const activeSimMode = (state.simMode === 'lottery' && state.lotteryQueue && state.lotteryQueue.subSimMode)
    ? state.lotteryQueue.subSimMode
    : state.simMode;
  const isLaserSim = activeSimMode === 'laser_knockback';
  const isSnowSim = activeSimMode === 'snowball' || activeSimMode === 'snowball_trio';
  const isTornadoSim = activeSimMode === 'tornado_sweep';
  const iceActive = (state.iceTableTurnsLeft || 0) > 0;
  const superBounceActive = !!(
    state.superBounceTurn &&
    activeSimMode === 'shot' &&
    tracker.simElapsed < CONST.SUPER_BOUNCE_ACTIVE_SEC
  );
  const ballRestitution = superBounceActive ? CONST.SUPER_BALL_RESTITUTION : CONST.BALL_RESTITUTION;
  const railRestitution = superBounceActive ? CONST.SUPER_RAIL_RESTITUTION : CONST.RAIL_RESTITUTION;

  // Adaptive substeps for zero high-speed tunneling
  let maxSpeed = 0;
  for (const b of balls) {
    if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
    const sp = Math.hypot(b.vx, b.vy);
    if (sp > maxSpeed) maxSpeed = sp;
  }
  if (state.snowballs && state.snowballs.length > 0) {
    for (const sb of state.snowballs) {
      if (sb.active) maxSpeed = Math.max(maxSpeed, Math.hypot(sb.vx, sb.vy));
    }
  }
  if (state.tornado && state.tornado.active) {
    maxSpeed = Math.max(maxSpeed, Math.hypot(state.tornado.vx, state.tornado.vy));
  }
  if (state.phantomCues && state.phantomCues.length > 0) {
    for (const pc of state.phantomCues) {
      if (!pc.dead) maxSpeed = Math.max(maxSpeed, Math.hypot(pc.vx, pc.vy));
    }
  }
  if (state.activePhantomShooter && !state.activePhantomShooter.dead) {
    maxSpeed = Math.max(maxSpeed, Math.hypot(state.activePhantomShooter.vx, state.activePhantomShooter.vy));
  }
  const substeps = Math.min(
    CONST.MAX_SUBSTEPS,
    Math.max(CONST.BASE_SUBSTEPS, Math.ceil(maxSpeed / (getEffectiveBaseBallRadius(state) * 0.22)))
  );
  const subScale = frameScale / substeps;

  // Decrement per-ball timers
  for (const b of balls) {
    if (b.immuneTimer > 0) {
      b.immuneTimer -= dtSec;
      if (b.immuneTimer <= 0) b.immunePocketUid = null;
    }
    if (b.timidFleeTimer > 0) {
      b.timidFleeTimer = Math.max(0, b.timidFleeTimer - dtSec);
    }
    if (b.bumperCooldown > 0) {
      b.bumperCooldown = Math.max(0, b.bumperCooldown - dtSec);
    }
  }

  // Snowballs lifetime
  if (state.snowballs && state.snowballs.length > 0) {
    for (const sb of state.snowballs) {
      if (!sb.active) continue;
      sb.life -= dtSec;
      if (sb.life <= 0) {
        emit(events, { type: 'snowball_melt', x: sb.x, y: sb.y, r: sb.r });
        sb.active = false;
      }
    }
    const hadAny = state.snowballs.length > 0;
    state.snowballs = state.snowballs.filter(sb => sb.active);
    if (hadAny && state.snowballs.length === 0) {
      addLog(state, events, 'sys', '☃️ 暴走雪球全部融化消散！');
    }
  }

  // Tornado lifetime + Finale Centrifugal Fling!
  if (state.tornado && state.tornado.active) {
    const tn = state.tornado;
    tn.life -= dtSec;
    tn.spinPhase = (tn.spinPhase || 0) + dtSec * 16;
    if (tn.life <= 0) {
      let flungCount = 0;
      for (const b of balls) {
        if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
        const dx = b.x - tn.x;
        const dy = b.y - tn.y;
        const d = Math.hypot(dx, dy);
        const flingReach = tn.r + b.r + 42;
        if (d < flingReach) {
          let outX;
          let outY;
          if (d > 1) {
            outX = dx / d;
            outY = dy / d;
          } else {
            const ang = state.rng.next() * Math.PI * 2;
            outX = Math.cos(ang);
            outY = Math.sin(ang);
          }
          // Swirl tangent matches the vortex rotation direction (swirlX = -uy = outY, swirlY = ux = -outX)
          const tanX = outY;
          const tanY = -outX;
          let fx = outX * 0.62 + tanX * 0.78;
          let fy = outY * 0.62 + tanY * 0.78;
          const fl = Math.hypot(fx, fy) || 1;
          fx /= fl;
          fy /= fl;
          const prox = 0.78 + (1 - d / flingReach) * 0.42;
          const flingSp = CONST.TORNADO_FLING_SPEED * prox;
          b.vx = b.vx * 0.25 + fx * flingSp;
          b.vy = b.vy * 0.25 + fy * flingSp;
          clearCueSpin(b);
          clampBallSpeed(b);
          flungCount++;
        }
      }
      emit(events, { type: 'tornado_end', x: tn.x, y: tn.y, r: tn.r, flungCount });
      emit(events, { type: 'vfx_shake', shake: flungCount > 0 ? 13 : 8, sfx: 'explosion' });
      addLog(
        state,
        events,
        'sys',
        flungCount > 0
          ? `🌪️ 【龙卷风过境】散场离心大甩尾！将风圈内 ${flungCount} 颗球猛烈甩飞四周！`
          : '🌪️ 【龙卷风过境】风暴消散！'
      );
      tn.active = false;
    }
  }

  // Table Quake timer
  if (state.tableQuake && state.tableQuake.active) {
    state.tableQuake.timeLeft -= dtSec;
    if (state.tableQuake.timeLeft <= 0) {
      state.tableQuake.active = false;
    }
  }

  // Gravity Well timer + burst trigger
  if (state.gravityWell && state.gravityWell.active) {
    state.gravityWell.timeLeft -= dtSec;
    if (state.gravityWell.timeLeft <= 0 && !state.gravityWell.burstDone) {
      const gw = state.gravityWell;
      gw.burstDone = true;
      gw.active = false;
      let blasted = 0;
      for (const b of balls) {
        if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
        const dx = b.x - gw.x;
        const dy = b.y - gw.y;
        const dist = Math.hypot(dx, dy);
        if (dist <= CONST.GRAVITY_PULL_R + 36) {
          let ux;
          let uy;
          if (dist > 2) {
            ux = dx / dist;
            uy = dy / dist;
          } else {
            const ang = state.rng.next() * Math.PI * 2;
            ux = Math.cos(ang);
            uy = Math.sin(ang);
          }
          const falloff = Math.max(0.45, 1 - dist / (CONST.GRAVITY_PULL_R + 65));
          b.vx = ux * CONST.GRAVITY_BURST_POWER * falloff;
          b.vy = uy * CONST.GRAVITY_BURST_POWER * falloff;
          clearCueSpin(b);
          clampBallSpeed(b);
          blasted++;
        }
      }
      emit(events, { type: 'gravity_burst', x: gw.x, y: gw.y, r: CONST.GRAVITY_PULL_R, blasted });
      addLog(state, events, 'sys', `🌌 【地爆天星】星爆引爆！${blasted} 颗球高速向四周炸散！`);
    }
  }

  // Magnet Pulse timer
  if (tracker.magnetPulse && tracker.magnetPulse.timeLeft > 0) {
    tracker.magnetPulse.timeLeft = Math.max(0, tracker.magnetPulse.timeLeft - dtSec);
  }

  // M5: Gatling Cue rapid bullet spawner (加特林母球)
  if (state.gatlingQueue && state.gatlingQueue.remaining > 0) {
    const gq = state.gatlingQueue;
    gq.timer -= dtSec;
    if (gq.timer <= 0) {
      gq.timer = CONST.GATLING_INTERVAL;
      gq.remaining--;
      gq.fired++;
      const spreadSign = gq.fired % 2 === 0 ? 1 : -1;
      const spread = spreadSign * (0.35 + 0.65 * state.rng.next()) * CONST.GATLING_SPREAD_RAD;
      const ang = gq.angle + spread;
      const baseR = getEffectiveBaseBallRadius(state);
      const br = baseR * CONST.GATLING_BULLET_SCALE;
      const bnd = bounds;
      const bx = Math.max(bnd.left + br + 3, Math.min(bnd.right - br - 3, gq.x + Math.cos(ang) * (baseR + 4)));
      const by = Math.max(bnd.top + br + 3, Math.min(bnd.bottom - br - 3, gq.y + Math.sin(ang) * (baseR + 4)));
      if (!state.phantomCues) state.phantomCues = [];
      state.phantomCues.push({
        id: state.nextEffectId++,
        x: bx,
        y: by,
        vx: Math.cos(ang) * CONST.GATLING_SPEED,
        vy: Math.sin(ang) * CONST.GATLING_SPEED,
        r: br,
        wx: 0,
        wy: 0,
        wz: 0,
        dead: false,
        isBullet: true,
        bouncesLeft: CONST.GATLING_MAX_BOUNCES,
        life: 1.65,
      });
      emit(events, { type: 'gatling_fire', x: bx, y: by, angle: ang });
    }
  }

  // M5: Meteor Shower timed strikes (灭世陨石雨)
  if (state.meteorShower && state.meteorShower.active) {
    const ms = state.meteorShower;
    let pending = 0;
    for (const strike of ms.strikes) {
      if (strike.impacted) continue;
      strike.delay -= dtSec;
      if (strike.delay <= 0) {
        strike.impacted = true;
        let blasted = 0;
        const kegHits = [];
        for (const b of balls) {
          if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
          const dx = b.x - strike.x;
          const dy = b.y - strike.y;
          const dist = Math.hypot(dx, dy);
          if (dist <= CONST.METEOR_BLAST_R + b.r) {
            let ux;
            let uy;
            if (dist > 2) {
              ux = dx / dist;
              uy = dy / dist;
            } else {
              const ang = state.rng.next() * Math.PI * 2;
              ux = Math.cos(ang);
              uy = Math.sin(ang);
            }
            const falloff = Math.max(0.4, 1 - dist / (CONST.METEOR_BLAST_R + b.r + 35));
            b.vx += ux * CONST.METEOR_BLAST_POWER * falloff;
            b.vy += uy * CONST.METEOR_BLAST_POWER * falloff;
            clearCueSpin(b);
            clampBallSpeed(b);
            blasted++;
            if (isPowderKegBall(state, b)) kegHits.push(b);
          }
        }
        for (const kb of kegHits) {
          if (!kb.pocketed && isPowderKegBall(state, kb)) {
            detonatePowderKeg(state, events, kb);
          }
        }

        // Spawn 1-use molten crater pocket if spot is clear
        let craterSpawned = false;
        if (
          isLegalCircleSpot(state, strike.x, strike.y, CONST.MOLE_HOLE_R, {
            pocketPadding: 20,
            ballPadding: 14,
          })
        ) {
          while (state.moleHoles.length >= CONST.MAX_MOLE_HOLES) {
            const old = state.moleHoles.shift();
            emit(events, { type: 'terrain_expired', kind: old.kind || 'mole_hole', x: old.x, y: old.y });
          }
          state.moleHoles.push({
            id: state.nextEffectId++,
            x: strike.x,
            y: strike.y,
            r: CONST.MOLE_HOLE_R,
            owner: ms.owner,
            usesLeft: 1,
            maxUses: 1,
            kind: 'crater',
          });
          craterSpawned = true;
        }

        emit(events, {
          type: 'meteor_impact',
          x: strike.x,
          y: strike.y,
          r: CONST.METEOR_BLAST_R,
          craterSpawned,
          blasted,
          shake: 14,
        });
        addLog(
          state,
          events,
          'sys',
          `☄️ 陨石轰然砸落！炸飞 ${blasted} 颗球${craterSpawned ? '，并砸出 1 个熔岩陨石坑！' : '！'}`
        );
      } else {
        pending++;
      }
    }
    if (pending === 0) {
      ms.active = false;
    }
  }

  // M5: Gatling bullet lifetime decay
  if (state.phantomCues && state.phantomCues.length > 0) {
    for (const pc of state.phantomCues) {
      if (pc.isBullet && !pc.dead) {
        pc.life = (pc.life ?? 1.5) - dtSec;
        if (pc.life <= 0) {
          pc.dead = true;
          emit(events, { type: 'phantom_vanish', x: pc.x, y: pc.y });
        }
      }
    }
  }

  const eightBall = getEightBall(state);
  const cueBall = getCueBall(state);
  let clackEmittedThisTick = false;
  let railEmittedThisTick = false;

  // 0. Strict Right-Handed Han (2005) 3D Rigid-Body Sliding / Rolling Spin Step for ALL Balls!
  //    Right-Handed Frame: X = x, Y = -y (screen-up), Z = up out of table.
  //    Cloth contact slip: v_c = (Vx - R*wy, Vy + R*wx).
  //    Solid sphere inertia torque: dwx = +(5/2R)*ay, dwy = -(5/2R)*ax.
  const S = CONST.SPIN;
  const spinBodies = balls.filter(
    b => !b.pocketed && !b.overpassRide && !isFrozenBall(state, b) &&
      !(isLaserSim && (b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball'))
  );
  if (state.activePhantomShooter && !state.activePhantomShooter.dead) {
    spinBodies.push(state.activePhantomShooter);
  }
  for (const b of spinBodies) {
    const R = b.r || getEffectiveBaseBallRadius(state);
    let Vx = b.vx;
    let Vy = -b.vy;
    let wx = b.wx || 0;
    let wy = b.wy || 0;
    let wz = b.wz || 0;

    const vcx = Vx - R * wy;
    const vcy = Vy + R * wx;
    const vcMag = Math.hypot(vcx, vcy);

    if (vcMag > S.ROLL_EPS) {
      // Sliding state: friction opposes cloth contact slip velocity v_c!
      // Clamped to (2/7)*vcMag so exact pure-rolling lock occurs with zero oscillation!
      const aMag = Math.min(S.SLIDE_FRICTION_A, (2 / 7) * vcMag);
      const ax = -(vcx / vcMag) * aMag;
      const ay = -(vcy / vcMag) * aMag;
      Vx += ax;
      Vy += ay;
      wx += (2.5 / R) * ay;
      wy -= (2.5 / R) * ax;
    } else if (Math.hypot(Vx, Vy) > CONST.MIN_STOP_SPEED) {
      // Pure rolling state: angular velocity strictly matches rolling velocity for crisp 3D ball visuals!
      wx = -Vy / R;
      wy = Vx / R;
    }

    // Z-axis sidespin decay
    wz = Math.abs(wz) > 0.004 ? wz * S.SIDE_DECAY : 0;

    b.vx = Vx;
    b.vy = -Vy;
    b.wx = wx;
    b.wy = wy;
    b.wz = wz;

    // M5: Egg-shaped ball S-curve wobbling roll & deterministic shell rotation (滚蛋吧！)
    if (isEggBall(state, b)) {
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > CONST.MIN_STOP_SPEED * 1.5) {
        b.eggAngle = ((b.eggAngle || 0) + sp * 0.018 + 0.012) % (Math.PI * 2);
        const ux = b.vx / sp;
        const uy = b.vy / sp;
        const px = -uy;
        const py = ux;
        const speedFactor = Math.max(0.32, 1 - sp / 26);
        const iceMul = iceActive ? 1.55 : 1.0;
        const wobble = Math.sin(b.eggAngle * 2) * CONST.EGG_WOBBLE_ACCEL * speedFactor * iceMul;
        b.vx += px * wobble;
        b.vy += py * wobble;
      }
    }
    clampBallSpeed(b);
  }

  for (let step = 0; step < substeps; step++) {
    // 1. Black Hole Party global suction
    if (state.blackHolePartyTurn && !isLaserSim) {
      const pullRadius = 138;
      for (const p of pockets) {
        for (const b of balls) {
          if (b.pocketed || b.overpassRide || isFrozenBall(state, b) || b.immunePocketUid === p.uid) continue;
          const dx = p.x - b.x;
          const dy = p.y - b.y;
          const d = Math.hypot(dx, dy);
          if (d > 1 && d < pullRadius) {
            const sp = Math.hypot(b.vx, b.vy);
            if (sp > 0.04 || d < 82) {
              const strength = (1 - d / pullRadius) * 0.62 * subScale;
              const ux = dx / d;
              const uy = dy / d;
              b.vx += ux * strength;
              b.vy += uy * strength;
              const tx = -uy;
              const ty = ux;
              const vTan = b.vx * tx + b.vy * ty;
              b.vx -= tx * vTan * 0.036 * subScale;
              b.vy -= ty * vTan * 0.036 * subScale;
              clampBallSpeed(b);
            }
          }
        }
      }
    }

    // 1b. Timid Black 8 steering
    if (!isLaserSim && eightBall) {
      applyTimidEightForce(state, eightBall, subScale, pockets, bounds);
    }

    // 1c. Table Quake directional tilt acceleration
    if (activeSimMode === 'table_quake' && state.tableQuake && state.tableQuake.active) {
      const q = state.tableQuake;
      for (const b of balls) {
        if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
        b.vx += q.ux * CONST.QUAKE_ACCEL * subScale;
        b.vy += q.uy * CONST.QUAKE_ACCEL * subScale;
        clampBallSpeed(b);
      }
    }

    // 1d. Gravity Well implosion vortex pull
    if (activeSimMode === 'gravity_well' && state.gravityWell && state.gravityWell.active) {
      const gw = state.gravityWell;
      for (const b of balls) {
        if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
        const dx = gw.x - b.x;
        const dy = gw.y - b.y;
        const d = Math.hypot(dx, dy);
        if (d > 4 && d < CONST.GRAVITY_PULL_R) {
          const ux = dx / d;
          const uy = dy / d;
          const strength = (0.35 + (1 - d / CONST.GRAVITY_PULL_R) * 0.85) * CONST.GRAVITY_PULL_ACCEL * subScale;
          b.vx += ux * strength;
          b.vy += uy * strength;
          // Damp tangential orbit so balls pack cleanly into the core before bursting
          const tx = -uy;
          const ty = ux;
          const vTan = b.vx * tx + b.vy * ty;
          b.vx -= tx * vTan * 0.05 * subScale;
          b.vy -= ty * vTan * 0.05 * subScale;
          clampBallSpeed(b);
        }
      }
    }

    // 1d-2. Tornado roaming vortex (龙卷风过境 — swirls & flings balls along path!)
    if (isTornadoSim && state.tornado && state.tornado.active) {
      const tn = state.tornado;
      const sway = Math.sin((tn.spinPhase || 0) * 0.35) * 0.22;
      const sp = Math.hypot(tn.vx, tn.vy) || CONST.TORNADO_SPEED;
      const txU = tn.vx / sp;
      const tyU = tn.vy / sp;
      tn.x += (tn.vx - tyU * sway * sp) * subScale;
      tn.y += (tn.vy + txU * sway * sp) * subScale;

      const pad = 34;
      if (tn.x < bounds.left + pad) {
        tn.x = bounds.left + pad;
        if (tn.vx < 0) tn.vx = -tn.vx;
      } else if (tn.x > bounds.right - pad) {
        tn.x = bounds.right - pad;
        if (tn.vx > 0) tn.vx = -tn.vx;
      }
      if (tn.y < bounds.top + pad) {
        tn.y = bounds.top + pad;
        if (tn.vy < 0) tn.vy = -tn.vy;
      } else if (tn.y > bounds.bottom - pad) {
        tn.y = bounds.bottom - pad;
        if (tn.vy > 0) tn.vy = -tn.vy;
      }

      for (const b of balls) {
        if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
        const dx = tn.x - b.x;
        const dy = tn.y - b.y;
        const d = Math.hypot(dx, dy);
        const reach = tn.r + b.r + 26;
        if (d > 1 && d < reach) {
          const ux = dx / d;
          const uy = dy / d;
          const prox = 0.45 + (1 - d / reach) * 0.95;
          // Tangential cyclone swirl + strong inward suction + forward vortex carry!
          const swirlX = -uy;
          const swirlY = ux;
          const carry = d < tn.r * 0.95 ? 0.085 : 0.03;
          b.vx += (swirlX * CONST.TORNADO_SWIRL_ACCEL + ux * CONST.TORNADO_PULL_ACCEL + tn.vx * carry) * prox * subScale;
          b.vy += (swirlY * CONST.TORNADO_SWIRL_ACCEL + uy * CONST.TORNADO_PULL_ACCEL + tn.vy * carry) * prox * subScale;
          clampBallSpeed(b);
        }
      }
    }

    // 1e. Cue Magnet pulse (pulls actor's own/gold balls toward nearest open non-portal pocket; blind-box safe!)
    if (tracker.magnetPulse && tracker.magnetPulse.timeLeft > 0 && !isLaserSim) {
      const mp = tracker.magnetPulse;
      const blindActive = !!(state.blindBox && state.blindBox.turnsLeft > 0);
      const open = isOpenTable(state);
      const openPockets = pockets.filter(
        p => !state.portals.some(pt => pt.uidA === p.uid || pt.uidB === p.uid)
      );
      const targetPockets = openPockets.length > 0 ? openPockets : pockets;

      for (const b of balls) {
        if (b.pocketed || b.overpassRide || isFrozenBall(state, b) || b.type === 'cue' || b.type === 'eight') continue;
        if (Math.hypot(b.x - mp.x, b.y - mp.y) > mp.radius) continue;
        const isValid = blindActive
          ? true
          : b.type === 'gold_ball' || open || getBallOwner(state, b) === tracker.actor;
        if (!isValid) continue;

        let bestP = null;
        let bestD = Infinity;
        for (const p of targetPockets) {
          if (b.immunePocketUid === p.uid) continue;
          const pd = Math.hypot(p.x - b.x, p.y - b.y);
          if (pd < bestD) { bestD = pd; bestP = p; }
        }
        if (bestP && bestD > 2) {
          const ux = (bestP.x - b.x) / bestD;
          const uy = (bestP.y - b.y) / bestD;
          b.vx += ux * CONST.MAGNET_ACCEL * subScale;
          b.vy += uy * CONST.MAGNET_ACCEL * subScale;
          clampBallSpeed(b);
        }
      }
    }

    // 1f. M5 Fate Tether elastic bungee constraint (命运锁链)
    if (!isLaserSim && state.tethers && state.tethers.length > 0) {
      for (const t of state.tethers) {
        const bA = balls.find(b => b.id === t.ballIdA && !b.pocketed && !b.overpassRide);
        const bB = balls.find(b => b.id === t.ballIdB && !b.pocketed && !b.overpassRide);
        if (!bA || !bB) continue;
        const dx = bB.x - bA.x;
        const dy = bB.y - bA.y;
        const d = Math.hypot(dx, dy);
        if (d > t.restLen && d > 1) {
          const stretch = d - t.restLen;
          const spA = Math.hypot(bA.vx, bA.vy);
          const spB = Math.hypot(bB.vx, bB.vy);
          // Anti-perpetual-oscillation guard: settle cleanly when nearly stationary & barely stretched
          if (spA <= 0.25 && spB <= 0.25 && stretch <= 10) continue;
          const ux = dx / d;
          const uy = dy / d;
          const pull = Math.min(1.4, stretch * CONST.TETHER_SPRING_K) * subScale;
          const relVn = (bB.vx - bA.vx) * ux + (bB.vy - bA.vy) * uy;
          const damp = relVn > 0 ? relVn * CONST.TETHER_DAMP * subScale : 0;
          const totalForce = pull + damp;
          const aFrozen = isFrozenBall(state, bA);
          const bFrozen = isFrozenBall(state, bB);
          if (!aFrozen) {
            bA.vx += ux * totalForce;
            bA.vy += uy * totalForce;
            clampBallSpeed(bA);
          }
          if (!bFrozen) {
            bB.vx -= ux * totalForce;
            bB.vy -= uy * totalForce;
            clampBallSpeed(bB);
          }
        }
      }
    }

    // 2. Integrate positions (ground balls + overpass riders)
    for (const b of balls) {
      if (b.pocketed || isFrozenBall(state, b)) continue;
      if (isLaserSim && (b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball')) continue;

      if (b.overpassRide) {
        const ride = b.overpassRide;
        const ov = state.overpasses.find(o => o.id === ride.overpassId);
        const exitP = ov ? findPocketByUid(state, ov.exitUid) : null;
        if (!ov || !exitP) {
          b.overpassRide = null;
        } else {
          const totalD = Math.max(40, Math.hypot(exitP.x - ride.startX, exitP.y - ride.startY));
          ride.t += (ride.speed * subScale) / totalD;
          if (ride.t >= 1) {
            const dx = exitP.x - ride.startX;
            const dy = exitP.y - ride.startY;
            const dl = Math.hypot(dx, dy) || 1;
            b.x = exitP.x;
            b.y = exitP.y;
            b.vx = (dx / dl) * Math.min(CONST.MAX_BALL_SPEED * 0.7, ride.speed);
            b.vy = (dy / dl) * Math.min(CONST.MAX_BALL_SPEED * 0.7, ride.speed);
            b.overpassRide = null;

            // Decrement overpass durability (3 uses -> collapse!)
            ov.usesLeft--;
            if (ov.usesLeft <= 0) {
              state.overpasses = state.overpasses.filter(o => o.id !== ov.id);
              emit(events, { type: 'terrain_expired', kind: 'overpass', x: ov.entryX, y: ov.entryY });
              addLog(state, events, 'sys', `🛣️ 【高架快车道】运送满 ${ov.maxUses} 球后坍塌报废！`);
            }

            processPocketEntry(state, events, b, exitP);
          } else {
            b.x = ride.startX + (exitP.x - ride.startX) * ride.t;
            b.y = ride.startY + (exitP.y - ride.startY) * ride.t;
          }
        }
        continue;
      }

      b.x += b.vx * subScale;
      b.y += b.vy * subScale;
    }

    // 2b. Overpass entry ramp mount
    if (!isLaserSim && state.overpasses && state.overpasses.length > 0) {
      for (const b of balls) {
        if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
        const sp = Math.hypot(b.vx, b.vy);
        if (sp < 0.25) continue;
        for (const ov of state.overpasses) {
          if (Math.hypot(b.x - ov.entryX, b.y - ov.entryY) < ov.entryR + b.r * 0.35) {
            const exitP = findPocketByUid(state, ov.exitUid);
            if (exitP) {
              clearCueSpin(b);
              snapTethersForBall(state, events, b, null);
              b.overpassRide = {
                overpassId: ov.id,
                startX: ov.entryX,
                startY: ov.entryY,
                t: 0,
                speed: Math.max(24, Math.min(36, sp * 1.5)),
              };
              emit(events, { type: 'overpass_mount', x: ov.entryX, y: ov.entryY });
              break;
            }
          }
        }
      }
    }

    // 2c. Runaway Snowballs (supports single snowball & 雪崩三连 multi-snowball + snowball-snowball collisions!)
    if (isSnowSim && state.snowballs && state.snowballs.length > 0) {
      for (const sb of state.snowballs) {
        if (!sb.active) continue;
        sb.x += sb.vx * subScale;
        sb.y += sb.vy * subScale;
        sb.rot += 0.14 * subScale;

        let snowMeltedInPocket = false;
        for (const p of pockets) {
          if (Math.hypot(sb.x - p.x, sb.y - p.y) < getPocketCaptureRadius(state, p) * 0.72) {
            sb.active = false;
            snowMeltedInPocket = true;
            emit(events, { type: 'snowball_melt', x: p.x, y: p.y, r: sb.r });
            addLog(state, events, 'sys', `☃️ 暴走雪球滚入 ${p.name} 融化（不算洗袋）！`);
            break;
          }
        }
        if (snowMeltedInPocket) continue;

        let sbRailHit = false;
        if (sb.x - sb.r < bounds.left) {
          sb.x = bounds.left + sb.r;
          if (sb.vx < 0) { sb.vx = -sb.vx * 0.96; sbRailHit = true; }
        } else if (sb.x + sb.r > bounds.right) {
          sb.x = bounds.right - sb.r;
          if (sb.vx > 0) { sb.vx = -sb.vx * 0.96; sbRailHit = true; }
        }
        if (sb.y - sb.r < bounds.top) {
          sb.y = bounds.top + sb.r;
          if (sb.vy < 0) { sb.vy = -sb.vy * 0.96; sbRailHit = true; }
        } else if (sb.y + sb.r > bounds.bottom) {
          sb.y = bounds.bottom - sb.r;
          if (sb.vy > 0) { sb.vy = -sb.vy * 0.96; sbRailHit = true; }
        }
        if (sbRailHit) {
          sb.r = Math.min(42, sb.r + 2.0);
          emit(events, { type: 'snowball_hit', x: sb.x, y: sb.y });
        }

        for (const b of balls) {
          if (b.pocketed || b.type === 'cue' || b.overpassRide) continue;
          const dx = b.x - sb.x;
          const dy = b.y - sb.y;
          const minD = sb.r + b.r;
          if (Math.abs(dx) >= minD || Math.abs(dy) >= minD) continue;
          const d = Math.hypot(dx, dy);
          if (d < minD) {
            const nx = d > 0.001 ? dx / d : 1;
            const ny = d > 0.001 ? dy / d : 0;
            const frozen = isFrozenBall(state, b);
            if (frozen) {
              sb.x = b.x - nx * (minD + 0.8);
              sb.y = b.y - ny * (minD + 0.8);
              const vn = sb.vx * nx + sb.vy * ny;
              if (vn > 0) {
                sb.vx -= 2 * vn * nx;
                sb.vy -= 2 * vn * ny;
              }
              emit(events, { type: 'snowball_hit', x: b.x, y: b.y, shake: 4 });
              continue;
            }
            b.x = sb.x + nx * (minD + 0.8);
            b.y = sb.y + ny * (minD + 0.8);
            const sbMass = (sb.r / CONST.BALL_R) * (sb.r / CONST.BALL_R) * 2.2;
            const bMass = getBallMass(state, b);
            const invA = 1 / sbMass;
            const invB = 1 / bMass;
            const rvx = b.vx - sb.vx;
            const rvy = b.vy - sb.vy;
            const vn = rvx * nx + rvy * ny;
            if (vn < 0) {
              const j = (-(1 + 1.05) * vn) / (invA + invB);
              sb.vx -= j * invA * nx;
              sb.vy -= j * invA * ny;
              b.vx += j * invB * nx;
              b.vy += j * invB * ny;
              const curSbSp = Math.hypot(sb.vx, sb.vy);
              if (curSbSp > 0.1 && curSbSp < 18) {
                sb.vx *= 18 / curSbSp;
                sb.vy *= 18 / curSbSp;
              }
              clampBallSpeed(b);
              sb.r = Math.min(42, sb.r + 2.2);
              emit(events, { type: 'snowball_hit', x: b.x, y: b.y, shake: 6 });
              if (isPowderKegBall(state, b)) detonatePowderKeg(state, events, b);
            }
          }
        }
      }

      // Snowball-Snowball elastic collision (for 雪崩三连!)
      for (let i = 0; i < state.snowballs.length; i++) {
        const a = state.snowballs[i];
        if (!a.active) continue;
        for (let j = i + 1; j < state.snowballs.length; j++) {
          const c = state.snowballs[j];
          if (!c.active) continue;
          const dx = c.x - a.x;
          const dy = c.y - a.y;
          const minD = a.r + c.r;
          if (Math.abs(dx) >= minD || Math.abs(dy) >= minD) continue;
          const d = Math.hypot(dx, dy);
          if (d < minD) {
            const nx = d > 0.001 ? dx / d : 1;
            const ny = d > 0.001 ? dy / d : 0;
            const overlap = minD - d;
            a.x -= nx * overlap * 0.5;
            a.y -= ny * overlap * 0.5;
            c.x += nx * overlap * 0.5;
            c.y += ny * overlap * 0.5;
            const vn = (c.vx - a.vx) * nx + (c.vy - a.vy) * ny;
            if (vn < 0) {
              const jImp = -1.04 * vn;
              a.vx -= jImp * nx;
              a.vy -= jImp * ny;
              c.vx += jImp * nx;
              c.vy += jImp * ny;
              emit(events, { type: 'snowball_hit', x: (a.x + c.x) * 0.5, y: (a.y + c.y) * 0.5, shake: 5 });
            }
          }
        }
      }
    }

    // 3. Pocket & Mole Hole Capture
    const livePockets = getAllPockets(state);
    for (const b of balls) {
      if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
      if (isLaserSim && (b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball')) continue;
      for (const p of livePockets) {
        if (b.immunePocketUid === p.uid) continue;
        const capR = getPocketCaptureRadius(state, p);
        if (Math.hypot(b.x - p.x, b.y - p.y) < capR) {
          processPocketEntry(state, events, b, p);
          break;
        }
      }
    }

    // 4. Cushion Rail Collisions (with Sidespin English tangent kick!)
    for (const b of balls) {
      if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
      if (isLaserSim && (b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball')) continue;

      let nearOpenPocket = false;
      const oversizedBlocked =
        !state.blackHolePartyTurn &&
        ((b.type === 'cue' && state.activeCueCard === 'cue_bowling') || isBloatedBall(state, b));
      if (!oversizedBlocked) {
        for (const p of livePockets) {
          if (p.isHole) continue;
          if (b.immunePocketUid !== p.uid && Math.hypot(b.x - p.x, b.y - p.y) < getPocketCaptureRadius(state, p) + b.r * 0.42) {
            nearOpenPocket = true;
            break;
          }
        }
      }
      if (nearOpenPocket) continue;

      let railNx = 0;
      let railNy = 0;
      let bounced = false;
      if (b.x - b.r < bounds.left) {
        b.x = bounds.left + b.r;
        if (b.vx < 0) { b.vx = -b.vx * railRestitution; railNx = 1; bounced = true; }
      } else if (b.x + b.r > bounds.right) {
        b.x = bounds.right - b.r;
        if (b.vx > 0) { b.vx = -b.vx * railRestitution; railNx = -1; bounced = true; }
      }
      if (b.y - b.r < bounds.top) {
        b.y = bounds.top + b.r;
        if (b.vy < 0) { b.vy = -b.vy * railRestitution; railNy = 1; bounced = true; }
      } else if (b.y + b.r > bounds.bottom) {
        b.y = bounds.bottom - b.r;
        if (b.vy > 0) { b.vy = -b.vy * railRestitution; railNy = -1; bounced = true; }
      }

      if (bounced) {
        // Strict Right-Handed Sidespin Cushion English:
        // Inward rail normal in RH coords: Nx = railNx, Ny = -railNy.
        // Tangential friction kick in RH coords: (-Ny * R * wz, +Nx * R * wz)
        // Mapped back to Canvas (vx = dVx, vy = -dVy): (railNy * R * wz, -railNx * R * wz)!
        if (Math.abs(b.wz || 0) > 0.01) {
          const nl = Math.hypot(railNx, railNy) || 1;
          const nxC = railNx / nl;
          const nyC = railNy / nl;
          const surfaceSpeed = b.wz * (b.r || CONST.BALL_R);
          const kick = surfaceSpeed * CONST.SPIN.SIDE_CUSHION_FACTOR;
          b.vx += nyC * kick;
          b.vy += -nxC * kick;
          b.wz *= CONST.SPIN.SIDE_CUSHION_LOSS;
        }
        // Cushion impact partially dampens pre-existing horizontal roll spin
        b.wx = (b.wx || 0) * 0.65;
        b.wy = (b.wy || 0) * 0.65;
        clampBallSpeed(b);
        if (!railEmittedThisTick) {
          railEmittedThisTick = true;
          emit(events, { type: 'rail_hit', x: b.x, y: b.y });
        }
      }
    }

    // 4b. Pinball Bumpers Collisions (high-elastic neon bounce + 5-hit durability!)
    if (!isLaserSim && state.bumpers && state.bumpers.length > 0) {
      for (const b of balls) {
        if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
        for (let bi = state.bumpers.length - 1; bi >= 0; bi--) {
          const bp = state.bumpers[bi];
          const dx = b.x - bp.x;
          const dy = b.y - bp.y;
          const minD = b.r + bp.r;
          if (Math.abs(dx) >= minD || Math.abs(dy) >= minD) continue;
          const d = Math.hypot(dx, dy);
          if (d < minD) {
            const nx = d > 0.001 ? dx / d : 1;
            const ny = d > 0.001 ? dy / d : 0;
            b.x = bp.x + nx * (minD + 0.8);
            b.y = bp.y + ny * (minD + 0.8);
            const vn = b.vx * nx + b.vy * ny;
            if (vn < 0) {
              b.vx -= 2 * vn * nx;
              b.vy -= 2 * vn * ny;
            }
            const curSp = Math.hypot(b.vx, b.vy);
            const targetSp = Math.min(CONST.MAX_BALL_SPEED, Math.max(CONST.BUMPER_MIN_SPEED, curSp * CONST.BUMPER_BOUNCE_MUL));
            if (curSp > 0.1) {
              b.vx = (b.vx / curSp) * targetSp;
              b.vy = (b.vy / curSp) * targetSp;
            } else {
              b.vx = nx * targetSp;
              b.vy = ny * targetSp;
            }
            clampBallSpeed(b);
            if ((b.bumperCooldown || 0) <= 0) {
              b.bumperCooldown = 0.08;
              bp.usesLeft--;
              emit(events, { type: 'bumper_hit', x: bp.x, y: bp.y, usesLeft: bp.usesLeft });
              if (bp.usesLeft <= 0) {
                state.bumpers.splice(bi, 1);
                emit(events, { type: 'terrain_expired', kind: 'bumper', x: bp.x, y: bp.y });
                addLog(state, events, 'sys', '🟣 一根【三维弹珠柱】撞满 5 次爆裂消失！');
              }
            }
          }
        }
      }
    }

    // 4c. Shadow Clone Phantom Cue Balls (影分身之术 — 2 independent phantom cue balls, zero scratch foul!)
    if (state.phantomCues && state.phantomCues.length > 0) {
      for (const pc of state.phantomCues) {
        if (pc.dead) continue;
        pc.x += pc.vx * subScale;
        pc.y += pc.vy * subScale;

        // Pocket vanish (no scratch!)
        for (const p of livePockets) {
          if (Math.hypot(pc.x - p.x, pc.y - p.y) < getPocketCaptureRadius(state, p)) {
            pc.dead = true;
            emit(events, { type: 'phantom_vanish', x: p.x, y: p.y });
            break;
          }
        }
        if (pc.dead) continue;

        // Rail bounce
        let pcRailHit = false;
        if (pc.x - pc.r < bounds.left) {
          pc.x = bounds.left + pc.r;
          if (pc.vx < 0) { pc.vx = -pc.vx * railRestitution; pcRailHit = true; }
        } else if (pc.x + pc.r > bounds.right) {
          pc.x = bounds.right - pc.r;
          if (pc.vx > 0) { pc.vx = -pc.vx * railRestitution; pcRailHit = true; }
        }
        if (pc.y - pc.r < bounds.top) {
          pc.y = bounds.top + pc.r;
          if (pc.vy < 0) { pc.vy = -pc.vy * railRestitution; pcRailHit = true; }
        } else if (pc.y + pc.r > bounds.bottom) {
          pc.y = bounds.bottom - pc.r;
          if (pc.vy > 0) { pc.vy = -pc.vy * railRestitution; pcRailHit = true; }
        }
        if (pcRailHit && pc.isBullet) {
          pc.bouncesLeft = (pc.bouncesLeft ?? 1) - 1;
          if (pc.bouncesLeft <= 0) {
            pc.dead = true;
            emit(events, { type: 'phantom_vanish', x: pc.x, y: pc.y });
            continue;
          }
        }

        // Bumper bounce
        if (state.bumpers && state.bumpers.length > 0) {
          for (let bi = state.bumpers.length - 1; bi >= 0; bi--) {
            const bp = state.bumpers[bi];
            const dx = pc.x - bp.x;
            const dy = pc.y - bp.y;
            const minD = pc.r + bp.r;
            if (Math.abs(dx) >= minD || Math.abs(dy) >= minD) continue;
            const d = Math.hypot(dx, dy);
            if (d < minD) {
              const nx = d > 0.001 ? dx / d : 1;
              const ny = d > 0.001 ? dy / d : 0;
              pc.x = bp.x + nx * (minD + 0.8);
              pc.y = bp.y + ny * (minD + 0.8);
              const vn = pc.vx * nx + pc.vy * ny;
              if (vn < 0) {
                pc.vx -= 2 * vn * nx;
                pc.vy -= 2 * vn * ny;
              }
              const curSp = Math.hypot(pc.vx, pc.vy) || 1;
              const targetSp = Math.min(CONST.MAX_BALL_SPEED, Math.max(CONST.BUMPER_MIN_SPEED, curSp * CONST.BUMPER_BOUNCE_MUL));
              pc.vx = (pc.vx / curSp) * targetSp;
              pc.vy = (pc.vy / curSp) * targetSp;
            }
          }
        }

        // Collide with non-cue balls
        for (const b of balls) {
          if (b.pocketed || b.overpassRide || b.type === 'cue') continue;
          const dx = b.x - pc.x;
          const dy = b.y - pc.y;
          const minD = pc.r + b.r;
          if (Math.abs(dx) >= minD || Math.abs(dy) >= minD) continue;
          const d = Math.hypot(dx, dy);
          if (d < minD) {
            const nx = d > 0.001 ? dx / d : 1;
            const ny = d > 0.001 ? dy / d : 0;
            const overlap = minD - d;
            const bFrozen = isFrozenBall(state, b);
            if (bFrozen) {
              pc.x -= nx * overlap;
              pc.y -= ny * overlap;
            } else {
              pc.x -= nx * overlap * 0.5;
              pc.y -= ny * overlap * 0.5;
              b.x += nx * overlap * 0.5;
              b.y += ny * overlap * 0.5;
            }
            const rvx = (bFrozen ? 0 : b.vx) - pc.vx;
            const rvy = (bFrozen ? 0 : b.vy) - pc.vy;
            const vn = rvx * nx + rvy * ny;
            if (vn < 0) {
              const invB = bFrozen ? 0 : 1 / getBallMass(state, b);
              const jImp = (-(1 + ballRestitution) * vn) / (1 + invB);
              pc.vx -= jImp * nx;
              pc.vy -= jImp * ny;
              if (!bFrozen) {
                b.vx += jImp * invB * nx;
                b.vy += jImp * invB * ny;
                clampBallSpeed(b);
              }
              if (isPowderKegBall(state, b) && Math.abs(vn) >= CONST.KEG_TRIGGER_SPEED) {
                detonatePowderKeg(state, events, b);
              }
              if (pc.isBullet) {
                pc.bouncesLeft = (pc.bouncesLeft ?? 1) - 1;
                if (pc.bouncesLeft <= 0) {
                  pc.dead = true;
                  emit(events, { type: 'phantom_vanish', x: pc.x, y: pc.y });
                }
              }
              if (!clackEmittedThisTick) {
                clackEmittedThisTick = true;
                emit(events, { type: 'ball_clack', intensity: Math.min(1, Math.abs(vn) / 18), shake: 0 });
              }
            }
          }
        }
      }
    }

    // 4d. Active Free Phantom Shooter (影分身免费追加杆 — obeys first-hit rules, zero scratch foul, ghosts past real cue!)
    if (state.activePhantomShooter && !state.activePhantomShooter.dead) {
      const ps = state.activePhantomShooter;
      ps.x += ps.vx * subScale;
      ps.y += ps.vy * subScale;

      for (const p of livePockets) {
        if (Math.hypot(ps.x - p.x, ps.y - p.y) < getPocketCaptureRadius(state, p)) {
          ps.dead = true;
          emit(events, { type: 'phantom_vanish', x: p.x, y: p.y });
          addLog(state, events, 'sys', `👥 幻影白球掉入 ${p.name} 消散（免洗袋犯规）！`);
          break;
        }
      }

      if (!ps.dead) {
        let railNx = 0;
        let railNy = 0;
        let bounced = false;
        if (ps.x - ps.r < bounds.left) {
          ps.x = bounds.left + ps.r;
          if (ps.vx < 0) { ps.vx = -ps.vx * railRestitution; railNx = 1; bounced = true; }
        } else if (ps.x + ps.r > bounds.right) {
          ps.x = bounds.right - ps.r;
          if (ps.vx > 0) { ps.vx = -ps.vx * railRestitution; railNx = -1; bounced = true; }
        }
        if (ps.y - ps.r < bounds.top) {
          ps.y = bounds.top + ps.r;
          if (ps.vy < 0) { ps.vy = -ps.vy * railRestitution; railNy = 1; bounced = true; }
        } else if (ps.y + ps.r > bounds.bottom) {
          ps.y = bounds.bottom - ps.r;
          if (ps.vy > 0) { ps.vy = -ps.vy * railRestitution; railNy = -1; bounced = true; }
        }
        if (bounced) {
          if (Math.abs(ps.wz || 0) > 0.01) {
            const nl = Math.hypot(railNx, railNy) || 1;
            const nxC = railNx / nl;
            const nyC = railNy / nl;
            const kick = ps.wz * (ps.r || getEffectiveBaseBallRadius(state)) * CONST.SPIN.SIDE_CUSHION_FACTOR;
            ps.vx += nyC * kick;
            ps.vy += -nxC * kick;
            ps.wz *= CONST.SPIN.SIDE_CUSHION_LOSS;
          }
          ps.wx = (ps.wx || 0) * 0.65;
          ps.wy = (ps.wy || 0) * 0.65;
          clampBallSpeed(ps);
          if (!railEmittedThisTick) {
            railEmittedThisTick = true;
            emit(events, { type: 'rail_hit', x: ps.x, y: ps.y });
          }
        }

        if (state.bumpers && state.bumpers.length > 0) {
          for (let bi = state.bumpers.length - 1; bi >= 0; bi--) {
            const bp = state.bumpers[bi];
            const dx = ps.x - bp.x;
            const dy = ps.y - bp.y;
            const minD = ps.r + bp.r;
            if (Math.abs(dx) >= minD || Math.abs(dy) >= minD) continue;
            const d = Math.hypot(dx, dy);
            if (d < minD) {
              const nx = d > 0.001 ? dx / d : 1;
              const ny = d > 0.001 ? dy / d : 0;
              ps.x = bp.x + nx * (minD + 0.8);
              ps.y = bp.y + ny * (minD + 0.8);
              const vn = ps.vx * nx + ps.vy * ny;
              if (vn < 0) {
                ps.vx -= 2 * vn * nx;
                ps.vy -= 2 * vn * ny;
              }
              const curSp = Math.hypot(ps.vx, ps.vy) || 1;
              const targetSp = Math.min(CONST.MAX_BALL_SPEED, Math.max(CONST.BUMPER_MIN_SPEED, curSp * CONST.BUMPER_BOUNCE_MUL));
              ps.vx = (ps.vx / curSp) * targetSp;
              ps.vy = (ps.vy / curSp) * targetSp;
            }
          }
        }

        // Collide with non-cue balls (ghosts past real cue ball!)
        for (let bi = 0; bi < balls.length; bi++) {
          let b = balls[bi];
          if (b.pocketed || b.overpassRide || b.type === 'cue') continue;
          let dx = b.x - ps.x;
          let dy = b.y - ps.y;
          const minD = ps.r + b.r;
          if (Math.abs(dx) >= minD || Math.abs(dy) >= minD) continue;
          let d = Math.hypot(dx, dy);
          if (d < minD) {
            if (activeSimMode === 'shot' && tracker.firstHitBall === null) {
              const swapped = tryTriggerSecretSwap(state, events, ps, b);
              if (swapped) b = swapped;
              tracker.firstHitBall = b;
            }
            dx = b.x - ps.x;
            dy = b.y - ps.y;
            d = Math.hypot(dx, dy);
            const nx = d > 0.001 ? dx / d : 1;
            const ny = d > 0.001 ? dy / d : 0;
            const overlap = Math.max(0, ps.r + b.r - d);
            const bFrozen = isFrozenBall(state, b);
            if (bFrozen) {
              ps.x -= nx * overlap;
              ps.y -= ny * overlap;
            } else {
              ps.x -= nx * overlap * 0.5;
              ps.y -= ny * overlap * 0.5;
              b.x += nx * overlap * 0.5;
              b.y += ny * overlap * 0.5;
            }
            const rvx = (bFrozen ? 0 : b.vx) - ps.vx;
            const rvy = (bFrozen ? 0 : b.vy) - ps.vy;
            const vn = rvx * nx + rvy * ny;
            if (vn < 0) {
              const invB = bFrozen ? 0 : 1 / getBallMass(state, b);
              const jImp = (-(1 + ballRestitution) * vn) / (1 + invB);
              ps.vx -= jImp * nx;
              ps.vy -= jImp * ny;
              if (!bFrozen) {
                b.vx += jImp * invB * nx;
                b.vy += jImp * invB * ny;
                clampBallSpeed(b);
              }
              if (isPowderKegBall(state, b) && Math.abs(vn) >= CONST.KEG_TRIGGER_SPEED) {
                detonatePowderKeg(state, events, b);
              }
              if (!clackEmittedThisTick) {
                clackEmittedThisTick = true;
                emit(events, { type: 'ball_clack', intensity: Math.min(1, Math.abs(vn) / 18), shake: 0 });
              }
            }
          }
        }
      }
    }

    // 5. Ball-Ball Collisions (2 iterations + AABB fast reject + Big Shovel First-Impact Fan!)
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < balls.length; i++) {
        const a = balls[i];
        if (a.pocketed || a.overpassRide) continue;
        for (let j = i + 1; j < balls.length; j++) {
          let b = balls[j];
          if (b.pocketed || b.overpassRide) continue;

          if (
            isLaserSim &&
            (a.type === 'eight' || a.type === 'cue' || a.type === 'gold_ball' ||
              b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball')
          ) {
            continue;
          }

          let dx = b.x - a.x;
          let dy = b.y - a.y;
          const minDist = a.r + b.r;
          // Fast AABB reject for 45-ball performance
          if (Math.abs(dx) >= minDist || Math.abs(dy) >= minDist) continue;

          let dist = Math.hypot(dx, dy);
          if (dist < minDist) {
            let cue = null;
            let obj = null;
            if (a.type === 'cue' && b.type !== 'cue') { cue = a; obj = b; }
            else if (b.type === 'cue' && a.type !== 'cue') { cue = b; obj = a; }

            // Capture pre-collision incoming cue vector for First-Impact Cue Cards!
            let shouldTriggerShovel = false;
            let shouldTriggerBrake = false;
            let shouldTriggerTwin = false;
            let shouldTriggerMagnet = false;
            let inUx = 1;
            let inUy = 0;
            let inSpeed = 20;
            let impactX = 0;
            let impactY = 0;

            if (cue && obj && state.simMode === 'shot' && tracker.firstHitBall === null) {
              const curCueSp = Math.hypot(cue.vx, cue.vy);
              if (curCueSp > 0.5) {
                inUx = cue.vx / curCueSp;
                inUy = cue.vy / curCueSp;
                inSpeed = curCueSp;
                impactX = (cue.x + obj.x) * 0.5;
                impactY = (cue.y + obj.y) * 0.5;
                if (state.activeCueCard === 'cue_shovel' && !tracker.shovelTriggered) shouldTriggerShovel = true;
                if (state.activeCueCard === 'cue_brake' && !tracker.brakeTriggered) shouldTriggerBrake = true;
                if (state.activeCueCard === 'cue_twin' && !tracker.twinTriggered) shouldTriggerTwin = true;
                if (state.activeCueCard === 'cue_magnet' && !tracker.magnetTriggered) shouldTriggerMagnet = true;
              }

              const swapped = tryTriggerSecretSwap(state, events, cue, obj);
              if (swapped) {
                obj = swapped;
                if (a === cue) b = swapped;
              }
              tracker.firstHitBall = obj;
              // Real Han (2005): cue ball retains (wx, wy, wz) across elastic hit, naturally producing stun/follow/draw!
            }

            const pA = cue && obj ? cue : a;
            const pB = cue && obj ? obj : b;
            dx = pB.x - pA.x;
            dy = pB.y - pA.y;
            dist = Math.hypot(dx, dy);
            const md = pA.r + pB.r;
            if (dist < 0.0001) { dx = 1; dy = 0; dist = 1; }
            const nx = dx / dist;
            const ny = dy / dist;

            const aFrozen = isFrozenBall(state, pA);
            const bFrozen = isFrozenBall(state, pB);
            if (aFrozen && bFrozen) continue;

            const massA = getBallMass(state, pA);
            const massB = getBallMass(state, pB);
            const invA = aFrozen ? 0 : 1 / massA;
            const invB = bFrozen ? 0 : 1 / massB;
            const sumInv = invA + invB;
            if (sumInv <= 0) continue;

            const overlap = md - dist;
            if (overlap > 0) {
              pA.x -= nx * overlap * (invA / sumInv);
              pA.y -= ny * overlap * (invA / sumInv);
              pB.x += nx * overlap * (invB / sumInv);
              pB.y += ny * overlap * (invB / sumInv);
            }

            const rvx = (bFrozen ? 0 : pB.vx) - (aFrozen ? 0 : pA.vx);
            const rvy = (bFrozen ? 0 : pB.vy) - (aFrozen ? 0 : pA.vy);
            const velAlongNormal = rvx * nx + rvy * ny;
            if (velAlongNormal < 0) {
              if (pA.type === 'eight') pA.timidFleeTimer = 0;
              if (pB.type === 'eight') pB.timidFleeTimer = 0;

              // M5: Egg-shaped off-axis shell deflection (only rotates impulse dir, never breaks overlap!)
              let inx = nx;
              let iny = ny;
              const aEgg = isEggBall(state, pA);
              const bEgg = isEggBall(state, pB);
              if (aEgg || bEgg) {
                const eggB = bEgg ? pB : pA;
                const hitAng = Math.atan2(ny, nx);
                const deflect = Math.sin(2 * (hitAng - (eggB.eggAngle || 0))) * CONST.EGG_DEFLECT_MAX_RAD;
                const c = Math.cos(deflect);
                const s = Math.sin(deflect);
                const rnx = nx * c - ny * s;
                const rny = nx * s + ny * c;
                if (rvx * rnx + rvy * rny < 0) {
                  inx = rnx;
                  iny = rny;
                }
                eggB.eggAngle = ((eggB.eggAngle || 0) + (deflect >= 0 ? 0.32 : -0.32) + Math.PI * 2) % (Math.PI * 2);
              }

              const jImp = (-(1 + ballRestitution) * velAlongNormal) / sumInv;
              if (!aFrozen) {
                pA.vx -= jImp * invA * inx;
                pA.vy -= jImp * invA * iny;
                clampBallSpeed(pA);
              }
              if (!bFrozen) {
                pB.vx += jImp * invB * inx;
                pB.vy += jImp * invB * iny;
                clampBallSpeed(pB);
              }

              // M5: Powder Keg impact detonation (连环火药桶)
              if (Math.abs(velAlongNormal) >= CONST.KEG_TRIGGER_SPEED) {
                if (isPowderKegBall(state, pA)) detonatePowderKeg(state, events, pA);
                if (isPowderKegBall(state, pB)) detonatePowderKeg(state, events, pB);
              }

              if (!clackEmittedThisTick) {
                clackEmittedThisTick = true;
                emit(events, {
                  type: 'ball_clack',
                  intensity: Math.min(1, Math.abs(velAlongNormal) / 18),
                  shake: Math.abs(velAlongNormal) > 16 ? Math.min(10, Math.abs(velAlongNormal) * 0.25) : 0,
                });
              }
            }

            if (shouldTriggerShovel) {
              triggerShovelImpactBlast(state, events, impactX, impactY, inUx, inUy, inSpeed, obj);
            }
            if (shouldTriggerBrake && cue) {
              tracker.brakeTriggered = true;
              cue.vx = 0;
              cue.vy = 0;
              clearCueSpin(cue);
              emit(events, { type: 'cue_brake_stop', x: cue.x, y: cue.y });
              addLog(state, events, state.turn, '🛑 【科目二急刹】触发！白球首撞后原地刹死！');
            }
            if (shouldTriggerTwin) {
              tracker.twinTriggered = true;
              const baseAng = Math.atan2(inUy, inUx);
              const twinSp = Math.max(15, Math.min(CONST.MAX_BALL_SPEED * 0.86, inSpeed * 0.92));
              if (!state.phantomCues) state.phantomCues = [];
              const baseR = getEffectiveBaseBallRadius(state);
              const offsets = [-0.56, 0.56];
              for (const off of offsets) {
                const ang = baseAng + off;
                const px = Math.max(bounds.left + baseR + 4, Math.min(bounds.right - baseR - 4, impactX + Math.cos(ang) * 14));
                const py = Math.max(bounds.top + baseR + 4, Math.min(bounds.bottom - baseR - 4, impactY + Math.sin(ang) * 14));
                state.phantomCues.push({
                  id: state.nextEffectId++,
                  x: px,
                  y: py,
                  vx: Math.cos(ang) * twinSp,
                  vy: Math.sin(ang) * twinSp,
                  r: baseR,
                  wx: 0,
                  wy: 0,
                  wz: 0,
                  dead: false,
                });
              }
              emit(events, { type: 'twin_spawn', x: impactX, y: impactY, count: offsets.length });
              addLog(state, events, state.turn, `👥 【影分身之术】首撞分裂出 ${offsets.length} 颗幻影白球包抄，未掉袋将留下免费追加击打！`);
            }
            if (shouldTriggerMagnet) {
              tracker.magnetTriggered = true;
              tracker.magnetPulse = {
                x: impactX,
                y: impactY,
                radius: CONST.MAGNET_PULSE_R,
                timeLeft: CONST.MAGNET_PULSE_DURATION,
              };
              emit(events, { type: 'magnet_pulse', x: impactX, y: impactY, r: tracker.magnetPulse.radius });
              addLog(state, events, state.turn, '🧲 【爱的魔力吸】引爆强磁脉冲，周围目标球奔向近袋！');
            }
          }
        }
      }
    }
  }

  // 6. Rolling Friction & Clean Anti-Deadlock Stop Check
  let anyMoving = !!(
    (state.snowballs && state.snowballs.some(sb => sb.active)) ||
    (state.tornado && state.tornado.active) ||
    (state.tableQuake && state.tableQuake.active) ||
    (state.gravityWell && state.gravityWell.active) ||
    (state.gatlingQueue && state.gatlingQueue.remaining > 0) ||
    (state.meteorShower && state.meteorShower.active) ||
    (tracker.magnetPulse && tracker.magnetPulse.timeLeft > 0)
  );
  const overtimeBrake = tracker.simElapsed > 8.5 ? 0.92 : 1.0;

  // Phantom cue balls friction (M4: surviving phantoms come to a stop and STAY ALIVE for free bonus shots!)
  if (state.phantomCues && state.phantomCues.length > 0) {
    for (const pc of state.phantomCues) {
      if (pc.dead) continue;
      const sp = Math.hypot(pc.vx, pc.vy);
      if (sp === 0) continue;
      const mul = (iceActive ? CONST.ICE_FRICTION_MUL : CONST.FRICTION_MUL) * overtimeBrake;
      const lin = iceActive ? CONST.ICE_FRICTION_LIN : CONST.FRICTION_LIN;
      const nsp = Math.max(0, sp * mul - lin);
      if (nsp < CONST.MIN_STOP_SPEED || tracker.simElapsed > 12.0) {
        pc.vx = 0;
        pc.vy = 0;
      } else {
        const ratio = nsp / (sp || 1);
        pc.vx *= ratio;
        pc.vy *= ratio;
        anyMoving = true;
      }
    }
    state.phantomCues = state.phantomCues.filter(pc => !pc.dead);
  }

  // Active Free Phantom Shooter friction
  if (state.activePhantomShooter && !state.activePhantomShooter.dead) {
    const ps = state.activePhantomShooter;
    const R = ps.r || getEffectiveBaseBallRadius(state);
    const slipSpeed = Math.hypot(ps.vx - R * (ps.wy || 0), -ps.vy + R * (ps.wx || 0));
    const activeSpinPull = slipSpeed > S.ROLL_EPS * 1.5 && tracker.simElapsed < 9.0;
    const sp = Math.hypot(ps.vx, ps.vy);
    if (sp > 0 || activeSpinPull) {
      const isRolling = slipSpeed <= S.ROLL_EPS * 1.2;
      const baseMul = iceActive ? CONST.ICE_FRICTION_MUL : CONST.FRICTION_MUL;
      const baseLin = iceActive ? CONST.ICE_FRICTION_LIN : CONST.FRICTION_LIN;
      const mul = (isRolling ? baseMul : 0.996) * overtimeBrake;
      const lin = isRolling ? baseLin : 0.004;
      const newSp = Math.max(0, sp * mul - lin);
      if ((newSp < CONST.MIN_STOP_SPEED && !activeSpinPull) || tracker.simElapsed > 13.0) {
        ps.vx = 0;
        ps.vy = 0;
        clearCueSpin(ps);
      } else {
        if (sp > 0) {
          ps.vx *= newSp / sp;
          ps.vy *= newSp / sp;
        }
        anyMoving = true;
      }
    }
  }

  for (const b of balls) {
    if (b.pocketed || isFrozenBall(state, b)) continue;
    if (b.overpassRide) { anyMoving = true; continue; }
    if (isLaserSim && (b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball')) continue;

    // Keep ball alive while strong cloth-slip spin is still pulling it (e.g., hard draw or massé)!
    const R = b.r || getEffectiveBaseBallRadius(state);
    const slipSpeed = Math.hypot(b.vx - R * (b.wy || 0), -b.vy + R * (b.wx || 0));
    const activeSpinPull = slipSpeed > S.ROLL_EPS * 1.5 && tracker.simElapsed < 9.0;

    const sp = Math.hypot(b.vx, b.vy);
    if (sp === 0 && !activeSpinPull) continue;

    // Only apply pure rolling resistance when already rolling (sliding uses Han-2005 SLIDE_FRICTION_A!)
    const isRolling = slipSpeed <= S.ROLL_EPS * 1.2;
    const baseMul = iceActive
      ? CONST.ICE_FRICTION_MUL
      : superBounceActive
        ? 0.994
        : CONST.FRICTION_MUL;
    const baseLin = iceActive
      ? CONST.ICE_FRICTION_LIN
      : superBounceActive
        ? 0.008
        : CONST.FRICTION_LIN;
    const mul = (isRolling ? baseMul : 0.996) * overtimeBrake;
    const lin = isRolling ? baseLin : 0.004;
    const newSp = Math.max(0, sp * mul - lin);

    if ((newSp < CONST.MIN_STOP_SPEED && !activeSpinPull) || tracker.simElapsed > 13.0) {
      let pulledByBH = false;
      if (state.blackHolePartyTurn && !isLaserSim && tracker.simElapsed <= 11.0) {
        for (const p of pockets) {
          if (b.immunePocketUid !== p.uid && Math.hypot(b.x - p.x, b.y - p.y) < 82) {
            pulledByBH = true;
            break;
          }
        }
      }
      if (!pulledByBH) {
        b.vx = 0;
        b.vy = 0;
        clearCueSpin(b);
      } else {
        anyMoving = true;
      }
    } else {
      if (sp > 0) {
        const ratio = newSp / sp;
        b.vx *= ratio;
        b.vy *= ratio;
      }
      anyMoving = true;
    }
  }

  return !anyMoving;
}
