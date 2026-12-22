// Pure Deterministic Game State Machine (100% Headless — shared by Browser, Node Server & Balance Sim)
import { CONST, SOLID_COLORS, STRIPE_COLORS } from './constants.js';
import { createRng } from './prng.js';
import {
  CARD_DEFS,
  CARD_MAP,
  canShootNow,
  factionLabel,
  findPocketByUid,
  getActiveBallCount,
  getActiveShooterBall,
  getAllPockets,
  getBallOwner,
  getCueBall,
  getEffectiveBaseBallRadius,
  getEffectiveCardCost,
  getEightBall,
  getGoldBall,
  getOpponent,
  getPlayBounds,
  getRemainingOwnBalls,
  getRemainingOwnCount,
  getStandardPockets,
  isBothMatchPoint,
  isEggBall,
  isFrenzyRound,
  isFrozenBall,
  isMatchPoint,
  isOpenTable,
  isPowderKegBall,
  isSnookerActive,
  sideLabel,
} from './cards.js';
import {
  addLog,
  checkCardPlaySecrets,
  checkFrozenSoftlock,
  checkTimidEightAutoClear,
  checkTrapSwapAutoDestroy,
  clampBallSpeed,
  cleanupOrphanedLinks,
  clearCueSpin,
  computeBouncingLaserSegments,
  detonatePowderKeg,
  drawCard,
  emit,
  findSafeSpot,
  getPaintBombTargets,
  getStarLaserTargets,
  isLegalCircleSpot,
  isLegalCueSpot,
  peelAllBlindBoxes,
  pickAutoPayloadForCard,
  resolveBallOverlaps,
  scaleTableBallSpacing,
  snapTethersForBall,
  spawnExtraColoredBalls,
  syncBallRadii,
  tryTriggerSecretInterrupt,
} from './helpers.js';
import { stepPhysicsTick } from './physics.js';

function createDeck(rng) {
  // M4: Singleton deck (1 copy per card = 44 unique cards, doubles variety per match!)
  const deck = CARD_DEFS.map(def => def.id);
  return rng.shuffle(deck);
}

function createSideState(rng) {
  const deck = createDeck(rng);
  const hand = [];

  // Opening guarantee for Open Table: >= 1 anytime 2-cost secret (NOT faction-locked secret_swap/secret_matryoshka)
  const secIdx = deck.findIndex(id => CARD_MAP[id].category === 'secret' && !CARD_MAP[id].requiresFaction);
  if (secIdx !== -1) hand.push(deck.splice(secIdx, 1)[0]);

  // Guaranteed >= 1 low-cost (0-3) non-secret, non-faction-locked, playable-on-turn-1 card!
  const lowIdx = deck.findIndex(
    id =>
      id !== 'copy_homework' &&
      CARD_MAP[id].category !== 'secret' &&
      !CARD_MAP[id].requiresFaction &&
      CARD_MAP[id].cost <= 3
  );
  if (lowIdx !== -1) hand.push(deck.splice(lowIdx, 1)[0]);

  while (hand.length < 4 && deck.length > 0) hand.push(deck.pop());
  rng.shuffle(hand);

  return {
    faction: null, // Open Table at match start! ('solid' | 'stripe' once assigned)
    mana: 0,
    maxMana: CONST.START_MANA - 1,
    effectiveMaxMana: CONST.START_MANA - 1,
    nextTurnBonusMana: 0,
    nextTurnBonusDraw: 0,
    nextTurnCardDiscount: 0,
    turnCardDiscount: 0,
    prevTurnLastCard: null,
    currentTurnLastCard: null,
    deck,
    discard: [],
    hand,
    traps: [],
  };
}

function makeBallBase(props) {
  return {
    vx: 0,
    vy: 0,
    r: CONST.BALL_R,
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
    eggAngle: 0,
    ...props,
  };
}

function createInitial16Balls() {
  const balls = [];
  balls.push(
    makeBallBase({
      id: 0,
      num: 0,
      isExtra: false,
      type: 'cue',
      faction: 'cue',
      style: 'cue',
      color: '#f8fafc',
      x: CONST.BASE_LEFT + CONST.BASE_WIDTH * 0.25,
      y: CONST.TABLE_CY,
    })
  );

  const apexX = CONST.BASE_LEFT + CONST.BASE_WIDTH * 0.67;
  const dx = CONST.BALL_R * Math.sqrt(3) + 0.12;
  const dy = CONST.BALL_R + 0.12;
  const coords = [
    [0, 0],
    [1, -1], [1, 1],
    [2, -2], [2, 0], [2, 2],
    [3, -3], [3, -1], [3, 1], [3, 3],
    [4, -4], [4, -2], [4, 0], [4, 2], [4, 4],
  ];
  const order = [1, 9, 2, 10, 8, 3, 4, 11, 5, 12, 6, 13, 7, 14, 15];

  order.forEach((num, idx) => {
    const [c, rOff] = coords[idx];
    let type = 'object';
    let faction = 'solid';
    let style = 'solid';
    let color = SOLID_COLORS[num];
    if (num === 8) {
      type = 'eight';
      faction = 'eight';
      style = 'eight';
      color = '#111827';
    } else if (num >= 9) {
      faction = 'stripe';
      style = 'stripe';
      color = STRIPE_COLORS[num];
    }
    balls.push(
      makeBallBase({
        id: num,
        num,
        isExtra: false,
        type,
        faction,
        style,
        color,
        x: apexX + c * dx,
        y: CONST.TABLE_CY + rOff * dy,
      })
    );
  });

  return balls;
}

export function createGame(options = {}) {
  const {
    mode = 'pve', // 'pve' | 'pvp' | 'online'
    seed = Date.now() >>> 0,
    playerNames = null,
    startingSide: rawStarter = 'p1',
  } = options;

  const startingSide = rawStarter === 'p2' ? 'p2' : 'p1';
  const rng = createRng(seed);
  const events = [];

  const state = {
    mode,
    seed,
    rng,
    startingSide,
    turn: startingSide,
    roundNumber: 1,
    totalTurns: 0,
    totalShots: 0,
    phase: 'aiming', // 'aiming' | 'placing' | 'simulating' | 'gameover'
    simMode: 'shot', // 'shot' | 'snowball' | 'laser_knockback'
    playerNames: playerNames || (mode === 'pve' ? { p1: '玩家', p2: 'AI' } : { p1: 'P1', p2: 'P2' }),

    shotsRemaining: 1,
    shotsTakenThisTurn: 0,
    overheatManaFedThisTurn: 0,
    overheatDrawFedThisTurn: 0,
    washHandsUnlockedEndTurn: false,
    pendingFreeBallForOpponent: false,

    ballInHand: true,
    kitchenOnlyPlacement: true,
    placedCueThisTurn: false,
    winner: null,
    winReason: '',

    balls: createInitial16Balls(),
    nextBallId: 100,
    sides: {
      p1: createSideState(rng),
      p2: createSideState(rng),
    },

    // Turn-scoped effects
    activeCueCard: null,
    activeCueDoubled: false,
    doubleCastActive: false,
    blackHolePartyTurn: false,
    iceTableTurnsLeft: 0,
    superBounceTurn: false,
    loanSharkDebts: [],
    callPocketBet: null,
    snowballs: [],
    tornado: null,
    cannonBallId: null,
    phantomCues: [],
    pendingPhantomCues: [],
    activePhantomShooter: null,
    gatlingQueue: null,
    meteorShower: null,
    gravityWell: null,
    tableQuake: null,
    lotteryQueue: null,

    // Persistent multi-round & durability toys + Phase 2 extensible modifier slot
    shrink: null,        // { owner, roundsLeft }
    snookerTable: null,  // { owner, roundsLeft }
    moleHoles: [],       // [{ id, x, y, r, owner, usesLeft, maxUses, kind }]
    overpasses: [],      // [{ id, entryX, entryY, entryR, exitUid, owner, usesLeft, maxUses }]
    portals: [],         // [{ id, uidA, uidB, owner, roundsLeft }]
    bumpers: [],         // [{ id, x, y, r, owner, usesLeft, maxUses }]
    tethers: [],         // [{ id, ballIdA, ballIdB, restLen, owner, roundsLeft }]
    powderKegs: [],      // [{ id, ballId, owner }]
    timidEight: null,    // { owner, roundsLeft }
    bloatDebuff: null,   // { targetSide, caster, expiresAfterTurnOf, turnsLeft }
    eggDebuff: null,     // { targetSide, caster, turnsLeft }
    frozenBalls: [],     // [{ ballId, caster, targetSide, expiresAfterTurnOf, turnsLeft }]
    blindBox: null,      // { turnsLeft, castTurnStamp, castPostShot }
    tableModifiers: [],  // Reserved pluggable slot for Phase 2 random table events / relics!

    nextEffectId: 1,
    shotTracker: null,
    logs: [],
  };

  const modeName = mode === 'pve' ? '人机对战 (vs AI)' : mode === 'online' ? '好友线上联机' : '同屏双人 (本地 1v1)';
  addLog(state, events, 'sys', `🎱 《疯癫中八台球》开局！【${modeName}】请先在开球线左侧自由摆放白球，黑 8 未清台前受护盾保护！`);
  startTurn(state, events, startingSide, true, true);
  return { state, events };
}

function decrementEffectsForOwner(state, events, owner) {
  if (state.shrink && state.shrink.owner === owner) {
    state.shrink.roundsLeft--;
    if (state.shrink.roundsLeft <= 0) {
      state.shrink = null;
      addLog(state, events, 'sys', '📐 【缩地成寸】到期，球桌恢复标准尺寸！');
    }
  }
  if (state.snookerTable && state.snookerTable.owner === owner) {
    state.snookerTable.roundsLeft--;
    if (state.snookerTable.roundsLeft <= 0) {
      state.snookerTable = null;
      syncBallRadii(state);
      scaleTableBallSpacing(state, 1 / 1.18);
      addLog(state, events, 'sys', '🏟️ 【丁俊晖的主场】到期，球台恢复标准中八尺寸！');
    }
  }
  if (state.timidEight && state.timidEight.owner === owner) {
    state.timidEight.roundsLeft--;
    if (state.timidEight.roundsLeft <= 0) {
      state.timidEight = null;
      addLog(state, events, 'sys', '😱 【胆小黑 8】到期，黑 8 恢复镇定！');
    }
  }
  state.portals = state.portals.filter((pt) => {
    if (pt.owner === owner) pt.roundsLeft--;
    if (pt.roundsLeft <= 0) {
      addLog(state, events, 'sys', '🚪 【传送球袋】到期关闭。');
      return false;
    }
    return !!findPocketByUid(state, pt.uidA) && !!findPocketByUid(state, pt.uidB);
  });
  state.tethers = (state.tethers || []).filter((t) => {
    if (t.owner === owner) t.roundsLeft--;
    if (t.roundsLeft <= 0) {
      addLog(state, events, 'sys', '⛓️ 【命运锁链】到期松开。');
      return false;
    }
    const bA = state.balls.find(b => b.id === t.ballIdA && !b.pocketed);
    const bB = state.balls.find(b => b.id === t.ballIdB && !b.pocketed);
    return !!(bA && bB);
  });
}

export function startTurn(state, events, side, grantFreeBall, isFirstTurn = false) {
  state.turn = side;
  state.totalTurns++;
  if (!isFirstTurn && side === (state.startingSide || 'p1')) state.roundNumber++;

  state.shotsRemaining = 1;
  state.shotsTakenThisTurn = 0;
  state.overheatManaFedThisTurn = 0;
  state.overheatDrawFedThisTurn = 0;
  state.washHandsUnlockedEndTurn = false;
  state.pendingFreeBallForOpponent = false;
  state.ballInHand = grantFreeBall;
  state.kitchenOnlyPlacement = !!isFirstTurn;
  state.placedCueThisTurn = false;
  state.activeCueCard = null;
  state.activeCueDoubled = false;
  state.doubleCastActive = false;
  state.blackHolePartyTurn = false;
  state.superBounceTurn = false;
  state.loanSharkDebts = [];
  state.callPocketBet = null;
  state.snowballs = [];
  state.tornado = null;
  state.cannonBallId = null;
  state.phantomCues = [];
  state.pendingPhantomCues = [];
  state.activePhantomShooter = null;
  state.gatlingQueue = null;
  state.meteorShower = null;
  state.gravityWell = null;
  state.tableQuake = null;
  state.lotteryQueue = null;

  if (!isFirstTurn) {
    if ((state.iceTableTurnsLeft || 0) > 0) {
      state.iceTableTurnsLeft--;
      if (state.iceTableTurnsLeft <= 0) {
        addLog(state, events, 'sys', '❄️ 【冰雪大世界】冰面融化，台呢恢复正常摩擦！');
      }
    }
    decrementEffectsForOwner(state, events, side);
  }

  const s = state.sides[side];
  s.currentTurnLastCard = null;
  const frenzy = isFrenzyRound(state);
  const manaStep = frenzy ? CONST.FRENZY_MANA_STEP : 1;
  s.maxMana = Math.min(CONST.MAX_MANA_CAP, s.maxMana + manaStep);
  let bonusM = s.nextTurnBonusMana;
  let bonusD = s.nextTurnBonusDraw;
  const discount = s.nextTurnCardDiscount || 0;
  s.nextTurnBonusMana = 0;
  s.nextTurnBonusDraw = 0;
  s.nextTurnCardDiscount = 0;
  s.turnCardDiscount = discount;

  // M4 Comeback Bonus: trailing by >= 3 colored balls at turn start grants +1 mana + 1 card!
  let comebackBonus = false;
  if (!isFirstTurn && !isOpenTable(state)) {
    const opp = getOpponent(side);
    const myOwn = getRemainingOwnCount(state, side);
    const oppOwn = getRemainingOwnCount(state, opp);
    if (myOwn - oppOwn >= CONST.COMEBACK_BALL_DIFF) {
      comebackBonus = true;
      bonusM += 1;
      bonusD += 1;
    }
  }

  s.effectiveMaxMana = s.maxMana;
  s.mana = Math.max(1, s.effectiveMaxMana + bonusM);

  const baseDraw = frenzy ? CONST.FRENZY_BASE_DRAW : 1;
  const totalDraw = baseDraw + bonusD;
  const drawnNames = [];
  for (let i = 0; i < totalDraw; i++) {
    const cid = drawCard(state, events, side);
    if (cid) drawnNames.push(CARD_MAP[cid].name);
  }

  const frenzyJustStarted = !isFirstTurn && state.roundNumber === CONST.FRENZY_START_ROUND && side === (state.startingSide || 'p1');
  if (frenzyJustStarted) {
    emit(events, {
      type: 'banner',
      text: '🔥 第 4 轮【狂热时刻】开启！每轮水晶 +2 · 每回合抽 2 张牌！',
      color: '#f97316',
      sfx: 'coin',
    });
    addLog(state, events, 'sys', '🔥 第 4 轮【狂热时刻】正式开启！双方每轮法力上限 +2 直冲 10 费，且每回合基础抽 2 张牌！');
  }

  const notes = [];
  if (frenzy) notes.push('⚡狂热时刻');
  if (comebackBonus) notes.push('🔥逆风补偿+1费+1牌');
  const nonComebackM = bonusM - (comebackBonus ? 1 : 0);
  const nonComebackD = bonusD - (comebackBonus ? 1 : 0);
  if (nonComebackM > 0) notes.push(`+${nonComebackM}复仇/临时费`);
  if (nonComebackD > 0) notes.push(`+${nonComebackD}复仇抽牌`);
  if (discount > 0) notes.push(`全手牌-${discount}费`);
  if (grantFreeBall) notes.push('含自由球');
  const noteStr = notes.length ? `（${notes.join('，')}）` : '';
  addLog(
    state,
    events,
    side,
    `🔄 ${sideLabel(state, side)}回合开始：费用 ${s.mana}/${s.effectiveMaxMana}${noteStr}，抽 ${drawnNames.length} 张牌，获 1 点出杆权。`
  );
  if (comebackBonus) {
    emit(events, {
      type: 'banner',
      text: `🔥 ${sideLabel(state, side)}触发逆风补偿（落后≥${CONST.COMEBACK_BALL_DIFF}球）：+1临时费 +1抽牌！`,
      color: '#fb923c',
      sfx: 'coin',
    });
  }

  state.phase = grantFreeBall ? 'placing' : 'aiming';
  emit(events, {
    type: 'turn_started',
    side,
    roundNumber: state.roundNumber,
    grantFreeBall,
    isFirstTurn,
    noteStr,
    comebackBonus,
    matchPoint: isMatchPoint(state, side),
  });
}

export function canEndTurnNow(state, side) {
  if (!state || state.phase === 'simulating' || state.phase === 'gameover') return false;
  if (state.turn !== side) return false;
  return (
    state.shotsTakenThisTurn >= 1 ||
    state.washHandsUnlockedEndTurn ||
    (state.shotsRemaining <= 0 && state.pendingFreeBallForOpponent)
  );
}

function getCardSpecificBlockReason(state, side, cardId) {
  const def = CARD_MAP[cardId];
  if (!def) return '未知卡牌';
  const s = state.sides[side];
  const opp = getOpponent(side);

  if (def.requiresFaction && isOpenTable(state)) return '定花色后可用';

  if (def.category === 'cue') {
    if (state.pendingPhantomCues && state.pendingPhantomCues.length > 0) return '幻影杆期间不可用';
    if (state.shotsRemaining <= 0) return '无剩余出杆权';
    if (state.activeCueCard) return '本杆已有母球形态';
  }

  if (def.category === 'secret') {
    if (s.traps.length >= CONST.MAX_SECRETS) return `已达${CONST.MAX_SECRETS}道暗谋上限`;
    if (s.traps.some(t => t.id === cardId)) return '已有同名暗谋';
    if (cardId === 'secret_swap' && getRemainingOwnCount(state, side) === 0) return '己方无剩余彩球';
    if (cardId === 'secret_matryoshka' && getRemainingOwnCount(state, opp) === 0) return '敌方无剩余彩球';
  }

  if (cardId === 'black_hole_party' && state.blackHolePartyTurn) return '本回合已激活';
  if (cardId === 'ice_table' && (state.iceTableTurnsLeft || 0) >= CONST.ICE_TABLE_TURNS) return '本回合已结冰';
  if (cardId === 'super_bounce') {
    if (state.shotsRemaining <= 0) return '无剩余出杆权';
    if (state.superBounceTurn) return '本杆已超弹';
  }
  if (cardId === 'pickpocket') {
    const oppS = state.sides[opp];
    const oppHandCount = Array.isArray(oppS.hand) ? oppS.hand.length : (oppS.handCount || 0);
    if (oppHandCount <= 0) return '对手手牌为空';
  }
  if (cardId === 'gold_ball' && getGoldBall(state)) return '场上已有财神金球';
  if (cardId === 'snowball' || cardId === 'snowball_trio' || cardId === 'star_laser') {
    const cue = getCueBall(state);
    if (!cue || cue.pocketed) return '白球不在台面';
  }
  if (cardId === 'star_laser' && getRemainingOwnCount(state, side) === 0) return '己方无剩余彩球';
  if (cardId === 'ball_cannon') {
    const hasCanonBall = state.balls.some(
      b => !b.pocketed && b.type === 'object' && !isFrozenBall(state, b)
    );
    if (!hasCanonBall) return '场上无可发射彩球';
  }
  if (cardId === 'freeze_balls') {
    if (state.blindBox && state.blindBox.turnsLeft > 0) return '盲盒期间不可用';
    const oppBalls = getRemainingOwnBalls(state, opp).filter(b => !isFrozenBall(state, b));
    if (oppBalls.length <= 1) return '敌球≤1颗(至少留1球)';
  }
  if (cardId === 'airdrop_balls' && getActiveBallCount(state) >= CONST.MAX_ON_TABLE_BALLS) {
    return `已达${CONST.MAX_ON_TABLE_BALLS}球上限`;
  }
  if (cardId === 'paint_bomb' && getRemainingOwnCount(state, side) === 0) return '己方无剩余彩球';
  if (cardId === 'blind_box') {
    const targetables = state.balls.filter(b => !b.pocketed && b.type !== 'cue' && b.type !== 'gold_ball');
    if (targetables.length < 2) return '台面彩球不足2颗';
  }
  if (cardId === 'wash_hands') {
    if (state.shotsTakenThisTurn > 0) return '仅限未击球时用';
    if (getRemainingOwnCount(state, side) === 0) return '己方无剩余彩球';
  }
  if (cardId === 'bloat_enemy') {
    if (getRemainingOwnCount(state, opp) === 0) return '敌方无剩余彩球';
    if (state.bloatDebuff && state.bloatDebuff.targetSide === opp) return '敌方已膨胀';
  }
  if (cardId === 'timid_eight') {
    const e8 = getEightBall(state);
    const eightOnTable = typeof state.eightBallPocketed === 'boolean'
      ? !state.eightBallPocketed
      : !!(e8 && !e8.pocketed);
    if (!eightOnTable) return '黑8不在台面';
    if (isBothMatchPoint(state)) return '双方均在黑8赛点';
  }
  if (cardId === 'call_pocket') {
    if (state.shotsRemaining <= 0) return '需有剩余出杆权';
    if (state.callPocketBet && !state.callPocketBet.resolved) return '本杆已押注球袋';
  }
  if (cardId === 'double_cast' && state.doubleCastActive) return '本回合已激活双倍';
  if (cardId === 'egg_enemy') {
    if (state.blindBox && state.blindBox.turnsLeft > 0) return '盲盒期间不可用';
    if (getRemainingOwnCount(state, opp) === 0) return '敌方无剩余彩球';
    if (state.eggDebuff && state.eggDebuff.targetSide === opp && state.eggDebuff.turnsLeft > 0) return '敌球已是鸡蛋';
  }
  if (cardId === 'fate_tether') {
    const linkable = state.balls.filter(b => !b.pocketed && (b.type === 'object' || b.type === 'eight'));
    if (linkable.length < 2) return '台面可拴球不足2颗';
  }
  if (cardId === 'powder_keg') {
    const armable = state.balls.filter(b => !b.pocketed && b.type === 'object' && !isPowderKegBall(state, b));
    if (armable.length === 0) return '无可装雷彩球';
  }
  return null;
}

export function getCardPlayBlockReason(state, side, cardId) {
  const def = CARD_MAP[cardId];
  if (!def) return '未知卡牌';
  const s = state.sides[side];
  const opp = getOpponent(side);

  if (state.phase === 'simulating' || state.phase === 'gameover') return '结算中';
  if (state.turn !== side) return '非己方回合';

  if (def.requiresFaction && isOpenTable(state)) return '定花色后可用';

  const effCost = getEffectiveCardCost(state, side, def);
  if (s.mana < effCost) return `需 ${effCost} 费`;

  if (cardId === 'copy_homework') {
    const oppLast = state.sides[opp]?.prevTurnLastCard;
    if (!oppLast || !CARD_MAP[oppLast]) return '敌上轮未出明牌';
    if (oppLast === 'chaos_lottery' || oppLast === 'copy_homework') return '该牌无法抄作业';
    const subReason = getCardSpecificBlockReason(state, side, oppLast);
    if (subReason) return `抄[${CARD_MAP[oppLast].name}]:${subReason}`;
    return null;
  }

  return getCardSpecificBlockReason(state, side, cardId);
}

function validateCardPayload(state, side, cardId, payload) {
  const p = payload || {};
  if (cardId === 'copy_homework') {
    const oppLast = state.sides[getOpponent(side)]?.prevTurnLastCard;
    if (!oppLast || oppLast === 'chaos_lottery' || oppLast === 'copy_homework') return false;
    return validateCardPayload(state, side, oppLast, payload);
  }
  if (cardId === 'gold_ball') {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
    return isLegalCircleSpot(state, p.x, p.y, getEffectiveBaseBallRadius(state), {
      minCueDist: CONST.GOLD_BALL_MIN_CUE_DIST,
      minPocketDist: CONST.GOLD_BALL_MIN_POCKET_DIST,
      pocketPadding: 18,
      ballPadding: 5,
    });
  }
  if (cardId === 'overpass') {
    if (!Number.isFinite(p.entryX) || !Number.isFinite(p.entryY) || !p.exitUid) return false;
    if (!findPocketByUid(state, p.exitUid)) return false;
    return isLegalCircleSpot(state, p.entryX, p.entryY, CONST.OVERPASS_ENTRY_R, { pocketPadding: 14, ballPadding: 6 });
  }
  if (cardId === 'portal_pockets') {
    if (!p.uidA || !p.uidB || p.uidA === p.uidB) return false;
    return !!findPocketByUid(state, p.uidA) && !!findPocketByUid(state, p.uidB);
  }
  if (cardId === 'pinball_bumpers') {
    if (!Array.isArray(p.spots) || p.spots.length < 1 || p.spots.length > 2) return false;
    const placed = [];
    for (const sp of p.spots) {
      if (!sp || !Number.isFinite(sp.x) || !Number.isFinite(sp.y)) return false;
      const ok = isLegalCircleSpot(state, sp.x, sp.y, CONST.BUMPER_R, {
        minPocketDist: CONST.BUMPER_MIN_POCKET_DIST,
        pocketPadding: 18,
        ballPadding: 12,
        extraCircles: placed,
      });
      if (!ok) return false;
      placed.push({ x: sp.x, y: sp.y, r: CONST.BUMPER_R });
    }
    return true;
  }
  if (cardId === 'call_pocket') {
    return !!p.pocketUid && !!findPocketByUid(state, p.pocketUid);
  }
  if (cardId === 'snowball' || cardId === 'snowball_trio') {
    return Number.isFinite(p.dirX) && Number.isFinite(p.dirY) && Math.hypot(p.dirX, p.dirY) >= 1;
  }
  if (cardId === 'paint_bomb') {
    return Number.isFinite(p.x) && Number.isFinite(p.y);
  }
  if (cardId === 'star_laser') {
    return Number.isFinite(p.dirX) && Number.isFinite(p.dirY) && Math.hypot(p.dirX, p.dirY) >= 1;
  }
  if (cardId === 'wind_gust' || cardId === 'gravity_well') {
    return Number.isFinite(p.x) && Number.isFinite(p.y);
  }
  if (cardId === 'table_quake') {
    return Number.isFinite(p.dirX) && Number.isFinite(p.dirY) && Math.hypot(p.dirX, p.dirY) >= 1;
  }
  if (cardId === 'tornado_sweep') {
    return (
      Number.isFinite(p.x) && Number.isFinite(p.y) &&
      Number.isFinite(p.dirX) && Number.isFinite(p.dirY) &&
      Math.hypot(p.dirX, p.dirY) >= 1
    );
  }
  if (cardId === 'ball_cannon') {
    if (!Number.isFinite(p.dirX) || !Number.isFinite(p.dirY) || Math.hypot(p.dirX, p.dirY) < 1) return false;
    const b = state.balls.find(ball => ball.id === p.ballId);
    return !!(b && !b.pocketed && b.type === 'object' && !isFrozenBall(state, b));
  }
  if (cardId === 'freeze_balls') {
    if (!Array.isArray(p.ballIds) || p.ballIds.length < 1 || p.ballIds.length > CONST.FREEZE_MAX_TARGETS) return false;
    const opp = getOpponent(side);
    const oppUnfrozen = getRemainingOwnBalls(state, opp).filter(b => !isFrozenBall(state, b));
    if (p.ballIds.length > Math.min(CONST.FREEZE_MAX_TARGETS, oppUnfrozen.length - 1)) return false;
    const validIds = new Set(oppUnfrozen.map(b => b.id));
    const seen = new Set();
    for (const id of p.ballIds) {
      if (!validIds.has(id) || seen.has(id)) return false;
      seen.add(id);
    }
    return true;
  }
  if (cardId === 'fate_tether') {
    if (!Number.isFinite(p.ballIdA) || !Number.isFinite(p.ballIdB) || p.ballIdA === p.ballIdB) return false;
    const bA = state.balls.find(b => b.id === p.ballIdA && !b.pocketed && (b.type === 'object' || b.type === 'eight'));
    const bB = state.balls.find(b => b.id === p.ballIdB && !b.pocketed && (b.type === 'object' || b.type === 'eight'));
    return !!(bA && bB);
  }
  if (cardId === 'powder_keg') {
    if (!Array.isArray(p.ballIds) || p.ballIds.length < 1 || p.ballIds.length > CONST.KEG_MAX_TARGETS) return false;
    const seen = new Set();
    for (const id of p.ballIds) {
      if (seen.has(id)) return false;
      seen.add(id);
      const b = state.balls.find(ball => ball.id === id && !ball.pocketed && ball.type === 'object' && !isPowderKegBall(state, ball));
      if (!b) return false;
    }
    return true;
  }
  if (cardId === 'meteor_shower') {
    return Number.isFinite(p.x) && Number.isFinite(p.y);
  }
  return true;
}

function startSpecialSim(state, events, mode, fromLottery = false) {
  for (const b of state.balls) {
    b.portalCount = 0;
    b.immunePocketUid = null;
    b.immuneTimer = 0;
  }
  state.shotTracker = {
    actor: state.turn,
    wasOpenBeforeShot: isOpenTable(state),
    isBreakShot: false,
    isPhantomShot: false,
    ownRemainingBefore: getRemainingOwnBalls(state, state.turn).length,
    firstHitBall: null,
    pocketedBalls: [],
    pocketedGoldBall: false,
    cueScratched: false,
    eightShieldTriggered: false,
    baitSwitchExempt: true,
    blindBoxExempt: true,
    tableSecretTriggered: false,
    shovelTriggered: false,
    brakeTriggered: false,
    twinTriggered: false,
    magnetTriggered: false,
    magnetPulse: null,
    simElapsed: 0,
    simTicks: 0,
  };
  if (fromLottery && state.simMode === 'lottery' && state.lotteryQueue) {
    state.lotteryQueue.subSimMode = mode;
    state.lotteryQueue.subSimTicks = 0;
    return;
  }
  state.simMode = mode;
  state.phase = 'simulating';
  emit(events, { type: 'sim_started', simMode: mode });
}

function isCardEligibleForLottery(state, side, cardId) {
  if (cardId === 'chaos_lottery' || cardId === 'copy_homework') return false;
  return !getCardSpecificBlockReason(state, side, cardId);
}

const NON_DOUBLABLE_CARDS = new Set(['double_cast', 'chaos_lottery', 'swap_factions', 'wash_hands', 'copy_homework']);

function applyCardEffect(state, events, side, cardId, payload = {}, opts = {}) {
  const { fromLottery = false } = opts;
  const s = state.sides[side];
  const opp = getOpponent(side);
  const oppSide = state.sides[opp];
  const who = sideLabel(state, side);
  const paidCost = fromLottery ? 0 : getEffectiveCardCost(state, side, CARD_MAP[cardId]);

  let doubled = false;
  if (state.doubleCastActive && !NON_DOUBLABLE_CARDS.has(cardId)) {
    doubled = true;
    state.doubleCastActive = false;
    emit(events, {
      type: 'banner',
      text: `🪞【买一送一】触发！双倍狂暴释放【${CARD_MAP[cardId].name}】！`,
      color: '#f472b6',
      sfx: 'coin',
    });
    addLog(state, events, side, `🪞 ${who}的【买一送一】生效，双倍释放【${CARD_MAP[cardId].name}】！`);
  }

  switch (cardId) {
    case 'secret_counter':
    case 'secret_watch':
    case 'secret_swap':
    case 'secret_weld':
    case 'secret_matryoshka':
    case 'secret_interrupt': {
      s.traps.push({ id: cardId, owner: side });
      if (doubled) {
        s.mana += 1;
        drawCard(state, events, side, '【买一送一·暗谋】');
      }
      addLog(state, events, side, `🕵️ ${who}消耗 ${paidCost} 费挂上一道【暗谋】${doubled ? '（买一送一：返 1 费并抽 1 牌！）' : '。'}`);
      break;
    }

    case 'overpass': {
      if (state.overpasses.length >= CONST.MAX_OVERPASSES) {
        const old = state.overpasses.shift();
        emit(events, { type: 'terrain_expired', kind: 'overpass', x: old.entryX, y: old.entryY });
      }
      const uses = CONST.OVERPASS_MAX_USES * (doubled ? 2 : 1);
      state.overpasses.push({
        id: state.nextEffectId++,
        entryX: payload.entryX,
        entryY: payload.entryY,
        entryR: CONST.OVERPASS_ENTRY_R,
        exitUid: payload.exitUid,
        owner: side,
        usesLeft: uses,
        maxUses: uses,
      });
      const exitP = findPocketByUid(state, payload.exitUid);
      emit(events, {
        type: 'vfx_overpass',
        entryX: payload.entryX,
        entryY: payload.entryY,
        exitX: exitP?.x,
        exitY: exitP?.y,
      });
      addLog(state, events, side, `${who}架设【高架快车道】：直通 ${exitP ? exitP.name : '球袋'}（耐久 ${uses} 球）！`);
      break;
    }

    case 'mole_holes': {
      const b = getPlayBounds(state);
      const spawnedHoles = [];
      const holeBatch = doubled ? 5 : 3;
      for (let k = 0; k < holeBatch; k++) {
        let chosen = null;
        for (let attempt = 0; attempt < 90; attempt++) {
          const tx = b.left + 85 + state.rng.next() * Math.max(40, b.width - 170);
          const ty = b.top + 70 + state.rng.next() * Math.max(40, b.height - 140);
          if (
            isLegalCircleSpot(state, tx, ty, CONST.MOLE_HOLE_R, {
              pocketPadding: 28,
              ballPadding: 22,
              extraCircles: spawnedHoles,
            })
          ) {
            chosen = { x: tx, y: ty, r: CONST.MOLE_HOLE_R };
            break;
          }
        }
        if (chosen) {
          spawnedHoles.push(chosen);
          while (state.moleHoles.length >= CONST.MAX_MOLE_HOLES) {
            const old = state.moleHoles.shift();
            emit(events, { type: 'terrain_expired', kind: 'mole_hole', x: old.x, y: old.y });
          }
          state.moleHoles.push({
            id: state.nextEffectId++,
            x: chosen.x,
            y: chosen.y,
            r: CONST.MOLE_HOLE_R,
            owner: side,
            usesLeft: CONST.MOLE_HOLE_MAX_USES,
            maxUses: CONST.MOLE_HOLE_MAX_USES,
          });
          emit(events, { type: 'vfx_mole', x: chosen.x, y: chosen.y });
        }
      }
      addLog(state, events, side, `${who}发动【老鼠打洞】：钻出 ${spawnedHoles.length} 个地洞（每洞吞 ${CONST.MOLE_HOLE_MAX_USES} 球填平，全场上限 ${CONST.MAX_MOLE_HOLES} 洞）！`);
      break;
    }

    case 'snowball': {
      const cue = getCueBall(state);
      const baseAng = Math.atan2(payload.dirY, payload.dirX);
      const offsets = doubled ? [-0.24, 0.24] : [0];
      state.snowballs = offsets.map((off) => {
        const ux = Math.cos(baseAng + off);
        const uy = Math.sin(baseAng + off);
        return {
          id: state.nextEffectId++,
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
      });
      addLog(state, events, side, `${who}放出${doubled ? '双发' : ''}【暴走雪球】（不耗出杆权），大雪球暴力散堆！`);
      startSpecialSim(state, events, 'snowball', fromLottery);
      break;
    }

    case 'snowball_trio': {
      const cue = getCueBall(state);
      const baseAng = Math.atan2(payload.dirY, payload.dirX);
      const b = getPlayBounds(state);
      const offsets = doubled ? [-0.58, -0.35, -0.12, 0.12, 0.35, 0.58] : [-0.44, 0, 0.44];
      state.snowballs = [];
      for (const offset of offsets) {
        const ang = baseAng + offset;
        const ux = Math.cos(ang);
        const uy = Math.sin(ang);
        const sx = Math.max(b.left + 20, Math.min(b.right - 20, cue.x + ux * (cue.r + 16)));
        const sy = Math.max(b.top + 20, Math.min(b.bottom - 20, cue.y + uy * (cue.r + 16)));
        state.snowballs.push({
          id: state.nextEffectId++,
          active: true,
          x: sx,
          y: sy,
          vx: ux * 25,
          vy: uy * 25,
          r: 16.5,
          life: 3.15,
          maxLife: 3.15,
          rot: 0,
        });
      }
      emit(events, { type: 'vfx_shake', shake: doubled ? 16 : 12, sfx: 'snowball' });
      addLog(state, events, side, `☃️ ${who}发动【雪崩三连】！${offsets.length} 颗巨型暴走雪球扇形齐发暴力清场！`);
      startSpecialSim(state, events, 'snowball_trio', fromLottery);
      break;
    }

    case 'shrink_table': {
      if (state.snookerTable) {
        state.snookerTable = null;
        syncBallRadii(state);
        scaleTableBallSpacing(state, 1 / 1.18);
        emit(events, { type: 'vfx_shake', shake: 10, sfx: 'portal' });
        addLog(state, events, side, `📐 ${who}打出【缩地成寸】，与【丁俊晖的主场】互相抵消，球桌恢复标准尺寸！`);
      } else {
        const rounds = CONST.TERRAIN_ROUNDS * (doubled ? 2 : 1);
        state.shrink = { owner: side, roundsLeft: rounds };
        resolveBallOverlaps(state, true);
        emit(events, { type: 'vfx_shake', shake: 10, sfx: 'portal' });
        addLog(state, events, side, `${who}发动【缩地成寸】：球桌向内收缩 22%（持续 ${rounds} 轮）！`);
      }
      break;
    }

    case 'snooker_table': {
      if (state.shrink) {
        state.shrink = null;
        emit(events, { type: 'vfx_shake', shake: 10, sfx: 'portal' });
        addLog(state, events, side, `🏟️ ${who}打出【丁俊晖的主场】，与【缩地成寸】互相抵消，球桌恢复标准尺寸！`);
      } else {
        const alreadyActive = isSnookerActive(state);
        const rounds = CONST.SNOOKER_ROUNDS * (doubled ? 2 : 1);
        state.snookerTable = { owner: side, roundsLeft: rounds };
        if (!alreadyActive) {
          syncBallRadii(state);
          scaleTableBallSpacing(state, 1.18);
        }
        emit(events, { type: 'vfx_snooker' });
        addLog(state, events, side, `🏟️ ${who}开启【丁俊晖的主场】：切换斯诺克大球台（持续 ${rounds} 轮，球与袋口微缩，远台极难进袋）！`);
      }
      break;
    }

    case 'black_hole_party': {
      state.blackHolePartyTurn = true;
      if (doubled) {
        s.mana += 1;
        drawCard(state, events, side, '【买一送一·黑洞】');
      }
      emit(events, { type: 'vfx_black_hole' });
      addLog(state, events, side, `${who}发动【黑洞狂欢】：本回合全场球袋与地洞半径翻倍并产生强力吸力！`);
      break;
    }

    case 'portal_pockets': {
      if (state.portals.length >= 2) state.portals.shift();
      const rounds = CONST.TERRAIN_ROUNDS * (doubled ? 2 : 1);
      state.portals.push({
        id: state.nextEffectId++,
        uidA: payload.uidA,
        uidB: payload.uidB,
        owner: side,
        roundsLeft: rounds,
      });
      const pA = findPocketByUid(state, payload.uidA);
      const pB = findPocketByUid(state, payload.uidB);
      emit(events, { type: 'vfx_portal_link', x1: pA?.x, y1: pA?.y, x2: pB?.x, y2: pB?.y });
      addLog(state, events, side, `${who}建立【传送球袋】：${pA?.name} ⇄ ${pB?.name}（持续 ${rounds} 轮，安全偏折喷出）！`);
      break;
    }

    case 'airdrop_balls': {
      const oppFac = oppSide.faction;
      const count = spawnExtraColoredBalls(state, events, oppFac, doubled ? 10 : 5);
      emit(events, { type: 'vfx_shake', shake: doubled ? 15 : 11, sfx: 'inflate' });
      addLog(state, events, side, `${who}发动【空投球雨】：桌心天降 ${count} 颗全新${factionLabel(oppFac)}★彩球！`);
      break;
    }

    case 'paint_bomb': {
      const bombR = CONST.PAINT_BOMB_R * (doubled ? 1.42 : 1);
      const { own } = getPaintBombTargets(state, side, payload.x, payload.y, bombR);
      const oppFac = oppSide.faction;
      own.forEach((b) => {
        b.faction = oppFac;
        b.style = oppFac;
      });
      syncBallRadii(state);
      emit(events, { type: 'vfx_paint_bomb', x: payload.x, y: payload.y, r: bombR, count: own.length });
      addLog(state, events, side, `${who}投掷【油漆炸弹】：圈内 ${own.length} 颗己方彩球永久刷漆转为${factionLabel(oppFac)}球！`);
      checkTrapSwapAutoDestroy(state, events);
      checkFrozenSoftlock(state, events);
      break;
    }

    case 'blind_box': {
      const targets = state.balls.filter(b => !b.pocketed && b.type !== 'cue' && b.type !== 'gold_ball');
      const coords = targets.map(b => ({ x: b.x, y: b.y }));
      state.rng.shuffle(coords);
      targets.forEach((b, i) => {
        b.x = coords[i].x;
        b.y = coords[i].y;
        b.masked = true;
      });
      resolveBallOverlaps(state, false);
      state.blindBox = {
        turnsLeft: 2,
        castTurnStamp: state.totalTurns,
        castPostShot: state.shotsTakenThisTurn > 0 && state.shotsRemaining === 0,
      };
      emit(events, { type: 'vfx_shake', shake: 10, sfx: 'portal' });
      addLog(state, events, side, `${who}开启【盲盒赌局】：全场彩球与黑 8 套壳洗牌（2 回合免首碰错球犯规）！`);
      break;
    }

    case 'swap_factions': {
      const tmp = state.sides.p1.faction;
      state.sides.p1.faction = state.sides.p2.faction;
      state.sides.p2.faction = tmp;
      syncBallRadii(state);
      emit(events, { type: 'vfx_shake', shake: 13, sfx: 'portal' });
      addLog(state, events, side, `☯️ ${who}发动【乾坤大挪移】！双方阵营永久互换（纯色 ⇄ 花色）！`);
      checkTrapSwapAutoDestroy(state, events);
      checkFrozenSoftlock(state, events);
      break;
    }

    case 'wash_hands': {
      const ownBalls = getRemainingOwnBalls(state, side);
      const oppFac = oppSide.faction;
      ownBalls.forEach((b) => {
        b.faction = oppFac;
        b.style = oppFac;
      });
      syncBallRadii(state);
      state.shotsRemaining = 0;
      state.washHandsUnlockedEndTurn = true;
      state.activeCueCard = null;
      if (state.phase === 'placing') state.phase = 'aiming';

      state.pendingFreeBallForOpponent = true;
      drawCard(state, events, opp, '【金盆洗手】补偿：');
      drawCard(state, events, opp, '【金盆洗手】补偿：');
      oppSide.nextTurnCardDiscount = (oppSide.nextTurnCardDiscount || 0) + 2;

      emit(events, { type: 'vfx_shake', shake: 16, sfx: 'explosion' });
      addLog(state, events, 'trap', `🧼 ${who}孤注一掷【金盆洗手】：全部 ${ownBalls.length} 颗己球刷敌进赛点！送对手自由球+抽2牌+下轮全牌-2费！`);
      checkTrapSwapAutoDestroy(state, events);
      checkFrozenSoftlock(state, events);
      break;
    }

    case 'cue_shovel': {
      state.activeCueCard = 'cue_shovel';
      state.activeCueDoubled = doubled;
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 54, color: '#fbbf24' });
      addLog(state, events, side, `${who}装备【万宁大铁锹】：首撞拍碎扇内最多 ${doubled ? 5 : CONST.SHOVEL_MAX_SHATTER} 颗己球，其余群球暴力轰飞！`);
      break;
    }

    case 'cue_bowling': {
      state.activeCueCard = 'cue_bowling';
      state.activeCueDoubled = doubled;
      if (doubled) drawCard(state, events, side, '【买一送一·保龄球】');
      syncBallRadii(state);
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 68, color: '#a78bfa', sfx: 'inflate' });
      addLog(state, events, side, `${who}激活【巨人保龄球】：白球膨胀 2.2 倍碾压且免疫普通洗袋！`);
      break;
    }

    case 'timid_eight': {
      const rounds = CONST.TIMID_EIGHT_ROUNDS * (doubled ? 2 : 1);
      state.timidEight = { owner: side, roundsLeft: rounds };
      const e8 = getEightBall(state);
      if (e8 && !e8.pocketed) emit(events, { type: 'vfx_ring', x: e8.x, y: e8.y, maxR: 56, color: '#fde047' });
      addLog(state, events, side, `${who}发动【胆小黑 8】（持续 ${rounds} 轮，双赛点自动解除）：黑 8 见球就逃且主动避袋！`);
      break;
    }

    case 'bloat_enemy': {
      state.bloatDebuff = { targetSide: opp, caster: side, expiresAfterTurnOf: opp, turnsLeft: doubled ? 2 : 1 };
      syncBallRadii(state);
      emit(events, { type: 'vfx_shake', shake: 6, sfx: 'inflate' });
      addLog(state, events, side, `${who}发动【良子大胃袋】：${sideLabel(state, opp)}彩球吃撑膨胀 1.4 倍卡住普通袋口${doubled ? '（持续 2 个敌回合！）' : '！'}`);
      break;
    }

    case 'star_laser': {
      const bounces = doubled ? 6 : CONST.LASER_MAX_BOUNCES;
      const maxHarvest = doubled ? 6 : 4;
      const { segments, harvestBalls, knockEnemyBalls } = getStarLaserTargets(
        state,
        side,
        payload.dirX,
        payload.dirY,
        { maxBounces: bounces, maxHarvest }
      );
      emit(events, {
        type: 'vfx_star_laser',
        segments: segments.map(seg => ({ x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2 })),
        color: side === 'p1' ? '#22d3ee' : '#fb7185',
      });

      harvestBalls.forEach((hb) => {
        if (hb.masked) hb.masked = false;
        snapTethersForBall(state, events, hb, { x: hb.x, y: hb.y });
        if (isPowderKegBall(state, hb)) detonatePowderKeg(state, events, hb);
        hb.pocketed = true;
        hb.vx = 0;
        hb.vy = 0;
        clearCueSpin(hb);
        if (state.loanSharkDebts) state.loanSharkDebts.forEach(d => { d.cleared = true; });
      });

      let knockedAny = false;
      knockEnemyBalls.forEach(({ ball: eb, signedDist, nx, ny }) => {
        if (isFrozenBall(state, eb)) return;
        const sign = signedDist >= 0 ? 1 : -1;
        const sp = 18.5;
        eb.vx += nx * sign * sp + (state.rng.next() - 0.5) * 3;
        eb.vy += ny * sign * sp + (state.rng.next() - 0.5) * 3;
        clampBallSpeed(eb);
        knockedAny = true;
      });

      addLog(
        state,
        events,
        side,
        `⚡ ${who}发射【歼星激光】（${bounces} 折反弹）：收割 ${harvestBalls.length} 颗己球，炸飞 ${knockEnemyBalls.length} 颗敌球！`
      );
      checkTrapSwapAutoDestroy(state, events);
      checkTimidEightAutoClear(state, events);
      checkFrozenSoftlock(state, events);
      if (knockedAny) {
        startSpecialSim(state, events, 'laser_knockback', fromLottery);
      }
      break;
    }

    case 'loan_shark': {
      const mGain = doubled ? 6 : 3;
      s.mana += mGain;
      drawCard(state, events, side, '【高利贷】');
      if (doubled) drawCard(state, events, side, '【买一送一·高利贷】');
      state.loanSharkDebts.push({ cleared: false });
      emit(events, { type: 'sfx', name: 'coin' });
      addLog(state, events, side, `💸 ${who}借下【高利贷】：+${mGain} 临时费 +${doubled ? 2 : 1} 牌；本回合需再进 ≥1 合法目标球还款！`);
      break;
    }

    case 'roulette_coin': {
      const flips = doubled ? 2 : 1;
      for (let f = 0; f < flips; f++) {
        const heads = state.rng.next() < 0.5;
        if (heads) {
          s.mana += 4;
          drawCard(state, events, side, '【轮盘硬币】');
          emit(events, { type: 'banner', text: '🪙 轮盘硬币：正面大赚！+4 临时费 +1 牌！', color: '#34d399', sfx: 'coin' });
          addLog(state, events, side, `🪙 ${who}【轮盘硬币】正面！立刻 +4 临时费并抽 1 张牌！`);
        } else {
          let cnt = 0;
          if (isOpenTable(state)) {
            cnt += spawnExtraColoredBalls(state, events, 'solid', 1);
            cnt += spawnExtraColoredBalls(state, events, 'stripe', 1);
          } else {
            cnt = spawnExtraColoredBalls(state, events, s.faction, 2);
          }
          emit(events, { type: 'banner', text: `🪙 轮盘硬币：反面爆雷！桌心刷出 ${cnt} 颗★彩球！`, color: '#fb7185', sfx: 'inflate' });
          addLog(state, events, side, `🪙 ${who}【轮盘硬币】反面：桌心立刻刷出 ${cnt} 颗★彩球！`);
        }
      }
      break;
    }

    case 'call_pocket': {
      const p = findPocketByUid(state, payload.pocketUid);
      state.callPocketBet = {
        side,
        pocketUid: payload.pocketUid,
        pocketName: p ? p.name : '指定球袋',
        resolved: false,
        won: false,
        doubled,
      };
      if (p) emit(events, { type: 'vfx_ring', x: p.x, y: p.y, maxR: 64, color: '#fbbf24', sfx: 'coin' });
      addLog(state, events, side, `🎯 ${who}发动【叫袋梭哈】：押注下一杆进 ${p?.name}（中 +4费+2牌，失送对手 +2费+1牌）！`);
      break;
    }

    case 'gold_ball': {
      const gb = makeBallBase({
        id: state.nextBallId++,
        num: 0,
        isExtra: false,
        type: 'gold_ball',
        faction: 'neutral',
        style: 'gold_ball',
        color: '#fbbf24',
        r: getEffectiveBaseBallRadius(state),
        x: payload.x,
        y: payload.y,
      });
      state.balls.push(gb);
      if (doubled) {
        s.mana += 1;
        drawCard(state, events, side, '【买一送一·财神】');
      }
      emit(events, { type: 'vfx_ring', x: payload.x, y: payload.y, maxR: 62, color: '#fde047', sfx: 'coin' });
      addLog(state, events, side, `🌕 ${who}召唤【财神金球】：中立合法目标球，谁打进袋立刻 +3 费 +2 牌！`);
      break;
    }

    // ==================== M3 NEW 12 CARDS ====================
    case 'cue_brake': {
      state.activeCueCard = 'cue_brake';
      state.activeCueDoubled = doubled;
      drawCard(state, events, side, '【科目二急刹】');
      if (doubled) drawCard(state, events, side, '【买一送一·急刹】');
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 52, color: '#f97316', sfx: 'card' });
      addLog(state, events, side, `🛑 ${who}启动【科目二急刹】：抽 ${doubled ? 2 : 1} 牌，本杆白球首撞后原地刹死！`);
      break;
    }

    case 'ice_table': {
      state.iceTableTurnsLeft = CONST.ICE_TABLE_TURNS + (doubled ? 2 : 0);
      drawCard(state, events, side, '【冰雪大世界】');
      if (doubled) drawCard(state, events, side, '【买一送一·冰雪】');
      emit(events, { type: 'vfx_ice' });
      addLog(state, events, side, `❄️ ${who}开启【冰雪大世界】：抽 ${doubled ? 2 : 1} 牌，台呢结冰极滑（持续 ${state.iceTableTurnsLeft} 回合）！`);
      break;
    }

    case 'wind_gust': {
      drawCard(state, events, side, '【仙气吹一口】');
      if (doubled) drawCard(state, events, side, '【买一送一·仙气】');
      const gx = payload.x;
      const gy = payload.y;
      const gustR = CONST.WIND_GUST_R * (doubled ? 1.55 : 1);
      const gustPow = CONST.WIND_GUST_POWER * (doubled ? 1.5 : 1);
      let pushed = 0;
      for (const b of state.balls) {
        if (b.pocketed || b.overpassRide || isFrozenBall(state, b)) continue;
        const dx = b.x - gx;
        const dy = b.y - gy;
        const dist = Math.hypot(dx, dy);
        if (dist <= gustR + b.r) {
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
          const falloff = Math.max(0.35, 1 - dist / (gustR + b.r + 20));
          const impulse = gustPow * falloff;
          b.vx += ux * impulse;
          b.vy += uy * impulse;
          clampBallSpeed(b);
          pushed++;
        }
      }
      emit(events, { type: 'vfx_wind_gust', x: gx, y: gy, r: gustR });
      addLog(state, events, side, `💨 ${who}发动【仙气吹一口】：抽 ${doubled ? 2 : 1} 牌，气浪吹动 ${pushed} 颗球！`);
      if (pushed > 0) {
        startSpecialSim(state, events, 'wind_gust', fromLottery);
      }
      break;
    }

    case 'pickpocket': {
      const steals = doubled ? 2 : 1;
      let stolenCount = 0;
      for (let st = 0; st < steals && oppSide.hand.length > 0; st++) {
        const rIdx = state.rng.nextInt(0, oppSide.hand.length - 1);
        const [stolenId] = oppSide.hand.splice(rIdx, 1);
        if (s.hand.length < CONST.HAND_LIMIT) {
          s.hand.push(stolenId);
        } else {
          s.discard.push(stolenId);
        }
        stolenCount++;
      }
      if (stolenCount > 0) {
        emit(events, { type: 'vfx_pickpocket', side, sfx: 'coin' });
        addLog(state, events, 'trap', `🦝 ${who}发动【空手套白狼】，从${sideLabel(state, opp)}手里顺走 ${stolenCount} 张随机手牌！`);
      }
      break;
    }

    case 'pinball_bumpers': {
      const spots = Array.isArray(payload.spots) ? payload.spots : [];
      const bUses = CONST.BUMPER_MAX_USES * (doubled ? 2 : 1);
      let placed = 0;
      for (const sp of spots) {
        while (state.bumpers.length >= CONST.MAX_BUMPERS) {
          const old = state.bumpers.shift();
          emit(events, { type: 'terrain_expired', kind: 'bumper', x: old.x, y: old.y });
        }
        state.bumpers.push({
          id: state.nextEffectId++,
          x: sp.x,
          y: sp.y,
          r: CONST.BUMPER_R,
          owner: side,
          usesLeft: bUses,
          maxUses: bUses,
        });
        emit(events, { type: 'vfx_ring', x: sp.x, y: sp.y, maxR: 52, color: '#e879f9', sfx: 'inflate' });
        placed++;
      }
      addLog(state, events, side, `🟣 ${who}手动立起 ${placed} 根【三维弹珠柱】（各耐撞 ${bUses} 次，全场上限 ${CONST.MAX_BUMPERS} 根）！`);
      break;
    }

    case 'table_sweep': {
      let cleared = 0;
      cleared += state.moleHoles.length;
      cleared += state.overpasses.length;
      cleared += state.portals.length;
      cleared += state.bumpers.length;
      cleared += (state.tethers || []).length;
      cleared += (state.powderKegs || []).length;
      if (state.shrink) cleared++;
      const hadSnooker = isSnookerActive(state);
      if (state.snookerTable) cleared++;
      if (state.timidEight) cleared++;
      if (state.bloatDebuff) cleared++;
      if (state.eggDebuff) cleared++;
      if (state.frozenBalls && state.frozenBalls.length > 0) cleared++;
      if (state.blackHolePartyTurn) cleared++;
      if ((state.iceTableTurnsLeft || 0) > 0) cleared++;

      state.moleHoles = [];
      state.overpasses = [];
      state.portals = [];
      state.bumpers = [];
      state.tethers = [];
      state.powderKegs = [];
      state.shrink = null;
      state.snookerTable = null;
      state.timidEight = null;
      state.bloatDebuff = null;
      state.eggDebuff = null;
      state.frozenBalls = [];
      state.blackHolePartyTurn = false;
      state.iceTableTurnsLeft = 0;

      syncBallRadii(state);
      if (hadSnooker) {
        scaleTableBallSpacing(state, 1 / 1.18);
      }
      cleanupOrphanedLinks(state, events);

      const drawCount = doubled ? Math.min(5, Math.max(2, cleared)) : Math.min(3, Math.max(1, cleared));
      for (let i = 0; i < drawCount; i++) {
        drawCard(state, events, side, '【保安大扫除】');
      }
      emit(events, { type: 'vfx_sweep', cleared, drawCount });
      addLog(state, events, side, `🧹 ${who}发动【保安大扫除】：清空 ${cleared} 项机关与场地异常，抽 ${drawCount} 张牌！`);
      break;
    }

    case 'super_bounce': {
      state.superBounceTurn = true;
      if (doubled) {
        s.mana += 1;
        drawCard(state, events, side, '【买一送一·弹力球】');
      }
      emit(events, { type: 'vfx_shake', shake: 8, sfx: 'inflate' });
      addLog(state, events, side, `🏀 ${who}开启【弹力球狂欢】：本杆全桌超弹乱撞！`);
      break;
    }

    case 'cue_magnet': {
      state.activeCueCard = 'cue_magnet';
      state.activeCueDoubled = doubled;
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 60, color: '#ec4899', sfx: 'portal' });
      addLog(state, events, side, `🧲 ${who}激活【爱的魔力吸】：本杆首撞吸引周围己球冲向近袋！`);
      break;
    }

    case 'cue_twin': {
      state.activeCueCard = 'cue_twin';
      state.activeCueDoubled = doubled;
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 62, color: '#22d3ee', sfx: 'portal' });
      addLog(state, events, side, `👥 ${who}结印【影分身之术】：本杆首撞分裂出 ${doubled ? 4 : 2} 颗幻影白球冲撞群球！`);
      break;
    }

    case 'table_quake': {
      const len = Math.hypot(payload.dirX, payload.dirY) || 1;
      const ux = payload.dirX / len;
      const uy = payload.dirY / len;
      const qDur = CONST.QUAKE_DURATION * (doubled ? 1.65 : 1);
      state.tableQuake = {
        active: true,
        ux,
        uy,
        timeLeft: qDur,
        maxTime: qDur,
      };
      emit(events, { type: 'vfx_quake', ux, uy });
      addLog(state, events, side, `🌋 ${who}发动【掀桌大地震】！球桌剧烈倾斜狂震，全场球同步滚冲！`);
      startSpecialSim(state, events, 'table_quake', fromLottery);
      break;
    }

    case 'gravity_well': {
      const gwDur = CONST.GRAVITY_PULL_DURATION * (doubled ? 1.45 : 1);
      state.gravityWell = {
        active: true,
        x: payload.x,
        y: payload.y,
        timeLeft: gwDur,
        maxTime: gwDur,
        burstDone: false,
      };
      emit(events, { type: 'vfx_gravity_well', x: payload.x, y: payload.y, r: CONST.GRAVITY_PULL_R });
      addLog(state, events, side, `🌌 ${who}发动【地爆天星】！先强吸聚拢周边群球，随后轰然星爆炸散！`);
      startSpecialSim(state, events, 'gravity_well', fromLottery);
      break;
    }

    case 'tornado_sweep': {
      const b = getPlayBounds(state);
      const sx = Math.max(b.left + 40, Math.min(b.right - 40, payload.x));
      const sy = Math.max(b.top + 40, Math.min(b.bottom - 40, payload.y));
      const len = Math.hypot(payload.dirX, payload.dirY) || 1;
      const ux = payload.dirX / len;
      const uy = payload.dirY / len;
      const tDur = CONST.TORNADO_DURATION * (doubled ? 1.65 : 1);
      state.tornado = {
        active: true,
        x: sx,
        y: sy,
        vx: ux * CONST.TORNADO_SPEED,
        vy: uy * CONST.TORNADO_SPEED,
        r: CONST.TORNADO_R * (doubled ? 1.2 : 1),
        life: tDur,
        maxLife: tDur,
        spinPhase: 0,
      };
      emit(events, { type: 'vfx_tornado', x: sx, y: sy, r: state.tornado.r });
      addLog(state, events, side, `🌪️ ${who}召唤【龙卷风过境】！狂暴旋风在台面游走 ${tDur.toFixed(1)} 秒卷飞群球！`);
      startSpecialSim(state, events, 'tornado_sweep', fromLottery);
      break;
    }

    case 'ball_cannon': {
      const targetBall = state.balls.find(b => b.id === payload.ballId && !b.pocketed);
      if (targetBall) {
        const len = Math.hypot(payload.dirX, payload.dirY) || 1;
        const ux = payload.dirX / len;
        const uy = payload.dirY / len;
        const cSp = CONST.CANNON_SPEED * (doubled ? 1.3 : 1);
        targetBall.vx = ux * cSp;
        targetBall.vy = uy * cSp;
        clearCueSpin(targetBall);
        clampBallSpeed(targetBall);
        state.cannonBallId = targetBall.id;
        if (doubled) drawCard(state, events, side, '【买一送一·加农炮】');
        emit(events, { type: 'vfx_cannon', x: targetBall.x, y: targetBall.y, ux, uy });
        addLog(
          state,
          events,
          side,
          `💣 ${who}发动【台球加农炮】！${targetBall.isExtra ? '★球' : targetBall.num + '号球'}化作炮弹高速轰射（炮弹自身不进袋）！`
        );
        startSpecialSim(state, events, 'cannon', fromLottery);
      }
      break;
    }

    case 'freeze_balls': {
      const ids = Array.isArray(payload.ballIds) ? payload.ballIds : [];
      if (!state.frozenBalls) state.frozenBalls = [];
      let count = 0;
      const fTurns = doubled ? 2 : 1;
      for (const bid of ids) {
        const ball = state.balls.find(b => b.id === bid && !b.pocketed);
        if (!ball || isFrozenBall(state, ball)) continue;
        ball.vx = 0;
        ball.vy = 0;
        clearCueSpin(ball);
        state.frozenBalls.push({
          ballId: bid,
          caster: side,
          targetSide: opp,
          expiresAfterTurnOf: opp,
          turnsLeft: fTurns,
        });
        emit(events, { type: 'vfx_freeze', x: ball.x, y: ball.y });
        count++;
      }
      addLog(state, events, side, `🧊 ${who}施展【定身术】：冻住${sideLabel(state, opp)} ${count} 颗彩球（持续 ${fTurns} 个敌回合，钉死不动且无法进袋）！`);
      break;
    }

    // ==================== M5 NEW 6 CARDS ====================
    case 'double_cast': {
      state.doubleCastActive = true;
      emit(events, { type: 'vfx_double_cast', side });
      addLog(state, events, side, `🪞 ${who}发动【买一送一】：本回合下一张技能牌效果将触发双倍狂暴！`);
      break;
    }

    case 'egg_enemy': {
      const turns = CONST.EGG_TURNS + (doubled ? 2 : 0);
      state.eggDebuff = { targetSide: opp, caster: side, turnsLeft: turns };
      for (const b of state.balls) {
        if (!b.pocketed && b.type === 'object' && getBallOwner(state, b) === opp) {
          b.eggAngle = state.rng.next() * Math.PI * 2;
        }
      }
      emit(events, { type: 'vfx_egg_curse', targetSide: opp, turns });
      addLog(
        state,
        events,
        side,
        `🥚 ${who}发动【滚蛋吧！】（持续 ${turns} 个敌方回合）：${sideLabel(state, opp)}所有彩球变形成摇摆鸡蛋，撞击偏折、滚动蛇皮扭动且横撞袋口易磕弹！`
      );
      break;
    }

    case 'fate_tether': {
      const bA = state.balls.find(b => b.id === payload.ballIdA && !b.pocketed);
      const bB = state.balls.find(b => b.id === payload.ballIdB && !b.pocketed);
      if (bA && bB) {
        if (!state.tethers) state.tethers = [];
        // Replace if exact pair exists; otherwise enforce MAX_TETHERS
        state.tethers = state.tethers.filter(
          t =>
            !(
              (t.ballIdA === bA.id && t.ballIdB === bB.id) ||
              (t.ballIdA === bB.id && t.ballIdB === bA.id)
            )
        );
        while (state.tethers.length >= CONST.MAX_TETHERS) {
          state.tethers.shift();
        }
        const restLen = Math.max(46, Math.hypot(bB.x - bA.x, bB.y - bA.y) * 0.92);
        const rounds = CONST.TETHER_ROUNDS * (doubled ? 2 : 1);
        state.tethers.push({
          id: state.nextEffectId++,
          ballIdA: bA.id,
          ballIdB: bB.id,
          restLen,
          owner: side,
          roundsLeft: rounds,
        });
        emit(events, { type: 'vfx_tether', x1: bA.x, y1: bA.y, x2: bB.x, y2: bB.y });
        addLog(
          state,
          events,
          side,
          `⛓️ ${who}发动【命运锁链】（持续 ${rounds} 轮）：高弹光链将两颗球紧紧拴在一起，牵一发而动全身！`
        );
      }
      break;
    }

    case 'powder_keg': {
      const ids = Array.isArray(payload.ballIds) ? [...payload.ballIds] : [];
      if (!state.powderKegs) state.powderKegs = [];
      if (doubled) {
        drawCard(state, events, side, '【买一送一·火药桶】');
        const extra = state.balls.find(
          b => !b.pocketed && b.type === 'object' && !ids.includes(b.id) && !isPowderKegBall(state, b)
        );
        if (extra) ids.push(extra.id);
      }
      let armed = 0;
      for (const bid of ids) {
        const ball = state.balls.find(b => b.id === bid && !b.pocketed && b.type === 'object');
        if (!ball || isPowderKegBall(state, ball)) continue;
        while (state.powderKegs.length >= CONST.MAX_POWDER_KEGS) {
          state.powderKegs.shift();
        }
        state.powderKegs.push({
          id: state.nextEffectId++,
          ballId: bid,
          owner: side,
        });
        emit(events, { type: 'vfx_ring', x: ball.x, y: ball.y, maxR: 50, color: '#ef4444', sfx: 'inflate' });
        armed++;
      }
      addLog(state, events, side, `🧨 ${who}布设【连环火药桶】：${armed} 颗彩球装上火药引信，一撞即爆并可触发连环爆！`);
      break;
    }

    case 'cue_gatling': {
      state.activeCueCard = 'cue_gatling';
      state.activeCueDoubled = doubled;
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 62, color: '#f59e0b', sfx: 'inflate' });
      addLog(
        state,
        events,
        side,
        `🔫 ${who}装填【加特林母球】：本杆出杆时沿瞄准线连射 ${doubled ? CONST.GATLING_BULLETS * 2 : CONST.GATLING_BULLETS} 发幽灵弹丸扫射开路！`
      );
      break;
    }

    case 'meteor_shower': {
      const b = getPlayBounds(state);
      const cue = getCueBall(state);
      const total = doubled ? CONST.METEOR_COUNT + 2 : CONST.METEOR_COUNT;
      const strikes = [];
      const clampX = (x) => Math.max(b.left + 58, Math.min(b.right - 58, x));
      const clampY = (y) => Math.max(b.top + 52, Math.min(b.bottom - 52, y));

      for (let i = 0; i < total; i++) {
        let sx = clampX(i === 0 ? payload.x : payload.x + (state.rng.next() - 0.5) * 320);
        let sy = clampY(i === 0 ? payload.y : payload.y + (state.rng.next() - 0.5) * 210);
        // Keep meteors from landing dead-center on the cue ball
        for (let tries = 0; tries < 25; tries++) {
          const tooCloseCue = cue && !cue.pocketed && Math.hypot(sx - cue.x, sy - cue.y) < CONST.METEOR_MIN_CUE_DIST;
          const tooClosePrev = strikes.some(st => Math.hypot(sx - st.x, sy - st.y) < 76);
          if (!tooCloseCue && !tooClosePrev) break;
          sx = clampX(b.left + 68 + state.rng.next() * Math.max(40, b.width - 136));
          sy = clampY(b.top + 58 + state.rng.next() * Math.max(40, b.height - 116));
        }
        strikes.push({
          x: sx,
          y: sy,
          delay: 0.24 + i * CONST.METEOR_INTERVAL,
          impacted: false,
        });
      }
      state.meteorShower = {
        active: true,
        owner: side,
        strikes,
      };
      emit(events, { type: 'vfx_meteor_start', strikes: strikes.map(st => ({ x: st.x, y: st.y })) });
      addLog(state, events, side, `☄️ ${who}召唤【灭世陨石雨】！${total} 颗炽热陨石即将连环轰炸台面并砸出熔岩球坑！`);
      startSpecialSim(state, events, 'meteor_shower', fromLottery);
      break;
    }

    case 'copy_homework': {
      const copiedId = oppSide.prevTurnLastCard;
      if (copiedId && CARD_MAP[copiedId]) {
        const cDef = CARD_MAP[copiedId];
        addLog(state, events, side, `📋 ${who}发动【抄作业】：免费复制并释放【${cDef.name}】！`);
        applyCardEffect(state, events, side, copiedId, payload, { fromLottery });
        return { copiedId };
      }
      break;
    }

    case 'chaos_lottery': {
      // M4 Hearthstone Yogg-Saron style: reveal & resolve 5 unique legal cards ONE BY ONE!
      // Zero cap on physics ultimates — waits for each card's physics to settle before flipping the next!
      state.lotteryQueue = {
        side,
        stepsRemaining: 5,
        stepIndex: 0,
        usedIds: [],
        subSimMode: null,
        subSimTicks: 0,
      };
      state.simMode = 'lottery';
      state.phase = 'simulating';
      emit(events, { type: 'sim_started', simMode: 'lottery' });
      addLog(state, events, 'trap', `🎰 ${who}发动【疯癫大乐透】！即将逐张揭晓并免费释放 5 张随机卡牌！`);
      break;
    }
  }
  return {};
}

export function executeCard(state, events, side, handIndex, payload = {}) {
  const s = state.sides[side];
  const cardId = s.hand[handIndex];
  if (!cardId) return { ok: false, error: '无效手牌索引' };

  const blockReason = getCardPlayBlockReason(state, side, cardId);
  if (blockReason) return { ok: false, error: blockReason };

  if (!validateCardPayload(state, side, cardId, payload)) {
    return { ok: false, error: '目标位置或参数无效' };
  }

  const def = CARD_MAP[cardId];
  const paidCost = getEffectiveCardCost(state, side, def);
  const opp = getOpponent(side);
  const copiedDef = cardId === 'copy_homework' ? CARD_MAP[state.sides[opp]?.prevTurnLastCard] : null;

  s.mana -= paidCost;
  s.hand.splice(handIndex, 1);

  const who = sideLabel(state, side);
  const isSecretCard = def.category === 'secret';

  // Announce card play event BEFORE secret counter check so players see what was played!
  const playEv = {
    type: 'card_played',
    side,
    cardId: isSecretCard ? null : cardId,
    isSecret: isSecretCard,
    cost: paidCost,
    title: isSecretCard
      ? `🕵️ ${who}挂上一道【暗谋】`
      : copiedDef
        ? `📋 ${who}抄作业【${copiedDef.name}】`
        : `${def.icon} ${who}打出【${def.name}】`,
    subtitle: isSecretCard
      ? '消耗 2 费 · 隐藏生效'
      : copiedDef
        ? copiedDef.shortDesc
        : def.shortDesc,
    color: side === 'p1' ? '#38bdf8' : '#fb7185',
  };
  emit(events, playEv);

  // Check opponent card-play secrets (截胡反制 -> 坐山观虎)
  const countered = checkCardPlaySecrets(state, events, side, def);
  if (countered) {
    s.discard.push(cardId);
    return { ok: true, countered: true };
  }

  if (!isSecretCard) {
    s.discard.push(cardId);
  }

  const res = applyCardEffect(state, events, side, cardId, payload, { fromLottery: false });

  // Track last played non-secret card for opponent's 【抄作业】 next turn
  if (!isSecretCard && cardId !== 'chaos_lottery') {
    if (cardId === 'copy_homework') {
      if (res && res.copiedId && res.copiedId !== 'chaos_lottery' && res.copiedId !== 'copy_homework') {
        s.currentTurnLastCard = res.copiedId;
      }
    } else {
      s.currentTurnLastCard = cardId;
    }
  }

  return { ok: true, countered: false };
}

export function launchShot(state, events, side, payload) {
  const isPhantomShot = Array.isArray(state.pendingPhantomCues) && state.pendingPhantomCues.length > 0;
  if (state.turn !== side || state.phase !== 'aiming' || (!isPhantomShot && state.shotsRemaining <= 0)) {
    return { ok: false, error: '当前不可出杆' };
  }
  const shooter = isPhantomShot ? state.pendingPhantomCues[0] : getCueBall(state);
  if (!shooter || shooter.pocketed) return { ok: false, error: '白球不在台面' };

  const angle = Number.isFinite(payload.angle)
    ? payload.angle
    : (Number.isFinite(payload.dirX) && Number.isFinite(payload.dirY)
        ? Math.atan2(payload.dirY, payload.dirX)
        : NaN);
  if (!Number.isFinite(angle)) {
    return { ok: false, error: '无效出杆角度' };
  }
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const rawPower = Number(payload.power);
  const clampedPower = Math.max(0.03, Math.min(1, Number.isFinite(rawPower) ? rawPower : 0.5));

  // Clamp QQ Billiards 2D Spin & Elevation (zero Z-axis jump!)
  const rawSpinX = Number(payload.spinX);
  const rawSpinY = Number(payload.spinY);
  let spinX = Math.max(-1, Math.min(1, Number.isFinite(rawSpinX) ? rawSpinX : 0));
  let spinY = Math.max(-1, Math.min(1, Number.isFinite(rawSpinY) ? rawSpinY : 0));
  const spinMag = Math.hypot(spinX, spinY);
  if (spinMag > 1) {
    spinX /= spinMag;
    spinY /= spinMag;
  }
  const rawElev = Number(payload.elevation);
  const elevationDeg = Math.max(0, Math.min(CONST.SPIN.MAX_ELEVATION_DEG, Number.isFinite(rawElev) ? rawElev : 0));
  const elevRad = (elevationDeg * Math.PI) / 180;

  const S = CONST.SPIN;
  const strikeSpeed = CONST.MIN_SHOT_POWER + clampedPower * (CONST.MAX_SHOT_POWER - CONST.MIN_SHOT_POWER);
  const horizScale = Math.max(S.ELEVATION_SPEED_FLOOR, Math.cos(elevRad));
  const speed = strikeSpeed * horizScale;

  let isBreakShot = false;
  if (isPhantomShot) {
    // Free shadow-clone bonus shot: does NOT consume shotsRemaining or trigger overheat!
    const ps = state.pendingPhantomCues.shift();
    state.activePhantomShooter = {
      ...ps,
      vx: 0,
      vy: 0,
      wx: 0,
      wy: 0,
      wz: 0,
      dead: false,
    };
  } else {
    isBreakShot = state.totalShots === 0;
    state.shotsRemaining--;
    state.shotsTakenThisTurn++;
    state.totalShots++;

    // Relaxed Overheat: Shots 1-2 FREE! Shot 3 -> +1 mana; Shot 4+ -> +1 mana + 1 card (capped)
    const opp = getOpponent(side);
    const oppSide = state.sides[opp];
    if (state.shotsTakenThisTurn >= CONST.OVERHEAT_START_SHOT) {
      let addedM = 0;
      let addedD = 0;
      if (state.overheatManaFedThisTurn < CONST.OVERHEAT_MAX_MANA) {
        oppSide.nextTurnBonusMana += 1;
        state.overheatManaFedThisTurn += 1;
        addedM = 1;
      }
      if (
        state.shotsTakenThisTurn >= CONST.OVERHEAT_DRAW_START_SHOT &&
        state.overheatDrawFedThisTurn < CONST.OVERHEAT_MAX_DRAW
      ) {
        oppSide.nextTurnBonusDraw += 1;
        state.overheatDrawFedThisTurn += 1;
        addedD = 1;
      }
      if (addedM > 0 || addedD > 0) {
        const rewardStr = addedD > 0 ? `+${addedM}费 +${addedD}牌` : `+${addedM}临时费`;
        emit(events, {
          type: 'banner',
          text: `🔥 贪刀第 ${state.shotsTakenThisTurn} 杆！送${sideLabel(state, opp)} ${rewardStr}！`,
          color: addedD > 0 ? '#fb7185' : '#fb923c',
        });
        addLog(state, events, 'trap', `🔥 ${sideLabel(state, side)}连打第 ${state.shotsTakenThisTurn} 杆触发贪刀过热：为${sideLabel(state, opp)}下回合预约 ${rewardStr}！`);
      }
    }
  }

  for (const b of state.balls) {
    b.portalCount = 0;
    b.immunePocketUid = null;
    b.immuneTimer = 0;
    b.overpassRide = null;
    clearCueSpin(b);
  }

  const activeBody = isPhantomShot ? state.activePhantomShooter : shooter;
  activeBody.vx = ux * speed;
  activeBody.vy = uy * speed;

  // Strict Right-Handed Han (2005) Cue-Strike 3D Angular Velocity (X=right, Y=-y screen-up, Z=out):
  const fx = ux;
  const fy = -uy;
  const lx = -fy;
  const ly = fx;
  const R = activeBody.r || getEffectiveBaseBallRadius(state);

  const followFactor = spinY >= 0 ? spinY * S.TIP_FOLLOW_GAIN : spinY * S.TIP_DRAW_GAIN;
  const omegaL = (speed / R) * followFactor;
  const omegaF =
    spinX * (Math.sin(elevRad) * S.TIP_MASSE_GAIN + S.TIP_FLAT_SWERVE) * (strikeSpeed / R);

  activeBody.wx = lx * omegaL + fx * omegaF;
  activeBody.wy = ly * omegaL + fy * omegaF;
  activeBody.wz = spinX * Math.cos(elevRad) * S.TIP_SIDE_GAIN * (strikeSpeed / R);

  // M5: Gatling Cue rapid-fire barrage queue (加特林母球)
  if (!isPhantomShot && state.activeCueCard === 'cue_gatling') {
    const bulletCount = state.activeCueDoubled ? CONST.GATLING_BULLETS * 2 : CONST.GATLING_BULLETS;
    state.gatlingQueue = {
      x: activeBody.x,
      y: activeBody.y,
      angle,
      remaining: bulletCount,
      fired: 0,
      timer: 0.04,
    };
    addLog(state, events, side, `🔫 【加特林母球】哒哒哒开火！连射 ${bulletCount} 发幽灵弹丸扫射开路！`);
  } else {
    state.gatlingQueue = null;
  }

  state.ballInHand = false;
  state.kitchenOnlyPlacement = false;
  state.placedCueThisTurn = false;
  state.simMode = 'shot';
  state.phase = 'simulating';
  state.shotTracker = {
    actor: side,
    wasOpenBeforeShot: isOpenTable(state),
    isBreakShot,
    isPhantomShot,
    ownRemainingBefore: getRemainingOwnBalls(state, side).length,
    firstHitBall: null,
    pocketedBalls: [],
    pocketedGoldBall: false,
    cueScratched: false,
    eightShieldTriggered: false,
    baitSwitchExempt: false,
    blindBoxExempt: !!(state.blindBox && state.blindBox.turnsLeft > 0),
    tableSecretTriggered: false,
    shovelTriggered: false,
    brakeTriggered: false,
    twinTriggered: false,
    magnetTriggered: false,
    magnetPulse: null,
    simElapsed: 0,
    simTicks: 0,
  };

  emit(events, {
    type: 'shot_launched',
    side,
    isPhantomShot,
    power: clampedPower,
    angle,
    spinX,
    spinY,
    elevation: elevationDeg,
    shake: clampedPower > 0.88 ? 7 : 0,
  });
  return { ok: true };
}

function endGame(state, events, winner, reason) {
  state.phase = 'gameover';
  state.winner = winner;
  state.winReason = reason;
  addLog(state, events, 'sys', `🏆 游戏结束！${sideLabel(state, winner)}获胜：${reason}`);
  emit(events, { type: 'game_over', winner, reason });
}

function resolveNonShotSkillSim(state, events, modeFinished) {
  const tracker = state.shotTracker;
  const actor = tracker ? tracker.actor : state.turn;
  const opponent = getOpponent(actor);

  const labelMap = {
    snowball: '【暴走雪球】',
    snowball_trio: '【雪崩三连】',
    wind_gust: '【仙气吹一口】',
    table_quake: '【掀桌大地震】',
    gravity_well: '【地爆天星】',
    tornado_sweep: '【龙卷风过境】',
    cannon: '【台球加农炮】',
    meteor_shower: '【灭世陨石雨】',
    laser_knockback: '【歼星激光】',
  };
  const modeLabel = labelMap[modeFinished] || '【物理技能】';

  state.snowballs = [];
  state.tornado = null;
  state.tableQuake = null;
  state.gravityWell = null;
  state.meteorShower = null;
  state.cannonBallId = null;

  if (modeFinished === 'laser_knockback' || !tracker) {
    return { gameOver: false };
  }

  const eightPocketed = tracker.pocketedBalls.some(x => x.ball.type === 'eight');
  if (eightPocketed) {
    if (tracker.wasOpenBeforeShot || tracker.ownRemainingBefore > 0 || tracker.cueScratched) {
      endGame(state, events, opponent, `${sideLabel(state, actor)}的${modeLabel}违规将黑 8 撞进袋，判负！`);
      return { gameOver: true };
    }
    endGame(state, events, actor, `${sideLabel(state, actor)}清空己球后，${modeLabel}将黑 8 合法轰进袋口，获胜！`);
    return { gameOver: true };
  }
  if (tracker.cueScratched) {
    const cue = getCueBall(state);
    if (cue) {
      const b = getPlayBounds(state);
      const spot = findSafeSpot(state, b.left + b.width * 0.25, CONST.TABLE_CY, cue.r, { ignoreBallId: 0 });
      cue.x = spot.x; cue.y = spot.y; cue.vx = 0; cue.vy = 0; cue.pocketed = false;
    }
  }
  if (tracker.eightShieldTriggered) {
    state.shotsRemaining = 0;
    state.pendingFreeBallForOpponent = true;
    state.ballInHand = false;
  }
  checkFrozenSoftlock(state, events);
  return { gameOver: false };
}

export function finishSimulation(state, events) {
  const tracker = state.shotTracker;
  const actor = tracker ? tracker.actor : state.turn;
  const opponent = getOpponent(actor);

  // 1. Laser knockback & non-shot physics skill sims
  if (
    state.simMode === 'laser_knockback' ||
    state.simMode === 'snowball' ||
    state.simMode === 'snowball_trio' ||
    state.simMode === 'wind_gust' ||
    state.simMode === 'table_quake' ||
    state.simMode === 'gravity_well' ||
    state.simMode === 'tornado_sweep' ||
    state.simMode === 'cannon' ||
    state.simMode === 'meteor_shower'
  ) {
    const modeFinished = state.simMode;
    const { gameOver } = resolveNonShotSkillSim(state, events, modeFinished);
    if (gameOver) return;
    state.phase = state.ballInHand ? 'placing' : 'aiming';
    emit(events, { type: 'sim_finished', simMode: modeFinished });
    return;
  }

  // 2. Normal Cue Shot OR Shadow-Clone Free Phantom Shot Resolution
  const wasPhantomShot = !!(tracker && tracker.isPhantomShot);

  // Promote surviving shadow clones into free bonus shots (strictly exclude Gatling bullets!)
  let newlyReadyPhantoms = 0;
  if (!wasPhantomShot && state.phantomCues && state.phantomCues.length > 0) {
    for (const pc of state.phantomCues) {
      if (!pc.dead && !pc.isBullet) {
        state.pendingPhantomCues.push({
          id: pc.id,
          x: pc.x,
          y: pc.y,
          vx: 0,
          vy: 0,
          r: pc.r || getEffectiveBaseBallRadius(state),
          wx: 0,
          wy: 0,
          wz: 0,
        });
        newlyReadyPhantoms++;
      }
    }
  }
  state.phantomCues = [];
  state.gatlingQueue = null;

  if (wasPhantomShot && state.activePhantomShooter) {
    if (!state.activePhantomShooter.dead) {
      emit(events, { type: 'phantom_vanish', x: state.activePhantomShooter.x, y: state.activePhantomShooter.y });
    }
    state.activePhantomShooter = null;
  }

  state.activeCueCard = null;
  state.activeCueDoubled = false;
  state.superBounceTurn = false;
  syncBallRadii(state);

  // Call Pocket miss penalty (+2 mana + 1 card to opponent!) — only on real cue shots
  if (!wasPhantomShot && state.callPocketBet && !state.callPocketBet.resolved) {
    state.callPocketBet.resolved = true;
    state.sides[opponent].nextTurnBonusMana += 2;
    state.sides[opponent].nextTurnBonusDraw += 1;
    emit(events, {
      type: 'banner',
      text: `🎯 叫袋梭哈落空！${sideLabel(state, opponent)}下回合 +2 费 +1 牌！`,
      color: '#fb7185',
    });
    addLog(state, events, 'trap', `🎯 ${sideLabel(state, actor)}【叫袋梭哈】未进 ${state.callPocketBet.pocketName}，${sideLabel(state, opponent)}下回合预约 +2 临时费 +1 抽牌！`);
  }

  const eightPocketed = tracker.pocketedBalls.some(x => x.ball.type === 'eight');

  // Evaluate fouls
  let foulReason = null;
  const hitBall = tracker.firstHitBall;

  if (!wasPhantomShot && tracker.cueScratched) {
    foulReason = '白球落袋（洗袋）';
  } else if (tracker.eightShieldTriggered) {
    foulReason = '未清台误将黑 8 打入袋口（触发护盾弹回）';
  } else if (!hitBall) {
    foulReason = wasPhantomShot ? '幻影白球未碰到任何彩球' : '白球未碰到任何彩球';
  } else if (hitBall.type === 'gold_ball') {
    foulReason = null;
  } else if (!tracker.baitSwitchExempt && !tracker.blindBoxExempt) {
    if (tracker.wasOpenBeforeShot) {
      if (hitBall.type === 'eight') {
        foulReason = '开放台面未定花色前首碰黑 8';
      }
    } else if (tracker.ownRemainingBefore > 0) {
      if (hitBall.type === 'eight') {
        foulReason = '己方彩球未清完前首碰黑 8';
      } else if (getBallOwner(state, hitBall) !== actor) {
        foulReason = `首碰敌方彩球(${hitBall.isExtra ? '★' : hitBall.num + '号'})`;
      }
    } else {
      if (hitBall.type !== 'eight') {
        foulReason = `己方球已清完，未首碰黑 8（首碰${hitBall.isExtra ? '★' : hitBall.num + '号'}）`;
      }
    }
  }

  // Match-Point Black 8 Win / Immediate Loss Check
  if (eightPocketed) {
    if (tracker.wasOpenBeforeShot || tracker.ownRemainingBefore > 0) {
      endGame(state, events, opponent, `${sideLabel(state, actor)}未清台打进黑 8，判负！`);
      return;
    }
    if (foulReason) {
      endGame(state, events, opponent, `${sideLabel(state, actor)}赛点打进黑 8 同时犯规（${foulReason}），直接判负！`);
      return;
    }
    endGame(state, events, actor, `${sideLabel(state, actor)}清空己方全部彩球后合法撞进黑 8，完美获胜！`);
    return;
  }

  // Restore cue ball if scratched
  if (tracker.cueScratched) {
    const cue = getCueBall(state);
    if (cue) {
      const b = getPlayBounds(state);
      const spot = findSafeSpot(state, b.left + b.width * 0.25, CONST.TABLE_CY, cue.r, { ignoreBallId: 0 });
      cue.x = spot.x; cue.y = spot.y; cue.vx = 0; cue.vy = 0; cue.pocketed = false;
    }
  }

  // Open Table Faction Assignment (post-break, legal non-foul shot with >= 1 colored ball pocketed!)
  const pocketedColored = tracker.pocketedBalls.filter(x => x.ball.type === 'object');
  if (!foulReason && isOpenTable(state) && !tracker.isBreakShot && pocketedColored.length > 0) {
    const chosenFaction = pocketedColored[0].ball.faction;
    const otherFaction = chosenFaction === 'solid' ? 'stripe' : 'solid';
    state.sides[actor].faction = chosenFaction;
    state.sides[opponent].faction = otherFaction;
    emit(events, {
      type: 'faction_assigned',
      actor,
      actorFaction: chosenFaction,
      opponentFaction: otherFaction,
      title: `🎯 花色已定！${sideLabel(state, actor)}执【${factionLabel(chosenFaction)}】`,
      subtitle: `${sideLabel(state, opponent)}执【${factionLabel(otherFaction)}】`,
    });
    addLog(
      state,
      events,
      'sys',
      `🎯 正式定花色！${sideLabel(state, actor)}确定执【${factionLabel(chosenFaction)}】，${sideLabel(state, opponent)}执【${factionLabel(otherFaction)}】！`
    );
  }

  if (foulReason) {
    state.shotsRemaining = 0;
    state.pendingPhantomCues = [];
    state.pendingFreeBallForOpponent = true;
    addLog(state, events, 'foul', `⚠️ ${sideLabel(state, actor)}犯规（${foulReason}）！出杆权归零，换手送自由球（仍可出牌后点结束回合）。`);
    emit(events, { type: 'banner', text: `⚠️ 犯规：${foulReason}（换手送自由球）`, color: '#fb7185' });
  } else if (wasPhantomShot) {
    // Phantom bonus shot: does NOT modify main cue shotsRemaining!
    const remPhantoms = state.pendingPhantomCues.length;
    if (remPhantoms > 0) {
      addLog(state, events, actor, `👥 幻影白球击球完成并消散！还有 ${remPhantoms} 颗幻影可继续免费击打！`);
    } else if (state.shotsRemaining > 0) {
      addLog(state, events, actor, '👥 所有幻影击打完毕，恢复真白球出杆权！');
    } else {
      addLog(state, events, 'sys', '👥 幻影白球击打完毕并消散（可继续出牌，再点【结束回合】）。');
    }
  } else {
    const pocketedLegalTarget =
      tracker.pocketedGoldBall ||
      (isOpenTable(state)
        ? pocketedColored.length > 0
        : pocketedColored.some(x => getBallOwner(state, x.ball) === actor));

    if (pocketedLegalTarget) {
      if (tryTriggerSecretInterrupt(state, events, actor, opponent)) {
        state.shotsRemaining = 0;
      } else {
        state.shotsRemaining = 1;
        const nextNum = state.shotsTakenThisTurn + 1;
        const heatHint =
          nextNum < CONST.OVERHEAT_START_SHOT
            ? '（第 2 杆免费连打！）'
            : nextNum === CONST.OVERHEAT_START_SHOT
              ? '（第 3 杆起将送对手 +1 费，也可见好就收）'
              : '（第 4 杆起将送对手 +1 费 +1 牌！）';
        addLog(state, events, actor, `🔥 ${sideLabel(state, actor)}合法进球，返还 1 点出杆权！${heatHint}`);
        emit(events, { type: 'banner', text: `🔥 合法进球！返还出杆权 ${heatHint}`, color: '#34d399' });
      }
    } else {
      state.shotsRemaining = 0;
      if (newlyReadyPhantoms === 0) {
        addLog(state, events, 'sys', `${sideLabel(state, actor)}未进目标球，出杆权归零（可继续出牌，再点击【结束回合】）。`);
      }
    }

    if (newlyReadyPhantoms > 0) {
      emit(events, {
        type: 'phantom_shot_ready',
        count: newlyReadyPhantoms,
      });
      emit(events, {
        type: 'banner',
        text: `👥 影分身存活 ${newlyReadyPhantoms} 颗！免费白送 ${newlyReadyPhantoms} 杆幻影击打！`,
        color: '#22d3ee',
      });
      addLog(state, events, actor, `👥 影分身存活 ${newlyReadyPhantoms} 颗留在桌上，白送 ${newlyReadyPhantoms} 杆免费击打（免洗袋、不算过热）！`);
    }
  }

  checkFrozenSoftlock(state, events);

  // Notify if actor just entered Black 8 match point!
  if (isMatchPoint(state, actor) && tracker.ownRemainingBefore > 0) {
    emit(events, {
      type: 'banner',
      text: `⚡ ${sideLabel(state, actor)}已清台！黑 8 护盾解除，进入绝杀赛点！`,
      color: '#fde047',
    });
  }

  state.phase = 'aiming';
  emit(events, { type: 'sim_finished', simMode: 'shot' });
}

export function endCurrentTurn(state, events, side) {
  if (!canEndTurnNow(state, side)) {
    return { ok: false, error: '需至少出杆 1 次（或打出金盆洗手）才可结束回合' };
  }

  const endingSide = state.turn;
  const nextSide = getOpponent(endingSide);
  const endS = state.sides[endingSide];

  // 1. Unpaid Loan Shark debts
  if (state.loanSharkDebts && state.loanSharkDebts.length > 0) {
    const unpaid = state.loanSharkDebts.filter(d => !d.cleared).length;
    if (unpaid > 0) {
      let added = 0;
      if (isOpenTable(state)) {
        added += spawnExtraColoredBalls(state, events, 'solid', Math.ceil((unpaid * 3) / 2));
        added += spawnExtraColoredBalls(state, events, 'stripe', Math.floor((unpaid * 3) / 2));
      } else {
        added = spawnExtraColoredBalls(state, events, endS.faction, unpaid * 3);
      }
      emit(events, { type: 'banner', text: `💸 高利贷违约！桌心强行塞入 ${added} 颗彩球！`, color: '#fb7185', sfx: 'inflate' });
      addLog(state, events, 'foul', `💸 ${sideLabel(state, endingSide)}未能偿还【高利贷】，债主强行塞入 ${added} 颗★彩球！`);
    }
  }

  // 2. Unresolved Call Pocket
  if (state.callPocketBet && !state.callPocketBet.resolved) {
    state.callPocketBet.resolved = true;
    state.sides[nextSide].nextTurnBonusMana += 2;
    state.sides[nextSide].nextTurnBonusDraw += 1;
    addLog(state, events, 'trap', `🎯 ${sideLabel(state, endingSide)}【叫袋梭哈】未兑现，${sideLabel(state, nextSide)}下回合 +2 费 +1 牌！`);
  }

  endS.turnCardDiscount = 0;
  endS.prevTurnLastCard = endS.currentTurnLastCard || null;
  endS.currentTurnLastCard = null;
  state.activeCueCard = null;
  state.activeCueDoubled = false;
  state.doubleCastActive = false;
  state.pendingPhantomCues = [];
  state.activePhantomShooter = null;
  state.phantomCues = [];
  state.gatlingQueue = null;
  state.meteorShower = null;

  // 3. Expire Bloat debuff (良子大胃袋), Egg debuff (滚蛋吧！) & Frozen balls (定身术)
  if (state.bloatDebuff && state.bloatDebuff.expiresAfterTurnOf === endingSide) {
    state.bloatDebuff.turnsLeft = (state.bloatDebuff.turnsLeft ?? 1) - 1;
    if (state.bloatDebuff.turnsLeft <= 0) {
      state.bloatDebuff = null;
      addLog(state, events, 'sys', `🎈 ${sideLabel(state, endingSide)}的【良子大胃袋】效果解除！`);
    }
  }
  if (state.eggDebuff && state.eggDebuff.targetSide === endingSide) {
    state.eggDebuff.turnsLeft--;
    if (state.eggDebuff.turnsLeft <= 0) {
      state.eggDebuff = null;
      addLog(state, events, 'sys', `🥚 ${sideLabel(state, endingSide)}的【滚蛋吧！】到期，鸡蛋恢复成圆润彩球！`);
    }
  }
  if (state.frozenBalls && state.frozenBalls.length > 0) {
    const beforeLen = state.frozenBalls.length;
    state.frozenBalls = state.frozenBalls.filter((f) => {
      if (f.expiresAfterTurnOf !== endingSide) return true;
      f.turnsLeft = (f.turnsLeft ?? 1) - 1;
      return f.turnsLeft > 0;
    });
    if (state.frozenBalls.length < beforeLen) {
      addLog(state, events, 'sys', `🧊 ${sideLabel(state, endingSide)}的【定身术】冻结解除！`);
    }
  }
  syncBallRadii(state);

  // 4. Decrement Blind Box turns
  if (state.blindBox) {
    const skipJustCastPostShot = state.blindBox.castTurnStamp === state.totalTurns && state.blindBox.castPostShot;
    if (!skipJustCastPostShot) {
      state.blindBox.turnsLeft--;
      if (state.blindBox.turnsLeft <= 0) {
        peelAllBlindBoxes(state, events);
      }
    }
  }

  const freeBall = state.pendingFreeBallForOpponent;
  startTurn(state, events, nextSide, freeBall, false);
  return { ok: true };
}

// =========================================================================
// UNIFIED COMMAND DISPATCHER (USED BY LOCAL CLIENT, WS SERVER & BALANCE SIM!)
// =========================================================================
export function applyCommand(state, cmd) {
  const events = [];
  if (!state || !cmd || !cmd.type) return { ok: false, error: '无效指令', events };

  const side = cmd.side || state.turn;
  if (state.phase === 'gameover') return { ok: false, error: '对局已结束', events };
  if (state.phase === 'simulating') return { ok: false, error: '物理结算中', events };
  if (side !== state.turn) return { ok: false, error: '非当前行动方', events };

  switch (cmd.type) {
    case 'place_cue': {
      if (state.phase !== 'placing') return { ok: false, error: '当前非自由球摆放阶段', events };
      if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) {
        return { ok: false, error: '无效白球坐标', events };
      }
      if (!isLegalCueSpot(state, cmd.x, cmd.y, state.kitchenOnlyPlacement)) {
        return {
          ok: false,
          error: state.kitchenOnlyPlacement
            ? '开球自由球必须摆在开球线（左侧虚线）以左的合法空位！'
            : '此处不可摆放白球（请避开球体、高架与袋口）',
          events,
        };
      }
      const cue = getCueBall(state);
      cue.x = cmd.x;
      cue.y = cmd.y;
      cue.vx = 0;
      cue.vy = 0;
      cue.pocketed = false;
      state.ballInHand = false;
      state.placedCueThisTurn = true;
      state.phase = 'aiming';
      emit(events, { type: 'cue_placed', side, x: cmd.x, y: cmd.y });
      return { ok: true, events };
    }

    case 'reposition_cue': {
      if (!state.placedCueThisTurn || state.shotsRemaining <= 0) {
        return { ok: false, error: '无法重摆自由球', events };
      }
      state.ballInHand = true;
      state.kitchenOnlyPlacement = state.totalShots === 0;
      state.phase = 'placing';
      return { ok: true, events };
    }

    case 'play_card': {
      const res = executeCard(state, events, side, cmd.handIndex, cmd.payload || {});
      return { ...res, events };
    }

    case 'shoot': {
      const res = launchShot(state, events, side, cmd);
      return { ...res, events };
    }

    case 'end_turn': {
      const res = endCurrentTurn(state, events, side);
      return { ...res, events };
    }

    default:
      return { ok: false, error: `未知指令: ${cmd.type}`, events };
  }
}

export function forfeitGame(state, events, loserSide, reason = '') {
  if (!state || state.phase === 'gameover') return { ok: false, error: '对局已结束', events };
  const loser = loserSide === 'p2' ? 'p2' : 'p1';
  const winner = getOpponent(loser);
  const finalReason = reason || `${sideLabel(state, loser)}认输，${sideLabel(state, winner)}获胜！`;
  state.winner = winner;
  state.winReason = finalReason;
  state.phase = 'gameover';
  state.shotsRemaining = 0;
  addLog(state, events, 'win', `🏆 ${finalReason}`);
  emit(events, { type: 'game_over', winner, reason: finalReason });
  return { ok: true, winner, reason: finalReason, events };
}

function stepLotteryTick(state, events) {
  const q = state.lotteryQueue;
  if (!q) {
    state.phase = state.ballInHand ? 'placing' : 'aiming';
    emit(events, { type: 'sim_finished', simMode: 'lottery' });
    return true;
  }

  // 1. If a sub-physics simulation is currently running, advance it until rest or sub-timeout
  if (q.subSimMode) {
    q.subSimTicks = (q.subSimTicks || 0) + 1;
    const subSettled = stepPhysicsTick(state, events);
    if (subSettled || q.subSimTicks >= CONST.LOTTERY_SUBSIM_MAX_TICKS) {
      // Force brake all residual motion cleanly when sub-sim ends
      for (const b of state.balls) {
        if (!b.pocketed) {
          b.vx = 0;
          b.vy = 0;
          clearCueSpin(b);
          b.overpassRide = null;
        }
      }
      const modeDone = q.subSimMode;
      q.subSimMode = null;
      q.subSimTicks = 0;
      const { gameOver } = resolveNonShotSkillSim(state, events, modeDone);
      if (gameOver) {
        state.lotteryQueue = null;
        return true;
      }
    }
    return false;
  }

  // 2. Ready to flip the next card or finish the lottery!
  if (q.stepsRemaining <= 0 || state.phase === 'gameover') {
    state.lotteryQueue = null;
    state.phase = state.ballInHand ? 'placing' : 'aiming';
    emit(events, { type: 'sim_finished', simMode: 'lottery' });
    return true;
  }

  const usedSet = new Set(q.usedIds);
  const cands = CARD_DEFS.map(c => c.id).filter(
    id => id !== 'chaos_lottery' && id !== 'copy_homework' && !usedSet.has(id)
  );
  state.rng.shuffle(cands);

  let picked = null;
  let pickedPayload = null;
  for (const cid of cands) {
    if (!isCardEligibleForLottery(state, q.side, cid)) continue;
    const autoPayload = pickAutoPayloadForCard(state, q.side, cid);
    if (autoPayload !== null) {
      picked = cid;
      pickedPayload = autoPayload;
      break;
    }
  }

  if (!picked) {
    q.stepsRemaining = 0;
    state.lotteryQueue = null;
    state.phase = state.ballInHand ? 'placing' : 'aiming';
    emit(events, { type: 'sim_finished', simMode: 'lottery' });
    return true;
  }

  q.stepsRemaining--;
  q.stepIndex++;
  q.usedIds.push(picked);

  const def = CARD_MAP[picked];
  const isSecret = def.category === 'secret';
  const who = sideLabel(state, q.side);

  // Emit Hearthstone-style per-card reveal banner (triggers Hit-Stop freeze before effect/physics!)
  emit(events, {
    type: 'lottery_step',
    index: q.stepIndex,
    total: 5,
    side: q.side,
    cardId: isSecret ? null : picked,
    isSecret,
    title: isSecret ? `🎰 大乐透 ${q.stepIndex}/5：挂上一道【暗谋】` : `🎰 大乐透 ${q.stepIndex}/5：${def.icon} 【${def.name}】`,
    subtitle: isSecret ? `${who}获得免费隐藏暗谋` : def.shortDesc,
    color: '#fbbf24',
  });

  applyCardEffect(state, events, q.side, picked, pickedPayload, { fromLottery: true });
  return false;
}

export function stepSimulationTick(state) {
  const events = [];
  if (state.phase !== 'simulating') return { settled: true, events };
  if (state.simMode === 'lottery') {
    const settled = stepLotteryTick(state, events);
    return { settled, events };
  }
  const settled = stepPhysicsTick(state, events);
  if (settled) {
    finishSimulation(state, events);
  }
  return { settled, events };
}

export function runSimulationToRest(state, maxTicks = 1200) {
  const limit = state && state.simMode === 'lottery' ? Math.max(maxTicks, 4500) : maxTicks;
  const allEvents = [];
  let ticks = 0;
  while (state.phase === 'simulating' && ticks < limit) {
    const { settled, events } = stepSimulationTick(state);
    if (events.length) allEvents.push(...events);
    ticks++;
    if (settled) break;
  }
  return { ticks, events: allEvents };
}

export {
  canShootNow,
  computeBouncingLaserSegments,
  getActiveShooterBall,
  getAllPockets,
  getStandardPockets,
  getPlayBounds,
  getCueBall,
  getEightBall,
  getGoldBall,
  getRemainingOwnBalls,
  isEggBall,
  isFrenzyRound,
  isFrozenBall,
  isOpenTable,
  isMatchPoint,
  isPowderKegBall,
  isSnookerActive,
  getPaintBombTargets,
  getStarLaserTargets,
  isLegalCircleSpot,
  isLegalCueSpot,
  findSafeSpot,
};
