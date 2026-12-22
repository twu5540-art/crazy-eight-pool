(() => {
  'use strict';

  const RB = (window.RB = window.RB || {});
  const C = RB.CONST;

  // =========================================================================
  // SPEED CLAMP & SPOT VALIDATION
  // =========================================================================
  RB.clampBallSpeed = function (b) {
    const sp = Math.hypot(b.vx, b.vy);
    if (sp > C.MAX_BALL_SPEED) {
      const k = C.MAX_BALL_SPEED / sp;
      b.vx *= k;
      b.vy *= k;
    }
  };

  RB.isLegalCircleSpot = function (x, y, radius, opts = {}) {
    const {
      ignoreBallId = -1,
      pocketPadding = 10,
      ballPadding = 3.5,
      ignoreChip = false,
      ignoreOverpasses = false,
      extraCircles = [],
    } = opts;
    const b = RB.getPlayBounds();
    if (x < b.left + radius + 6 || x > b.right - radius - 6) return false;
    if (y < b.top + radius + 6 || y > b.bottom - radius - 6) return false;

    for (const p of RB.getAllPockets()) {
      const cr = RB.getPocketCaptureRadius(p);
      if (Math.hypot(x - p.x, y - p.y) < cr + radius + pocketPadding) return false;
    }
    for (const ball of RB.state.balls) {
      if (ball.pocketed || ball.id === ignoreBallId) continue;
      if (Math.hypot(x - ball.x, y - ball.y) < radius + ball.r + ballPadding) return false;
    }
    if (!ignoreChip && RB.state.goldChip) {
      if (Math.hypot(x - RB.state.goldChip.x, y - RB.state.goldChip.y) < radius + RB.state.goldChip.r + 4) return false;
    }
    if (!ignoreOverpasses && RB.state.overpasses) {
      for (const ov of RB.state.overpasses) {
        if (Math.hypot(x - ov.entryX, y - ov.entryY) < radius + ov.entryR + 4) return false;
      }
    }
    for (const ec of extraCircles) {
      if (Math.hypot(x - ec.x, y - ec.y) < radius + ec.r + 6) return false;
    }
    return true;
  };

  RB.isLegalCueSpot = function (x, y) {
    const cue = RB.getCueBall();
    const r = cue ? cue.r : C.BALL_R;
    return RB.isLegalCircleSpot(x, y, r, { ignoreBallId: 0 });
  };

  RB.findSafeSpot = function (prefX, prefY, radius = C.BALL_R, opts = {}) {
    if (RB.isLegalCircleSpot(prefX, prefY, radius, opts)) return { x: prefX, y: prefY };
    for (let rad = 16; rad <= 420; rad += 14) {
      const steps = Math.max(12, Math.round((2 * Math.PI * rad) / 22));
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const tx = prefX + Math.cos(a) * rad;
        const ty = prefY + Math.sin(a) * rad;
        if (RB.isLegalCircleSpot(tx, ty, radius, opts)) return { x: tx, y: ty };
      }
    }
    if (opts.strict) return null;
    const b = RB.getPlayBounds();
    return {
      x: Math.max(b.left + radius + 24, Math.min(b.right - radius - 24, C.TABLE_CX)),
      y: Math.max(b.top + radius + 24, Math.min(b.bottom - radius - 24, C.TABLE_CY)),
    };
  };

  RB.resolveBallOverlaps = function (clampEntities = false) {
    const st = RB.state;
    const b = RB.getPlayBounds();
    const pockets = RB.getAllPockets();

    if (clampEntities) {
      if (st.goldChip) {
        st.goldChip.x = Math.max(b.left + 44, Math.min(b.right - 44, st.goldChip.x));
        st.goldChip.y = Math.max(b.top + 44, Math.min(b.bottom - 44, st.goldChip.y));
      }
      for (const h of st.moleHoles) {
        h.x = Math.max(b.left + 58, Math.min(b.right - 58, h.x));
        h.y = Math.max(b.top + 58, Math.min(b.bottom - 58, h.y));
      }
      for (const ov of st.overpasses) {
        ov.entryX = Math.max(b.left + 52, Math.min(b.right - 52, ov.entryX));
        ov.entryY = Math.max(b.top + 52, Math.min(b.bottom - 52, ov.entryY));
      }
    }

    for (const ball of st.balls) {
      if (ball.pocketed) continue;
      ball.x = Math.max(b.left + ball.r + 5, Math.min(b.right - ball.r - 5, ball.x));
      ball.y = Math.max(b.top + ball.r + 5, Math.min(b.bottom - ball.r - 5, ball.y));
      for (const p of pockets) {
        const safeR = RB.getPocketCaptureRadius(p) + ball.r + 10;
        const dx = ball.x - p.x, dy = ball.y - p.y;
        const d = Math.hypot(dx, dy);
        if (d < safeR) {
          const tx = C.TABLE_CX - p.x, ty = C.TABLE_CY - p.y;
          const tl = Math.hypot(tx, ty) || 1;
          ball.x = p.x + (tx / tl) * safeR;
          ball.y = p.y + (ty / tl) * safeR;
        }
      }
    }

    for (let iter = 0; iter < 28; iter++) {
      let moved = false;
      for (let i = 0; i < st.balls.length; i++) {
        const a = st.balls[i];
        if (a.pocketed) continue;
        for (let j = i + 1; j < st.balls.length; j++) {
          const c = st.balls[j];
          if (c.pocketed) continue;
          const dx = c.x - a.x, dy = c.y - a.y;
          const d = Math.hypot(dx, dy);
          const minD = a.r + c.r + 1.2;
          if (d < minD) {
            const nx = d > 0.001 ? dx / d : Math.cos(i + j);
            const ny = d > 0.001 ? dy / d : Math.sin(i + j);
            const push = (minD - d) * 0.5;
            a.x -= nx * push; a.y -= ny * push;
            c.x += nx * push; c.y += ny * push;
            moved = true;
          }
        }
        a.x = Math.max(b.left + a.r + 4, Math.min(b.right - a.r - 4, a.x));
        a.y = Math.max(b.top + a.r + 4, Math.min(b.bottom - a.r - 4, a.y));
        for (const p of pockets) {
          const safeR = RB.getPocketCaptureRadius(p) + a.r + 8;
          if (Math.hypot(a.x - p.x, a.y - p.y) < safeR) {
            const tx = C.TABLE_CX - p.x, ty = C.TABLE_CY - p.y;
            const tl = Math.hypot(tx, ty) || 1;
            a.x = p.x + (tx / tl) * safeR;
            a.y = p.y + (ty / tl) * safeR;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
  };

  // =========================================================================
  // FULL AIMING RAYCAST (ALWAYS FULL ASSIST — ZERO STREAK DEGRADATION)
  // =========================================================================
  RB.computeAimRaycast = function (cue, dirX, dirY) {
    const r = cue.r;
    const b = RB.getPlayBounds();
    let bestT = Infinity, hitType = 'rail', hitBall = null, hitNx = 0, hitNy = 0;

    if (dirX < -1e-6) {
      const t = (b.left + r - cue.x) / dirX;
      if (t > 0 && t < bestT) { bestT = t; hitType = 'rail'; hitNx = 1; hitNy = 0; }
    } else if (dirX > 1e-6) {
      const t = (b.right - r - cue.x) / dirX;
      if (t > 0 && t < bestT) { bestT = t; hitType = 'rail'; hitNx = -1; hitNy = 0; }
    }
    if (dirY < -1e-6) {
      const t = (b.top + r - cue.y) / dirY;
      if (t > 0 && t < bestT) { bestT = t; hitType = 'rail'; hitNx = 0; hitNy = 1; }
    } else if (dirY > 1e-6) {
      const t = (b.bottom - r - cue.y) / dirY;
      if (t > 0 && t < bestT) { bestT = t; hitType = 'rail'; hitNx = 0; hitNy = -1; }
    }

    for (const ball of RB.state.balls) {
      if (ball.pocketed || ball.type === 'cue') continue;
      const ocX = ball.x - cue.x, ocY = ball.y - cue.y;
      const proj = ocX * dirX + ocY * dirY;
      if (proj <= 0) continue;
      const perpSq = (ocX * ocX + ocY * ocY) - proj * proj;
      const sumR = r + ball.r;
      if (perpSq >= sumR * sumR) continue;
      const t = proj - Math.sqrt(sumR * sumR - perpSq);
      if (t > 0 && t < bestT) {
        bestT = t; hitType = 'ball'; hitBall = ball;
        const gx = cue.x + dirX * t, gy = cue.y + dirY * t;
        const dx = ball.x - gx, dy = ball.y - gy;
        const l = Math.hypot(dx, dy) || 1;
        hitNx = dx / l; hitNy = dy / l;
      }
    }

    return {
      ghostX: cue.x + dirX * bestT,
      ghostY: cue.y + dirY * bestT,
      hitType, hitBall, hitNx, hitNy,
    };
  };

  // =========================================================================
  // PORTAL, BLOAT BOUNCE, BLIND REVEAL, WELD & POCKETING
  // =========================================================================
  function tryPortalTeleport(ball, pocket) {
    const st = RB.state;
    if (!st.portals || st.portals.length === 0) return false;
    if ((ball.portalCount || 0) >= 2) return false;

    for (const portal of st.portals) {
      let destUid = null;
      if (portal.uidA === pocket.uid) destUid = portal.uidB;
      else if (portal.uidB === pocket.uid) destUid = portal.uidA;
      if (!destUid) continue;

      const destP = RB.findPocketByUid(destUid);
      if (!destP) continue;

      const b = RB.getPlayBounds();
      const dx = C.TABLE_CX - destP.x, dy = C.TABLE_CY - destP.y;
      const dl = Math.hypot(dx, dy) || 1;
      const nx = dx / dl, ny = dy / dl;
      const ejectDist = RB.getPocketCaptureRadius(destP) + ball.r + 8;

      const oldX = pocket.x, oldY = pocket.y;
      ball.x = Math.max(b.left + ball.r + 3, Math.min(b.right - ball.r - 3, destP.x + nx * ejectDist));
      ball.y = Math.max(b.top + ball.r + 3, Math.min(b.bottom - ball.r - 3, destP.y + ny * ejectDist));

      const curSpeed = Math.hypot(ball.vx, ball.vy);
      const launchSpeed = Math.min(C.MAX_BALL_SPEED, Math.max(14.5, curSpeed * 1.4));
      ball.vx = nx * launchSpeed;
      ball.vy = ny * launchSpeed;
      ball.portalCount = (ball.portalCount || 0) + 1;
      ball.immunePocketUid = destP.uid;
      ball.immuneTimer = 0.28;
      ball.overpassRide = null;

      RB.SFX.playPortal();
      RB.spawnBeamVFX(oldX, oldY, destP.x, destP.y, '#22d3ee', 0.65);
      RB.spawnRingVFX(oldX, oldY, 46, '#22d3ee', 4, 0.45);
      RB.spawnRingVFX(destP.x, destP.y, 58, '#e879f9', 5, 0.55);
      RB.spawnSparks(destP.x, destP.y, '#38bdf8', 16);
      RB.addLog('sys', `🚪 传送球袋激活！球从 ${pocket.name} 1.4倍超速喷出 ${destP.name}！`);
      return true;
    }
    return false;
  }

  function bounceOversizedFromPocket(ball, pocket, labelText) {
    const b = RB.getPlayBounds();
    const capR = RB.getPocketCaptureRadius(pocket);
    let dx = ball.x - pocket.x, dy = ball.y - pocket.y;
    let d = Math.hypot(dx, dy);
    if (d < 1) {
      dx = C.TABLE_CX - pocket.x;
      dy = C.TABLE_CY - pocket.y;
      d = Math.hypot(dx, dy) || 1;
    }
    const nx = dx / d, ny = dy / d;
    const ejectDist = capR + ball.r + 4;
    ball.x = Math.max(b.left + ball.r + 2, Math.min(b.right - ball.r - 2, pocket.x + nx * ejectDist));
    ball.y = Math.max(b.top + ball.r + 2, Math.min(b.bottom - ball.r - 2, pocket.y + ny * ejectDist));

    const curSp = Math.hypot(ball.vx, ball.vy);
    const bounceSp = Math.min(C.MAX_BALL_SPEED * 0.72, Math.max(curSp * 0.78, 6.2));
    ball.vx = nx * bounceSp;
    ball.vy = ny * bounceSp;
    ball.immunePocketUid = pocket.uid;
    ball.immuneTimer = 0.22;
    ball.overpassRide = null;

    RB.SFX.playRail(true);
    RB.spawnRingVFX(pocket.x, pocket.y, capR + 18, '#fbbf24', 3.5, 0.4);
    RB.spawnFloatText(pocket.x, pocket.y - 16, labelText, '#fde047');
  }

  RB.processPocketEntry = function (ball, pocket) {
    const st = RB.state;
    const tracker = st.shotTracker;

    // 1. Laser knockback strictly protects cue ball & Black 8
    if (st.simMode === 'laser_knockback' && (ball.type === 'eight' || ball.type === 'cue')) {
      bounceOversizedFromPocket(ball, pocket, '激光保护!');
      return;
    }

    // 2. Portal Pocket teleport (takes priority over pocketing, max 2 times/ball/shot)
    if (tryPortalTeleport(ball, pocket)) {
      return;
    }

    // 3. Oversized check (Giant Bowling Ball / Bloated enemy balls bounce off normal pockets & holes!)
    if (!st.blackHolePartyTurn) {
      if (ball.type === 'cue' && st.activeCueCard === 'cue_bowling') {
        bounceOversizedFromPocket(ball, pocket, '保龄球太大!');
        return;
      }
      if (RB.isBloatedBall(ball)) {
        bounceOversizedFromPocket(ball, pocket, '太胖卡住!');
        return;
      }
    }

    // 4. Blind Box redline: reveal true identity FIRST upon pocket entry!
    if (RB.isMaskedBall(ball)) {
      RB.revealSingleBlindBall(ball, pocket);
    }

    // 5. Table Secret: 临时焊袋 (checks real identity after blind reveal!)
    if (RB.tryTriggerSecretWeld(ball, pocket)) {
      return;
    }

    // 6. Legally pocket the ball!
    ball.pocketed = true;
    ball.vx = 0;
    ball.vy = 0;
    ball.overpassRide = null;
    RB.SFX.playPocket();
    RB.spawnRingVFX(pocket.x, pocket.y, 40, ball.type === 'cue' ? '#ef4444' : '#34d399', 3.5, 0.48);
    RB.spawnSparks(pocket.x, pocket.y, ball.color || '#ffffff', 16);

    if (ball.type === 'cue') {
      tracker.cueScratched = true;
      RB.addLog('foul', `💦 白球落入 ${pocket.name}（洗袋）！`);
    } else {
      tracker.pocketedBalls.push({ ball, pocketUid: pocket.uid, pocketName: pocket.name });
      const owner = RB.getBallOwner(ball);
      const label = ball.type === 'eight'
        ? '⚫ 黑 8'
        : `${ball.isExtra ? '★' : ball.num + '号'}球(${RB.factionLabel(ball.faction)})`;
      RB.addLog(owner === 'p1' ? 'p1' : (owner === 'p2' ? 'p2' : 'trap'), `🕳️ ${label} 落入 ${pocket.name}！`);

      // Own colored ball pocketed by current actor:
      if (ball.type === 'object' && owner === st.turn) {
        // Clear any pending Loan Shark debts from earlier this turn
        if (st.loanSharkDebts && st.loanSharkDebts.length > 0) {
          let cleared = 0;
          for (const d of st.loanSharkDebts) {
            if (!d.cleared) { d.cleared = true; cleared++; }
          }
          if (cleared > 0) {
            RB.addLog(st.turn, `💸 【高利贷】还款成功！进袋己方球免除债主塞球惩罚！`);
          }
        }

        // Check Call Pocket (叫袋梭哈) immediate jackpot!
        if (st.simMode === 'shot' && st.callPocketBet && !st.callPocketBet.resolved && st.callPocketBet.pocketUid === pocket.uid) {
          st.callPocketBet.resolved = true;
          st.callPocketBet.won = true;
          const actorSide = st.sides[st.turn];
          actorSide.mana += 5;
          RB.drawCard(st.turn, '【叫袋梭哈】');
          RB.drawCard(st.turn, '【叫袋梭哈】');
          RB.SFX.playCoin();
          RB.spawnBannerVFX(`🎯 叫袋梭哈命中 ${pocket.name}！+5临时费 +2牌！`, '#fbbf24');
          RB.addLog(st.turn, `🎯 ${RB.sideLabel(st.turn)}【叫袋梭哈】神准命中 ${pocket.name}！立刻 +5 临时费并抽 2 张牌！`);
        }

        // Check Matryoshka Curse (套娃诅咒): opponent pockets their own ball -> spawn 2 new balls of their faction!
        if (st.matryoshkaCurse && st.matryoshkaCurse.targetSide === st.turn) {
          const spawned = RB.spawnExtraColoredBalls(st.sides[st.turn].faction, 2);
          if (spawned > 0) {
            RB.SFX.playInflate();
            RB.spawnBannerVFX(`🪆 套娃诅咒触发！桌心爆出 ${spawned} 颗${RB.factionLabel(st.sides[st.turn].faction)}球！`, '#fb7185');
            RB.addLog('trap', `🪆 【套娃诅咒】触发！${RB.sideLabel(st.turn)}刚进 1 球，桌心立刻爆出 ${spawned} 颗全新★彩球！`);
          }
        }
      }

      RB.checkTrapSwapAutoDestroy();
    }
    RB.updateUI();
  };

  // =========================================================================
  // TIMID BLACK 8 STEERING (HARD ANTI-SUICIDE POCKET/HOLE AVOIDANCE)
  // =========================================================================
  function applyTimidEightForce(eightBall, subScale, pockets, bounds) {
    const st = RB.state;
    if (!st.timidEight || st.timidEight.roundsLeft <= 0) return;
    if (!eightBall || eightBall.pocketed || eightBall.overpassRide) return;

    let threatX = 0, threatY = 0, hasThreat = false;

    for (const other of st.balls) {
      if (other.pocketed || other.id === eightBall.id || other.overpassRide) continue;
      const otherSp = Math.hypot(other.vx, other.vy);
      if (otherSp < 0.35) continue;
      const dx = eightBall.x - other.x, dy = eightBall.y - other.y;
      const d = Math.hypot(dx, dy);
      if (d > 1 && d < C.TIMID_SENSE_R) {
        const w = (1 - d / C.TIMID_SENSE_R) * (0.65 + Math.min(1.2, otherSp / 16));
        threatX += (dx / d) * w;
        threatY += (dy / d) * w;
        hasThreat = true;
      }
    }
    if (st.snowball && st.snowball.active) {
      const sb = st.snowball;
      const dx = eightBall.x - sb.x, dy = eightBall.y - sb.y;
      const d = Math.hypot(dx, dy);
      if (d > 1 && d < C.TIMID_SENSE_R + sb.r) {
        const w = (1 - d / (C.TIMID_SENSE_R + sb.r)) * 1.6;
        threatX += (dx / d) * w;
        threatY += (dy / d) * w;
        hasThreat = true;
      }
    }

    if (!hasThreat) {
      // If Black 8 is still coasting from its own fleeing impulse, strictly prevent self-suicide into any pocket/hole!
      if ((eightBall.timidFleeTimer || 0) > 0) {
        for (const p of pockets) {
          const dx = p.x - eightBall.x, dy = p.y - eightBall.y;
          const d = Math.hypot(dx, dy);
          const guardR = RB.getPocketCaptureRadius(p) + 92;
          if (d < guardR && d > 0.1) {
            const toPx = dx / d, toPy = dy / d;
            const vToward = eightBall.vx * toPx + eightBall.vy * toPy;
            if (vToward > 0) {
              eightBall.vx -= toPx * vToward * 1.45;
              eightBall.vy -= toPy * vToward * 1.45;
              const cx = C.TABLE_CX - eightBall.x, cy = C.TABLE_CY - eightBall.y;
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

    // Normalize fleeing direction and add strong repulsion from all pockets/holes & rails
    let fx = threatX, fy = threatY;
    const fl = Math.hypot(fx, fy) || 1;
    fx /= fl; fy /= fl;

    // Rail margin repulsion
    const margin = 58;
    if (eightBall.x < bounds.left + margin) fx += (bounds.left + margin - eightBall.x) / margin * 1.3;
    if (eightBall.x > bounds.right - margin) fx -= (eightBall.x - (bounds.right - margin)) / margin * 1.3;
    if (eightBall.y < bounds.top + margin) fy += (bounds.top + margin - eightBall.y) / margin * 1.3;
    if (eightBall.y > bounds.bottom - margin) fy -= (eightBall.y - (bounds.bottom - margin)) / margin * 1.3;

    // Hard pocket/hole repulsion + inward component projection (NEVER suicide!)
    for (const p of pockets) {
      const dx = eightBall.x - p.x, dy = eightBall.y - p.y;
      const d = Math.hypot(dx, dy);
      const dangerR = RB.getPocketCaptureRadius(p) + 115;
      if (d < dangerR && d > 0.1) {
        const awayX = dx / d, awayY = dy / d;
        const urgency = Math.pow(1 - d / dangerR, 1.4) * 3.8;
        fx += awayX * urgency;
        fy += awayY * urgency;
        // Project out any fleeing component pointing toward the pocket
        const towardDot = fx * (-awayX) + fy * (-awayY);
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

      // Secondary hard check: never let timid steering push velocity into a close pocket!
      for (const p of pockets) {
        const dx = p.x - eightBall.x, dy = p.y - eightBall.y;
        const d = Math.hypot(dx, dy);
        const guardR = RB.getPocketCaptureRadius(p) + 75;
        if (d < guardR && d > 0.1) {
          const toPx = dx / d, toPy = dy / d;
          const vToward = nvx * toPx + nvy * toPy;
          if (vToward > 0) {
            // Deflect away toward table center
            nvx -= toPx * vToward * 1.35;
            nvy -= toPy * vToward * 1.35;
          }
        }
      }

      eightBall.vx = nvx;
      eightBall.vy = nvy;
      // Cap timid self-run speed so it stays lively and fair
      const sp = Math.hypot(eightBall.vx, eightBall.vy);
      if (sp > 16) {
        eightBall.vx *= 16 / sp;
        eightBall.vy *= 16 / sp;
      }
    }
  }

  // =========================================================================
  // MAIN SUB-STEPPED 2D PHYSICS SIMULATION
  // =========================================================================
  let lastClackTime = 0;

  RB.stepPhysics = function (dtSec) {
    const st = RB.state;
    const tracker = st.shotTracker;
    tracker.simElapsed += dtSec;

    const frameScale = Math.min(1.5, dtSec * 60);
    const balls = st.balls;
    const bounds = RB.getPlayBounds();
    const pockets = RB.getAllPockets();
    const isLaserSim = st.simMode === 'laser_knockback';
    const isSnowSim = st.simMode === 'snowball';

    // Adaptive substeps for zero high-speed tunneling
    let maxSpeed = 0;
    for (const b of balls) {
      if (b.pocketed || b.overpassRide) continue;
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > maxSpeed) maxSpeed = sp;
    }
    if (st.snowball && st.snowball.active) {
      maxSpeed = Math.max(maxSpeed, Math.hypot(st.snowball.vx, st.snowball.vy));
    }
    const substeps = Math.min(
      C.MAX_SUBSTEPS,
      Math.max(C.BASE_SUBSTEPS, Math.ceil((maxSpeed * frameScale) / (C.BALL_R * 0.22)))
    );
    const subScale = frameScale / substeps;

    // Decrement pocket immunity & timid flee timers
    for (const b of balls) {
      if (b.immuneTimer > 0) {
        b.immuneTimer -= dtSec;
        if (b.immuneTimer <= 0) b.immunePocketUid = null;
      }
      if (b.timidFleeTimer > 0) {
        b.timidFleeTimer = Math.max(0, b.timidFleeTimer - dtSec);
      }
    }

    // Update snowball lifetime
    if (st.snowball && st.snowball.active) {
      st.snowball.life -= dtSec;
      if (st.snowball.life <= 0) {
        RB.spawnRingVFX(st.snowball.x, st.snowball.y, st.snowball.r + 36, '#bae6fd', 4, 0.5);
        RB.spawnSparks(st.snowball.x, st.snowball.y, '#e0f2fe', 22);
        RB.addLog('sys', '☃️ 暴走雪球融化消散！');
        st.snowball.active = false;
      }
    }

    const eightBall = RB.getEightBall();
    const cueBall = RB.getCueBall();

    for (let step = 0; step < substeps; step++) {
      // 1. Black Hole Party global suction (6 pockets + mole holes, affects ALL balls!)
      if (st.blackHolePartyTurn && !isLaserSim) {
        const pullRadius = 138;
        for (const p of pockets) {
          for (const b of balls) {
            if (b.pocketed || b.overpassRide || b.immunePocketUid === p.uid) continue;
            const dx = p.x - b.x, dy = p.y - b.y;
            const d = Math.hypot(dx, dy);
            if (d > 1 && d < pullRadius) {
              const sp = Math.hypot(b.vx, b.vy);
              if (sp > 0.04 || d < 82) {
                const strength = (1 - d / pullRadius) * 0.62 * subScale;
                const ux = dx / d, uy = dy / d;
                b.vx += ux * strength;
                b.vy += uy * strength;
                // Tangential damping prevents orbital deadlock
                const tx = -uy, ty = ux;
                const vTan = b.vx * tx + b.vy * ty;
                b.vx -= tx * vTan * 0.036 * subScale;
                b.vy -= ty * vTan * 0.036 * subScale;
                RB.clampBallSpeed(b);
              }
            }
          }
        }
      }

      // 1b. Timid Black 8 fleeing steering
      if (!isLaserSim && eightBall) {
        applyTimidEightForce(eightBall, subScale, pockets, bounds);
      }

      // 1c. Shovel Cue wide front sweeping aura!
      if (st.simMode === 'shot' && st.activeCueCard === 'cue_shovel' && cueBall && !cueBall.pocketed && !cueBall.overpassRide) {
        const csp = Math.hypot(cueBall.vx, cueBall.vy);
        if (csp > 2.2) {
          const ux = cueBall.vx / csp, uy = cueBall.vy / csp;
          const rx = -uy, ry = ux;
          for (const b of balls) {
            if (b.pocketed || b.type === 'cue' || b.overpassRide) continue;
            if (tracker.shoveledIds.has(b.id)) continue;
            const dx = b.x - cueBall.x, dy = b.y - cueBall.y;
            const fwd = dx * ux + dy * uy;
            const lat = dx * rx + dy * ry;
            if (fwd > -6 && fwd < C.SHOVEL_REACH + b.r && Math.abs(lat) < C.SHOVEL_WIDTH * 0.5 + b.r) {
              tracker.shoveledIds.add(b.id);
              let targetObj = b;
              if (tracker.firstHitBall === null) {
                const swapped = RB.tryTriggerSecretSwap(cueBall, targetObj);
                if (swapped) targetObj = swapped;
                tracker.firstHitBall = targetObj;
              }
              const fanSpread = (lat / (C.SHOVEL_WIDTH * 0.5 + 1)) * 0.28;
              const launchDirX = ux + rx * fanSpread;
              const launchDirY = uy + ry * fanSpread;
              const ll = Math.hypot(launchDirX, launchDirY) || 1;
              const launchSp = Math.min(C.MAX_BALL_SPEED * 0.9, Math.max(19, csp * 1.15));
              targetObj.vx = (launchDirX / ll) * launchSp;
              targetObj.vy = (launchDirY / ll) * launchSp;
              RB.clampBallSpeed(targetObj);
              RB.SFX.playBallClack(0.95);
              RB.spawnSparks(targetObj.x, targetObj.y, '#fbbf24', 12);
            }
          }
        }
      }

      // 2. Integrate positions (ground balls + overpass riders)
      for (const b of balls) {
        if (b.pocketed) continue;
        if (isLaserSim && (b.type === 'eight' || b.type === 'cue')) continue;

        if (b.overpassRide) {
          const ride = b.overpassRide;
          const ov = st.overpasses.find(o => o.id === ride.overpassId);
          const exitP = ov ? RB.findPocketByUid(ov.exitUid) : null;
          if (!ov || !exitP) {
            b.overpassRide = null;
          } else {
            const totalD = Math.max(40, Math.hypot(exitP.x - ride.startX, exitP.y - ride.startY));
            ride.t += (ride.speed * subScale) / totalD;
            if (ride.t >= 1) {
              const dx = exitP.x - ride.startX, dy = exitP.y - ride.startY;
              const dl = Math.hypot(dx, dy) || 1;
              b.x = exitP.x;
              b.y = exitP.y;
              b.vx = (dx / dl) * Math.min(C.MAX_BALL_SPEED * 0.7, ride.speed);
              b.vy = (dy / dl) * Math.min(C.MAX_BALL_SPEED * 0.7, ride.speed);
              b.overpassRide = null;
              RB.processPocketEntry(b, exitP);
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

      // 2b. Overpass Entry Ramp mount check
      if (!isLaserSim && st.overpasses && st.overpasses.length > 0) {
        for (const b of balls) {
          if (b.pocketed || b.overpassRide) continue;
          const sp = Math.hypot(b.vx, b.vy);
          if (sp < 0.25) continue;
          for (const ov of st.overpasses) {
            if (Math.hypot(b.x - ov.entryX, b.y - ov.entryY) < ov.entryR + b.r * 0.35) {
              const exitP = RB.findPocketByUid(ov.exitUid);
              if (exitP) {
                b.overpassRide = {
                  overpassId: ov.id,
                  startX: ov.entryX,
                  startY: ov.entryY,
                  t: 0,
                  speed: Math.max(24, Math.min(36, sp * 1.5)),
                };
                RB.SFX.playPortal();
                RB.spawnRingVFX(ov.entryX, ov.entryY, 38, '#fbbf24', 3.5, 0.4);
                break;
              }
            }
          }
        }
      }

      // 2c. Runaway Snowball movement, rail bounce, pocket check & violent ball smash!
      if (isSnowSim && st.snowball && st.snowball.active) {
        const sb = st.snowball;
        sb.x += sb.vx * subScale;
        sb.y += sb.vy * subScale;
        sb.rot += 0.14 * subScale;

        // Snowball hits pocket -> melts cleanly without scratch!
        let snowMeltedInPocket = false;
        for (const p of pockets) {
          if (Math.hypot(sb.x - p.x, sb.y - p.y) < RB.getPocketCaptureRadius(p) * 0.72) {
            sb.active = false;
            snowMeltedInPocket = true;
            RB.SFX.playSnowball();
            RB.spawnRingVFX(p.x, p.y, sb.r + 24, '#bae6fd', 4, 0.5);
            RB.spawnSparks(p.x, p.y, '#e0f2fe', 18);
            RB.addLog('sys', `☃️ 暴走雪球滚入 ${p.name} 融化（不算洗袋）！`);
            break;
          }
        }

        if (!snowMeltedInPocket) {
          // Rail bounces grow snowball!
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
            RB.SFX.playSnowball();
            RB.spawnSparks(sb.x, sb.y, '#e0f2fe', 10);
          }

          // Snowball smashes object balls & Black 8 (passes through cue ball!)
          for (const b of balls) {
            if (b.pocketed || b.type === 'cue' || b.overpassRide) continue;
            const dx = b.x - sb.x, dy = b.y - sb.y;
            const d = Math.hypot(dx, dy);
            const minD = sb.r + b.r;
            if (d < minD) {
              const nx = d > 0.001 ? dx / d : 1;
              const ny = d > 0.001 ? dy / d : 0;
              b.x = sb.x + nx * (minD + 0.8);
              b.y = sb.y + ny * (minD + 0.8);
              const sbMass = (sb.r / C.BALL_R) * (sb.r / C.BALL_R) * 2.2;
              const bMass = RB.getBallMass(b);
              const invA = 1 / sbMass, invB = 1 / bMass;
              const rvx = b.vx - sb.vx, rvy = b.vy - sb.vy;
              const vn = rvx * nx + rvy * ny;
              if (vn < 0) {
                const j = -(1 + 1.05) * vn / (invA + invB);
                sb.vx -= j * invA * nx;
                sb.vy -= j * invA * ny;
                b.vx += j * invB * nx;
                b.vy += j * invB * ny;
                // Keep snowball rolling vigorously!
                const curSbSp = Math.hypot(sb.vx, sb.vy);
                if (curSbSp > 0.1 && curSbSp < 18) {
                  sb.vx *= 18 / curSbSp;
                  sb.vy *= 18 / curSbSp;
                }
                RB.clampBallSpeed(b);
                sb.r = Math.min(44, sb.r + 2.5);
                RB.SFX.playSnowball();
                RB.spawnSparks(b.x, b.y, '#bae6fd', 12);
                RB.screenShake = Math.max(RB.screenShake, 6);
              }
            }
          }
        }
      }

      // 2d. Golden Chip public pickup (does not count as colored ball or affect first-hit foul)
      if (st.goldChip && !isLaserSim) {
        for (const b of balls) {
          if (b.pocketed || b.overpassRide) continue;
          if (Math.hypot(b.x - st.goldChip.x, b.y - st.goldChip.y) < b.r + st.goldChip.r) {
            const chip = st.goldChip;
            st.goldChip = null;
            const actorSide = st.sides[st.turn];
            actorSide.mana += 3;
            RB.drawCard(st.turn, '【财神筹码】');
            RB.drawCard(st.turn, '【财神筹码】');
            RB.SFX.playCoin();
            RB.spawnRingVFX(chip.x, chip.y, 82, '#fbbf24', 5, 0.72);
            RB.spawnSparks(chip.x, chip.y, '#fde047', 26);
            RB.spawnBannerVFX(`💰 ${RB.sideLabel(st.turn)}抢获财神筹码！立刻 +3 费 +2 牌！`, '#fbbf24');
            RB.addLog(st.turn, `💰 ${RB.sideLabel(st.turn)}撞获【财神筹码】，立刻 +3 临时费并抽 2 张牌！`);
            RB.updateUI();
            break;
          }
        }
      }

      // 3. Pocket & Mole Hole Capture
      for (const b of balls) {
        if (b.pocketed || b.overpassRide) continue;
        if (isLaserSim && (b.type === 'eight' || b.type === 'cue')) continue;
        for (const p of pockets) {
          if (b.immunePocketUid === p.uid) continue;
          const capR = RB.getPocketCaptureRadius(p);
          if (Math.hypot(b.x - p.x, b.y - p.y) < capR) {
            RB.processPocketEntry(b, p);
            break;
          }
        }
      }

      // 4. Cushion Rail Collisions
      for (const b of balls) {
        if (b.pocketed || b.overpassRide) continue;
        if (isLaserSim && (b.type === 'eight' || b.type === 'cue')) continue;

        let nearOpenPocket = false;
        const oversizedBlocked = !st.blackHolePartyTurn && (
          (b.type === 'cue' && st.activeCueCard === 'cue_bowling') || RB.isBloatedBall(b)
        );
        if (!oversizedBlocked) {
          for (const p of pockets) {
            if (p.isHole) continue;
            if (b.immunePocketUid !== p.uid && Math.hypot(b.x - p.x, b.y - p.y) < RB.getPocketCaptureRadius(p) + b.r * 0.42) {
              nearOpenPocket = true;
              break;
            }
          }
        }
        if (nearOpenPocket) continue;

        let bounced = false;
        if (b.x - b.r < bounds.left) {
          b.x = bounds.left + b.r;
          if (b.vx < 0) { b.vx = -b.vx * C.RAIL_RESTITUTION; bounced = true; }
        } else if (b.x + b.r > bounds.right) {
          b.x = bounds.right - b.r;
          if (b.vx > 0) { b.vx = -b.vx * C.RAIL_RESTITUTION; bounced = true; }
        }
        if (b.y - b.r < bounds.top) {
          b.y = bounds.top + b.r;
          if (b.vy < 0) { b.vy = -b.vy * C.RAIL_RESTITUTION; bounced = true; }
        } else if (b.y + b.r > bounds.bottom) {
          b.y = bounds.bottom - b.r;
          if (b.vy > 0) { b.vy = -b.vy * C.RAIL_RESTITUTION; bounced = true; }
        }
        if (bounced) {
          RB.clampBallSpeed(b);
          const now = performance.now();
          if (now - lastClackTime > 28) {
            lastClackTime = now;
            RB.SFX.playRail(false);
          }
        }
      }

      // 5. Ball-Ball Collisions (2 iterations for rock-solid dense rack momentum transfer!)
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < balls.length; i++) {
          const a = balls[i];
          if (a.pocketed || a.overpassRide) continue;
          for (let j = i + 1; j < balls.length; j++) {
            let b = balls[j];
            if (b.pocketed || b.overpassRide) continue;

            if (isLaserSim && (a.type === 'eight' || a.type === 'cue' || b.type === 'eight' || b.type === 'cue')) {
              continue;
            }

            let dx = b.x - a.x, dy = b.y - a.y;
            let dist = Math.hypot(dx, dy);
            const minDist = a.r + b.r;

            if (dist < minDist) {
              let cue = null, obj = null;
              if (a.type === 'cue' && b.type !== 'cue') { cue = a; obj = b; }
              else if (b.type === 'cue' && a.type !== 'cue') { cue = b; obj = a; }

              if (cue && obj && st.simMode === 'shot' && tracker.firstHitBall === null) {
                const swapped = RB.tryTriggerSecretSwap(cue, obj);
                if (swapped) {
                  obj = swapped;
                  if (a === cue) b = swapped;
                }
                tracker.firstHitBall = obj;
              }

              const pA = (cue && obj) ? cue : a;
              const pB = (cue && obj) ? obj : b;
              dx = pB.x - pA.x; dy = pB.y - pA.y;
              dist = Math.hypot(dx, dy);
              const md = pA.r + pB.r;
              if (dist < 0.0001) { dx = 1; dy = 0; dist = 1; }
              const nx = dx / dist, ny = dy / dist;

              const massA = RB.getBallMass(pA);
              const massB = RB.getBallMass(pB);
              const invA = 1 / massA, invB = 1 / massB;
              const sumInv = invA + invB;

              const overlap = md - dist;
              if (overlap > 0) {
                pA.x -= nx * overlap * (invA / sumInv);
                pA.y -= ny * overlap * (invA / sumInv);
                pB.x += nx * overlap * (invB / sumInv);
                pB.y += ny * overlap * (invB / sumInv);
              }

              const rvx = pB.vx - pA.vx, rvy = pB.vy - pA.vy;
              const velAlongNormal = rvx * nx + rvy * ny;
              if (velAlongNormal < 0) {
                if (pA.type === 'eight') pA.timidFleeTimer = 0;
                if (pB.type === 'eight') pB.timidFleeTimer = 0;
                const jImp = -(1 + C.BALL_RESTITUTION) * velAlongNormal / sumInv;
                pA.vx -= jImp * invA * nx;
                pA.vy -= jImp * invA * ny;
                pB.vx += jImp * invB * nx;
                pB.vy += jImp * invB * ny;
                RB.clampBallSpeed(pA);
                RB.clampBallSpeed(pB);

                if (Math.abs(velAlongNormal) > 16) {
                  RB.screenShake = Math.max(RB.screenShake, Math.min(10, Math.abs(velAlongNormal) * 0.25));
                }
                const now = performance.now();
                if (now - lastClackTime > 22) {
                  lastClackTime = now;
                  RB.SFX.playBallClack(Math.abs(velAlongNormal) / 18);
                }
              }
            }
          }
        }
      }
    }

    // 6. Rolling Friction & Clean Anti-Deadlock Stop Check
    let anyMoving = !!(st.snowball && st.snowball.active);
    const overtimeBrake = tracker.simElapsed > 8.5 ? 0.92 : 1.0;

    for (const b of balls) {
      if (b.pocketed) continue;
      if (b.overpassRide) { anyMoving = true; continue; }
      if (isLaserSim && (b.type === 'eight' || b.type === 'cue')) continue;

      const sp = Math.hypot(b.vx, b.vy);
      if (sp === 0) continue;

      const mul = C.FRICTION_MUL * overtimeBrake;
      const newSp = Math.max(0, sp * Math.pow(mul, frameScale) - C.FRICTION_LIN * frameScale);

      if (newSp < C.MIN_STOP_SPEED || tracker.simElapsed > 13.0) {
        let pulledByBH = false;
        if (st.blackHolePartyTurn && !isLaserSim && tracker.simElapsed <= 11.0) {
          for (const p of pockets) {
            if (b.immunePocketUid !== p.uid && Math.hypot(b.x - p.x, b.y - p.y) < 82) {
              pulledByBH = true;
              break;
            }
          }
        }
        if (!pulledByBH) {
          b.vx = 0; b.vy = 0;
        } else {
          anyMoving = true;
        }
      } else {
        const ratio = newSp / sp;
        b.vx *= ratio;
        b.vy *= ratio;
        anyMoving = true;
      }
    }

    if (!anyMoving) {
      RB.finishSimulation();
    }
  };
})();
