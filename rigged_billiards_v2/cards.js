(() => {
  'use strict';

  const RB = (window.RB = window.RB || {});
  const C = RB.CONST;

  // =========================================================================
  // BALL SPAWNING (30-BALL SAFETY CAP) & SIZE SYNC HELPERS
  // =========================================================================
  RB.spawnExtraColoredBalls = function (faction, count, prefX = C.TABLE_CX, prefY = C.TABLE_CY) {
    const st = RB.state;
    const owner = st.sides.p1.faction === faction ? 'p1' : 'p2';
    const isBloated = !!(st.bloatDebuff && st.bloatDebuff.targetSide === owner);
    const radius = isBloated ? C.BALL_R * C.BLOAT_SCALE : C.BALL_R;
    let spawned = 0;

    for (let i = 0; i < count; i++) {
      if (RB.getActiveBallCount() >= C.MAX_ON_TABLE_BALLS) break;
      const jitterX = prefX + (Math.random() - 0.5) * 44;
      const jitterY = prefY + (Math.random() - 0.5) * 44;
      const spot = RB.findSafeSpot(jitterX, jitterY, radius, {
        strict: true,
        pocketPadding: 16,
        ballPadding: 4,
      });
      if (!spot) break;

      const color = RB.EXTRA_PALETTE[st.nextBallId % RB.EXTRA_PALETTE.length];
      const newBall = {
        id: st.nextBallId++,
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
      };
      st.balls.push(newBall);
      RB.spawnRingVFX(spot.x, spot.y, 44, '#fde047', 4, 0.55);
      RB.spawnSparks(spot.x, spot.y, color, 12);
      spawned++;
    }
    return spawned;
  };

  RB.syncBallRadii = function () {
    const st = RB.state;
    if (!st) return;
    let changed = false;
    for (const b of st.balls) {
      if (b.pocketed) continue;
      let targetR = C.BALL_R;
      if (b.type === 'cue' && st.activeCueCard === 'cue_bowling') {
        targetR = C.BALL_R * C.BOWLING_SCALE;
      } else if (RB.isBloatedBall(b)) {
        targetR = C.BALL_R * C.BLOAT_SCALE;
      }
      if (Math.abs(b.r - targetR) > 0.05) {
        b.r = targetR;
        changed = true;
      }
    }
    if (changed) {
      RB.resolveBallOverlaps(false);
    }
  };

  // =========================================================================
  // BLIND BOX REVEAL & TARGETING GEOMETRY HELPERS
  // =========================================================================
  RB.revealSingleBlindBall = function (ball, pocket) {
    if (!ball || !ball.masked) return;
    ball.masked = false;
    const label = ball.type === 'eight'
      ? '⚫ 黑 8'
      : `${ball.isExtra ? '★' : ball.num + '号'}球(${RB.factionLabel(ball.faction)})`;
    RB.spawnRingVFX(pocket.x, pocket.y, 58, '#c084fc', 5, 0.65);
    RB.spawnFloatText(pocket.x, pocket.y - 22, `揭晓: ${label}`, '#e9d5ff');
    RB.addLog('trap', `🎁 盲盒开箱！进袋的 ? 球当场现出真身：${label}！`);
  };

  RB.peelAllBlindBoxes = function () {
    const st = RB.state;
    if (!st) return;
    for (const b of st.balls) {
      if (b.masked) {
        b.masked = false;
        if (!b.pocketed) RB.spawnRingVFX(b.x, b.y, 32, '#c084fc', 3, 0.45);
      }
    }
    st.blindBox = null;
    RB.spawnBannerVFX('🎁 盲盒赌局结束！所有神秘黑壳剥落现出真身！', '#c084fc');
    RB.addLog('sys', '🎁 【盲盒赌局】到期，所有球体外壳剥落，保留当前新坐标！');
  };

  RB.getPaintBombTargets = function (side, cx, cy) {
    const own = [];
    const allCovered = [];
    for (const b of RB.state.balls) {
      if (b.pocketed) continue;
      if (Math.hypot(b.x - cx, b.y - cy) <= C.PAINT_BOMB_R) {
        allCovered.push(b);
        if (b.type === 'object' && RB.getBallOwner(b) === side) {
          own.push(b);
        }
      }
    }
    return { own, allCovered };
  };

  RB.getStarLaserTargets = function (side, x1, y1, x2, y2) {
    let dx = x2 - x1, dy = y2 - y1;
    let len = Math.hypot(dx, dy);
    if (len < 1) { dx = 1; dy = 0; len = 1; }
    const ux = dx / len, uy = dy / len;
    const nx = -uy, ny = ux; // unit normal perpendicular to laser

    const own = [];
    const enemy = [];
    const immune = [];
    const allCovered = [];

    for (const b of RB.state.balls) {
      if (b.pocketed) continue;
      const signedDist = (b.x - x1) * nx + (b.y - y1) * ny;
      const absDist = Math.abs(signedDist);
      if (absDist <= C.LASER_HALF_W + b.r * 0.65) {
        allCovered.push(b);
        if (b.type === 'eight' || b.type === 'cue') {
          immune.push(b);
        } else if (RB.getBallOwner(b) === side) {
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
  };

  // =========================================================================
  // SECRETS (暗谋) — 22->23 CARD PLAY PRIORITY / 24->26 TABLE SHOT PRIORITY
  // =========================================================================
  RB.checkTrapSwapAutoDestroy = function () {
    const st = RB.state;
    for (const side of ['p1', 'p2']) {
      const s = st.sides[side];
      const idx = s.traps.findIndex(t => t.id === 'secret_swap');
      if (idx !== -1 && RB.getRemainingOwnBalls(side).length === 0) {
        s.traps.splice(idx, 1);
        s.discard.push('secret_swap');
        RB.drawCard(side, `${RB.sideLabel(side)}【移花接木】补偿：`);
        RB.SFX.playTrap();
        RB.spawnBannerVFX(`🎭 ${RB.sideLabel(side)}无彩球，暗谋【移花接木】自毁并补抽1张！`, '#a78bfa');
        RB.addLog('trap', `🎭 ${RB.sideLabel(side)}场上已无己方彩球，暗谋【移花接木】自动销毁并补抽 1 张牌。`);
      }
    }
  };

  // Max 1 card-play secret per card play: 22 (secret_counter) -> 23 (secret_watch)
  RB.checkCardPlaySecrets = function (caster, cardDef) {
    const st = RB.state;
    const defender = RB.getOpponent(caster);
    const defSide = st.sides[defender];

    // Priority 1: 截胡反制 (negates ANY skill card including secrets)
    const counterIdx = defSide.traps.findIndex(t => t.id === 'secret_counter');
    if (counterIdx !== -1) {
      defSide.traps.splice(counterIdx, 1);
      defSide.discard.push('secret_counter');
      RB.SFX.playTrap();
      RB.screenShake = Math.max(RB.screenShake, 11);
      RB.spawnBannerVFX(`🚫 ${RB.sideLabel(defender)}触发暗谋【截胡反制】！抵消【${cardDef.name}】！`, '#fb7185');
      RB.addLog('trap', `🚫 ${RB.sideLabel(defender)}触发暗谋【截胡反制】！${RB.sideLabel(caster)}打出的【${cardDef.name}】被直接抵消！`);
      return true;
    }

    // Priority 2: 坐山观虎 (opponent plays >= 4 cost card)
    if (cardDef.cost >= 4) {
      const watchIdx = defSide.traps.findIndex(t => t.id === 'secret_watch');
      if (watchIdx !== -1) {
        defSide.traps.splice(watchIdx, 1);
        defSide.discard.push('secret_watch');
        RB.drawCard(defender, '【坐山观虎】');
        RB.drawCard(defender, '【坐山观虎】');
        defSide.nextTurnBonusMana += 2;
        RB.SFX.playTrap();
        RB.spawnBannerVFX(`🐯 ${RB.sideLabel(defender)}触发暗谋【坐山观虎】！抽2牌+下轮+2费！`, '#fbbf24');
        RB.addLog('trap', `🐯 ${RB.sideLabel(defender)}触发暗谋【坐山观虎】！立刻抽 2 张牌，且下回合 +2 临时费！`);
      }
    }
    return false;
  };

  // Table Secret Priority 24: 移花接木
  RB.tryTriggerSecretSwap = function (cueBall, struckBall) {
    const st = RB.state;
    const tracker = st.shotTracker;
    if (!tracker || st.simMode !== 'shot' || tracker.tableSecretTriggered) return null;
    const actor = st.turn;
    const defender = RB.getOpponent(actor);
    const defSide = st.sides[defender];
    const idx = defSide.traps.findIndex(t => t.id === 'secret_swap');
    if (idx === -1) return null;

    // Triggers on opponent's REAL faction colored ball!
    if (struckBall.type !== 'object' || RB.getBallOwner(struckBall) !== actor) return null;
    const defenderBalls = RB.getRemainingOwnBalls(defender);
    if (defenderBalls.length === 0) {
      RB.checkTrapSwapAutoDestroy();
      return null;
    }

    const swapTarget = defenderBalls[Math.floor(Math.random() * defenderBalls.length)];
    defSide.traps.splice(idx, 1);
    defSide.discard.push('secret_swap');
    tracker.tableSecretTriggered = true;
    tracker.baitSwitchExempt = true;

    const oldX = struckBall.x, oldY = struckBall.y;
    struckBall.x = swapTarget.x;
    struckBall.y = swapTarget.y;
    swapTarget.x = oldX;
    swapTarget.y = oldY;

    RB.SFX.playTrap();
    RB.screenShake = Math.max(RB.screenShake, 10);
    RB.spawnBeamVFX(struckBall.x, struckBall.y, swapTarget.x, swapTarget.y, '#f43f5e', 0.95);
    RB.spawnRingVFX(swapTarget.x, swapTarget.y, 55, '#fbbf24', 5, 0.65);
    RB.spawnRingVFX(struckBall.x, struckBall.y, 55, '#22d3ee', 5, 0.65);
    RB.spawnBannerVFX(`🎭 ${RB.sideLabel(defender)}触发暗谋【移花接木】！两球瞬间调包！`, '#f43f5e');
    RB.addLog('trap', `🎭 ${RB.sideLabel(defender)}触发暗谋【移花接木】！被撞球与己方彩球瞬间互换坐标（保留动量、免首碰犯规）！`);
    RB.updateUI();
    return swapTarget;
  };

  // Table Secret Priority 25: 临时焊袋
  RB.tryTriggerSecretWeld = function (ball, pocket) {
    const st = RB.state;
    const tracker = st.shotTracker;
    if (!tracker || tracker.tableSecretTriggered) return false;
    if (st.simMode !== 'shot' && st.simMode !== 'snowball') return false;
    const actor = st.turn;
    const defender = RB.getOpponent(actor);
    const defSide = st.sides[defender];
    const idx = defSide.traps.findIndex(t => t.id === 'secret_weld');
    if (idx === -1) return false;

    const isTarget = (ball.type === 'object' && RB.getBallOwner(ball) === actor) || (ball.type === 'eight');
    if (!isTarget) return false;

    defSide.traps.splice(idx, 1);
    defSide.discard.push('secret_weld');
    tracker.tableSecretTriggered = true;

    const b = RB.getPlayBounds();
    const capR = RB.getPocketCaptureRadius(pocket);
    let dx = C.TABLE_CX - pocket.x, dy = C.TABLE_CY - pocket.y;
    let dl = Math.hypot(dx, dy);
    if (dl < 1) { dx = 1; dy = 0; dl = 1; }
    const nx = dx / dl, ny = dy / dl;
    const ejectDist = Math.max(capR, 44) + ball.r + 12;
    ball.x = Math.max(b.left + ball.r + 4, Math.min(b.right - ball.r - 4, pocket.x + nx * ejectDist));
    ball.y = Math.max(b.top + ball.r + 4, Math.min(b.bottom - ball.r - 4, pocket.y + ny * ejectDist));

    const curSpeed = Math.hypot(ball.vx, ball.vy);
    const bounceSpeed = Math.min(C.MAX_BALL_SPEED * 0.65, Math.max(curSpeed * 0.85, 9.5));
    ball.vx = nx * bounceSpeed;
    ball.vy = ny * bounceSpeed;
    ball.overpassRide = null;
    ball.immunePocketUid = pocket.uid;
    ball.immuneTimer = 0.45;

    RB.SFX.playTrap();
    RB.screenShake = Math.max(RB.screenShake, 11);
    RB.spawnSparks(pocket.x, pocket.y, '#fbbf24', 26);
    RB.spawnRingVFX(pocket.x, pocket.y, 76, '#fb7185', 5, 0.68);
    const bLabel = ball.type === 'eight' ? '黑 8' : (ball.isExtra ? '★球' : `${ball.num}号球`);
    RB.spawnBannerVFX(`🔒 ${RB.sideLabel(defender)}触发暗谋【临时焊袋】！弹回 ${bLabel}！`, '#fbbf24');
    RB.addLog('trap', `🔒 ${RB.sideLabel(defender)}触发暗谋【临时焊袋】！${pocket.name}弹出铁板取消进袋，将 ${bLabel} 弹回台面！`);
    RB.updateUI();
    return true;
  };

  // Table Secret Priority 26: 顺水推舟
  RB.tryTriggerSecretInterrupt = function (actor, opponent) {
    const st = RB.state;
    const tracker = st.shotTracker;
    if (!tracker || tracker.tableSecretTriggered) return false;
    const defSide = st.sides[opponent];
    const idx = defSide.traps.findIndex(t => t.id === 'secret_interrupt');
    if (idx === -1) return false;

    defSide.traps.splice(idx, 1);
    defSide.discard.push('secret_interrupt');
    tracker.tableSecretTriggered = true;
    RB.drawCard(opponent, '【顺水推舟】');

    RB.SFX.playTrap();
    RB.screenShake = Math.max(RB.screenShake, 10);
    RB.spawnBannerVFX(`🛑 ${RB.sideLabel(opponent)}触发暗谋【顺水推舟】！剥夺连杆出杆权并抽1牌！`, '#fbbf24');
    RB.addLog('trap', `🛑 ${RB.sideLabel(opponent)}触发暗谋【顺水推舟】！强行剥夺${RB.sideLabel(actor)}返还的出杆权（打断连杆，仍可出牌后点结束回合），${RB.sideLabel(opponent)}抽 1 张牌！`);
    return true;
  };

  // =========================================================================
  // CARD PLAYABILITY CHECK (GREY-OUT + EXACT REASON)
  // =========================================================================
  RB.getCardPlayBlockReason = function (side, cardId) {
    const st = RB.state;
    const def = RB.CARD_MAP[cardId];
    const s = st.sides[side];
    const opp = RB.getOpponent(side);

    if (st.privacyCurtain) return '等待换手';
    if (st.phase === 'simulating' || st.phase === 'gameover') return '结算中';
    if (st.turn !== side) return '非己方回合';

    const effCost = RB.getEffectiveCardCost(side, def);
    if (s.mana < effCost) return `需 ${effCost} 费`;

    if (def.category === 'cue') {
      if (st.shotsRemaining <= 0) return '无剩余出杆权';
      if (st.activeCueCard) return '本杆已有母球形态';
    }

    if (def.category === 'secret') {
      if (s.traps.length >= C.MAX_SECRETS) return `已达${C.MAX_SECRETS}道暗谋上限`;
      if (s.traps.some(t => t.id === cardId)) return '已有同名暗谋';
      if (cardId === 'secret_swap' && RB.getRemainingOwnBalls(side).length === 0) return '己方无剩余彩球';
    }

    if (cardId === 'black_hole_party' && st.blackHolePartyTurn) return '本回合已激活';
    if (cardId === 'gold_chip' && st.goldChip) return '场上已有筹码';
    if (cardId === 'snowball') {
      const cue = RB.getCueBall();
      if (!cue || cue.pocketed) return '白球不在台面';
    }
    if (cardId === 'airdrop_balls' && RB.getActiveBallCount() >= C.MAX_ON_TABLE_BALLS) return '已达30球上限';
    if (cardId === 'matryoshka_curse') {
      if (RB.getRemainingOwnBalls(opp).length === 0) return '敌方无剩余彩球';
      if (st.matryoshkaCurse && st.matryoshkaCurse.targetSide === opp) return '敌方已有套娃诅咒';
    }
    if (cardId === 'paint_bomb' && RB.getRemainingOwnBalls(side).length === 0) return '己方无剩余彩球';
    if (cardId === 'blind_box') {
      const targetables = st.balls.filter(b => !b.pocketed && b.type !== 'cue');
      if (targetables.length < 2) return '台面彩球不足2颗';
    }
    if (cardId === 'wash_hands') {
      if (st.shotsTakenThisTurn > 0) return '仅限未击球时用';
      if (RB.getRemainingOwnBalls(side).length === 0) return '己方无剩余彩球';
    }
    if (cardId === 'bloat_enemy') {
      if (RB.getRemainingOwnBalls(opp).length === 0) return '敌方无剩余彩球';
      if (st.bloatDebuff && st.bloatDebuff.targetSide === opp) return '敌方已膨胀';
    }
    if (cardId === 'timid_eight') {
      const e8 = RB.getEightBall();
      if (!e8 || e8.pocketed) return '黑8不在台面';
    }
    if (cardId === 'call_pocket') {
      if (st.shotsRemaining <= 0) return '需有剩余出杆权';
      if (st.callPocketBet && !st.callPocketBet.resolved) return '本杆已押注球袋';
    }

    return null;
  };

  // =========================================================================
  // EXECUTE CARD (ALL 26 CARDS)
  // =========================================================================
  RB.executeCard = function (side, handIndex, payload = {}) {
    const st = RB.state;
    const s = st.sides[side];
    const opp = RB.getOpponent(side);
    const oppSide = st.sides[opp];
    const cardId = s.hand[handIndex];
    if (!cardId) return false;
    const reason = RB.getCardPlayBlockReason(side, cardId);
    if (reason) return false;

    const def = RB.CARD_MAP[cardId];
    const paidCost = RB.getEffectiveCardCost(side, def);

    // Pay mana & remove from hand
    s.mana -= paidCost;
    s.hand.splice(handIndex, 1);

    // Check opponent's card-play secrets (22 Counter -> 23 Watch)
    const countered = RB.checkCardPlaySecrets(side, def);
    if (countered) {
      s.discard.push(cardId);
      RB.updateUI();
      return true;
    }

    if (def.category !== 'secret') {
      s.discard.push(cardId);
    }

    RB.SFX.playCard();
    const who = RB.sideLabel(side);

    switch (cardId) {
      // --- 5 SECRETS ---
      case 'secret_counter':
      case 'secret_watch':
      case 'secret_swap':
      case 'secret_weld':
      case 'secret_interrupt': {
        s.traps.push({ id: cardId, owner: side });
        if (st.mode === 'pve' && side === 'p2') {
          const rev = RB.peekAiTraps ? `（透视：${def.name}）` : '';
          RB.addLog('p2', `🕵️ AI 消耗 ${paidCost} 费挂上一道【暗谋】${rev}。`);
        } else {
          RB.addLog(side, `🕵️ ${who}挂上暗谋（${st.mode === 'pvp' ? '已加密' : def.name}，${paidCost}费）。`);
        }
        break;
      }

      // --- 1. OVERPASS (高架快车道) ---
      case 'overpass': {
        if (st.overpasses.length >= 3) st.overpasses.shift();
        st.overpasses.push({
          id: st.nextEffectId++,
          entryX: payload.entryX,
          entryY: payload.entryY,
          entryR: C.OVERPASS_ENTRY_R,
          exitUid: payload.exitUid,
          owner: side,
          roundsLeft: 2,
        });
        const exitP = RB.findPocketByUid(payload.exitUid);
        RB.SFX.playPortal();
        RB.spawnRingVFX(payload.entryX, payload.entryY, 48, '#38bdf8', 4, 0.55);
        if (exitP) RB.spawnBeamVFX(payload.entryX, payload.entryY, exitP.x, exitP.y, '#fbbf24', 0.8);
        RB.spawnBannerVFX(`🛣️ 高架快车道建成！直通 ${exitP ? exitP.name : '目标袋'}（2轮）！`, '#38bdf8');
        RB.addLog(side, `${who}架设【高架快车道】：球入匝道无视障碍加速直冲 ${exitP ? exitP.name : '球袋'}（持续2轮）！`);
        break;
      }

      // --- 2. MOLE HOLES (老鼠打洞) ---
      case 'mole_holes': {
        const b = RB.getPlayBounds();
        const spawnedHoles = [];
        for (let k = 0; k < 3; k++) {
          let chosen = null;
          for (let attempt = 0; attempt < 90; attempt++) {
            const tx = b.left + 85 + Math.random() * Math.max(40, b.width - 170);
            const ty = b.top + 70 + Math.random() * Math.max(40, b.height - 140);
            if (RB.isLegalCircleSpot(tx, ty, C.MOLE_HOLE_R, {
              pocketPadding: 28,
              ballPadding: 22, // STRICT: never under or right next to an existing ball!
              extraCircles: spawnedHoles,
            })) {
              chosen = { x: tx, y: ty, r: C.MOLE_HOLE_R };
              break;
            }
          }
          if (chosen) {
            spawnedHoles.push(chosen);
            st.moleHoles.push({
              id: st.nextEffectId++,
              x: chosen.x,
              y: chosen.y,
              r: C.MOLE_HOLE_R,
              owner: side,
              roundsLeft: 2,
              bornAnim: 1.0,
            });
            RB.spawnMoleVFX(chosen.x, chosen.y);
            RB.spawnRingVFX(chosen.x, chosen.y, 46, '#d97706', 4, 0.65);
          }
        }
        RB.SFX.playBurrow();
        RB.screenShake = Math.max(RB.screenShake, 9);
        RB.spawnBannerVFX(`🐹 老鼠打洞！台面钻出 ${spawnedHoles.length} 个合法临时地洞（2轮）！`, '#fbbf24');
        RB.addLog(side, `${who}发动【老鼠打洞】：钻地鼠在空位钻出 ${spawnedHoles.length} 个临时合法地洞（持续2轮）！`);
        break;
      }

      // --- 3. RUNAWAY SNOWBALL (暴走雪球) ---
      case 'snowball': {
        const cue = RB.getCueBall();
        const len = Math.hypot(payload.dirX, payload.dirY) || 1;
        const ux = payload.dirX / len, uy = payload.dirY / len;
        st.snowball = {
          active: true,
          x: cue.x + ux * (cue.r + 14),
          y: cue.y + uy * (cue.r + 14),
          vx: ux * 25,
          vy: uy * 25,
          r: 17,
          life: 3.1,
          maxLife: 3.1,
          rot: 0,
        };
        RB.SFX.playSnowball();
        RB.spawnBannerVFX('☃️ 暴走雪球出动！越撞越大暴力散堆！', '#bae6fd');
        RB.addLog(side, `${who}放出【暴走雪球】（不消耗出杆权），大雪球暴力弹射冲散球堆！`);
        RB.startSpecialSim('snowball');
        break;
      }

      // --- 4. SHRINK TABLE (缩地成寸) ---
      case 'shrink_table': {
        st.shrink = { owner: side, roundsLeft: 2 };
        RB.resolveBallOverlaps(true);
        RB.screenShake = Math.max(RB.screenShake, 10);
        RB.spawnBannerVFX('📐 缩地成寸！库边与6袋向内骤缩 22%（2轮）！', '#22d3ee');
        RB.addLog(side, `${who}发动【缩地成寸】：球桌向内收缩 22%（持续2轮），越界球已平滑推入！`);
        break;
      }

      // --- 5. BLACK HOLE PARTY (黑洞狂欢) ---
      case 'black_hole_party': {
        st.blackHolePartyTurn = true;
        for (const p of RB.getAllPockets()) RB.spawnRingVFX(p.x, p.y, 95, '#a78bfa', 5, 0.72);
        RB.spawnBannerVFX('🌀 黑洞狂欢！本回合全袋口翻倍并强力吸附一切球！', '#a78bfa');
        RB.addLog(side, `${who}发动【黑洞狂欢】：本回合全场球袋与地洞半径翻倍并产生强力吸力！`);
        break;
      }

      // --- 6. PORTAL POCKETS (传送球袋) ---
      case 'portal_pockets': {
        if (st.portals.length >= 2) st.portals.shift();
        st.portals.push({
          id: st.nextEffectId++,
          uidA: payload.uidA,
          uidB: payload.uidB,
          owner: side,
          roundsLeft: 2,
        });
        const pA = RB.findPocketByUid(payload.uidA);
        const pB = RB.findPocketByUid(payload.uidB);
        RB.SFX.playPortal();
        if (pA && pB) {
          RB.spawnBeamVFX(pA.x, pA.y, pB.x, pB.y, '#e879f9', 0.9);
          RB.spawnRingVFX(pA.x, pA.y, 52, '#22d3ee', 4, 0.6);
          RB.spawnRingVFX(pB.x, pB.y, 52, '#e879f9', 4, 0.6);
        }
        RB.spawnBannerVFX(`🚪 传送球袋连通！${pA ? pA.name : ''} ⇄ ${pB ? pB.name : ''}（1.4倍速喷射）！`, '#e879f9');
        RB.addLog(side, `${who}建立【传送球袋】：${pA ? pA.name : ''} ⇄ ${pB ? pB.name : ''}（持续2轮）！`);
        break;
      }

      // --- 7. AIRDROP BALLS (空投球雨) ---
      case 'airdrop_balls': {
        const oppFac = oppSide.faction;
        const count = RB.spawnExtraColoredBalls(oppFac, 3);
        RB.SFX.playInflate();
        RB.screenShake = Math.max(RB.screenShake, 8);
        RB.spawnBannerVFX(`🪂 空投球雨！天降 ${count} 颗敌方★彩球打断赛点！`, '#fb923c');
        RB.addLog(side, `${who}发动【空投球雨】：在台面中央空投 ${count} 颗全新${RB.factionLabel(oppFac)}★彩球！`);
        break;
      }

      // --- 8. MATRYOSHKA CURSE (套娃诅咒) ---
      case 'matryoshka_curse': {
        st.matryoshkaCurse = { targetSide: opp, caster: side, expiresAfterTurnOf: opp };
        RB.spawnBannerVFX(`🪆 套娃诅咒！${RB.sideLabel(opp)}每进1球，桌心爆出2颗新球！`, '#fb7185');
        RB.addLog(side, `${who}给${RB.sideLabel(opp)}挂上【套娃诅咒】（持续至对手下回合结束）：进 1 球爆 2 球！`);
        break;
      }

      // --- 9. PAINT BOMB (油漆炸弹) ---
      case 'paint_bomb': {
        const { own } = RB.getPaintBombTargets(side, payload.x, payload.y);
        const oppFac = oppSide.faction;
        own.forEach(b => {
          b.faction = oppFac;
          b.style = oppFac;
          RB.spawnSparks(b.x, b.y, '#fbbf24', 14);
        });
        RB.syncBallRadii();
        RB.SFX.playExplosion();
        RB.screenShake = Math.max(RB.screenShake, 11);
        RB.spawnPaintSplashVFX(payload.x, payload.y, C.PAINT_BOMB_R);
        RB.spawnBannerVFX(`🎨 油漆炸弹轰炸！${own.length} 颗己方球永久刷漆变敌球！`, '#fbbf24');
        RB.addLog(side, `${who}投掷【油漆炸弹】：爆炸圈内 ${own.length} 颗己方彩球永久刷漆转为${RB.factionLabel(oppFac)}球！`);
        RB.checkTrapSwapAutoDestroy();
        break;
      }

      // --- 10. BLIND BOX GAMBLE (盲盒赌局) ---
      case 'blind_box': {
        const targets = st.balls.filter(b => !b.pocketed && b.type !== 'cue');
        const coords = targets.map(b => ({ x: b.x, y: b.y }));
        // Fisher-Yates shuffle coordinates
        for (let i = coords.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [coords[i], coords[j]] = [coords[j], coords[i]];
        }
        targets.forEach((b, i) => {
          RB.spawnBeamVFX(b.x, b.y, coords[i].x, coords[i].y, '#a78bfa', 0.65);
          b.x = coords[i].x;
          b.y = coords[i].y;
          b.masked = true;
          RB.spawnRingVFX(b.x, b.y, 34, '#c084fc', 3, 0.55);
        });
        RB.resolveBallOverlaps(false);
        st.blindBox = {
          turnsLeft: 2,
          castTurnStamp: st.totalTurns,
          castPostShot: (st.shotsTakenThisTurn > 0 && st.shotsRemaining === 0),
        };
        RB.SFX.playPortal();
        RB.screenShake = Math.max(RB.screenShake, 10);
        RB.spawnBannerVFX('🎁 盲盒赌局开启！全场彩球与黑8套壳洗牌（2回合免首碰犯规）！', '#c084fc');
        RB.addLog(side, `${who}开启【盲盒赌局】：所有彩球与黑 8 套上 ? 神秘黑壳并随机互换坐标（持续 2 个完整行动回合，豁免首碰错球犯规）！`);
        break;
      }

      // --- 11. SWAP FACTIONS (乾坤大挪移) ---
      case 'swap_factions': {
        const tmp = st.sides.p1.faction;
        st.sides.p1.faction = st.sides.p2.faction;
        st.sides.p2.faction = tmp;
        RB.syncBallRadii();
        RB.SFX.playPortal();
        RB.screenShake = Math.max(RB.screenShake, 13);
        RB.spawnBannerVFX(`☯️ 乾坤大挪移！双方阵营永久互换（纯色 ⇄ 花色）！`, '#fbbf24');
        RB.addLog(side, `☯️ ${who}发动【乾坤大挪移】！P1 现执${RB.factionLabel(st.sides.p1.faction)}，${RB.sideLabel('p2')}现执${RB.factionLabel(st.sides.p2.faction)}！`);
        RB.checkTrapSwapAutoDestroy();
        break;
      }

      // --- 12. WASH HANDS (金盆洗手) ---
      case 'wash_hands': {
        const ownBalls = RB.getRemainingOwnBalls(side);
        const oppFac = oppSide.faction;
        ownBalls.forEach(b => {
          b.faction = oppFac;
          b.style = oppFac;
          RB.spawnRingVFX(b.x, b.y, 44, '#fbbf24', 4, 0.65);
          RB.spawnSparks(b.x, b.y, '#fbbf24', 12);
        });
        RB.syncBallRadii();

        // Lose shot right this turn & unlock End Turn!
        st.shotsRemaining = 0;
        st.washHandsUnlockedEndTurn = true;
        st.activeCueCard = null;
        if (st.phase === 'placing') st.phase = 'aiming';

        // Grant opponent ultimate counterattack window: Free Ball + draw 2 immediately + next turn cards -2 cost!
        st.pendingFreeBallForOpponent = true;
        RB.drawCard(opp, '【金盆洗手】补偿：');
        RB.drawCard(opp, '【金盆洗手】补偿：');
        oppSide.nextTurnCardDiscount = (oppSide.nextTurnCardDiscount || 0) + 2;

        RB.SFX.playExplosion();
        RB.screenShake = Math.max(RB.screenShake, 16);
        RB.spawnBannerVFX(`🧼 金盆洗手！${who}清空己球进入赛点！对手获自由球+抽2牌+全牌-2费！`, '#fde047', 3.0);
        RB.addLog('trap', `🧼 ${who}孤注一掷发动【金盆洗手】：场上全部 ${ownBalls.length} 颗己方球永久刷漆变敌球！本回合失去出杆权并解锁【结束回合】，同时赋予${RB.sideLabel(opp)}自由球 + 立刻抽 2 牌 + 下回合全手牌 -2 费！`);
        RB.checkTrapSwapAutoDestroy();
        break;
      }

      // --- 13. SHOVEL CUE (万宁大铁锹) ---
      case 'cue_shovel': {
        st.activeCueCard = 'cue_shovel';
        const cue = RB.getCueBall();
        if (cue) RB.spawnRingVFX(cue.x, cue.y, 52, '#fbbf24', 4, 0.6);
        RB.spawnBannerVFX('🪓 万宁大铁锹装备！本杆宽幅扇形暴力铲飞前方群球！', '#fbbf24');
        RB.addLog(side, `${who}激活母球形态【万宁大铁锹】：本杆白球附带宽大铁锹气浪！`);
        break;
      }

      // --- 14. GIANT BOWLING BALL (巨人保龄球) ---
      case 'cue_bowling': {
        st.activeCueCard = 'cue_bowling';
        RB.syncBallRadii();
        const cue = RB.getCueBall();
        if (cue) RB.spawnRingVFX(cue.x, cue.y, 68, '#a78bfa', 5, 0.65);
        RB.SFX.playInflate();
        RB.spawnBannerVFX('🎳 巨人保龄球！白球暴涨2.2倍重球碾压，免疫普通落袋！', '#a78bfa');
        RB.addLog(side, `${who}激活母球形态【巨人保龄球】：白球膨胀2.2倍且免疫普通球袋/地洞！`);
        break;
      }

      // --- 15. TIMID BLACK 8 (胆小黑 8) ---
      case 'timid_eight': {
        st.timidEight = { owner: side, roundsLeft: 2 };
        const e8 = RB.getEightBall();
        if (e8 && !e8.pocketed) RB.spawnRingVFX(e8.x, e8.y, 56, '#fde047', 4, 0.65);
        RB.spawnBannerVFX('😱 胆小黑 8！黑 8 吓破胆，见球就跑且死活不进洞（2轮）！', '#fde047');
        RB.addLog(side, `${who}发动【胆小黑 8】（持续2轮）：黑 8 将自动躲避靠近的球体并排斥所有袋口与地洞！`);
        break;
      }

      // --- 16. BLOAT ENEMY (暴食膨胀) ---
      case 'bloat_enemy': {
        st.bloatDebuff = { targetSide: opp, caster: side, expiresAfterTurnOf: opp };
        RB.syncBallRadii();
        for (const eb of RB.getRemainingOwnBalls(opp)) {
          RB.spawnRingVFX(eb.x, eb.y, 38, '#f472b6', 4, 0.55);
        }
        RB.SFX.playInflate();
        RB.spawnBannerVFX(`🎈 暴食膨胀！${RB.sideLabel(opp)}彩球变胖1.4倍，卡住普通袋口！`, '#f472b6');
        RB.addLog(side, `${who}发动【暴食膨胀】：${RB.sideLabel(opp)}所有彩球膨胀1.4倍无法掉入普通球袋/地洞（持续至对手下回合结束）！`);
        break;
      }

      // --- 17. STAR DESTROYER LASER (歼星激光) ---
      case 'star_laser': {
        const { x1, y1, x2, y2 } = payload;
        const { nx, ny, harvestBalls, knockEnemyBalls } = RB.getStarLaserTargets(side, x1, y1, x2, y2);
        RB.SFX.playLaser();
        RB.screenShake = Math.max(RB.screenShake, 16);
        RB.spawnFreeLaserVFX(x1, y1, x2, y2, side === 'p1' ? '#22d3ee' : '#fb7185');

        harvestBalls.forEach(hb => {
          if (hb.masked) hb.masked = false;
          hb.pocketed = true;
          hb.vx = 0; hb.vy = 0;
          RB.SFX.playPocket();
          RB.spawnRingVFX(hb.x, hb.y, 48, '#34d399', 4, 0.6);
          RB.spawnSparks(hb.x, hb.y, hb.color, 18);
          // Clear Loan Shark debt & trigger Matryoshka if applicable
          if (st.loanSharkDebts) st.loanSharkDebts.forEach(d => { d.cleared = true; });
          if (st.matryoshkaCurse && st.matryoshkaCurse.targetSide === side) {
            RB.spawnExtraColoredBalls(s.faction, 2);
          }
        });

        let knockedAny = false;
        knockEnemyBalls.forEach(({ ball: eb, signedDist }) => {
          const sign = signedDist >= 0 ? 1 : -1;
          const sp = 18.5;
          eb.vx += nx * sign * sp + (Math.random() - 0.5) * 3;
          eb.vy += ny * sign * sp + (Math.random() - 0.5) * 3;
          RB.clampBallSpeed(eb);
          knockedAny = true;
        });

        RB.spawnBannerVFX(`⚡ 歼星激光！收割 ${harvestBalls.length} 颗己球，炸飞 ${knockEnemyBalls.length} 颗敌球！`, '#fbbf24');
        RB.addLog(side, `${who}发射【歼星激光】：合法收割 ${harvestBalls.length} 颗己方球，将 ${knockEnemyBalls.length} 颗敌方球向两侧猛烈炸飞（严格绕过黑8与白球）！`);
        RB.checkTrapSwapAutoDestroy();

        if (knockedAny) {
          RB.startSpecialSim('laser_knockback');
        }
        break;
      }

      // --- 18. LOAN SHARK (高利贷) ---
      case 'loan_shark': {
        s.mana += 3;
        const d = RB.drawCard(side, '【高利贷】');
        st.loanSharkDebts.push({ cleared: false });
        RB.SFX.playCoin();
        RB.spawnBannerVFX('💸 高利贷！+3临时费 +1牌（本回合未再进己球将塞3球！）', '#fbbf24');
        RB.addLog(side, `💸 ${who}借下【高利贷】：+3 临时费并抽 1 牌${d && st.mode === 'pve' && side === 'p1' ? `（${RB.CARD_MAP[d].name}）` : ''}；此后本回合需再进 ≥1 己球还款！`);
        break;
      }

      // --- 19. ROULETTE COIN (轮盘硬币) ---
      case 'roulette_coin': {
        RB.SFX.playCoin();
        const heads = Math.random() < 0.5;
        if (heads) {
          s.mana += 4;
          const d = RB.drawCard(side, '【轮盘硬币】');
          RB.spawnBannerVFX('🪙 轮盘硬币：正面大赚！+4临时费 +1牌！', '#34d399');
          RB.addLog(side, `🪙 ${who}【轮盘硬币】正面！立刻 +4 临时费并抽 1 张牌${d && st.mode === 'pve' && side === 'p1' ? `（${RB.CARD_MAP[d].name}）` : ''}！`);
        } else {
          const cnt = RB.spawnExtraColoredBalls(s.faction, 2);
          RB.SFX.playInflate();
          RB.spawnBannerVFX(`🪙 轮盘硬币：反面爆雷！桌心刷出 ${cnt} 颗己方★彩球！`, '#fb7185');
          RB.addLog(side, `🪙 ${who}【轮盘硬币】反面惨败：桌心立刻刷出 ${cnt} 颗己方${RB.factionLabel(s.faction)}★彩球！`);
        }
        break;
      }

      // --- 20. CALL POCKET (叫袋梭哈) ---
      case 'call_pocket': {
        const p = RB.findPocketByUid(payload.pocketUid);
        st.callPocketBet = {
          side,
          pocketUid: payload.pocketUid,
          pocketName: p ? p.name : '指定球袋',
          resolved: false,
          won: false,
        };
        if (p) RB.spawnRingVFX(p.x, p.y, 64, '#fbbf24', 5, 0.7);
        RB.SFX.playCoin();
        RB.spawnBannerVFX(`🎯 叫袋梭哈：押注 ${p ? p.name : '球袋'}！中了+5费+2牌！`, '#fbbf24');
        RB.addLog(side, `🎯 ${who}发动【叫袋梭哈】：押注下一杆进 ${p ? p.name : '球袋'}（成功 +5 费 +2 牌，失败送对手 +2 费）！`);
        break;
      }

      // --- 21. GOLD CHIP (财神筹码) ---
      case 'gold_chip': {
        st.goldChip = { x: payload.x, y: payload.y, r: C.CHIP_R, owner: side };
        RB.SFX.playCoin();
        RB.spawnRingVFX(payload.x, payload.y, 58, '#fbbf24', 4, 0.6);
        RB.addLog(side, `${who}放下【财神筹码】：任意球最先撞到时，当前出杆方立刻 +3 临时费并抽 2 张牌！`);
        break;
      }
    }

    RB.updateUI();
    return true;
  };
})();
