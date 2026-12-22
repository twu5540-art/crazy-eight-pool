(() => {
  'use strict';

  const RB = (window.RB = window.RB || {});
  const C = RB.CONST;

  RB.gameSessionId = 0;
  RB.state = null;
  RB.peekAiTraps = false;
  RB.currentMode = 'pve'; // 'pve' | 'pvp'

  RB.mouse = { x: C.TABLE_CX, y: C.TABLE_CY, inside: false };
  RB.aim = { active: false, startX: 0, startY: 0, dirX: 1, dirY: 0, power: 0, pullLen: 0 };
  RB.targeting = null;
  RB.aiAimPreview = null;

  RB.canvas = document.getElementById('tableCanvas');
  RB.ctx = RB.canvas.getContext('2d');

  // =========================================================================
  // DECK (52 CARDS = 26x2 + OPENING HAND GUARANTEE) & 16-BALL TRIANGLE RACK
  // =========================================================================
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function createDeck() {
    const deck = [];
    for (const def of RB.CARD_DEFS) {
      deck.push(def.id, def.id);
    }
    return shuffle(deck);
  }

  function createSideState(initialFaction) {
    const deck = createDeck();
    const hand = [];

    // Guaranteed >= 1 two-cost Secret card
    const secIdx = deck.findIndex(id => RB.CARD_MAP[id].category === 'secret');
    if (secIdx !== -1) hand.push(deck.splice(secIdx, 1)[0]);

    // Guaranteed >= 1 0-3 cost non-Secret card
    const lowIdx = deck.findIndex(id => RB.CARD_MAP[id].category !== 'secret' && RB.CARD_MAP[id].cost <= 3);
    if (lowIdx !== -1) hand.push(deck.splice(lowIdx, 1)[0]);

    // Fill opening hand to 4 cards
    while (hand.length < 4 && deck.length > 0) hand.push(deck.pop());
    shuffle(hand);

    return {
      faction: initialFaction, // 'solid' | 'stripe' (swappable via 乾坤大挪移!)
      mana: 0,
      maxMana: C.START_MANA - 1, // Incremented +1 at start of Turn 1 => starts at 3 mana!
      effectiveMaxMana: C.START_MANA - 1,
      nextTurnBonusMana: 0,
      nextTurnBonusDraw: 0,
      nextTurnCardDiscount: 0,
      turnCardDiscount: 0,
      deck,
      discard: [],
      hand,
      traps: [], // max 3 distinct
    };
  }

  function createInitial16Balls() {
    const balls = [];
    // Cue Ball (id 0)
    balls.push({
      id: 0, num: 0, isExtra: false, type: 'cue', faction: 'cue', style: 'cue',
      color: '#f8fafc', x: C.BASE_LEFT + C.BASE_WIDTH * 0.25, y: C.TABLE_CY,
      vx: 0, vy: 0, r: C.BALL_R, pocketed: false, masked: false,
      overpassRide: null, portalCount: 0, immunePocketUid: null, immuneTimer: 0,
    });

    // Standard 15-ball tight triangle rack (1-2-3-4-5, Black 8 dead center of row 3)
    const apexX = C.BASE_LEFT + C.BASE_WIDTH * 0.67;
    const dx = C.BALL_R * Math.sqrt(3) + 0.12;
    const dy = C.BALL_R + 0.12;
    const coords = [
      [0,  0],                                         // row 0: apex
      [1, -1], [1,  1],                                // row 1
      [2, -2], [2,  0], [2,  2],                       // row 2 (center = 8-ball!)
      [3, -3], [3, -1], [3,  1], [3,  3],              // row 3
      [4, -4], [4, -2], [4,  0], [4,  2], [4,  4],     // row 4 (corners: 1 solid, 1 stripe)
    ];
    // 7 solids (1..7), 7 stripes (9..15), Black 8 at index 4
    const order = [1, 9, 2, 10, 8, 3, 4, 11, 5, 12, 6, 13, 7, 14, 15];

    order.forEach((num, idx) => {
      const [c, rOff] = coords[idx];
      let type = 'object', faction = 'solid', style = 'solid', color = RB.SOLID_COLORS[num];
      if (num === 8) {
        type = 'eight'; faction = 'eight'; style = 'eight'; color = '#111827';
      } else if (num >= 9) {
        faction = 'stripe'; style = 'stripe'; color = RB.STRIPE_COLORS[num];
      }
      balls.push({
        id: num, num, isExtra: false, type, faction, style, color,
        x: apexX + c * dx,
        y: C.TABLE_CY + rOff * dy,
        vx: 0, vy: 0, r: C.BALL_R, pocketed: false, masked: false,
        overpassRide: null, portalCount: 0, immunePocketUid: null, immuneTimer: 0,
      });
    });

    return balls;
  }

  // =========================================================================
  // LOGGING & CARD DRAW
  // =========================================================================
  RB.addLog = function (cls, text) {
    if (!RB.state) return;
    RB.state.logs.unshift({ cls, text });
    if (RB.state.logs.length > 80) RB.state.logs.pop();
    renderLogs();
  };

  RB.drawCard = function (side, reasonPrefix = '') {
    const st = RB.state;
    const s = st.sides[side];
    if (s.hand.length >= C.HAND_LIMIT) {
      if (st.mode === 'pvp' || side === 'p1') {
        RB.addLog('sys', `${reasonPrefix}${RB.sideLabel(side)}手牌已满(${C.HAND_LIMIT}张)，跳过抽牌。`);
      }
      return null;
    }
    if (s.deck.length === 0) {
      if (s.discard.length === 0) return null;
      s.deck = shuffle(s.discard.splice(0));
      RB.addLog('sys', `${RB.sideLabel(side)}牌库抽空，弃牌堆已重洗入牌库。`);
    }
    const cardId = s.deck.pop();
    s.hand.push(cardId);
    return cardId;
  };

  RB.isHumanTurn = function () {
    if (!RB.state) return false;
    return RB.state.mode === 'pvp' || RB.state.turn === 'p1';
  };

  RB.canEndTurnNow = function () {
    const st = RB.state;
    if (!st || st.privacyCurtain) return false;
    if (st.phase === 'simulating' || st.phase === 'gameover') return false;
    if (!RB.isHumanTurn()) return false;
    return st.shotsTakenThisTurn >= 1 || st.washHandsUnlockedEndTurn;
  };

  // =========================================================================
  // GAME INITIALIZATION & TURN LIFECYCLE
  // =========================================================================
  RB.initGame = function (mode = RB.currentMode) {
    RB.currentMode = mode;
    RB.gameSessionId++;
    RB.aim.active = false;
    RB.targeting = null;
    RB.aiAimPreview = null;
    RB.vfxList = [];
    RB.screenShake = 0;

    RB.state = {
      mode, // 'pve' | 'pvp'
      turn: 'p1',
      roundNumber: 1,
      totalTurns: 0,
      totalShots: 0,
      phase: 'aiming', // 'aiming' | 'placing' | 'simulating' | 'ai_thinking' | 'gameover'
      simMode: 'shot', // 'shot' | 'snowball' | 'laser_knockback'
      privacyCurtain: false,

      shotsRemaining: 1,
      shotsTakenThisTurn: 0,
      washHandsUnlockedEndTurn: false,
      pendingFreeBallForOpponent: false,

      ballInHand: false,
      placedCueThisTurn: false,
      winner: null,
      winReason: '',

      balls: createInitial16Balls(),
      nextBallId: 100,
      sides: {
        p1: createSideState('solid'),
        p2: createSideState('stripe'),
      },

      // Turn-scoped effects
      activeCueCard: null, // 'cue_shovel' | 'cue_bowling'
      blackHolePartyTurn: false,
      loanSharkDebts: [],
      callPocketBet: null, // { side, pocketUid, pocketName, resolved, won }
      snowball: null,

      // Persistent multi-round table toys & debuffs
      shrink: null,        // { owner, roundsLeft }
      moleHoles: [],       // [{ id, x, y, r, owner, roundsLeft, bornAnim }]
      overpasses: [],      // [{ id, entryX, entryY, entryR, exitUid, owner, roundsLeft }]
      portals: [],         // [{ id, uidA, uidB, owner, roundsLeft }]
      goldChip: null,      // { x, y, r, owner }
      timidEight: null,    // { owner, roundsLeft }
      bloatDebuff: null,   // { targetSide, caster, expiresAfterTurnOf }
      matryoshkaCurse: null, // { targetSide, caster, expiresAfterTurnOf }
      blindBox: null,      // { turnsLeft, castTurnStamp, castPostShot }

      nextEffectId: 1,
      shotTracker: null,
      logs: [],
    };

    closeModal('gameOverModal');
    closeModal('privacyCurtain');

    const modeName = mode === 'pve' ? '人机对战 (vs AI)' : '同屏双人 (本地 1v1)';
    RB.addLog('sys', `🎱 《疯癫中八台球 v2》开局！【${modeName}】16 球标准中八，满力开球痛快炸堆！`);
    RB.startTurn('p1', false, true);
  };

  function decrementEffectsForOwner(owner) {
    const st = RB.state;
    if (st.shrink && st.shrink.owner === owner) {
      st.shrink.roundsLeft--;
      if (st.shrink.roundsLeft <= 0) {
        st.shrink = null;
        RB.addLog('sys', '📐 【缩地成寸】到期，球桌恢复标准尺寸！');
      }
    }
    if (st.timidEight && st.timidEight.owner === owner) {
      st.timidEight.roundsLeft--;
      if (st.timidEight.roundsLeft <= 0) {
        st.timidEight = null;
        RB.addLog('sys', '😱 【胆小黑 8】到期，黑 8 恢复镇定！');
      }
    }
    st.moleHoles = st.moleHoles.filter(h => {
      if (h.owner === owner) h.roundsLeft--;
      return h.roundsLeft > 0;
    });
    st.overpasses = st.overpasses.filter(ov => {
      if (ov.owner === owner) ov.roundsLeft--;
      if (ov.roundsLeft <= 0) return false;
      return !!RB.findPocketByUid(ov.exitUid);
    });
    st.portals = st.portals.filter(pt => {
      if (pt.owner === owner) pt.roundsLeft--;
      if (pt.roundsLeft <= 0) return false;
      return !!RB.findPocketByUid(pt.uidA) && !!RB.findPocketByUid(pt.uidB);
    });
  }

  RB.startTurn = function (side, grantFreeBall, isFirstTurn = false) {
    const st = RB.state;
    st.turn = side;
    st.totalTurns++;
    if (!isFirstTurn && side === 'p1') st.roundNumber++;

    st.shotsRemaining = 1;
    st.shotsTakenThisTurn = 0;
    st.washHandsUnlockedEndTurn = false;
    st.pendingFreeBallForOpponent = false;
    st.ballInHand = grantFreeBall;
    st.placedCueThisTurn = false;
    st.activeCueCard = null;
    st.blackHolePartyTurn = false;
    st.loanSharkDebts = [];
    st.callPocketBet = null;
    st.snowball = null;

    RB.targeting = null;
    RB.aim.active = false;
    RB.aiAimPreview = null;

    if (!isFirstTurn) {
      decrementEffectsForOwner(side);
    }

    const s = st.sides[side];
    s.maxMana = Math.min(C.MAX_MANA_CAP, s.maxMana + 1);
    const bonusM = s.nextTurnBonusMana;
    const bonusD = s.nextTurnBonusDraw;
    const discount = s.nextTurnCardDiscount || 0;
    s.nextTurnBonusMana = 0;
    s.nextTurnBonusDraw = 0;
    s.nextTurnCardDiscount = 0;
    s.turnCardDiscount = discount;

    s.effectiveMaxMana = s.maxMana;
    s.mana = Math.max(1, s.effectiveMaxMana + bonusM);

    const totalDraw = 1 + bonusD;
    const drawnNames = [];
    for (let i = 0; i < totalDraw; i++) {
      const cid = RB.drawCard(side);
      if (cid) drawnNames.push(RB.CARD_MAP[cid].name);
    }

    const notes = [];
    if (bonusM > 0) notes.push(`+${bonusM}复仇/临时费`);
    if (bonusD > 0) notes.push(`+${bonusD}复仇抽牌`);
    if (discount > 0) notes.push(`全手牌-${discount}费`);
    if (grantFreeBall) notes.push('含自由球');
    const noteStr = notes.length ? `（${notes.join('，')}）` : '';
    const showDrawNames = st.mode === 'pve' && side === 'p1';
    const drawStr = drawnNames.length
      ? (showDrawNames ? `，抽到【${drawnNames.join('】【')}】` : `，抽 ${drawnNames.length} 张牌`)
      : '';
    RB.addLog(side, `🔄 ${RB.sideLabel(side)}回合开始：费用 ${s.mana}/${s.effectiveMaxMana}${noteStr}${drawStr}，获得 1 点出杆权。`);

    if (RB.isHumanTurn()) {
      st.phase = grantFreeBall ? 'placing' : 'aiming';
      // Local 1v1 Privacy Curtain on handoff (not on very first turn of the match)
      if (st.mode === 'pvp' && !isFirstTurn) {
        st.privacyCurtain = true;
        showPrivacyCurtain(side, noteStr);
      }
      RB.updateUI();
    } else {
      st.phase = 'ai_thinking';
      RB.updateUI();
      RB.scheduleAiTurn();
    }
  };

  RB.endCurrentTurn = function () {
    const st = RB.state;
    if (!st || st.phase === 'simulating' || st.phase === 'gameover') return;
    if (RB.isHumanTurn() && !RB.canEndTurnNow()) {
      RB.spawnBannerVFX('⚠️ 防挂机规则：请至少出杆 1 次（或打出金盆洗手）再结束回合！', '#fb7185');
      return;
    }

    const endingSide = st.turn;
    const nextSide = RB.getOpponent(endingSide);
    const endS = st.sides[endingSide];

    RB.targeting = null;
    RB.aim.active = false;

    // 1. Resolve unpaid Loan Shark debts!
    if (st.loanSharkDebts && st.loanSharkDebts.length > 0) {
      const unpaid = st.loanSharkDebts.filter(d => !d.cleared).length;
      if (unpaid > 0) {
        const added = RB.spawnExtraColoredBalls(endS.faction, unpaid * 3);
        RB.SFX.playInflate();
        RB.spawnBannerVFX(`💸 高利贷违约！债主强行在桌心塞入 ${added} 颗${RB.factionLabel(endS.faction)}球！`, '#fb7185');
        RB.addLog('foul', `💸 ${RB.sideLabel(endingSide)}未能偿还【高利贷】，债主在台面中央强行塞入 ${added} 颗己方★彩球！`);
      }
    }

    // 2. Resolve unresolved Call Pocket bet (if player ended turn without shooting)
    if (st.callPocketBet && !st.callPocketBet.resolved) {
      st.callPocketBet.resolved = true;
      st.sides[nextSide].nextTurnBonusMana += 2;
      RB.addLog('trap', `🎯 ${RB.sideLabel(endingSide)}押注【叫袋梭哈】未出杆兑现，${RB.sideLabel(nextSide)}下回合预约 +2 临时费！`);
    }

    // 3. Clear active turn discount & single-shot cue form
    endS.turnCardDiscount = 0;
    st.activeCueCard = null;

    // 4. Expire opponent-end debuffs (Bloat & Matryoshka)
    if (st.bloatDebuff && st.bloatDebuff.expiresAfterTurnOf === endingSide) {
      st.bloatDebuff = null;
      RB.addLog('sys', `🎈 ${RB.sideLabel(endingSide)}的【暴食膨胀】效果已解除，彩球恢复正常大小！`);
    }
    if (st.matryoshkaCurse && st.matryoshkaCurse.expiresAfterTurnOf === endingSide) {
      st.matryoshkaCurse = null;
      RB.addLog('sys', `🪆 ${RB.sideLabel(endingSide)}的【套娃诅咒】已解除！`);
    }
    RB.syncBallRadii();

    // 5. Decrement Blind Box turns (2 full action turns!)
    if (st.blindBox) {
      const skipJustCastPostShot = (st.blindBox.castTurnStamp === st.totalTurns && st.blindBox.castPostShot);
      if (!skipJustCastPostShot) {
        st.blindBox.turnsLeft--;
        if (st.blindBox.turnsLeft <= 0) {
          RB.peelAllBlindBoxes();
        }
      }
    }

    const freeBall = st.pendingFreeBallForOpponent;
    RB.startTurn(nextSide, freeBall, false);
  };

  // =========================================================================
  // SHOT LAUNCH & SPECIAL SIMULATIONS
  // =========================================================================
  RB.launchShot = function (dirX, dirY, powerRatio) {
    const st = RB.state;
    if (st.shotsRemaining <= 0) return;
    const cue = RB.getCueBall();
    if (!cue || cue.pocketed) return;

    const clampedRatio = Math.max(0.02, Math.min(1, powerRatio));
    const speed = C.MIN_SHOT_POWER + clampedRatio * (C.MAX_SHOT_POWER - C.MIN_SHOT_POWER);
    const len = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / len, uy = dirY / len;

    // Consume shot right & trigger Overheat charge on Shot #2+
    st.shotsRemaining--;
    st.shotsTakenThisTurn++;
    st.totalShots++;

    const opp = RB.getOpponent(st.turn);
    const oppSide = st.sides[opp];
    if (st.shotsTakenThisTurn === 2) {
      oppSide.nextTurnBonusMana += 1;
      RB.spawnBannerVFX(`🔥 贪刀第 2 杆！为${RB.sideLabel(opp)}下回合充能 +1 临时费！`, '#fb923c');
      RB.addLog('trap', `🔥 ${RB.sideLabel(st.turn)}连打第 2 杆触发【贪刀过热】：为${RB.sideLabel(opp)}下回合预约 +1 临时费！`);
    } else if (st.shotsTakenThisTurn >= 3) {
      oppSide.nextTurnBonusMana += 1;
      oppSide.nextTurnBonusDraw += 1;
      RB.spawnBannerVFX(`🔥🔥 严重贪刀第 ${st.shotsTakenThisTurn} 杆！送${RB.sideLabel(opp)} +1费 +1牌！`, '#fb7185');
      RB.addLog('trap', `🔥🔥 ${RB.sideLabel(st.turn)}连打第 ${st.shotsTakenThisTurn} 杆：额外为${RB.sideLabel(opp)}下回合预约 +1 临时费 +1 抽牌！`);
    }

    for (const b of st.balls) {
      b.portalCount = 0;
      b.immunePocketUid = null;
      b.immuneTimer = 0;
      b.overpassRide = null;
    }

    cue.vx = ux * speed;
    cue.vy = uy * speed;

    st.ballInHand = false;
    st.placedCueThisTurn = false;
    st.simMode = 'shot';
    st.phase = 'simulating';
    st.shotTracker = {
      actor: st.turn,
      ownRemainingBefore: RB.getRemainingOwnBalls(st.turn).length,
      firstHitBall: null,
      pocketedBalls: [],
      cueScratched: false,
      baitSwitchExempt: false,
      blindBoxExempt: !!(st.blindBox && st.blindBox.turnsLeft > 0),
      tableSecretTriggered: false,
      shoveledIds: new Set(),
      simElapsed: 0,
    };

    if (clampedRatio > 0.88) RB.screenShake = Math.max(RB.screenShake, 7);
    RB.SFX.playCueHit(clampedRatio);
    RB.updateUI();
  };

  RB.startSpecialSim = function (mode) {
    const st = RB.state;
    for (const b of st.balls) {
      b.portalCount = 0;
      b.immunePocketUid = null;
      b.immuneTimer = 0;
    }
    st.simMode = mode; // 'snowball' | 'laser_knockback'
    st.phase = 'simulating';
    st.shotTracker = {
      actor: st.turn,
      ownRemainingBefore: RB.getRemainingOwnBalls(st.turn).length,
      firstHitBall: null,
      pocketedBalls: [],
      cueScratched: false,
      baitSwitchExempt: true,
      blindBoxExempt: true,
      tableSecretTriggered: false,
      shoveledIds: new Set(),
      simElapsed: 0,
    };
    RB.updateUI();
  };

  // =========================================================================
  // SIMULATION RESOLUTION & GAME OVER
  // =========================================================================
  function endGame(winner, reason) {
    const st = RB.state;
    st.phase = 'gameover';
    st.winner = winner;
    st.winReason = reason;
    const playerWon = (st.mode === 'pvp') || (winner === 'p1');
    RB.SFX.playEnd(playerWon);
    RB.addLog('sys', `🏆 游戏结束！${RB.sideLabel(winner)}获胜：${reason}`);

    const titleEl = document.getElementById('gameOverTitle');
    if (st.mode === 'pve') {
      titleEl.textContent = winner === 'p1' ? '🎉 胜利！疯癫中八台球之王！' : '💀 败北！AI 赢下了这局';
      titleEl.style.color = winner === 'p1' ? '#34d399' : '#fb7185';
    } else {
      titleEl.textContent = `🏆 ${RB.sideLabel(winner)} 获胜！`;
      titleEl.style.color = winner === 'p1' ? '#22d3ee' : '#fb7185';
    }
    document.getElementById('gameOverReason').textContent = reason;
    openModal('gameOverModal');
    RB.updateUI();
  }

  RB.finishSimulation = function () {
    const st = RB.state;
    const tracker = st.shotTracker;
    const actor = tracker.actor;
    const opponent = RB.getOpponent(actor);

    // 1. Laser knockback sim finishes seamlessly
    if (st.simMode === 'laser_knockback') {
      st.phase = RB.isHumanTurn() ? (st.ballInHand ? 'placing' : 'aiming') : 'ai_thinking';
      RB.updateUI();
      if (!RB.isHumanTurn()) RB.scheduleAiTurn();
      return;
    }

    // 2. Snowball sim: balls pocketed settle under normal 8-ball rules, does NOT consume shot right!
    if (st.simMode === 'snowball') {
      st.snowball = null;
      const eightPocketed = tracker.pocketedBalls.some(x => x.ball.type === 'eight');
      if (eightPocketed) {
        if (tracker.ownRemainingBefore > 0 || tracker.cueScratched) {
          endGame(opponent, `${RB.sideLabel(actor)}的【暴走雪球】在己方球未清完或洗袋时将黑 8 撞进袋，判负！`);
          return;
        }
        endGame(actor, `${RB.sideLabel(actor)}清空己球后，【暴走雪球】将黑 8 合法轰进袋口，获胜！`);
        return;
      }
      if (tracker.cueScratched) {
        const cue = RB.getCueBall();
        if (cue) {
          const b = RB.getPlayBounds();
          const spot = RB.findSafeSpot(b.left + b.width * 0.25, C.TABLE_CY, cue.r, { ignoreBallId: 0 });
          cue.x = spot.x; cue.y = spot.y; cue.vx = 0; cue.vy = 0; cue.pocketed = false;
        }
      }
      st.phase = RB.isHumanTurn() ? (st.ballInHand ? 'placing' : 'aiming') : 'ai_thinking';
      RB.updateUI();
      if (!RB.isHumanTurn()) RB.scheduleAiTurn();
      return;
    }

    // 3. Normal Cue Shot Resolution
    st.activeCueCard = null;
    RB.syncBallRadii(); // Restore Giant Bowling Ball to normal cue size

    // Check Call Pocket miss penalty
    if (st.callPocketBet && !st.callPocketBet.resolved) {
      st.callPocketBet.resolved = true;
      st.sides[opponent].nextTurnBonusMana += 2;
      RB.spawnBannerVFX(`🎯 叫袋梭哈落空！${RB.sideLabel(opponent)}下回合 +2 临时费！`, '#fb7185');
      RB.addLog('trap', `🎯 ${RB.sideLabel(actor)}【叫袋梭哈】未进 ${st.callPocketBet.pocketName}，${RB.sideLabel(opponent)}下回合预约 +2 临时费！`);
    }

    const eightPocketed = tracker.pocketedBalls.some(x => x.ball.type === 'eight');

    // Evaluate fouls
    let foulReason = null;
    const hitBall = tracker.firstHitBall;

    if (tracker.cueScratched) {
      foulReason = '白球落袋（洗袋）';
    } else if (!hitBall) {
      foulReason = '白球未碰到任何彩球';
    } else if (!tracker.baitSwitchExempt && !tracker.blindBoxExempt) {
      if (tracker.ownRemainingBefore > 0) {
        if (hitBall.type === 'eight') {
          foulReason = '己方彩球未清完前首碰黑 8';
        } else if (RB.getBallOwner(hitBall) !== actor) {
          foulReason = `首碰敌方彩球(${hitBall.isExtra ? '★' : hitBall.num + '号'})`;
        }
      } else {
        if (hitBall.type !== 'eight') {
          foulReason = `己方球已清完，未首碰黑 8（首碰${hitBall.isExtra ? '★' : hitBall.num + '号'}）`;
        }
      }
    }

    // Dynamic 8-ball Win / Immediate Loss Check
    if (eightPocketed) {
      if (tracker.ownRemainingBefore > 0) {
        endGame(opponent, `${RB.sideLabel(actor)}在己方彩球尚未清完时将黑 8 打进袋，直接判负！`);
        return;
      }
      if (foulReason) {
        endGame(opponent, `${RB.sideLabel(actor)}打进黑 8 同时触发犯规（${foulReason}），直接判负！`);
        return;
      }
      endGame(actor, `${RB.sideLabel(actor)}清空己方全部彩球后物理合法撞进黑 8，完美获胜！`);
      return;
    }

    // Restore cue ball if scratched
    if (tracker.cueScratched) {
      const cue = RB.getCueBall();
      if (cue) {
        const b = RB.getPlayBounds();
        const spot = RB.findSafeSpot(b.left + b.width * 0.25, C.TABLE_CY, cue.r, { ignoreBallId: 0 });
        cue.x = spot.x; cue.y = spot.y; cue.vx = 0; cue.vy = 0; cue.pocketed = false;
      }
    }

    // Foul -> shot right = 0, opponent gets Free Ball on turn end, turn does NOT force-end!
    if (foulReason) {
      st.shotsRemaining = 0;
      st.pendingFreeBallForOpponent = true;
      RB.addLog('foul', `⚠️ ${RB.sideLabel(actor)}犯规（${foulReason}）！出杆权归零，换手时${RB.sideLabel(opponent)}将获【自由球】（可继续出牌后再点结束回合）。`);
      RB.spawnBannerVFX(`⚠️ 犯规！出杆权归零（换手送自由球，仍可出牌）`, '#fb7185');
    } else {
      // Legal shot! Did we pocket >= 1 own colored ball?
      const pocketedOwn = tracker.pocketedBalls.some(x => x.ball.type === 'object' && RB.getBallOwner(x.ball) === actor);
      if (pocketedOwn) {
        // Check Table Secret Priority 26: 顺水推舟
        if (RB.tryTriggerSecretInterrupt(actor, opponent)) {
          st.shotsRemaining = 0;
        } else {
          st.shotsRemaining = 1;
          const nextShotNum = st.shotsTakenThisTurn + 1;
          const heatHint = nextShotNum === 2
            ? '（再打将给对手+1费，也可见好就收点结束回合）'
            : `（再打将给对手+1费+1牌，也可点结束回合）`;
          RB.addLog(actor, `🔥 ${RB.sideLabel(actor)}合法进球，返还 1 点出杆权！${heatHint}`);
          RB.spawnBannerVFX(`🔥 合法进球！返还 1 点出杆权（可连杆或点结束回合）`, '#34d399');
        }
      } else {
        st.shotsRemaining = 0;
        RB.addLog('sys', `${RB.sideLabel(actor)}未进己方球，出杆权归零（可继续花剩余费用出牌，再点击【结束回合】）。`);
      }
    }

    st.phase = RB.isHumanTurn() ? 'aiming' : 'ai_thinking';
    RB.updateUI();
    if (!RB.isHumanTurn()) {
      RB.scheduleAiTurn();
    }
  };

  // =========================================================================
  // UI RENDERING
  // =========================================================================
  function showPrivacyCurtain(nextSide, noteStr) {
    const fac = RB.factionLabel(RB.state.sides[nextSide].faction);
    document.getElementById('curtainTitle').textContent = `轮到 ${RB.sideLabel(nextSide)}（${fac}）行动`;
    document.getElementById('curtainDesc').textContent = '同屏双人隐私保护已开启：请确保前一位玩家移开视线后，再点击继续查看手牌与暗谋。';
    const s = RB.state.sides[nextSide];
    document.getElementById('curtainMeta').textContent =
      `当前费用：${s.mana} / ${s.effectiveMaxMana} ${noteStr || ''} ｜ 手牌：${s.hand.length} 张 ｜ 剩余彩球：${RB.getRemainingOwnBalls(nextSide).length} 颗`;
    openModal('privacyCurtain');
  }

  RB.updateUI = function () {
    const st = RB.state;
    if (!st) return;

    const p1 = st.sides.p1;
    const p2 = st.sides.p2;

    // Mode toggle & peek AI visibility
    document.getElementById('modePveBtn').classList.toggle('active', st.mode === 'pve');
    document.getElementById('modePvpBtn').classList.toggle('active', st.mode === 'pvp');
    const peekBtn = document.getElementById('peekAiBtn');
    peekBtn.style.display = st.mode === 'pve' ? 'inline-flex' : 'none';

    // Side Badges (dynamic factions for 乾坤大挪移!)
    const p1Badge = document.getElementById('p1Badge');
    const p2Badge = document.getElementById('p2Badge');
    p1Badge.textContent = `${st.mode === 'pve' ? '🎯 玩家' : '🎯 P1'} · ${RB.factionLabel(p1.faction)}`;
    p2Badge.textContent = `${st.mode === 'pve' ? '🤖 AI' : '🔥 P2'} · ${RB.factionLabel(p2.faction)}`;
    p1Badge.classList.toggle('active-turn', st.turn === 'p1');
    p2Badge.classList.toggle('active-turn', st.turn === 'p2');

    // Center turn / shots / overheat / revenge / End Turn button
    const turnBadge = document.getElementById('turnBadge');
    turnBadge.textContent = `${RB.sideLabel(st.turn)} 回合`;
    turnBadge.className = `turn-pill ${st.turn}`;

    const shotBadge = document.getElementById('shotBadge');
    if (st.shotsRemaining > 0) {
      const nextNum = st.shotsTakenThisTurn + 1;
      if (nextNum === 1) {
        shotBadge.className = 'shot-pill';
        shotBadge.textContent = `出杆权: 1 · 首杆`;
      } else if (nextNum === 2) {
        shotBadge.className = 'shot-pill hot';
        shotBadge.textContent = `🔥 出杆权: 1 · 下杆贪刀(+1费)`;
      } else {
        shotBadge.className = 'shot-pill overheat';
        shotBadge.textContent = `🔥🔥 出杆权: 1 · 下杆第${nextNum}杆(+1费+1牌)`;
      }
    } else {
      shotBadge.className = 'shot-pill spent';
      shotBadge.textContent = `出杆权: 0 · 已打 ${st.shotsTakenThisTurn} 杆`;
    }

    const opp = RB.getOpponent(st.turn);
    const oppSide = st.sides[opp];
    const revEl = document.getElementById('revengeBadge');
    revEl.textContent = `${RB.sideLabel(opp)}下轮复仇：+${oppSide.nextTurnBonusMana}费 / +${oppSide.nextTurnBonusDraw}牌`;

    const endBtn = document.getElementById('endTurnBtn');
    const canEnd = RB.canEndTurnNow();
    endBtn.disabled = !canEnd;
    endBtn.classList.toggle('pulse-ready', canEnd && st.shotsRemaining === 0);

    // Mana & Deck stats
    document.getElementById('p1ManaHud').textContent =
      `${p1.mana} / ${p1.effectiveMaxMana}${p1.turnCardDiscount ? ` (全牌-${p1.turnCardDiscount})` : ''}`;
    document.getElementById('p1ManaPill').classList.toggle('overcharged', p1.mana > p1.effectiveMaxMana);
    document.getElementById('p2ManaHud').textContent =
      `${p2.mana} / ${p2.effectiveMaxMana}${p2.turnCardDiscount ? ` (全牌-${p2.turnCardDiscount})` : ''}`;
    document.getElementById('p2ManaPill').classList.toggle('overcharged', p2.mana > p2.effectiveMaxMana);

    document.getElementById('p1DeckHud').textContent = `牌库 ${p1.deck.length} | 弃牌 ${p1.discard.length}`;
    document.getElementById('p2DeckHud').textContent = `手牌 ${p2.hand.length} | 牌库 ${p2.deck.length}`;

    const viewSide = (st.mode === 'pvp') ? st.turn : 'p1';
    document.getElementById('handTitleText').textContent =
      `🃏 ${RB.sideLabel(viewSide)} 手牌（上限 ${C.HAND_LIMIT} · 每杆限 1 张【母球形态】· 暗谋上限 ${C.MAX_SECRETS}）`;
    document.getElementById('handCountText').textContent = `${st.sides[viewSide].hand.length} / ${C.HAND_LIMIT}`;
    document.getElementById('roundCountText').textContent = `第 ${st.roundNumber} 轮 · 场上 ${RB.getActiveBallCount()}/${C.MAX_ON_TABLE_BALLS} 球`;

    renderMiniBalls('p1BallsHud', 'p1');
    renderMiniBalls('p2BallsHud', 'p2');
    renderTrapSlots('p1');
    renderTrapSlots('p2');
    renderBanner();
    renderHand(viewSide);
  };

  function renderMiniBalls(elId, side) {
    const st = RB.state;
    const el = document.getElementById(elId);
    const fac = st.sides[side].faction;
    const balls = st.balls.filter(b => b.type === 'object' && b.faction === fac);
    const remaining = balls.filter(b => !b.pocketed);

    // Sort: active first, then by number
    balls.sort((a, b) => (a.pocketed === b.pocketed ? a.id - b.id : (a.pocketed ? 1 : -1)));

    // Keep compact if many extra balls were spawned
    const displayBalls = balls.slice(0, 10);
    let html = '';
    for (const b of displayBalls) {
      const label = b.isExtra ? '★' : String(b.num);
      const extraCls = b.isExtra ? 'extra-ball' : '';
      if (b.style === 'stripe') {
        html += `<span class="mini-ball stripe ${extraCls} ${b.pocketed ? 'pocketed' : ''}" style="--stripe-color:${b.color}"><span>${label}</span></span>`;
      } else {
        html += `<span class="mini-ball ${extraCls} ${b.pocketed ? 'pocketed' : ''}" style="background:${b.color}">${label}</span>`;
      }
    }
    if (remaining.length === 0) {
      html += `<span class="mini-ball eight-ready" title="已清台，合法打进黑8获胜">8</span>`;
    } else {
      html += `<span class="mini-count-tag">剩${remaining.length}</span>`;
    }
    el.innerHTML = html;
  }

  function renderTrapSlots(side) {
    const st = RB.state;
    const traps = st.sides[side].traps;
    const titleEl = document.getElementById(`${side}TrapTitle`);
    if (titleEl) titleEl.textContent = `${RB.sideLabel(side)} 暗谋 (${traps.length}/${C.MAX_SECRETS})`;

    // Visibility rules:
    // - During PvP privacyCurtain: hide BOTH sides!
    // - In PvP: show ONLY active turn player's secrets!
    // - In PvE: show P1 secrets always; show AI secrets only when peekAiTraps is ON!
    let canReveal = false;
    if (!st.privacyCurtain) {
      if (st.mode === 'pvp') canReveal = (st.turn === side);
      else canReveal = (side === 'p1') || RB.peekAiTraps;
    }

    for (let i = 0; i < C.MAX_SECRETS; i++) {
      const el = document.getElementById(`${side}Trap${i}`);
      const trap = traps[i];
      if (!trap) {
        el.className = 'trap-slot';
        el.innerHTML = '空暗谋槽';
      } else {
        const def = RB.CARD_MAP[trap.id];
        el.className = `trap-slot filled ${side === 'p1' ? 'p1-trap' : ''}`;
        if (canReveal) {
          el.innerHTML = `
            <div class="trap-icon">${def.icon}</div>
            <div class="trap-name">${def.name}</div>
            <div class="trap-sub">${(st.mode === 'pve' && side === 'p2') ? '👁 透视中' : def.catLabel}</div>
          `;
        } else {
          el.innerHTML = `
            <div class="trap-icon">❓</div>
            <div class="trap-name">未知暗谋</div>
            <div class="trap-sub">对手奥秘</div>
          `;
        }
      }
    }
  }

  function renderBanner() {
    const st = RB.state;
    const banner = document.getElementById('promptBanner');
    const textEl = document.getElementById('promptText');
    const modsEl = document.getElementById('activeModsStrip');
    const actEl = document.getElementById('bannerActions');

    banner.className = `banner ${st.turn === 'p2' ? 'p2-banner' : ''}`;
    actEl.innerHTML = '';

    const chips = [];
    if (st.activeCueCard) {
      const def = RB.CARD_MAP[st.activeCueCard];
      chips.push(`<span class="mod-chip cue">${def.icon} 母球：${def.name}</span>`);
    }
    if (st.blackHolePartyTurn) chips.push(`<span class="mod-chip table">🌀 黑洞狂欢</span>`);
    if (st.shrink) chips.push(`<span class="mod-chip table">📐 缩地(剩${st.shrink.roundsLeft}轮)</span>`);
    if (st.timidEight) chips.push(`<span class="mod-chip gold">😱 胆小黑8(剩${st.timidEight.roundsLeft}轮)</span>`);
    if (st.bloatDebuff) chips.push(`<span class="mod-chip curse">🎈 ${RB.sideLabel(st.bloatDebuff.targetSide)}球膨胀中</span>`);
    if (st.matryoshkaCurse) chips.push(`<span class="mod-chip curse">🪆 ${RB.sideLabel(st.matryoshkaCurse.targetSide)}套娃诅咒</span>`);
    if (st.blindBox) chips.push(`<span class="mod-chip blind">🎁 盲盒(剩${st.blindBox.turnsLeft}回合)</span>`);
    if (st.callPocketBet && !st.callPocketBet.resolved) chips.push(`<span class="mod-chip gold">🎯 押注${st.callPocketBet.pocketName}</span>`);
    const unpaidLoan = st.loanSharkDebts.filter(d => !d.cleared).length;
    if (unpaidLoan > 0) chips.push(`<span class="mod-chip curse">💸 欠高利贷×${unpaidLoan}</span>`);
    modsEl.innerHTML = chips.join('');

    if (st.phase === 'gameover') {
      textEl.textContent = `🏆 对局结束：${st.winReason}`;
      return;
    }
    if (!RB.isHumanTurn()) {
      textEl.textContent = st.phase === 'simulating' ? '🤖 AI 击球/技能结算中…' : '🤖 AI 正在思考出牌、出杆与贪刀风险…';
      return;
    }
    if (st.phase === 'simulating') {
      const simLabels = {
        shot: '🎱 高速物理碰撞结算中…',
        snowball: '☃️ 暴走雪球狂暴散堆中…',
        laser_knockback: '⚡ 歼星激光震飞敌球中…',
      };
      textEl.textContent = simLabels[st.simMode] || '结算中…';
      return;
    }

    const targeting = RB.targeting;
    if (targeting) {
      banner.classList.add('targeting');
      const cid = targeting.cardId;
      if (cid === 'overpass') {
        textEl.textContent = targeting.step === 1
          ? '🛣️ 【高架快车道】第 1 步：点击台面空位设置入口匝道。'
          : '🛣️ 【高架快车道】第 2 步：点击任意 1 个球袋（含地洞）作为高架出口。';
      } else if (cid === 'portal_pockets') {
        textEl.textContent = targeting.step === 1
          ? '🚪 【传送球袋】第 1 步：点击第 1 个球袋。'
          : '🚪 【传送球袋】第 2 步：点击另 1 个不同球袋建立双向传送门。';
      } else if (cid === 'snowball') {
        textEl.textContent = '☃️ 【暴走雪球】：点击台面方向，从白球处放出越撞越大的暴走雪球（不耗出杆权）！';
      } else if (cid === 'paint_bomb') {
        textEl.textContent = '🎨 【油漆炸弹】：移动预览爆炸圈，点击投掷将圈内己方彩球永久刷漆变敌球！';
      } else if (cid === 'star_laser') {
        textEl.textContent = '⚡ 【歼星激光】：在台面按住拖拽任意两点确定激光角度与位置，松手发射！（滚轮/R键也可旋转）';
      } else if (cid === 'call_pocket') {
        textEl.textContent = '🎯 【叫袋梭哈】：点击 1 个球袋（含地洞）押注，下一杆己方球入该袋立刻 +5费 +2牌！';
      } else if (cid === 'gold_chip') {
        textEl.textContent = '💰 【财神筹码】：点击台面合法空位放置黄金筹码。';
      }
      actEl.innerHTML = `<button class="btn danger" id="cancelTargetBtn">✕ 取消施法</button>`;
      document.getElementById('cancelTargetBtn').onclick = () => { RB.targeting = null; RB.updateUI(); };
      return;
    }

    if (st.phase === 'placing') {
      banner.classList.add('targeting');
      textEl.textContent = `🧲 ${RB.sideLabel(st.turn)}自由球模式：点击台面合法空位摆放白球（也可先出牌）。`;
      return;
    }

    const ownLeft = RB.getRemainingOwnBalls(st.turn).length;
    const facStr = RB.factionLabel(st.sides[st.turn].faction);
    const goalHint = ownLeft > 0 ? `剩余${facStr}球 ${ownLeft} 颗` : '已清台！合法撞进黑 8 即获胜';
    if (st.shotsRemaining > 0) {
      const heatTip = st.shotsTakenThisTurn >= 1
        ? '（可继续连杆贪刀，或点击上方【结束回合】见好就收）'
        : '（可先出牌，或反向拖拽拉杆出杆）';
      textEl.textContent = `🎯 ${RB.sideLabel(st.turn)}回合（${goalHint}）：${heatTip}`;
    } else {
      textEl.textContent = `✅ ${RB.sideLabel(st.turn)}本回合出杆权已用完（${goalHint}）：仍可花剩余费用出牌，完成后点击【结束回合】！`;
    }

    if (st.placedCueThisTurn && st.shotsRemaining > 0) {
      actEl.innerHTML = `<button class="btn primary" id="repositionCueBtn">🧲 重摆自由球</button>`;
      document.getElementById('repositionCueBtn').onclick = () => {
        st.ballInHand = true;
        st.phase = 'placing';
        RB.aim.active = false;
        RB.updateUI();
      };
    }
  }

  function renderHand(viewSide) {
    const st = RB.state;
    const container = document.getElementById('handCards');
    container.innerHTML = '';

    if (st.privacyCurtain) {
      container.innerHTML = `<div class="hand-hidden-mask">🛡️ 同屏双人换手隐私遮罩开启中，手牌已隐藏</div>`;
      return;
    }

    const hand = st.sides[viewSide].hand;
    hand.forEach((cid, idx) => {
      const def = RB.CARD_MAP[cid];
      const effCost = RB.getEffectiveCardCost(viewSide, def);
      const isDiscounted = effCost < def.cost;
      const blockReason = RB.getCardPlayBlockReason(viewSide, cid);
      const isSelected = RB.targeting && RB.targeting.cardIndex === idx;

      const cardEl = document.createElement('div');
      cardEl.className = `card ${blockReason ? 'disabled' : ''} ${isSelected ? 'selected' : ''}`;
      cardEl.innerHTML = `
        <div class="card-top">
          <span class="card-cost ${isDiscounted ? 'discounted' : (effCost === 0 ? 'zero' : '')}" title="原价 ${def.cost} 费">${effCost}</span>
          <span class="card-cat cat-${def.category}">${def.catLabel}</span>
        </div>
        <div class="card-title">${def.icon} ${def.name}</div>
        <div class="card-desc">${def.desc}</div>
        ${blockReason ? `<div class="card-reason">${blockReason}</div>` : ''}
      `;
      if (!blockReason) {
        cardEl.onclick = () => onHumanCardClick(viewSide, idx);
      }
      container.appendChild(cardEl);
    });
  }

  function renderLogs() {
    const list = document.getElementById('logList');
    if (!list || !RB.state) return;
    list.innerHTML = RB.state.logs.map(l => `<div class="log-item ${l.cls}">${l.text}</div>`).join('');
  }

  // =========================================================================
  // HUMAN INPUT & TARGETING INTERACTIONS
  // =========================================================================
  function onHumanCardClick(side, handIndex) {
    const st = RB.state;
    if (!RB.isHumanTurn() || st.turn !== side || st.privacyCurtain) return;
    if (st.phase !== 'aiming' && st.phase !== 'placing') return;

    const cid = st.sides[side].hand[handIndex];
    const def = RB.CARD_MAP[cid];
    if (RB.getCardPlayBlockReason(side, cid)) return;

    if (RB.targeting && RB.targeting.cardIndex === handIndex) {
      RB.targeting = null;
      RB.updateUI();
      return;
    }

    RB.aim.active = false;
    if (def.target === 'none') {
      RB.targeting = null;
      RB.executeCard(side, handIndex, {});
    } else {
      RB.targeting = {
        side,
        cardIndex: handIndex,
        cardId: cid,
        step: 1,
        entryPos: null,
        firstPocketUid: null,
        hoverAngle: 0,
        laserDrag: { active: false, x1: 0, y1: 0, x2: 0, y2: 0 },
      };
      RB.updateUI();
    }
  }

  function getCanvasCoords(e) {
    const rect = RB.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (C.CANVAS_W / rect.width),
      y: (e.clientY - rect.top) * (C.CANVAS_H / rect.height),
    };
  }

  function findClickedPocket(x, y) {
    let best = null, bestD = Infinity;
    for (const p of RB.getAllPockets()) {
      const d = Math.hypot(x - p.x, y - p.y);
      const hitR = RB.getPocketCaptureRadius(p) + 22;
      if (d <= hitR && d < bestD) { bestD = d; best = p; }
    }
    return best;
  }

  function handleTargetingMouseDown(x, y) {
    const tg = RB.targeting;
    const cid = tg.cardId;

    if (cid === 'star_laser') {
      tg.laserDrag = { active: true, x1: x, y1: y, x2: x + Math.cos(tg.hoverAngle) * 100, y2: y + Math.sin(tg.hoverAngle) * 100 };
      return;
    }

    if (cid === 'gold_chip') {
      if (!RB.isLegalCircleSpot(x, y, C.CHIP_R)) {
        RB.spawnBannerVFX('此处无法放置筹码（请避开球体、袋口与高架入口）', '#fb7185');
        return;
      }
      const { side, cardIndex } = tg;
      RB.targeting = null;
      RB.executeCard(side, cardIndex, { x, y });
    } else if (cid === 'overpass') {
      if (tg.step === 1) {
        if (!RB.isLegalCircleSpot(x, y, C.OVERPASS_ENTRY_R, { pocketPadding: 14, ballPadding: 6 })) {
          RB.spawnBannerVFX('高架入口需放在远离球体与袋口的合法空位！', '#fb7185');
          return;
        }
        tg.entryPos = { x, y };
        tg.step = 2;
        RB.updateUI();
      } else {
        const p = findClickedPocket(x, y);
        if (!p) {
          RB.spawnBannerVFX('请点击任意 1 个球袋（或地洞）作为高架出口！', '#fbbf24');
          return;
        }
        const { side, cardIndex, entryPos } = tg;
        RB.targeting = null;
        RB.executeCard(side, cardIndex, { entryX: entryPos.x, entryY: entryPos.y, exitUid: p.uid });
      }
    } else if (cid === 'portal_pockets') {
      const p = findClickedPocket(x, y);
      if (!p) {
        RB.spawnBannerVFX('请点击 1 个球袋（含地洞）！', '#fbbf24');
        return;
      }
      if (tg.step === 1) {
        tg.firstPocketUid = p.uid;
        tg.step = 2;
        RB.updateUI();
      } else {
        if (p.uid === tg.firstPocketUid) {
          RB.spawnBannerVFX('请选择另 1 个不同的球袋！', '#fb7185');
          return;
        }
        const { side, cardIndex, firstPocketUid } = tg;
        RB.targeting = null;
        RB.executeCard(side, cardIndex, { uidA: firstPocketUid, uidB: p.uid });
      }
    } else if (cid === 'call_pocket') {
      const p = findClickedPocket(x, y);
      if (!p) {
        RB.spawnBannerVFX('请点击 1 个球袋（含地洞）进行押注！', '#fbbf24');
        return;
      }
      const { side, cardIndex } = tg;
      RB.targeting = null;
      RB.executeCard(side, cardIndex, { pocketUid: p.uid });
    } else if (cid === 'snowball') {
      const cue = RB.getCueBall();
      if (!cue || cue.pocketed) return;
      const dx = x - cue.x, dy = y - cue.y;
      if (Math.hypot(dx, dy) < 5) {
        RB.spawnBannerVFX('请点击白球以外的方向发射雪球！', '#fbbf24');
        return;
      }
      const { side, cardIndex } = tg;
      RB.targeting = null;
      RB.executeCard(side, cardIndex, { dirX: dx, dirY: dy });
    } else if (cid === 'paint_bomb') {
      const { side, cardIndex } = tg;
      RB.targeting = null;
      RB.executeCard(side, cardIndex, { x, y });
    }
  }

  RB.canvas.addEventListener('contextmenu', e => {
    e.preventDefault();
    if (RB.aim.active) RB.aim.active = false;
    else if (RB.targeting) { RB.targeting = null; RB.updateUI(); }
  });

  RB.canvas.addEventListener('wheel', e => {
    if (RB.targeting && RB.targeting.cardId === 'star_laser') {
      e.preventDefault();
      RB.targeting.hoverAngle += (e.deltaY > 0 ? 1 : -1) * (Math.PI / 18);
    }
  }, { passive: false });

  window.addEventListener('mousemove', e => {
    const pt = getCanvasCoords(e);
    RB.mouse.x = pt.x; RB.mouse.y = pt.y;

    if (RB.targeting && RB.targeting.cardId === 'star_laser' && RB.targeting.laserDrag.active) {
      RB.targeting.laserDrag.x2 = pt.x;
      RB.targeting.laserDrag.y2 = pt.y;
      return;
    }

    if (RB.aim.active) {
      const dx = RB.aim.startX - pt.x, dy = RB.aim.startY - pt.y;
      const len = Math.hypot(dx, dy);
      RB.aim.pullLen = len;
      if (len >= C.CANCEL_DEADZONE) {
        RB.aim.dirX = dx / len; RB.aim.dirY = dy / len;
        RB.aim.power = Math.min(1, (len - C.CANCEL_DEADZONE) / (C.MAX_PULL_DIST - C.CANCEL_DEADZONE));
      } else {
        RB.aim.power = 0;
      }
    }
  });

  RB.canvas.addEventListener('mouseenter', () => { RB.mouse.inside = true; });
  RB.canvas.addEventListener('mouseleave', () => { RB.mouse.inside = false; });

  RB.canvas.addEventListener('mousedown', e => {
    RB.SFX.ensure();
    if (e.button === 2) {
      RB.aim.active = false;
      if (RB.targeting) { RB.targeting = null; RB.updateUI(); }
      return;
    }
    if (e.button !== 0) return;
    const st = RB.state;
    if (!st || st.privacyCurtain || !RB.isHumanTurn() || st.phase === 'simulating' || st.phase === 'gameover') return;

    const pt = getCanvasCoords(e);
    RB.mouse.x = pt.x; RB.mouse.y = pt.y;

    if (RB.targeting) {
      handleTargetingMouseDown(pt.x, pt.y);
      return;
    }

    if (st.phase === 'placing') {
      const cue = RB.getCueBall();
      if (RB.isLegalCueSpot(pt.x, pt.y)) {
        cue.x = pt.x; cue.y = pt.y;
        cue.vx = 0; cue.vy = 0; cue.pocketed = false;
        st.ballInHand = false;
        st.placedCueThisTurn = true;
        st.phase = 'aiming';
        RB.spawnRingVFX(cue.x, cue.y, 36, '#34d399', 3);
        RB.updateUI();
      } else {
        RB.spawnBannerVFX('此处不可摆放白球（请避开球体、筹码、高架与袋口）', '#fb7185');
      }
      return;
    }

    if (st.phase === 'aiming') {
      if (st.shotsRemaining <= 0) {
        RB.spawnBannerVFX('本回合出杆权已用完！可继续出牌或点击上方【结束回合】', '#fbbf24');
        return;
      }
      RB.aim.active = true;
      RB.aim.startX = pt.x; RB.aim.startY = pt.y;
      RB.aim.pullLen = 0; RB.aim.power = 0;
    }
  });

  window.addEventListener('mouseup', e => {
    if (e.button !== 0) return;

    // Release Star Destroyer Laser drag to fire!
    if (RB.targeting && RB.targeting.cardId === 'star_laser' && RB.targeting.laserDrag.active) {
      const tg = RB.targeting;
      const d = tg.laserDrag;
      d.active = false;
      let x1 = d.x1, y1 = d.y1, x2 = d.x2, y2 = d.y2;
      if (Math.hypot(x2 - x1, y2 - y1) < 8) {
        x2 = x1 + Math.cos(tg.hoverAngle) * 120;
        y2 = y1 + Math.sin(tg.hoverAngle) * 120;
      }
      const { side, cardIndex } = tg;
      RB.targeting = null;
      RB.executeCard(side, cardIndex, { x1, y1, x2, y2 });
      return;
    }

    if (!RB.aim.active) return;
    RB.aim.active = false;
    const st = RB.state;
    if (st && RB.isHumanTurn() && st.phase === 'aiming' && st.shotsRemaining > 0 && RB.aim.pullLen >= C.CANCEL_DEADZONE && RB.aim.power > 0.01) {
      RB.launchShot(RB.aim.dirX, RB.aim.dirY, RB.aim.power);
    }
  });

  window.addEventListener('keydown', e => {
    if (e.key === 'r' || e.key === 'R') {
      if (RB.targeting && RB.targeting.cardId === 'star_laser') {
        RB.targeting.hoverAngle += Math.PI / 12;
      }
    } else if (e.key === 'Escape') {
      if (RB.aim.active) RB.aim.active = false;
      if (RB.targeting) { RB.targeting = null; RB.updateUI(); }
      closeModal('rulesModal');
    }
  });

  // =========================================================================
  // MODALS, TOOLBAR & MAIN LOOP
  // =========================================================================
  function openModal(id) { document.getElementById(id).classList.add('open'); }
  function closeModal(id) { document.getElementById(id).classList.remove('open'); }

  document.getElementById('endTurnBtn').onclick = () => RB.endCurrentTurn();
  document.getElementById('modePveBtn').onclick = () => { if (RB.currentMode !== 'pve') RB.initGame('pve'); };
  document.getElementById('modePvpBtn').onclick = () => { if (RB.currentMode !== 'pvp') RB.initGame('pvp'); };

  document.getElementById('curtainContinueBtn').onclick = () => {
    if (RB.state) RB.state.privacyCurtain = false;
    closeModal('privacyCurtain');
    RB.updateUI();
  };

  document.getElementById('peekAiBtn').onclick = function () {
    RB.peekAiTraps = !RB.peekAiTraps;
    this.textContent = `👁 透视AI暗牌: ${RB.peekAiTraps ? '开' : '关'}`;
    this.classList.toggle('active', RB.peekAiTraps);
    RB.updateUI();
  };
  document.getElementById('soundBtn').onclick = function () {
    RB.SFX.enabled = !RB.SFX.enabled;
    this.textContent = `🔊 音效: ${RB.SFX.enabled ? '开' : '关'}`;
  };
  document.getElementById('rulesBtn').onclick = () => openModal('rulesModal');
  document.getElementById('closeRulesBtn').onclick = () => closeModal('rulesModal');
  document.getElementById('rulesModal').onclick = e => { if (e.target.id === 'rulesModal') closeModal('rulesModal'); };
  document.getElementById('restartBtn').onclick = () => RB.initGame(RB.currentMode);
  document.getElementById('gameOverRestartBtn').onclick = () => RB.initGame(RB.currentMode);

  // Populate 26-card rules grid
  document.getElementById('rulesCardGrid').innerHTML = RB.CARD_DEFS.map((c, idx) => `
    <div class="rule-card-item">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
        <strong style="color:#f8fafc;">${idx + 1}. ${c.icon} ${c.name}</strong>
        <span class="card-cat cat-${c.category}">${c.catLabel} · ${c.cost}费</span>
      </div>
      <div style="color:#94a3b8;font-size:11.5px;line-height:1.4;">${c.desc}</div>
    </div>
  `).join('');

  // Main Animation Loop
  let lastFrameTs = performance.now();
  function loop(ts) {
    const dtSec = Math.min(0.033, Math.max(0.001, (ts - lastFrameTs) / 1000));
    lastFrameTs = ts;
    RB.animTime += dtSec;

    if (RB.state && RB.state.phase === 'simulating') {
      RB.stepPhysics(dtSec);
    }
    RB.updateVFX(dtSec);
    if (RB.state) RB.renderTable();

    requestAnimationFrame(loop);
  }

  RB.initGame('pve');
  requestAnimationFrame(loop);
})();
