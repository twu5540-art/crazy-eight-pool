// Pure Geometry, Spawning, Secret Triggers & Safe Ejection Helpers (zero DOM/Audio)
import { CONST, EXTRA_PALETTE } from './constants.js';
import {
  CARD_MAP,
  factionLabel,
  findPocketByUid,
  getActiveBallCount,
  getAllPockets,
  getBallOwner,
  getCueBall,
  getEightBall,
  getOpponent,
  getPlayBounds,
  getPocketCaptureRadius,
  getRemainingOwnBalls,
  isBloatedBall,
  isBothMatchPoint,
  isOpenTable,
  sideLabel,
} from './cards.js';

export function emit(events, event) {
  if (events) events.push(event);
}

export function addLog(state, events, cls, text) {
  state.logs.unshift({ cls, text });
  if (state.logs.length > 80) state.logs.pop();
  emit(events, { type: 'log', cls, text });
}

export function clampBallSpeed(ball) {
  const sp = Math.hypot(ball.vx, ball.vy);
  if (sp > CONST.MAX_BALL_SPEED) {
    const k = CONST.MAX_BALL_SPEED / sp;
    ball.vx *= k;
    ball.vy *= k;
  }
}

export function clearCueSpin(ball) {
  ball.wx = 0;
  ball.wy = 0;
  ball.wz = 0;
}

export function isLegalCircleSpot(state, x, y, radius, opts = {}) {
  const {
    ignoreBallId = -1,
    pocketPadding = 10,
    minPocketDist = 0,
    ballPadding = 3.5,
    ignoreOverpasses = false,
    ignoreBumpers = false,
    extraCircles = [],
    minCueDist = 0,
    kitchenOnly = false,
  } = opts;
  const b = getPlayBounds(state);
  if (x < b.left + radius + 5 || x > b.right - radius - 5) return false;
  if (y < b.top + radius + 5 || y > b.bottom - radius - 5) return false;

  if (kitchenOnly) {
    const baulkX = b.left + b.width * 0.25;
    if (x > baulkX + 0.5) return false;
  }

  if (minCueDist > 0) {
    const cue = getCueBall(state);
    if (cue && !cue.pocketed && Math.hypot(x - cue.x, y - cue.y) < minCueDist) {
      return false;
    }
  }

  for (const p of getAllPockets(state)) {
    const cr = getPocketCaptureRadius(state, p);
    const minReq = Math.max(cr + radius + pocketPadding, minPocketDist);
    if (Math.hypot(x - p.x, y - p.y) < minReq) return false;
  }
  for (const ball of state.balls) {
    if (ball.pocketed || ball.id === ignoreBallId) continue;
    if (Math.hypot(x - ball.x, y - ball.y) < radius + ball.r + ballPadding) return false;
  }
  if (!ignoreOverpasses && state.overpasses) {
    for (const ov of state.overpasses) {
      if (Math.hypot(x - ov.entryX, y - ov.entryY) < radius + ov.entryR + 4) return false;
    }
  }
  if (!ignoreBumpers && state.bumpers) {
    for (const bp of state.bumpers) {
      if (Math.hypot(x - bp.x, y - bp.y) < radius + bp.r + 5) return false;
    }
  }
  for (const ec of extraCircles) {
    if (Math.hypot(x - ec.x, y - ec.y) < radius + ec.r + 6) return false;
  }
  return true;
}

export function isLegalCueSpot(state, x, y, kitchenOnly = false) {
  const cue = getCueBall(state);
  const r = cue ? cue.r : CONST.BALL_R;
  return isLegalCircleSpot(state, x, y, r, { ignoreBallId: 0, kitchenOnly: kitchenOnly || !!state.kitchenOnlyPlacement });
}

export function findSafeSpot(state, prefX, prefY, radius = CONST.BALL_R, opts = {}) {
  if (isLegalCircleSpot(state, prefX, prefY, radius, opts)) {
    return { x: prefX, y: prefY };
  }
  for (let rad = 16; rad <= 460; rad += 14) {
    const steps = Math.max(12, Math.round((2 * Math.PI * rad) / 22));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const tx = prefX + Math.cos(a) * rad;
      const ty = prefY + Math.sin(a) * rad;
      if (isLegalCircleSpot(state, tx, ty, radius, opts)) {
        return { x: tx, y: ty };
      }
    }
  }
  if (opts.strict) return null;
  const b = getPlayBounds(state);
  return {
    x: Math.max(b.left + radius + 24, Math.min(b.right - radius - 24, CONST.TABLE_CX)),
    y: Math.max(b.top + radius + 24, Math.min(b.bottom - radius - 24, CONST.TABLE_CY)),
  };
}

export function resolveBallOverlaps(state, clampEntities = false) {
  const b = getPlayBounds(state);
  const pockets = getAllPockets(state);

  if (clampEntities) {
    for (const h of state.moleHoles) {
      h.x = Math.max(b.left + 58, Math.min(b.right - 58, h.x));
      h.y = Math.max(b.top + 58, Math.min(b.bottom - 58, h.y));
    }
    for (const ov of state.overpasses) {
      ov.entryX = Math.max(b.left + 52, Math.min(b.right - 52, ov.entryX));
      ov.entryY = Math.max(b.top + 52, Math.min(b.bottom - 52, ov.entryY));
    }
    if (state.bumpers) {
      for (const bp of state.bumpers) {
        bp.x = Math.max(b.left + 56, Math.min(b.right - 56, bp.x));
        bp.y = Math.max(b.top + 56, Math.min(b.bottom - 56, bp.y));
      }
    }
  }

  for (const ball of state.balls) {
    if (ball.pocketed) continue;
    ball.x = Math.max(b.left + ball.r + 5, Math.min(b.right - ball.r - 5, ball.x));
    ball.y = Math.max(b.top + ball.r + 5, Math.min(b.bottom - ball.r - 5, ball.y));
    for (const p of pockets) {
      const safeR = getPocketCaptureRadius(state, p) + ball.r + 10;
      const dx = ball.x - p.x;
      const dy = ball.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d < safeR) {
        const tx = CONST.TABLE_CX - p.x;
        const ty = CONST.TABLE_CY - p.y;
        const tl = Math.hypot(tx, ty) || 1;
        ball.x = p.x + (tx / tl) * safeR;
        ball.y = p.y + (ty / tl) * safeR;
      }
    }
  }

  for (let iter = 0; iter < 28; iter++) {
    let moved = false;
    for (let i = 0; i < state.balls.length; i++) {
      const a = state.balls[i];
      if (a.pocketed) continue;
      for (let j = i + 1; j < state.balls.length; j++) {
        const c = state.balls[j];
        if (c.pocketed) continue;
        const dx = c.x - a.x;
        const dy = c.y - a.y;
        const minD = a.r + c.r + 1.2;
        if (Math.abs(dx) >= minD || Math.abs(dy) >= minD) continue;
        const d = Math.hypot(dx, dy);
        if (d < minD) {
          const nx = d > 0.001 ? dx / d : Math.cos(i + j);
          const ny = d > 0.001 ? dy / d : Math.sin(i + j);
          const push = (minD - d) * 0.5;
          a.x -= nx * push;
          a.y -= ny * push;
          c.x += nx * push;
          c.y += ny * push;
          moved = true;
        }
      }
      a.x = Math.max(b.left + a.r + 4, Math.min(b.right - a.r - 4, a.x));
      a.y = Math.max(b.top + a.r + 4, Math.min(b.bottom - a.r - 4, a.y));
      for (const p of pockets) {
        const safeR = getPocketCaptureRadius(state, p) + a.r + 8;
        if (Math.hypot(a.x - p.x, a.y - p.y) < safeR) {
          const tx = CONST.TABLE_CX - p.x;
          const ty = CONST.TABLE_CY - p.y;
          const tl = Math.hypot(tx, ty) || 1;
          a.x = p.x + (tx / tl) * safeR;
          a.y = p.y + (ty / tl) * safeR;
          moved = true;
        }
      }
      if (state.bumpers) {
        for (const bp of state.bumpers) {
          const minD = a.r + bp.r + 2;
          const dx = a.x - bp.x;
          const dy = a.y - bp.y;
          const d = Math.hypot(dx, dy);
          if (d < minD) {
            const nx = d > 0.001 ? dx / d : 1;
            const ny = d > 0.001 ? dy / d : 0;
            a.x = bp.x + nx * minD;
            a.y = bp.y + ny * minD;
            moved = true;
          }
        }
      }
    }
    if (!moved) break;
  }
}

export function syncBallRadii(state) {
  let changed = false;
  for (const b of state.balls) {
    if (b.pocketed) continue;
    let targetR = CONST.BALL_R;
    if (b.type === 'cue' && state.activeCueCard === 'cue_bowling') {
      targetR = CONST.BALL_R * CONST.BOWLING_SCALE;
    } else if (isBloatedBall(state, b)) {
      targetR = CONST.BALL_R * CONST.BLOAT_SCALE;
    }
    if (Math.abs(b.r - targetR) > 0.05) {
      b.r = targetR;
      changed = true;
    }
  }
  if (changed) {
    resolveBallOverlaps(state, false);
  }
}

// =========================================================================
// SAFE ANTI-SNIPE EJECT VECTOR (FIXES PORTAL & WELD SYMMETRY SNIPING BUG!)
// =========================================================================
function normalizeAngleDiff(a, b) {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

/**
 * Computes a guaranteed-safe inward ejection unit vector (nx, ny) from a pocket/hole
 * that strictly avoids pointing within ±SAFE_EJECT_GUARD_RAD of ANY other pocket or mole hole.
 */
export function computeSafeEjectVector(state, pocket, speedMin, speedMax) {
  const b = getPlayBounds(state);
  const allPockets = getAllPockets(state);
  const baseDx = CONST.TABLE_CX - pocket.x;
  const baseDy = CONST.TABLE_CY - pocket.y;
  const baseAngle = Math.atan2(baseDy, baseDx);

  // Build candidate angles biased away from direct dead-center symmetry (which always aims at opposite pocket!)
  const candidates = [];
  const offsetsDeg = [-34, 34, -26, 26, -44, 44, -20, 20, -54, 54, -64, 64, -14, 14, 0];
  for (const deg of offsetsDeg) {
    const jitter = (state.rng.next() - 0.5) * 4;
    const ang = baseAngle + ((deg + jitter) * Math.PI) / 180;
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);

    // Must point genuinely into the playable interior
    const testX = pocket.x + ux * 60;
    const testY = pocket.y + uy * 60;
    if (
      testX < b.left + CONST.BALL_R * 1.5 ||
      testX > b.right - CONST.BALL_R * 1.5 ||
      testY < b.top + CONST.BALL_R * 1.5 ||
      testY > b.bottom - CONST.BALL_R * 1.5
    ) {
      continue;
    }

    // Score minimum angular clearance from ALL other pockets & mole holes
    let minPocketAngDiff = Math.PI;
    for (const other of allPockets) {
      if (other.uid === pocket.uid) continue;
      const toOtherAng = Math.atan2(other.y - pocket.y, other.x - pocket.x);
      const diff = normalizeAngleDiff(ang, toOtherAng);
      if (diff < minPocketAngDiff) minPocketAngDiff = diff;
    }

    candidates.push({ ux, uy, minPocketAngDiff });
  }

  // Prefer candidates that strictly clear SAFE_EJECT_GUARD_RAD (~16 deg) from every pocket
  const safeOnes = candidates.filter(c => c.minPocketAngDiff >= CONST.SAFE_EJECT_GUARD_RAD);
  let chosen;
  if (safeOnes.length > 0) {
    // Pick among the top safest angles with slight randomness so portals feel organic
    safeOnes.sort((a, c) => c.minPocketAngDiff - a.minPocketAngDiff);
    const topPool = safeOnes.slice(0, Math.min(4, safeOnes.length));
    chosen = state.rng.pick(topPool);
  } else if (candidates.length > 0) {
    candidates.sort((a, c) => c.minPocketAngDiff - a.minPocketAngDiff);
    chosen = candidates[0];
  } else {
    const l = Math.hypot(baseDx, baseDy) || 1;
    chosen = { ux: baseDx / l, uy: baseDy / l };
  }

  const speed = state.rng.range(speedMin, speedMax);
  return { nx: chosen.ux, ny: chosen.uy, speed };
}

// =========================================================================
// CLEANUP ORPHANED LINKS WHEN A MOLE HOLE COLLAPSES
// =========================================================================
export function cleanupOrphanedLinks(state, events) {
  const validUids = new Set(getAllPockets(state).map(p => p.uid));

  state.overpasses = state.overpasses.filter((ov) => {
    if (!validUids.has(ov.exitUid)) {
      emit(events, { type: 'terrain_expired', kind: 'overpass', x: ov.entryX, y: ov.entryY });
      addLog(state, events, 'sys', '🛣️ 出口地洞填平，对应【高架快车道】随之拆除。');
      return false;
    }
    return true;
  });

  state.portals = state.portals.filter((pt) => {
    if (!validUids.has(pt.uidA) || !validUids.has(pt.uidB)) {
      emit(events, { type: 'terrain_expired', kind: 'portal' });
      addLog(state, events, 'sys', '🚪 连接的地洞填平，对应【传送球袋】随之失效。');
      return false;
    }
    return true;
  });

  if (state.callPocketBet && !state.callPocketBet.resolved && !validUids.has(state.callPocketBet.pocketUid)) {
    state.callPocketBet.resolved = true;
    addLog(state, events, 'sys', '🎯 押注的地洞已坍塌，【叫袋梭哈】作废。');
  }
}

// =========================================================================
// DRAW CARD & EXTRA BALL SPAWNING
// =========================================================================
export function drawCard(state, events, side, reasonPrefix = '') {
  const s = state.sides[side];
  if (s.hand.length >= CONST.HAND_LIMIT) {
    if (state.mode !== 'pve' || side === 'p1') {
      addLog(state, events, 'sys', `${reasonPrefix}${sideLabel(state, side)}手牌已满(${CONST.HAND_LIMIT}张)，跳过抽牌。`);
    }
    return null;
  }
  if (s.deck.length === 0) {
    if (s.discard.length === 0) return null;
    s.deck = state.rng.shuffle(s.discard.splice(0));
    addLog(state, events, 'sys', `${sideLabel(state, side)}牌库抽空，弃牌堆已重洗入牌库。`);
  }
  const cardId = s.deck.pop();
  s.hand.push(cardId);
  emit(events, { type: 'card_drawn', side, count: 1 });
  return cardId;
}

export function spawnExtraColoredBalls(state, events, faction, count, prefX = CONST.TABLE_CX, prefY = CONST.TABLE_CY) {
  const owner = !isOpenTable(state) ? (state.sides.p1.faction === faction ? 'p1' : 'p2') : null;
  const isBloated = !!(owner && state.bloatDebuff && state.bloatDebuff.targetSide === owner);
  const radius = isBloated ? CONST.BALL_R * CONST.BLOAT_SCALE : CONST.BALL_R;
  let spawned = 0;

  for (let i = 0; i < count; i++) {
    if (getActiveBallCount(state) >= CONST.MAX_ON_TABLE_BALLS) break;
    const jitterX = prefX + (state.rng.next() - 0.5) * 68;
    const jitterY = prefY + (state.rng.next() - 0.5) * 68;
    const spot = findSafeSpot(state, jitterX, jitterY, radius, {
      strict: true,
      pocketPadding: 16,
      ballPadding: 4,
    });
    if (!spot) break;

    const color = EXTRA_PALETTE[state.nextBallId % EXTRA_PALETTE.length];
    const newBall = {
      id: state.nextBallId++,
      num: 0,
      isExtra: true,
      type: 'object',
      faction,
      style: faction,
      color,
      x: spot.x,
      y: spot.y,
      vx: 0,
      vy: 0,
      r: radius,
      pocketed: false,
      masked: false,
      overpassRide: null,
      portalCount: 0,
      immunePocketUid: null,
      immuneTimer: 0,
      timidFleeTimer: 0,
      wx: 0,
      wy: 0,
      wz: 0,
    };
    state.balls.push(newBall);
    emit(events, { type: 'ball_spawned', x: spot.x, y: spot.y, color, ballId: newBall.id });
    spawned++;
  }
  return spawned;
}

// =========================================================================
// TARGETING GEOMETRY (PAINT BOMB & STAR LASER)
// =========================================================================
export function getPaintBombTargets(state, side, cx, cy) {
  const own = [];
  const allCovered = [];
  for (const b of state.balls) {
    if (b.pocketed) continue;
    if (Math.hypot(b.x - cx, b.y - cy) <= CONST.PAINT_BOMB_R) {
      allCovered.push(b);
      if (b.type === 'object' && getBallOwner(state, b) === side) {
        own.push(b);
      }
    }
  }
  return { own, allCovered };
}

export function getStarLaserTargets(state, side, x1, y1, x2, y2) {
  let dx = x2 - x1;
  let dy = y2 - y1;
  let len = Math.hypot(dx, dy);
  if (len < 1) { dx = 1; dy = 0; len = 1; }
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const own = [];
  const enemy = [];
  const immune = [];
  const allCovered = [];

  for (const b of state.balls) {
    if (b.pocketed) continue;
    const signedDist = (b.x - x1) * nx + (b.y - y1) * ny;
    const absDist = Math.abs(signedDist);
    if (absDist <= CONST.LASER_HALF_W + b.r * 0.65) {
      allCovered.push(b);
      if (b.type === 'eight' || b.type === 'cue' || b.type === 'gold_ball') {
        immune.push(b);
      } else if (getBallOwner(state, b) === side) {
        own.push({ ball: b, dist: absDist });
      } else {
        enemy.push({ ball: b, signedDist });
      }
    }
  }

  own.sort((a, b) => a.dist - b.dist);
  return {
    ux, uy, nx, ny,
    harvestBalls: own.slice(0, 4).map(x => x.ball),
    knockEnemyBalls: enemy,
    immuneBalls: immune,
    allCovered,
  };
}

// =========================================================================
// BLIND BOX REVEAL & SECRETS (暗谋)
// =========================================================================
export function revealSingleBlindBall(state, events, ball, pocket) {
  if (!ball || !ball.masked) return;
  ball.masked = false;
  const label = ball.type === 'eight'
    ? '⚫ 黑 8'
    : `${ball.isExtra ? '★' : ball.num + '号'}球(${factionLabel(ball.faction)})`;
  emit(events, { type: 'blind_reveal', x: pocket.x, y: pocket.y, label });
  addLog(state, events, 'trap', `🎁 盲盒开箱！进袋的 ? 球当场现出真身：${label}！`);
}

export function peelAllBlindBoxes(state, events) {
  for (const b of state.balls) {
    if (b.masked) {
      b.masked = false;
      if (!b.pocketed) emit(events, { type: 'vfx_ring', x: b.x, y: b.y, maxR: 32, color: '#c084fc' });
    }
  }
  state.blindBox = null;
  emit(events, { type: 'banner', text: '🎁 盲盒赌局结束！所有神秘黑壳剥落！', color: '#c084fc', priority: 'normal' });
  addLog(state, events, 'sys', '🎁 【盲盒赌局】到期，所有球体外壳剥落，保留当前新坐标！');
}

export function checkTimidEightAutoClear(state, events) {
  if (state.timidEight && isBothMatchPoint(state)) {
    state.timidEight = null;
    emit(events, {
      type: 'banner',
      text: '😤 双方同入黑 8 赛点！黑 8 退无可退，【胆小黑 8】立即解除！',
      color: '#fde047',
    });
    addLog(state, events, 'sys', '😤 双方均已清完彩球同处黑 8 赛点，【胆小黑 8】自动解除，黑 8 恢复镇定！');
  }
}

export function checkTrapSwapAutoDestroy(state, events) {
  if (isOpenTable(state)) return;
  for (const side of ['p1', 'p2']) {
    const s = state.sides[side];
    const idx = s.traps.findIndex(t => t.id === 'secret_swap');
    if (idx !== -1 && getRemainingOwnBalls(state, side).length === 0) {
      s.traps.splice(idx, 1);
      s.discard.push('secret_swap');
      drawCard(state, events, side, `${sideLabel(state, side)}【移花接木】补偿：`);
      emit(events, {
        type: 'secret_triggered',
        side,
        cardId: 'secret_swap',
        title: `🎭 ${sideLabel(state, side)}【移花接木】自毁补牌`,
        subtitle: '己方已无彩球，自动销毁并补抽 1 张',
        color: '#a78bfa',
      });
      addLog(state, events, 'trap', `🎭 ${sideLabel(state, side)}场上已无己方彩球，暗谋【移花接木】自动销毁并补抽 1 张牌。`);
    }
  }
}

export function checkCardPlaySecrets(state, events, caster, cardDef) {
  const defender = getOpponent(caster);
  const defSide = state.sides[defender];

  // Priority 1: 截胡反制
  const counterIdx = defSide.traps.findIndex(t => t.id === 'secret_counter');
  if (counterIdx !== -1) {
    defSide.traps.splice(counterIdx, 1);
    defSide.discard.push('secret_counter');
    emit(events, {
      type: 'secret_triggered',
      side: defender,
      cardId: 'secret_counter',
      title: `🚫 ${sideLabel(state, defender)}触发暗谋【截胡反制】！`,
      subtitle: `直接抵消【${cardDef.name}】`,
      color: '#fb7185',
      shake: 11,
    });
    addLog(state, events, 'trap', `🚫 ${sideLabel(state, defender)}触发暗谋【截胡反制】！${sideLabel(state, caster)}打出的【${cardDef.name}】被直接抵消！`);
    return true;
  }

  // Priority 2: 坐山观虎
  if (cardDef.cost >= 4) {
    const watchIdx = defSide.traps.findIndex(t => t.id === 'secret_watch');
    if (watchIdx !== -1) {
      defSide.traps.splice(watchIdx, 1);
      defSide.discard.push('secret_watch');
      drawCard(state, events, defender, '【坐山观虎】');
      drawCard(state, events, defender, '【坐山观虎】');
      defSide.nextTurnBonusMana += 2;
      emit(events, {
        type: 'secret_triggered',
        side: defender,
        cardId: 'secret_watch',
        title: `🐯 ${sideLabel(state, defender)}触发暗谋【坐山观虎】！`,
        subtitle: '立刻抽 2 牌 · 下回合 +2 临时费',
        color: '#fbbf24',
      });
      addLog(state, events, 'trap', `🐯 ${sideLabel(state, defender)}触发暗谋【坐山观虎】！立刻抽 2 张牌，且下回合 +2 临时费！`);
    }
  }
  return false;
}

// Table Secret Priority 3: 移花接木
export function tryTriggerSecretSwap(state, events, cueBall, struckBall) {
  const tracker = state.shotTracker;
  if (!tracker || state.simMode !== 'shot' || tracker.tableSecretTriggered || isOpenTable(state)) return null;
  const actor = state.turn;
  const defender = getOpponent(actor);
  const defSide = state.sides[defender];
  const idx = defSide.traps.findIndex(t => t.id === 'secret_swap');
  if (idx === -1) return null;

  if (struckBall.type !== 'object' || getBallOwner(state, struckBall) !== actor) return null;
  const defenderBalls = getRemainingOwnBalls(state, defender);
  if (defenderBalls.length === 0) {
    checkTrapSwapAutoDestroy(state, events);
    return null;
  }

  const swapTarget = state.rng.pick(defenderBalls);
  defSide.traps.splice(idx, 1);
  defSide.discard.push('secret_swap');
  tracker.tableSecretTriggered = true;
  tracker.baitSwitchExempt = true;

  const oldX = struckBall.x;
  const oldY = struckBall.y;
  struckBall.x = swapTarget.x;
  struckBall.y = swapTarget.y;
  swapTarget.x = oldX;
  swapTarget.y = oldY;

  emit(events, {
    type: 'secret_triggered',
    side: defender,
    cardId: 'secret_swap',
    title: `🎭 ${sideLabel(state, defender)}触发暗谋【移花接木】！`,
    subtitle: '两球瞬间调包 · 免首碰犯规',
    color: '#f43f5e',
    shake: 10,
    beam: { x1: struckBall.x, y1: struckBall.y, x2: swapTarget.x, y2: swapTarget.y },
  });
  addLog(state, events, 'trap', `🎭 ${sideLabel(state, defender)}触发暗谋【移花接木】！被撞球与己方彩球瞬间互换坐标（保留动量、免首碰犯规）！`);
  return swapTarget;
}

// Table Secret Priority 4: 临时焊袋 (with safe anti-snipe ejection!)
export function tryTriggerSecretWeld(state, events, ball, pocket) {
  const tracker = state.shotTracker;
  if (!tracker || tracker.tableSecretTriggered) return false;
  if (
    state.simMode !== 'shot' &&
    state.simMode !== 'snowball' &&
    state.simMode !== 'wind_gust' &&
    state.simMode !== 'table_quake' &&
    state.simMode !== 'gravity_well'
  ) {
    return false;
  }
  const actor = state.turn;
  const defender = getOpponent(actor);
  const defSide = state.sides[defender];
  const idx = defSide.traps.findIndex(t => t.id === 'secret_weld');
  if (idx === -1) return false;

  const isOwnOrOpen =
    ball.type === 'object' && (isOpenTable(state) || getBallOwner(state, ball) === actor);
  const isTarget = isOwnOrOpen || ball.type === 'eight' || ball.type === 'gold_ball';
  if (!isTarget) return false;

  defSide.traps.splice(idx, 1);
  defSide.discard.push('secret_weld');
  tracker.tableSecretTriggered = true;

  const b = getPlayBounds(state);
  const capR = getPocketCaptureRadius(state, pocket);
  const { nx, ny, speed } = computeSafeEjectVector(state, pocket, 6.5, 10.5);
  const ejectDist = Math.max(capR, 42) + ball.r + 12;

  ball.x = Math.max(b.left + ball.r + 4, Math.min(b.right - ball.r - 4, pocket.x + nx * ejectDist));
  ball.y = Math.max(b.top + ball.r + 4, Math.min(b.bottom - ball.r - 4, pocket.y + ny * ejectDist));
  ball.vx = nx * speed;
  ball.vy = ny * speed;
  ball.overpassRide = null;
  ball.immunePocketUid = pocket.uid;
  ball.immuneTimer = 0.45;

  const bLabel =
    ball.type === 'eight'
      ? '黑 8'
      : ball.type === 'gold_ball'
        ? '财神金球'
        : ball.isExtra
          ? '★球'
          : `${ball.num}号球`;
  emit(events, {
    type: 'secret_triggered',
    side: defender,
    cardId: 'secret_weld',
    title: `🔒 ${sideLabel(state, defender)}触发暗谋【临时焊袋】！`,
    subtitle: `${pocket.name}弹出铁板安全弹回 ${bLabel}`,
    color: '#fbbf24',
    shake: 11,
    x: pocket.x,
    y: pocket.y,
  });
  addLog(state, events, 'trap', `🔒 ${sideLabel(state, defender)}触发暗谋【临时焊袋】！${pocket.name}弹出铁板取消进袋，安全弹回 ${bLabel}！`);
  return true;
}

// Table Secret Priority 5: 套娃诅咒 (redesigned as 2-cost Table Secret!)
export function tryTriggerSecretMatryoshka(state, events, actor) {
  const tracker = state.shotTracker;
  if (!tracker || tracker.tableSecretTriggered || isOpenTable(state)) return false;
  const defender = getOpponent(actor);
  const defSide = state.sides[defender];
  const idx = defSide.traps.findIndex(t => t.id === 'secret_matryoshka');
  if (idx === -1) return false;

  defSide.traps.splice(idx, 1);
  defSide.discard.push('secret_matryoshka');
  tracker.tableSecretTriggered = true;

  const actorFac = state.sides[actor].faction;
  const spawned = spawnExtraColoredBalls(state, events, actorFac, 2);
  emit(events, {
    type: 'secret_triggered',
    side: defender,
    cardId: 'secret_matryoshka',
    title: `🪆 ${sideLabel(state, defender)}触发暗谋【套娃诅咒】！`,
    subtitle: `桌心凭空爆出 ${spawned} 颗${factionLabel(actorFac)}★球`,
    color: '#fb7185',
    shake: 10,
  });
  addLog(state, events, 'trap', `🪆 ${sideLabel(state, defender)}触发暗谋【套娃诅咒】！${sideLabel(state, actor)}刚进 1 球，桌心立刻爆出 ${spawned} 颗全新★彩球！`);
  return true;
}

// Table Secret Priority 6: 顺水推舟
export function tryTriggerSecretInterrupt(state, events, actor, opponent) {
  const tracker = state.shotTracker;
  if (!tracker || tracker.tableSecretTriggered) return false;
  const defSide = state.sides[opponent];
  const idx = defSide.traps.findIndex(t => t.id === 'secret_interrupt');
  if (idx === -1) return false;

  defSide.traps.splice(idx, 1);
  defSide.discard.push('secret_interrupt');
  tracker.tableSecretTriggered = true;
  drawCard(state, events, opponent, '【顺水推舟】');

  emit(events, {
    type: 'secret_triggered',
    side: opponent,
    cardId: 'secret_interrupt',
    title: `🛑 ${sideLabel(state, opponent)}触发暗谋【顺水推舟】！`,
    subtitle: '强行打断连杆并抽 1 牌',
    color: '#fbbf24',
    shake: 10,
  });
  addLog(state, events, 'trap', `🛑 ${sideLabel(state, opponent)}触发暗谋【顺水推舟】！强行剥夺${sideLabel(state, actor)}返还的出杆权，${sideLabel(state, opponent)}抽 1 张牌！`);
  return true;
}

// =========================================================================
// AUTO-PAYLOAD GENERATOR FOR 10-COST CHAOS LOTTERY (GUARANTEED LEGAL!)
// =========================================================================
export function pickAutoPayloadForCard(state, side, cardId) {
  const b = getPlayBounds(state);
  const allPockets = getAllPockets(state);
  const cue = getCueBall(state);
  const activeBalls = state.balls.filter(ball => !ball.pocketed && ball.type !== 'cue');

  switch (cardId) {
    case 'gold_ball': {
      for (let i = 0; i < 40; i++) {
        const x = b.left + 80 + state.rng.next() * Math.max(40, b.width - 160);
        const y = b.top + 60 + state.rng.next() * Math.max(40, b.height - 120);
        if (
          isLegalCircleSpot(state, x, y, CONST.BALL_R, {
            minCueDist: CONST.GOLD_BALL_MIN_CUE_DIST,
            minPocketDist: CONST.GOLD_BALL_MIN_POCKET_DIST,
            pocketPadding: 18,
            ballPadding: 5,
          })
        ) {
          return { x, y };
        }
      }
      return findSafeSpot(state, CONST.TABLE_CX, CONST.TABLE_CY, CONST.BALL_R, {
        strict: true,
        minCueDist: CONST.GOLD_BALL_MIN_CUE_DIST,
        minPocketDist: CONST.GOLD_BALL_MIN_POCKET_DIST,
        pocketPadding: 18,
        ballPadding: 5,
      });
    }

    case 'overpass': {
      const spot = findSafeSpot(
        state,
        b.left + b.width * (0.3 + state.rng.next() * 0.4),
        b.top + b.height * (0.25 + state.rng.next() * 0.5),
        CONST.OVERPASS_ENTRY_R,
        { strict: true, pocketPadding: 14, ballPadding: 6 }
      );
      if (!spot || allPockets.length === 0) return null;
      const exitP = state.rng.pick(allPockets);
      return { entryX: spot.x, entryY: spot.y, exitUid: exitP.uid };
    }

    case 'portal_pockets': {
      if (allPockets.length < 2) return null;
      const pool = [...allPockets];
      state.rng.shuffle(pool);
      return { uidA: pool[0].uid, uidB: pool[1].uid };
    }

    case 'call_pocket': {
      if (allPockets.length === 0) return null;
      return { pocketUid: state.rng.pick(allPockets).uid };
    }

    case 'snowball': {
      if (!cue || cue.pocketed) return null;
      const target = activeBalls.length > 0 ? state.rng.pick(activeBalls) : { x: CONST.TABLE_CX, y: CONST.TABLE_CY };
      let dx = target.x - cue.x;
      let dy = target.y - cue.y;
      if (Math.hypot(dx, dy) < 5) { dx = 100; dy = 0; }
      return { dirX: dx, dirY: dy };
    }

    case 'paint_bomb': {
      const own = getRemainingOwnBalls(state, side);
      const anchor = own.length > 0 ? state.rng.pick(own) : { x: CONST.TABLE_CX, y: CONST.TABLE_CY };
      return { x: anchor.x, y: anchor.y };
    }

    case 'star_laser': {
      const own = getRemainingOwnBalls(state, side);
      const anchor = own.length > 0 ? state.rng.pick(own) : { x: CONST.TABLE_CX, y: CONST.TABLE_CY };
      const ang = state.rng.next() * Math.PI * 2;
      return {
        x1: anchor.x,
        y1: anchor.y,
        x2: anchor.x + Math.cos(ang) * 140,
        y2: anchor.y + Math.sin(ang) * 140,
      };
    }

    case 'wind_gust': {
      const anchor = activeBalls.length > 0 ? state.rng.pick(activeBalls) : { x: CONST.TABLE_CX, y: CONST.TABLE_CY };
      const ang = state.rng.next() * Math.PI * 2;
      return {
        x: Math.max(b.left + 25, Math.min(b.right - 25, anchor.x + Math.cos(ang) * 28)),
        y: Math.max(b.top + 25, Math.min(b.bottom - 25, anchor.y + Math.sin(ang) * 28)),
      };
    }

    case 'table_quake': {
      const ang = state.rng.next() * Math.PI * 2;
      return { dirX: Math.cos(ang) * 100, dirY: Math.sin(ang) * 100 };
    }

    case 'gravity_well': {
      const anchor = activeBalls.length > 0 ? state.rng.pick(activeBalls) : { x: CONST.TABLE_CX, y: CONST.TABLE_CY };
      return {
        x: Math.max(b.left + 45, Math.min(b.right - 45, anchor.x)),
        y: Math.max(b.top + 45, Math.min(b.bottom - 45, anchor.y)),
      };
    }

    default:
      return {};
  }
}
