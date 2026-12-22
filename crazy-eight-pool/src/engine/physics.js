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
  checkTimidEightAutoClear,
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
  const superBounceActive = !!(
    state.superBounceTurn &&
    state.simMode === 'shot' &&
    tracker.simElapsed < CONST.SUPER_BOUNCE_ACTIVE_SEC
  );
  const ballRestitution = superBounceActive ? CONST.SUPER_BALL_RESTITUTION : CONST.BALL_RESTITUTION;
  const railRestitution = superBounceActive ? CONST.SUPER_RAIL_RESTITUTION : CONST.RAIL_RESTITUTION;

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
  if (state.phantomCues && state.phantomCues.length > 0) {
    for (const pc of state.phantomCues) {
      maxSpeed = Math.max(maxSpeed, Math.hypot(pc.vx, pc.vy));
    }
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
    if (b.bumperCooldown > 0) {
      b.bumperCooldown = Math.max(0, b.bumperCooldown - dtSec);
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
        if (b.pocketed || b.overpassRide) continue;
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

  const eightBall = getEightBall(state);
  const cueBall = getCueBall(state);
  let clackEmittedThisTick = false;
  let railEmittedThisTick = false;

  // 0. Strict Right-Handed Han (2005) 3D Rigid-Body Sliding / Rolling Spin Step for ALL Balls!
  //    Right-Handed Frame: X = x, Y = -y (screen-up), Z = up out of table.
  //    Cloth contact slip: v_c = (Vx - R*wy, Vy + R*wx).
  //    Solid sphere inertia torque: dwx = +(5/2R)*ay, dwy = -(5/2R)*ax.
  const S = CONST.SPIN;
  for (const b of balls) {
    if (b.pocketed || b.overpassRide) continue;
    if (isLaserSim && (b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball')) continue;

    const R = b.r || CONST.BALL_R;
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
    clampBallSpeed(b);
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

    // 1c. Table Quake directional tilt acceleration
    if (state.simMode === 'table_quake' && state.tableQuake && state.tableQuake.active) {
      const q = state.tableQuake;
      for (const b of balls) {
        if (b.pocketed || b.overpassRide) continue;
        b.vx += q.ux * CONST.QUAKE_ACCEL * subScale;
        b.vy += q.uy * CONST.QUAKE_ACCEL * subScale;
        clampBallSpeed(b);
      }
    }

    // 1d. Gravity Well implosion vortex pull
    if (state.simMode === 'gravity_well' && state.gravityWell && state.gravityWell.active) {
      const gw = state.gravityWell;
      for (const b of balls) {
        if (b.pocketed || b.overpassRide) continue;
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
        if (b.pocketed || b.overpassRide || b.type === 'cue' || b.type === 'eight') continue;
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
        if (b.pocketed || b.overpassRide) continue;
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
        if (pc.x - pc.r < bounds.left) {
          pc.x = bounds.left + pc.r;
          if (pc.vx < 0) pc.vx = -pc.vx * railRestitution;
        } else if (pc.x + pc.r > bounds.right) {
          pc.x = bounds.right - pc.r;
          if (pc.vx > 0) pc.vx = -pc.vx * railRestitution;
        }
        if (pc.y - pc.r < bounds.top) {
          pc.y = bounds.top + pc.r;
          if (pc.vy < 0) pc.vy = -pc.vy * railRestitution;
        } else if (pc.y + pc.r > bounds.bottom) {
          pc.y = bounds.bottom - pc.r;
          if (pc.vy > 0) pc.vy = -pc.vy * railRestitution;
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
            pc.x -= nx * overlap * 0.5;
            pc.y -= ny * overlap * 0.5;
            b.x += nx * overlap * 0.5;
            b.y += ny * overlap * 0.5;
            const rvx = b.vx - pc.vx;
            const rvy = b.vy - pc.vy;
            const vn = rvx * nx + rvy * ny;
            if (vn < 0) {
              const invB = 1 / getBallMass(state, b);
              const jImp = (-(1 + ballRestitution) * vn) / (1 + invB);
              pc.vx -= jImp * nx;
              pc.vy -= jImp * ny;
              b.vx += jImp * invB * nx;
              b.vy += jImp * invB * ny;
              clampBallSpeed(b);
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
              const jImp = (-(1 + ballRestitution) * velAlongNormal) / sumInv;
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
              for (const sign of [-1, 1]) {
                const ang = baseAng + sign * 0.56; // ±32° twin shadow clones!
                const px = Math.max(bounds.left + CONST.BALL_R + 4, Math.min(bounds.right - CONST.BALL_R - 4, impactX + Math.cos(ang) * 14));
                const py = Math.max(bounds.top + CONST.BALL_R + 4, Math.min(bounds.bottom - CONST.BALL_R - 4, impactY + Math.sin(ang) * 14));
                state.phantomCues.push({
                  id: state.nextEffectId++,
                  x: px,
                  y: py,
                  vx: Math.cos(ang) * twinSp,
                  vy: Math.sin(ang) * twinSp,
                  r: CONST.BALL_R,
                  life: 4.2,
                  dead: false,
                });
              }
              emit(events, { type: 'twin_spawn', x: impactX, y: impactY, count: 2 });
              addLog(state, events, state.turn, '👥 【影分身之术】首撞分裂出 2 颗幻影白球左右包抄冲撞！');
            }
            if (shouldTriggerMagnet) {
              tracker.magnetTriggered = true;
              tracker.magnetPulse = {
                x: impactX,
                y: impactY,
                radius: CONST.MAGNET_PULSE_R,
                timeLeft: CONST.MAGNET_PULSE_DURATION,
              };
              emit(events, { type: 'magnet_pulse', x: impactX, y: impactY, r: CONST.MAGNET_PULSE_R });
              addLog(state, events, state.turn, '🧲 【爱的魔力吸】引爆强磁脉冲，周围目标球奔向近袋！');
            }
          }
        }
      }
    }
  }

  // 6. Rolling Friction & Clean Anti-Deadlock Stop Check
  let anyMoving = !!(
    (state.snowball && state.snowball.active) ||
    (state.tableQuake && state.tableQuake.active) ||
    (state.gravityWell && state.gravityWell.active) ||
    (tracker.magnetPulse && tracker.magnetPulse.timeLeft > 0)
  );
  const overtimeBrake = tracker.simElapsed > 8.5 ? 0.92 : 1.0;

  // Phantom cue balls friction & lifetime cleanup
  if (state.phantomCues && state.phantomCues.length > 0) {
    for (const pc of state.phantomCues) {
      if (pc.dead) continue;
      pc.life -= dtSec;
      const sp = Math.hypot(pc.vx, pc.vy);
      const mul = (state.iceTableTurn ? CONST.ICE_FRICTION_MUL : CONST.FRICTION_MUL) * overtimeBrake;
      const lin = state.iceTableTurn ? CONST.ICE_FRICTION_LIN : CONST.FRICTION_LIN;
      const nsp = Math.max(0, sp * mul - lin);
      if (nsp < 0.35 || pc.life <= 0 || tracker.simElapsed > 12.0) {
        pc.dead = true;
        emit(events, { type: 'phantom_vanish', x: pc.x, y: pc.y });
      } else {
        const ratio = nsp / (sp || 1);
        pc.vx *= ratio;
        pc.vy *= ratio;
        anyMoving = true;
      }
    }
    state.phantomCues = state.phantomCues.filter(pc => !pc.dead);
  }

  for (const b of balls) {
    if (b.pocketed) continue;
    if (b.overpassRide) { anyMoving = true; continue; }
    if (isLaserSim && (b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball')) continue;

    // Keep ball alive while strong cloth-slip spin is still pulling it (e.g., hard draw or massé)!
    const R = b.r || CONST.BALL_R;
    const slipSpeed = Math.hypot(b.vx - R * (b.wy || 0), -b.vy + R * (b.wx || 0));
    const activeSpinPull = slipSpeed > S.ROLL_EPS * 1.5 && tracker.simElapsed < 9.0;

    const sp = Math.hypot(b.vx, b.vy);
    if (sp === 0 && !activeSpinPull) continue;

    // Only apply pure rolling resistance when already rolling (sliding uses Han-2005 SLIDE_FRICTION_A!)
    const isRolling = slipSpeed <= S.ROLL_EPS * 1.2;
    const baseMul = state.iceTableTurn
      ? CONST.ICE_FRICTION_MUL
      : superBounceActive
        ? 0.994
        : CONST.FRICTION_MUL;
    const baseLin = state.iceTableTurn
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
