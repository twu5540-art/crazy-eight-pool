(() => {
  'use strict';

  const RB = (window.RB = window.RB || {});
  const C = RB.CONST;

  // =========================================================================
  // AI GEOMETRY & SHOT EVALUATION (STRICTLY ZERO CHEATING ON SECRETS / BLIND BOX)
  // =========================================================================
  function isSegmentClear(x1, y1, x2, y2, ignoreIds, clearanceR = C.BALL_R * 1.92) {
    const vx = x2 - x1, vy = y2 - y1;
    const lenSq = vx * vx + vy * vy;
    if (lenSq < 1) return true;
    for (const b of RB.state.balls) {
      if (b.pocketed || ignoreIds.has(b.id)) continue;
      const t = Math.max(0, Math.min(1, ((b.x - x1) * vx + (b.y - y1) * vy) / lenSq));
      if (Math.hypot(b.x - (x1 + t * vx), b.y - (y1 + t * vy)) < Math.max(clearanceR, b.r + C.BALL_R * 0.92)) {
        return false;
      }
    }
    return true;
  }

  function evaluateShotsForAI(fromCueX, fromCueY) {
    const st = RB.state;
    const blindActive = !!(st.blindBox && st.blindBox.turnsLeft > 0);
    const pockets = RB.getAllPockets();
    const cue = RB.getCueBall();
    const cueR = cue ? cue.r : C.BALL_R;

    // During Blind Box, AI NEVER peeks at masked balls' true identity!
    let targets;
    if (blindActive) {
      targets = st.balls.filter(b => !b.pocketed && b.type !== 'cue');
    } else {
      const ownBalls = RB.getRemainingOwnBalls('p2');
      targets = ownBalls.length > 0 ? ownBalls : [RB.getEightBall()].filter(b => b && !b.pocketed);
    }

    const candidates = [];
    for (const tBall of targets) {
      const tBloated = !blindActive && !st.blackHolePartyTurn && RB.isBloatedBall(tBall);
      if (tBloated) continue; // Cannot pocket bloated balls into normal pockets!

      for (const p of pockets) {
        // Avoid shooting directly into a portal pocket if we want to pocket a ball
        const isPortal = st.portals.some(pt => pt.uidA === p.uid || pt.uidB === p.uid);
        if (isPortal) continue;

        const toPx = p.x - tBall.x, toPy = p.y - tBall.y;
        const distTP = Math.hypot(toPx, toPy);
        if (distTP < 1) continue;
        const tpUx = toPx / distTP, tpUy = toPy / distTP;

        const gx = tBall.x - tpUx * (cueR + tBall.r);
        const gy = tBall.y - tpUy * (cueR + tBall.r);

        const toGx = gx - fromCueX, toGy = gy - fromCueY;
        const distCG = Math.hypot(toGx, toGy);
        if (distCG < 4) continue;
        const cgUx = toGx / distCG, cgUy = toGy / distCG;

        const cosTheta = cgUx * tpUx + cgUy * tpUy;
        if (cosTheta < 0.25) continue;

        const ignore = new Set([0, tBall.id]);
        if (!isSegmentClear(fromCueX, fromCueY, gx, gy, ignore, cueR + C.BALL_R * 0.92)) continue;
        if (!isSegmentClear(tBall.x, tBall.y, p.x, p.y, ignore, tBall.r + C.BALL_R * 0.9)) continue;

        const bhBonus = st.blackHolePartyTurn ? 28 : 0;
        const holeBonus = p.isHole ? 8 : 0;
        const timidPenalty = (!blindActive && tBall.type === 'eight' && st.timidEight) ? 35 : 0;
        const score = cosTheta * 100 - distCG * 0.052 - distTP * 0.08 + bhBonus + holeBonus - timidPenalty;
        candidates.push({ tBall, pocket: p, gx, gy, dirX: cgUx, dirY: cgUy, cosTheta, distCG, distTP, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates;
  }

  function aiPlaceFreeBall() {
    const st = RB.state;
    const cue = RB.getCueBall();
    const blindActive = !!(st.blindBox && st.blindBox.turnsLeft > 0);
    const pockets = RB.getAllPockets();

    const targets = blindActive
      ? st.balls.filter(b => !b.pocketed && b.type !== 'cue')
      : (RB.getRemainingOwnBalls('p2').length > 0 ? RB.getRemainingOwnBalls('p2') : [RB.getEightBall()].filter(b => b && !b.pocketed));

    let bestSpot = null, bestScore = -1e9;
    for (const tBall of targets) {
      for (const p of pockets) {
        const dx = p.x - tBall.x, dy = p.y - tBall.y;
        const d = Math.hypot(dx, dy);
        if (d < 1) continue;
        const ux = dx / d, uy = dy / d;
        const ignore = new Set([0, tBall.id]);
        if (!isSegmentClear(tBall.x, tBall.y, p.x, p.y, ignore)) continue;
        for (const backDist of [75, 118, 160]) {
          const cx = tBall.x - ux * (C.BALL_R * 2 + backDist);
          const cy = tBall.y - uy * (C.BALL_R * 2 + backDist);
          if (!RB.isLegalCueSpot(cx, cy)) continue;
          if (!isSegmentClear(cx, cy, tBall.x - ux * C.BALL_R * 2, tBall.y - uy * C.BALL_R * 2, ignore)) continue;
          const sc = 125 - d * 0.1 - backDist * 0.05;
          if (sc > bestScore) { bestScore = sc; bestSpot = { x: cx, y: cy }; }
        }
      }
    }

    const b = RB.getPlayBounds();
    const chosen = bestSpot || RB.findSafeSpot(b.left + b.width * 0.3, C.TABLE_CY, cue.r, { ignoreBallId: 0 });
    cue.x = chosen.x; cue.y = chosen.y;
    st.ballInHand = false;
    RB.spawnRingVFX(cue.x, cue.y, 40, '#fb7185', 3.5);
    RB.addLog('p2', '🤖 AI 摆放好了自由球位置。');
    RB.updateUI();
  }

  function aiFindBestStarLaser() {
    const st = RB.state;
    const b = RB.getPlayBounds();
    const blindActive = !!(st.blindBox && st.blindBox.turnsLeft > 0);
    if (blindActive) return null; // Never cheat during Blind Box!

    let best = null, bestScore = 0;
    const angles = [0, Math.PI / 6, Math.PI / 3, Math.PI / 2, (2 * Math.PI) / 3, (5 * Math.PI) / 6];
    const ownBalls = RB.getRemainingOwnBalls('p2');
    for (const anchor of ownBalls) {
      for (const ang of angles) {
        const x1 = anchor.x, y1 = anchor.y;
        const x2 = x1 + Math.cos(ang) * 140, y2 = y1 + Math.sin(ang) * 140;
        const res = RB.getStarLaserTargets('p2', x1, y1, x2, y2);
        const sc = res.harvestBalls.length * 65 + res.knockEnemyBalls.length * 8;
        if (sc > bestScore) {
          bestScore = sc;
          best = { x1, y1, x2, y2, count: res.harvestBalls.length };
        }
      }
    }
    return best;
  }

  function aiFindBestPaintBomb() {
    const st = RB.state;
    const blindActive = !!(st.blindBox && st.blindBox.turnsLeft > 0);
    if (blindActive) return null; // Never cheat!

    const ownBalls = RB.getRemainingOwnBalls('p2');
    let best = null, bestCnt = 0;
    for (const anchor of ownBalls) {
      const { own } = RB.getPaintBombTargets('p2', anchor.x, anchor.y);
      if (own.length > bestCnt) {
        bestCnt = own.length;
        best = { x: anchor.x, y: anchor.y, count: own.length };
      }
    }
    return best;
  }

  function aiTryPlayOneCard(isPostShot) {
    const st = RB.state;
    const ai = st.sides.p2;
    const cue = RB.getCueBall();
    const blindActive = !!(st.blindBox && st.blindBox.turnsLeft > 0);
    const aiBalls = RB.getRemainingOwnBalls('p2');
    const plBalls = RB.getRemainingOwnBalls('p1');
    const shots = evaluateShotsForAI(cue.x, cue.y);
    const bestShot = shots[0] || null;
    const plCloseToWin = plBalls.length <= 2;

    const options = [];
    for (let i = 0; i < ai.hand.length; i++) {
      const cid = ai.hand[i];
      if (RB.getCardPlayBlockReason('p2', cid)) continue;

      if (cid === 'swap_factions' && !blindActive && aiBalls.length - plBalls.length >= 2) {
        options.push({ idx: i, prio: 98, payload: {} });
      } else if (cid === 'star_laser') {
        const band = aiFindBestStarLaser();
        if (band && band.count >= (aiBalls.length <= 2 ? 1 : 2)) {
          options.push({ idx: i, prio: 96, payload: { x1: band.x1, y1: band.y1, x2: band.x2, y2: band.y2 } });
        }
      } else if (cid === 'airdrop_balls') {
        options.push({ idx: i, prio: plCloseToWin ? 97 : 76, payload: {} });
      } else if (cid === 'timid_eight' && !st.timidEight) {
        options.push({ idx: i, prio: plCloseToWin ? 95 : 68, payload: {} });
      } else if (cid === 'bloat_enemy') {
        options.push({ idx: i, prio: plCloseToWin ? 94 : 80, payload: {} });
      } else if (cid === 'matryoshka_curse') {
        options.push({ idx: i, prio: plBalls.length >= 2 ? 84 : 74, payload: {} });
      } else if (cid === 'wash_hands' && !blindActive && aiBalls.length >= 3 && plBalls.length >= 3 && (!bestShot || bestShot.score < 55)) {
        options.push({ idx: i, prio: 91, payload: {} });
      } else if (cid === 'paint_bomb') {
        const bomb = aiFindBestPaintBomb();
        if (bomb && (bomb.count >= 2 || (aiBalls.length <= 2 && bomb.count >= 1))) {
          options.push({ idx: i, prio: 88, payload: { x: bomb.x, y: bomb.y } });
        }
      } else if (cid === 'blind_box' && !st.blindBox && (plCloseToWin || plBalls.length < aiBalls.length)) {
        options.push({ idx: i, prio: 86, payload: {} });
      } else if (cid === 'call_pocket' && !isPostShot && bestShot && bestShot.score >= 66) {
        options.push({ idx: i, prio: 87, payload: { pocketUid: bestShot.pocket.uid } });
      } else if (cid === 'gold_chip' && !isPostShot && st.shotsRemaining > 0) {
        const b = RB.getPlayBounds();
        const tx = bestShot ? (cue.x + bestShot.gx) * 0.5 : (cue.x + (cue.x < C.TABLE_CX ? 90 : -90));
        const ty = bestShot ? (cue.y + bestShot.gy) * 0.5 : cue.y;
        const spot = RB.findSafeSpot(
          Math.max(b.left + 44, Math.min(b.right - 44, tx)),
          Math.max(b.top + 44, Math.min(b.bottom - 44, ty)),
          C.CHIP_R,
          { strict: true }
        );
        if (spot) options.push({ idx: i, prio: 83, payload: spot });
      } else if (cid === 'black_hole_party' && !isPostShot && st.shotsRemaining > 0 && bestShot) {
        const cueNearP = RB.getAllPockets().some(p => Math.hypot(cue.x - p.x, cue.y - p.y) < 78);
        if (!cueNearP) options.push({ idx: i, prio: 82, payload: {} });
      } else if (cid === 'cue_bowling' && !isPostShot && st.shotsRemaining > 0 && (bestShot || st.totalShots <= 1)) {
        options.push({ idx: i, prio: 77, payload: {} });
      } else if (cid === 'cue_shovel' && !isPostShot && st.shotsRemaining > 0 && aiBalls.length >= 2) {
        options.push({ idx: i, prio: 79, payload: {} });
      } else if (cid === 'snowball' && aiBalls.length >= 2) {
        // Aim snowball toward densest cluster of balls
        const targets = blindActive ? st.balls.filter(b => !b.pocketed && b.type !== 'cue') : aiBalls;
        const pick = targets[Math.floor(Math.random() * targets.length)];
        if (pick) {
          options.push({ idx: i, prio: 75, payload: { dirX: pick.x - cue.x, dirY: pick.y - cue.y } });
        }
      } else if (cid === 'overpass' && st.overpasses.length < 2 && aiBalls.length > 0 && !blindActive) {
        const targetB = aiBalls[0];
        const pks = RB.getAllPockets();
        const nearP = pks.reduce((a, c) => Math.hypot(targetB.x - c.x, targetB.y - c.y) < Math.hypot(targetB.x - a.x, targetB.y - a.y) ? c : a);
        const spot = RB.findSafeSpot((targetB.x + nearP.x) * 0.5, (targetB.y + nearP.y) * 0.5, C.OVERPASS_ENTRY_R, { strict: true, pocketPadding: 14, ballPadding: 6 });
        if (spot) options.push({ idx: i, prio: 72, payload: { entryX: spot.x, entryY: spot.y, exitUid: nearP.uid } });
      } else if (cid === 'mole_holes' && st.moleHoles.length < 3) {
        options.push({ idx: i, prio: 71, payload: {} });
      } else if (cid === 'shrink_table' && !st.shrink) {
        options.push({ idx: i, prio: 68, payload: {} });
      } else if (cid === 'portal_pockets' && st.portals.length === 0) {
        const std = RB.getStandardPockets();
        const a = std[Math.floor(Math.random() * 3)];
        const b = std[3 + Math.floor(Math.random() * 3)];
        options.push({ idx: i, prio: 66, payload: { uidA: a.uid, uidB: b.uid } });
      } else if (cid === 'loan_shark' && !isPostShot && st.shotsRemaining > 0 && bestShot && bestShot.score >= 58 && ai.hand.length <= 7) {
        options.push({ idx: i, prio: 81, payload: {} });
      } else if (cid === 'roulette_coin' && ai.hand.length <= 7 && ai.mana <= 6) {
        options.push({ idx: i, prio: 73, payload: {} });
      } else if (RB.CARD_MAP[cid].category === 'secret') {
        const base = (cid === 'secret_counter' || cid === 'secret_weld') ? 85 : 77;
        options.push({ idx: i, prio: base + Math.random() * 8, payload: {} });
      }
    }

    if (options.length === 0) return null;
    options.sort((a, b) => b.prio - a.prio);
    const pick = options[0];
    if (pick.prio < 62 && Math.random() < 0.45) return null;
    const playedId = ai.hand[pick.idx];
    const ok = RB.executeCard('p2', pick.idx, pick.payload);
    return ok ? playedId : null;
  }

  function aiShouldStopForOverheat() {
    const st = RB.state;
    if (st.shotsTakenThisTurn < 1) return false; // Must take at least 1 shot!
    if (st.shotsRemaining <= 0) return true;

    const cue = RB.getCueBall();
    const shots = evaluateShotsForAI(cue.x, cue.y);
    const best = shots[0] || null;
    const aiBalls = RB.getRemainingOwnBalls('p2');

    // If on 8-ball match point and has a decent shot, always go for win!
    if (aiBalls.length === 0 && best && best.score > 36) return false;

    // Shot #3+ feeds player +1 mana AND +1 card: only push if shot is very strong!
    if (st.shotsTakenThisTurn >= 2) {
      if (!best || best.score < 62) {
        RB.addLog('p2', '🤖 AI 评估贪刀过热风险过高，决定见好就收准备结束回合！');
        return true;
      }
    } else if (st.shotsTakenThisTurn === 1) {
      // Shot #2 feeds player +1 mana: stop if no clean shot
      if (!best || best.score < 32) {
        RB.addLog('p2', '🤖 AI 未见稳妥连杆机会，决定避免白送过热费！');
        return true;
      }
    }
    return false;
  }

  function aiChooseAndTakeShot(sid) {
    const st = RB.state;
    if (sid !== RB.gameSessionId || st.turn !== 'p2' || st.phase !== 'ai_thinking') return;
    const cue = RB.getCueBall();
    const blindActive = !!(st.blindBox && st.blindBox.turnsLeft > 0);
    const candidates = evaluateShotsForAI(cue.x, cue.y);
    let dirX = 1, dirY = 0, power = 0.65;

    // Opening break or tightly clustered rack: smash at 96%-100% power!
    if (st.totalShots === 0) {
      const apex = st.balls.find(b => !b.pocketed && b.type !== 'cue');
      if (apex) {
        const dx = apex.x - cue.x, dy = apex.y - cue.y;
        const l = Math.hypot(dx, dy) || 1;
        dirX = dx / l; dirY = dy / l;
        power = 0.98;
      }
    } else if (candidates.length > 0) {
      const best = candidates[0];
      const errDeg = (Math.random() - 0.5) * (best.cosTheta > 0.7 ? 2.6 : 4.2);
      const baseAngle = Math.atan2(best.dirY, best.dirX) + (errDeg * Math.PI) / 180;
      dirX = Math.cos(baseAngle);
      dirY = Math.sin(baseAngle);
      const totalDist = best.distCG + best.distTP;
      const cutBoost = 1 / Math.max(0.45, best.cosTheta);
      power = Math.max(0.28, Math.min(0.86, (totalDist / 840) * cutBoost * 0.68 + 0.16));
    } else {
      // Safety / scatter shot toward nearest valid target
      const targets = blindActive
        ? st.balls.filter(b => !b.pocketed && b.type !== 'cue')
        : (RB.getRemainingOwnBalls('p2').length > 0 ? RB.getRemainingOwnBalls('p2') : [RB.getEightBall()].filter(b => b && !b.pocketed));
      let chosen = targets[0], bestDirect = -1e9;
      for (const tb of targets) {
        const d = Math.hypot(tb.x - cue.x, tb.y - cue.y);
        const clear = isSegmentClear(cue.x, cue.y, tb.x, tb.y, new Set([0, tb.id]));
        const sc = (clear ? 100 : 0) - d * 0.1;
        if (sc > bestDirect) { bestDirect = sc; chosen = tb; }
      }
      if (chosen) {
        const dx = chosen.x - cue.x, dy = chosen.y - cue.y;
        const l = Math.hypot(dx, dy) || 1;
        dirX = dx / l; dirY = dy / l;
        power = Math.max(0.32, Math.min(0.75, l / 700 + 0.24));
      }
    }

    RB.aiAimPreview = { cueX: cue.x, cueY: cue.y, dirX, dirY, power };
    setTimeout(() => {
      if (sid !== RB.gameSessionId || RB.state.turn !== 'p2' || RB.state.phase !== 'ai_thinking') return;
      RB.aiAimPreview = null;
      RB.launchShot(dirX, dirY, power);
    }, 520);
  }

  RB.scheduleAiTurn = function () {
    const sid = RB.gameSessionId;
    let cardsThisStep = 0;

    function stepAi() {
      const st = RB.state;
      if (sid !== RB.gameSessionId || st.mode !== 'pve' || st.turn !== 'p2' || st.phase !== 'ai_thinking') return;

      if (st.ballInHand && st.shotsRemaining > 0) {
        aiPlaceFreeBall();
        setTimeout(stepAi, 480);
        return;
      }

      const stopShooting = st.shotsRemaining <= 0 || aiShouldStopForOverheat();

      if (cardsThisStep < 3) {
        const played = aiTryPlayOneCard(stopShooting);
        if (played) {
          cardsThisStep++;
          if (RB.state.phase === 'simulating' || RB.state.phase === 'gameover') return;
          setTimeout(stepAi, 600);
          return;
        }
      }

      if (!stopShooting && st.shotsRemaining > 0) {
        aiChooseAndTakeShot(sid);
      } else {
        // Actively end turn!
        setTimeout(() => {
          if (sid !== RB.gameSessionId || RB.state.turn !== 'p2' || RB.state.phase !== 'ai_thinking') return;
          RB.endCurrentTurn();
        }, 420);
      }
    }

    setTimeout(stepAi, 560);
  };
})();
