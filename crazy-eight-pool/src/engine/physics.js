// Deterministic Fixed-Timestep 2D Pool Physics Engine (Spin + Massé + Safe Eject + Shovel Fan + Black 8 Shield)
import { CONST } from './constants.js';
import {
  factionLabel,
  findPocketByUid,
  getAllPockets,
  getBallMass,
  getBallOwner,
  getCueBall,
  getEightBall,
  getPlayBounds,
  getPocketCaptureRadius,
  isBloatedBall,
  isMaskedBall,
  isOpenTable,
  sideLabel,
} from './cards.js';
import {
  addLog,
  checkTrapSwapAutoDestroy,
  clampBallSpeed,
  cleanupOrphanedLinks,
  clearCueSpin,
  computeSafeEjectVector,
  drawCard,
  emit,
  findSafeSpot,
  revealSingleBlindBall,
  tryTriggerSecretMatryoshka,
  tryTriggerSecretSwap,
  tryTriggerSecretWeld,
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
// BIG SHOVEL FIRST-IMPACT CONE BLAST (CACHED PRE-COLLISION DIRECTION!)
// =========================================================================
function triggerShovelImpactBlast(state, events, hitX, hitY, inUx, inUy, inSpeed, firstTarget) {
  const tracker = state.shotTracker;
  tracker.shovelTriggered = true;

  const reach = CONST.SHOVEL_FAN_REACH;
  const cosHalf = Math.cos(CONST.SHOVEL_FAN_HALF_ANGLE);
  const baseSpeed = Math.min(CONST.MAX_BALL_SPEED * 0.88, Math.max(20, inSpeed * 1.15));
  let hitCount = 0;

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

    // Fan-out impulse: blend incoming direction with radial direction from impact apex
    let dirX = inUx;
    let dirY = inUy;
    if (dist > 2) {
      dirX = inUx * 0.68 + (dx / dist) * 0.32;
      dirY = inUy * 0.68 + (dy / dist) * 0.32;
    }
    const dl = Math.hypot(dirX, dirY) || 1;
    const distFalloff = isPrimary ? 1.0 : Math.max(0.68, 1 - (dist / (reach + 30)) * 0.32);
    b.vx = (dirX / dl) * baseSpeed * distFalloff;
    b.vy = (dirY / dl) * baseSpeed * distFalloff;
    clampBallSpeed(b);
    hitCount++;
  }

  emit(events, {
    type: 'shovel_blast',
    x: hitX,
    y: hitY,
    ux: inUx,
    uy: inUy,
    reach,
    halfAngle: CONST.SHOVEL_FAN_HALF_ANGLE,
    hitCount,
  });
  addLog(state, events, state.turn, `🪓 【万宁大铁锹】首撞引爆扇形冲击波，暴力铲飞 ${hitCount} 颗球！`);
}

// =========================================================================
// POCKET ENTRY RESOLUTION (SHIELDED BLACK 8 + GOLD BALL + DURABILITY!)
// =========================================================================
export function processPocketEntry(state, events, ball, pocket) {
  const tracker = state.shotTracker;

  // 1. Laser knockback strictly protects cue ball, Black 8 & Golden Ball
  if (state.simMode === 'laser_knockback' && (ball.type === 'eight' || ball.type === 'cue' || ball.type === 'gold_ball')) {
    bounceOversizedFromPocket(state, events, ball, pocket, '激光保护!');
    return;
  }

  // 2. Portal Pocket teleport (takes priority over pocketing, max 2 times/ball/shot)
  if (tryPortalTeleport(state, events, ball, pocket)) {
    return;
  }

  // 3. Oversized check (Giant Bowling Ball / Bloated enemy balls bounce safely off normal pockets & holes)
  if (!state.blackHolePartyTurn) {
    if (ball.type === 'cue' && state.activeCueCard === 'cue_bowling') {
      bounceOversizedFromPocket(state, events, ball, pocket, '保龄球太大!');
      return;
    }
    if (isBloatedBall(state, ball)) {
      bounceOversizedFromPocket(state, events, ball, pocket, '太胖卡住!');
      return;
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

    // Call Pocket immediate jackpot (+4 mana + 2 cards)
    if (
      state.simMode === 'shot' &&
      state.callPocketBet &&
      !state.callPocketBet.resolved &&
      state.callPocketBet.pocketUid === pocket.uid
    ) {
      state.callPocketBet.resolved = true;
      state.callPocketBet.won = true;
      const actorSide = state.sides[state.turn];
      actorSide.mana += 4;
      drawCard(state, events, state.turn, '【叫袋梭哈】');
      drawCard(state, events, state.turn, '【叫袋梭哈】');
      emit(events, {
        type: 'banner',
        text: `🎯 叫袋梭哈命中 ${pocket.name}！+4 临时费 +2 牌！`,
        color: '#fbbf24',
        sfx: 'coin',
      });
      addLog(state, events, state.turn, `🎯 ${sideLabel(state, state.turn)}【叫袋梭哈】神准命中 ${pocket.name}！立刻 +4 临时费并抽 2 张牌！`);
    }

    // Table Secret Priority 5: 套娃诅咒 (triggers on opponent pocketing their own colored ball!)
    if (!isOpenTable(state) && owner === state.turn) {
      tryTriggerSecretMatryoshka(state, events, state.turn);
    }
  }

  checkTrapSwapAutoDestroy(state, events);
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
  if (state.snowball && state.snowball.active) {
    const sb = state.snowball;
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
  const isLaserSim = state.simMode === 'laser_knockback';
  const isSnowSim = state.simMode === 'snowball';

  // Adaptive substeps for zero high-speed tunneling
  let maxSpeed = 0;
  for (const b of balls) {
    if (b.pocketed || b.overpassRide) continue;
    const sp = Math.hypot(b.vx, b.vy);
    if (sp > maxSpeed) maxSpeed = sp;
  }
  if (state.snowball && state.snowball.active) {
    maxSpeed = Math.max(maxSpeed, Math.hypot(state.snowball.vx, state.snowball.vy));
  }
  const substeps = Math.min(
    CONST.MAX_SUBSTEPS,
    Math.max(CONST.BASE_SUBSTEPS, Math.ceil(maxSpeed / (CONST.BALL_R * 0.22)))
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
  }

  // Snowball lifetime
  if (state.snowball && state.snowball.active) {
    state.snowball.life -= dtSec;
    if (state.snowball.life <= 0) {
      emit(events, { type: 'snowball_melt', x: state.snowball.x, y: state.snowball.y, r: state.snowball.r });
      addLog(state, events, 'sys', '☃️ 暴走雪球融化消散！');
      state.snowball.active = false;
    }
  }

  const eightBall = getEightBall(state);
  const cueBall = getCueBall(state);
  let clackEmittedThisTick = false;
  let railEmittedThisTick = false;

  // 0. 2D Cue Spin (Follow/Draw + Elevated Massé Curve) applied smoothly per fixed tick
  if (state.simMode === 'shot' && cueBall && !cueBall.pocketed && !cueBall.overpassRide) {
    const S = CONST.SPIN;
    const hasHit = tracker.firstHitBall !== null;

    // 0a. Follow / Draw (Topspin / Backspin — exact momentum-conserving transfer!)
    const followMag = Math.hypot(cueBall.spinFollowVx || 0, cueBall.spinFollowVy || 0);
    if (followMag > 0.04) {
      if (hasHit) {
        const dvx = cueBall.spinFollowVx * S.FOLLOW_TRANSFER_RATE;
        const dvy = cueBall.spinFollowVy * S.FOLLOW_TRANSFER_RATE;
        cueBall.vx += dvx;
        cueBall.vy += dvy;
        cueBall.spinFollowVx -= dvx;
        cueBall.spinFollowVy -= dvy;
        clampBallSpeed(cueBall);
      } else {
        // Pre-impact: spin gently bleeds with sliding distance
        cueBall.spinFollowVx *= S.FOLLOW_PREHIT_DECAY;
        cueBall.spinFollowVy *= S.FOLLOW_PREHIT_DECAY;
      }
    } else {
      cueBall.spinFollowVx = 0;
      cueBall.spinFollowVy = 0;
    }

    // 0b. Massé Curve (Elevation + Sidespin lateral curve) + subtle flat swerve
    if ((cueBall.massePower || 0) > 0.015) {
      cueBall.vx += cueBall.masseAx * cueBall.massePower;
      cueBall.vy += cueBall.masseAy * cueBall.massePower;
      cueBall.massePower *= S.MASSE_DECAY;
      clampBallSpeed(cueBall);
    } else {
      cueBall.massePower = 0;
    }

    // 0c. Sidespin natural decay
    if (Math.abs(cueBall.spinSide || 0) > 0.01) {
      cueBall.spinSide *= S.SIDE_DECAY;
    } else {
      cueBall.spinSide = 0;
    }
  }

  for (let step = 0; step < substeps; step++) {
    // 1. Black Hole Party global suction
    if (state.blackHolePartyTurn && !isLaserSim) {
      const pullRadius = 138;
      for (const p of pockets) {
        for (const b of balls) {
          if (b.pocketed || b.overpassRide || b.immunePocketUid === p.uid) continue;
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

    // 2. Integrate positions (ground balls + overpass riders)
    for (const b of balls) {
      if (b.pocketed) continue;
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
        if (b.pocketed || b.overpassRide) continue;
        const sp = Math.hypot(b.vx, b.vy);
        if (sp < 0.25) continue;
        for (const ov of state.overpasses) {
          if (Math.hypot(b.x - ov.entryX, b.y - ov.entryY) < ov.entryR + b.r * 0.35) {
            const exitP = findPocketByUid(state, ov.exitUid);
            if (exitP) {
              clearCueSpin(b);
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

    // 2c. Runaway Snowball
    if (isSnowSim && state.snowball && state.snowball.active) {
      const sb = state.snowball;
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

      if (!snowMeltedInPocket) {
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
          sb.r = Math.min(44, sb.r + 2.2);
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
              sb.r = Math.min(44, sb.r + 2.5);
              emit(events, { type: 'snowball_hit', x: b.x, y: b.y, shake: 6 });
            }
          }
        }
      }
    }

    // 3. Pocket & Mole Hole Capture
    const livePockets = getAllPockets(state);
    for (const b of balls) {
      if (b.pocketed || b.overpassRide) continue;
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
      if (b.pocketed || b.overpassRide) continue;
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
        if (b.vx < 0) { b.vx = -b.vx * CONST.RAIL_RESTITUTION; railNx = 1; bounced = true; }
      } else if (b.x + b.r > bounds.right) {
        b.x = bounds.right - b.r;
        if (b.vx > 0) { b.vx = -b.vx * CONST.RAIL_RESTITUTION; railNx = -1; bounced = true; }
      }
      if (b.y - b.r < bounds.top) {
        b.y = bounds.top + b.r;
        if (b.vy < 0) { b.vy = -b.vy * CONST.RAIL_RESTITUTION; railNy = 1; bounced = true; }
      } else if (b.y + b.r > bounds.bottom) {
        b.y = bounds.bottom - b.r;
        if (b.vy > 0) { b.vy = -b.vy * CONST.RAIL_RESTITUTION; railNy = -1; bounced = true; }
      }

      if (bounced) {
        // Apply bold sidespin cushion English: tangent vector = (ny, -nx)
        if (b.type === 'cue' && Math.abs(b.spinSide || 0) > 0.02) {
          const S = CONST.SPIN;
          const nl = Math.hypot(railNx, railNy) || 1;
          const uxN = railNx / nl;
          const uyN = railNy / nl;
          const tx = uyN;
          const ty = -uxN;
          const speed = Math.hypot(b.vx, b.vy);
          const kick = b.spinSide * Math.max(5.5, speed * 0.68) * S.SIDE_CUSHION_FACTOR;
          b.vx += tx * kick;
          b.vy += ty * kick;
          b.spinSide *= S.SIDE_CUSHION_LOSS;
        }
        if (b.type === 'cue') {
          // Cushion eats most of remaining massé curve & half of pre-hit follow spin
          b.massePower = (b.massePower || 0) * CONST.SPIN.MASSE_COLLISION_LOSS;
          b.spinFollowVx = (b.spinFollowVx || 0) * 0.5;
          b.spinFollowVy = (b.spinFollowVy || 0) * 0.5;
        }
        clampBallSpeed(b);
        if (!railEmittedThisTick) {
          railEmittedThisTick = true;
          emit(events, { type: 'rail_hit', x: b.x, y: b.y });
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

            // Capture pre-collision incoming cue vector for Big Shovel!
            let shouldTriggerShovel = false;
            let shovelUx = 1;
            let shovelUy = 0;
            let shovelSpeed = 20;
            let shovelHitX = 0;
            let shovelHitY = 0;

            if (cue && obj && state.simMode === 'shot' && tracker.firstHitBall === null) {
              const curCueSp = Math.hypot(cue.vx, cue.vy);
              if (state.activeCueCard === 'cue_shovel' && !tracker.shovelTriggered && curCueSp > 0.5) {
                shouldTriggerShovel = true;
                shovelUx = cue.vx / curCueSp;
                shovelUy = cue.vy / curCueSp;
                shovelSpeed = curCueSp;
                shovelHitX = (cue.x + obj.x) * 0.5;
                shovelHitY = (cue.y + obj.y) * 0.5;
              }

              const swapped = tryTriggerSecretSwap(state, events, cue, obj);
              if (swapped) {
                obj = swapped;
                if (a === cue) b = swapped;
              }
              tracker.firstHitBall = obj;
              // Impact dampens massé curve rapidly (follow/draw spin stays for felt pull!)
              cue.massePower = (cue.massePower || 0) * CONST.SPIN.MASSE_COLLISION_LOSS;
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

            const massA = getBallMass(state, pA);
            const massB = getBallMass(state, pB);
            const invA = 1 / massA;
            const invB = 1 / massB;
            const sumInv = invA + invB;

            const overlap = md - dist;
            if (overlap > 0) {
              pA.x -= nx * overlap * (invA / sumInv);
              pA.y -= ny * overlap * (invA / sumInv);
              pB.x += nx * overlap * (invB / sumInv);
              pB.y += ny * overlap * (invB / sumInv);
            }

            const rvx = pB.vx - pA.vx;
            const rvy = pB.vy - pA.vy;
            const velAlongNormal = rvx * nx + rvy * ny;
            if (velAlongNormal < 0) {
              if (pA.type === 'eight') pA.timidFleeTimer = 0;
              if (pB.type === 'eight') pB.timidFleeTimer = 0;
              const jImp = (-(1 + CONST.BALL_RESTITUTION) * velAlongNormal) / sumInv;
              pA.vx -= jImp * invA * nx;
              pA.vy -= jImp * invA * ny;
              pB.vx += jImp * invB * nx;
              pB.vy += jImp * invB * ny;
              clampBallSpeed(pA);
              clampBallSpeed(pB);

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
              triggerShovelImpactBlast(state, events, shovelHitX, shovelHitY, shovelUx, shovelUy, shovelSpeed, obj);
            }
          }
        }
      }
    }
  }

  // 6. Rolling Friction & Clean Anti-Deadlock Stop Check
  let anyMoving = !!(state.snowball && state.snowball.active);
  const overtimeBrake = tracker.simElapsed > 8.5 ? 0.92 : 1.0;

  for (const b of balls) {
    if (b.pocketed) continue;
    if (b.overpassRide) { anyMoving = true; continue; }
    if (isLaserSim && (b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball')) continue;

    // Keep cue ball alive while post-hit follow/draw spin OR strong massé curve is still active!
    const activeFollowSpin =
      b.type === 'cue' &&
      tracker.firstHitBall !== null &&
      Math.hypot(b.spinFollowVx || 0, b.spinFollowVy || 0) > 0.3 &&
      tracker.simElapsed < 9.0;
    const activeMasse =
      b.type === 'cue' &&
      (b.massePower || 0) > 0.06 &&
      Math.hypot(b.masseAx || 0, b.masseAy || 0) > 0.05 &&
      tracker.simElapsed < 6.0;

    const sp = Math.hypot(b.vx, b.vy);
    if (sp === 0 && !activeFollowSpin && !activeMasse) continue;

    const mul = CONST.FRICTION_MUL * overtimeBrake;
    const newSp = Math.max(0, sp * mul - CONST.FRICTION_LIN);

    if ((newSp < CONST.MIN_STOP_SPEED && !activeFollowSpin && !activeMasse) || tracker.simElapsed > 13.0) {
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
