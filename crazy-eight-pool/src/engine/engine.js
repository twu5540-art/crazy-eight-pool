// Pure Deterministic Game State Machine (100% Headless — shared by Browser, Node Server & Balance Sim)
import { CONST, SOLID_COLORS, STRIPE_COLORS } from './constants.js';
import { createRng } from './prng.js';
import {
  CARD_DEFS,
  CARD_MAP,
  factionLabel,
  findPocketByUid,
  getActiveBallCount,
  getAllPockets,
  getBallOwner,
  getCueBall,
  getEffectiveCardCost,
  getEightBall,
  getGoldBall,
  getOpponent,
  getPlayBounds,
  getRemainingOwnBalls,
  getRemainingOwnCount,
  getStandardPockets,
  isBothMatchPoint,
  isMatchPoint,
  isOpenTable,
  sideLabel,
} from './cards.js';
import {
  addLog,
  checkCardPlaySecrets,
  checkTimidEightAutoClear,
  checkTrapSwapAutoDestroy,
  clampBallSpeed,
  cleanupOrphanedLinks,
  clearCueSpin,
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
  spawnExtraColoredBalls,
  syncBallRadii,
  tryTriggerSecretInterrupt,
} from './helpers.js';
import { stepPhysicsTick } from './physics.js';

function createDeck(rng) {
  const deck = [];
  for (const def of CARD_DEFS) {
    deck.push(def.id, def.id);
  }
  return rng.shuffle(deck);
}

function createSideState(rng) {
  const deck = createDeck(rng);
  const hand = [];

  // Opening guarantee for Open Table: >= 1 anytime 2-cost secret (NOT faction-locked secret_swap/secret_matryoshka)
  const secIdx = deck.findIndex(id => CARD_MAP[id].category === 'secret' && !CARD_MAP[id].requiresFaction);
  if (secIdx !== -1) hand.push(deck.splice(secIdx, 1)[0]);

  // Guaranteed >= 1 low-cost (0-3) non-secret, non-faction-locked card so Turn 1 never dead-hands!
  const lowIdx = deck.findIndex(
    id => CARD_MAP[id].category !== 'secret' && !CARD_MAP[id].requiresFaction && CARD_MAP[id].cost <= 3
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
    blackHolePartyTurn: false,
    iceTableTurn: false,
    superBounceTurn: false,
    loanSharkDebts: [],
    callPocketBet: null,
    snowball: null,
    phantomCues: [],
    gravityWell: null,
    tableQuake: null,

    // Persistent multi-round & durability toys + Phase 2 extensible modifier slot
    shrink: null,        // { owner, roundsLeft }
    moleHoles: [],       // [{ id, x, y, r, owner, usesLeft, maxUses }]
    overpasses: [],      // [{ id, entryX, entryY, entryR, exitUid, owner, usesLeft, maxUses }]
    portals: [],         // [{ id, uidA, uidB, owner, roundsLeft }]
    bumpers: [],         // [{ id, x, y, r, owner, usesLeft, maxUses }]
    timidEight: null,    // { owner, roundsLeft }
    bloatDebuff: null,   // { targetSide, caster, expiresAfterTurnOf }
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
  state.blackHolePartyTurn = false;
  state.iceTableTurn = false;
  state.superBounceTurn = false;
  state.loanSharkDebts = [];
  state.callPocketBet = null;
  state.snowball = null;
  state.phantomCues = [];
  state.gravityWell = null;
  state.tableQuake = null;

  if (!isFirstTurn) {
    decrementEffectsForOwner(state, events, side);
  }

  const s = state.sides[side];
  s.maxMana = Math.min(CONST.MAX_MANA_CAP, s.maxMana + 1);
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
    const cid = drawCard(state, events, side);
    if (cid) drawnNames.push(CARD_MAP[cid].name);
  }

  const notes = [];
  if (bonusM > 0) notes.push(`+${bonusM}复仇/临时费`);
  if (bonusD > 0) notes.push(`+${bonusD}复仇抽牌`);
  if (discount > 0) notes.push(`全手牌-${discount}费`);
  if (grantFreeBall) notes.push('含自由球');
  const noteStr = notes.length ? `（${notes.join('，')}）` : '';
  addLog(
    state,
    events,
    side,
    `🔄 ${sideLabel(state, side)}回合开始：费用 ${s.mana}/${s.effectiveMaxMana}${noteStr}，抽 ${drawnNames.length} 张牌，获 1 点出杆权。`
  );

  state.phase = grantFreeBall ? 'placing' : 'aiming';
  emit(events, {
    type: 'turn_started',
    side,
    roundNumber: state.roundNumber,
    grantFreeBall,
    isFirstTurn,
    noteStr,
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

  if (def.category === 'cue') {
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
  if (cardId === 'ice_table' && state.iceTableTurn) return '本回合已结冰';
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
  if (cardId === 'snowball') {
    const cue = getCueBall(state);
    if (!cue || cue.pocketed) return '白球不在台面';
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

  return null;
}

function validateCardPayload(state, cardId, payload) {
  const p = payload || {};
  if (cardId === 'gold_ball') {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
    return isLegalCircleSpot(state, p.x, p.y, CONST.BALL_R, {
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
  if (cardId === 'call_pocket') {
    return !!p.pocketUid && !!findPocketByUid(state, p.pocketUid);
  }
  if (cardId === 'snowball') {
    return Number.isFinite(p.dirX) && Number.isFinite(p.dirY) && Math.hypot(p.dirX, p.dirY) >= 1;
  }
  if (cardId === 'paint_bomb') {
    return Number.isFinite(p.x) && Number.isFinite(p.y);
  }
  if (cardId === 'star_laser') {
    return Number.isFinite(p.x1) && Number.isFinite(p.y1) && Number.isFinite(p.x2) && Number.isFinite(p.y2);
  }
  if (cardId === 'wind_gust' || cardId === 'gravity_well') {
    return Number.isFinite(p.x) && Number.isFinite(p.y);
  }
  if (cardId === 'table_quake') {
    return Number.isFinite(p.dirX) && Number.isFinite(p.dirY) && Math.hypot(p.dirX, p.dirY) >= 1;
  }
  return true;
}

function startSpecialSim(state, events, mode) {
  for (const b of state.balls) {
    b.portalCount = 0;
    b.immunePocketUid = null;
    b.immuneTimer = 0;
  }
  state.simMode = mode;
  state.phase = 'simulating';
  state.shotTracker = {
    actor: state.turn,
    wasOpenBeforeShot: isOpenTable(state),
    isBreakShot: false,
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
  emit(events, { type: 'sim_started', simMode: mode });
}

const LOTTERY_SIM_CARDS = new Set(['snowball', 'wind_gust', 'table_quake', 'gravity_well', 'star_laser']);

function isCardEligibleForLottery(state, side, cardId) {
  if (cardId === 'chaos_lottery') return false;
  const def = CARD_MAP[cardId];
  if (!def) return false;
  const s = state.sides[side];
  const opp = getOpponent(side);

  if (def.requiresFaction && isOpenTable(state)) return false;

  if (def.category === 'cue') {
    if (state.shotsRemaining <= 0 || state.activeCueCard) return false;
  }
  if (def.category === 'secret') {
    if (s.traps.length >= CONST.MAX_SECRETS) return false;
    if (s.traps.some(t => t.id === cardId)) return false;
    if (cardId === 'secret_swap' && getRemainingOwnCount(state, side) === 0) return false;
    if (cardId === 'secret_matryoshka' && getRemainingOwnCount(state, opp) === 0) return false;
  }

  if (cardId === 'black_hole_party' && state.blackHolePartyTurn) return false;
  if (cardId === 'ice_table' && state.iceTableTurn) return false;
  if (cardId === 'super_bounce' && (state.shotsRemaining <= 0 || state.superBounceTurn)) return false;
  if (cardId === 'pickpocket' && state.sides[opp].hand.length <= 0) return false;
  if (cardId === 'gold_ball' && getGoldBall(state)) return false;
  if (cardId === 'snowball') {
    const cue = getCueBall(state);
    if (!cue || cue.pocketed) return false;
  }
  if (cardId === 'airdrop_balls' && getActiveBallCount(state) >= CONST.MAX_ON_TABLE_BALLS) return false;
  if ((cardId === 'paint_bomb' || cardId === 'star_laser' || cardId === 'wash_hands') && getRemainingOwnCount(state, side) === 0) {
    return false;
  }
  if (cardId === 'blind_box') {
    const targetables = state.balls.filter(b => !b.pocketed && b.type !== 'cue' && b.type !== 'gold_ball');
    if (targetables.length < 2) return false;
  }
  if (cardId === 'bloat_enemy') {
    if (getRemainingOwnCount(state, opp) === 0) return false;
    if (state.bloatDebuff && state.bloatDebuff.targetSide === opp) return false;
  }
  if (cardId === 'timid_eight') {
    const e8 = getEightBall(state);
    if (!e8 || e8.pocketed || isBothMatchPoint(state)) return false;
  }
  if (cardId === 'call_pocket') {
    if (state.shotsRemaining <= 0 || (state.callPocketBet && !state.callPocketBet.resolved)) return false;
  }
  return true;
}

function applyCardEffect(state, events, side, cardId, payload = {}, opts = {}) {
  const { fromLottery = false } = opts;
  const s = state.sides[side];
  const opp = getOpponent(side);
  const oppSide = state.sides[opp];
  const who = sideLabel(state, side);
  const paidCost = fromLottery ? 0 : getEffectiveCardCost(state, side, CARD_MAP[cardId]);

  switch (cardId) {
    case 'secret_counter':
    case 'secret_watch':
    case 'secret_swap':
    case 'secret_weld':
    case 'secret_matryoshka':
    case 'secret_interrupt': {
      s.traps.push({ id: cardId, owner: side });
      addLog(state, events, side, `🕵️ ${who}消耗 ${paidCost} 费挂上一道【暗谋】。`);
      break;
    }

    case 'overpass': {
      if (state.overpasses.length >= CONST.MAX_OVERPASSES) {
        const old = state.overpasses.shift();
        emit(events, { type: 'terrain_expired', kind: 'overpass', x: old.entryX, y: old.entryY });
      }
      state.overpasses.push({
        id: state.nextEffectId++,
        entryX: payload.entryX,
        entryY: payload.entryY,
        entryR: CONST.OVERPASS_ENTRY_R,
        exitUid: payload.exitUid,
        owner: side,
        usesLeft: CONST.OVERPASS_MAX_USES,
        maxUses: CONST.OVERPASS_MAX_USES,
      });
      const exitP = findPocketByUid(state, payload.exitUid);
      emit(events, {
        type: 'vfx_overpass',
        entryX: payload.entryX,
        entryY: payload.entryY,
        exitX: exitP?.x,
        exitY: exitP?.y,
      });
      addLog(state, events, side, `${who}架设【高架快车道】：直通 ${exitP ? exitP.name : '球袋'}（耐久 ${CONST.OVERPASS_MAX_USES} 球）！`);
      break;
    }

    case 'mole_holes': {
      const b = getPlayBounds(state);
      const spawnedHoles = [];
      for (let k = 0; k < 3; k++) {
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
      const len = Math.hypot(payload.dirX, payload.dirY) || 1;
      const ux = payload.dirX / len;
      const uy = payload.dirY / len;
      state.snowball = {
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
      addLog(state, events, side, `${who}放出【暴走雪球】（不耗出杆权），大雪球暴力散堆！`);
      startSpecialSim(state, events, 'snowball');
      break;
    }

    case 'shrink_table': {
      state.shrink = { owner: side, roundsLeft: CONST.TERRAIN_ROUNDS };
      resolveBallOverlaps(state, true);
      emit(events, { type: 'vfx_shake', shake: 10, sfx: 'portal' });
      addLog(state, events, side, `${who}发动【缩地成寸】：球桌向内收缩 22%（持续 ${CONST.TERRAIN_ROUNDS} 轮）！`);
      break;
    }

    case 'black_hole_party': {
      state.blackHolePartyTurn = true;
      emit(events, { type: 'vfx_black_hole' });
      addLog(state, events, side, `${who}发动【黑洞狂欢】：本回合全场球袋与地洞半径翻倍并产生强力吸力！`);
      break;
    }

    case 'portal_pockets': {
      if (state.portals.length >= 2) state.portals.shift();
      state.portals.push({
        id: state.nextEffectId++,
        uidA: payload.uidA,
        uidB: payload.uidB,
        owner: side,
        roundsLeft: CONST.TERRAIN_ROUNDS,
      });
      const pA = findPocketByUid(state, payload.uidA);
      const pB = findPocketByUid(state, payload.uidB);
      emit(events, { type: 'vfx_portal_link', x1: pA?.x, y1: pA?.y, x2: pB?.x, y2: pB?.y });
      addLog(state, events, side, `${who}建立【传送球袋】：${pA?.name} ⇄ ${pB?.name}（持续 ${CONST.TERRAIN_ROUNDS} 轮，安全偏折喷出）！`);
      break;
    }

    case 'airdrop_balls': {
      const oppFac = oppSide.faction;
      const count = spawnExtraColoredBalls(state, events, oppFac, 5);
      emit(events, { type: 'vfx_shake', shake: 11, sfx: 'inflate' });
      addLog(state, events, side, `${who}发动【空投球雨】：桌心天降 ${count} 颗全新${factionLabel(oppFac)}★彩球！`);
      break;
    }

    case 'paint_bomb': {
      const { own } = getPaintBombTargets(state, side, payload.x, payload.y);
      const oppFac = oppSide.faction;
      own.forEach((b) => {
        b.faction = oppFac;
        b.style = oppFac;
      });
      syncBallRadii(state);
      emit(events, { type: 'vfx_paint_bomb', x: payload.x, y: payload.y, r: CONST.PAINT_BOMB_R, count: own.length });
      addLog(state, events, side, `${who}投掷【油漆炸弹】：圈内 ${own.length} 颗己方彩球永久刷漆转为${factionLabel(oppFac)}球！`);
      checkTrapSwapAutoDestroy(state, events);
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
      break;
    }

    case 'cue_shovel': {
      state.activeCueCard = 'cue_shovel';
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 54, color: '#fbbf24' });
      addLog(state, events, side, `${who}装备【万宁大铁锹】：本杆首撞点沿入射方向炸开宽幅冲击扇形！`);
      break;
    }

    case 'cue_bowling': {
      state.activeCueCard = 'cue_bowling';
      syncBallRadii(state);
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 68, color: '#a78bfa', sfx: 'inflate' });
      addLog(state, events, side, `${who}激活【巨人保龄球】：白球膨胀 2.2 倍碾压且免疫普通洗袋！`);
      break;
    }

    case 'timid_eight': {
      state.timidEight = { owner: side, roundsLeft: CONST.TIMID_EIGHT_ROUNDS };
      const e8 = getEightBall(state);
      if (e8 && !e8.pocketed) emit(events, { type: 'vfx_ring', x: e8.x, y: e8.y, maxR: 56, color: '#fde047' });
      addLog(state, events, side, `${who}发动【胆小黑 8】（持续 ${CONST.TIMID_EIGHT_ROUNDS} 轮，双赛点自动解除）：黑 8 见球就逃且主动避袋！`);
      break;
    }

    case 'bloat_enemy': {
      state.bloatDebuff = { targetSide: opp, caster: side, expiresAfterTurnOf: opp };
      syncBallRadii(state);
      emit(events, { type: 'vfx_shake', shake: 6, sfx: 'inflate' });
      addLog(state, events, side, `${who}发动【暴食膨胀】：${sideLabel(state, opp)}彩球膨胀 1.4 倍卡住普通袋口！`);
      break;
    }

    case 'star_laser': {
      const { x1, y1, x2, y2 } = payload;
      const { nx, ny, harvestBalls, knockEnemyBalls } = getStarLaserTargets(state, side, x1, y1, x2, y2);
      emit(events, { type: 'vfx_star_laser', x1, y1, x2, y2, color: side === 'p1' ? '#22d3ee' : '#fb7185' });

      harvestBalls.forEach((hb) => {
        if (hb.masked) hb.masked = false;
        hb.pocketed = true;
        hb.vx = 0;
        hb.vy = 0;
        if (state.loanSharkDebts) state.loanSharkDebts.forEach(d => { d.cleared = true; });
      });

      let knockedAny = false;
      knockEnemyBalls.forEach(({ ball: eb, signedDist }) => {
        const sign = signedDist >= 0 ? 1 : -1;
        const sp = 18.5;
        eb.vx += nx * sign * sp + (state.rng.next() - 0.5) * 3;
        eb.vy += ny * sign * sp + (state.rng.next() - 0.5) * 3;
        clampBallSpeed(eb);
        knockedAny = true;
      });

      addLog(state, events, side, `${who}发射【歼星激光】：收割 ${harvestBalls.length} 颗己球，炸飞 ${knockEnemyBalls.length} 颗敌球！`);
      checkTrapSwapAutoDestroy(state, events);
      checkTimidEightAutoClear(state, events);
      if (knockedAny) {
        startSpecialSim(state, events, 'laser_knockback');
      }
      break;
    }

    case 'loan_shark': {
      s.mana += 3;
      drawCard(state, events, side, '【高利贷】');
      state.loanSharkDebts.push({ cleared: false });
      emit(events, { type: 'sfx', name: 'coin' });
      addLog(state, events, side, `💸 ${who}借下【高利贷】：+3 临时费 +1 牌；本回合需再进 ≥1 合法目标球还款！`);
      break;
    }

    case 'roulette_coin': {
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
        x: payload.x,
        y: payload.y,
      });
      state.balls.push(gb);
      emit(events, { type: 'vfx_ring', x: payload.x, y: payload.y, maxR: 62, color: '#fde047', sfx: 'coin' });
      addLog(state, events, side, `🌕 ${who}召唤【财神金球】：中立合法目标球，谁打进袋立刻 +3 费 +2 牌！`);
      break;
    }

    // ==================== M3 NEW 12 CARDS ====================
    case 'cue_brake': {
      state.activeCueCard = 'cue_brake';
      drawCard(state, events, side, '【科目二急刹】');
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 52, color: '#f97316', sfx: 'card' });
      addLog(state, events, side, `🛑 ${who}启动【科目二急刹】：抽 1 牌，本杆白球首撞后原地刹死！`);
      break;
    }

    case 'ice_table': {
      state.iceTableTurn = true;
      drawCard(state, events, side, '【冰雪大世界】');
      emit(events, { type: 'vfx_ice' });
      addLog(state, events, side, `❄️ ${who}开启【冰雪大世界】：抽 1 牌，本回合球桌结冰极滑！`);
      break;
    }

    case 'wind_gust': {
      drawCard(state, events, side, '【仙气吹一口】');
      const gx = payload.x;
      const gy = payload.y;
      let pushed = 0;
      for (const b of state.balls) {
        if (b.pocketed || b.overpassRide) continue;
        const dx = b.x - gx;
        const dy = b.y - gy;
        const dist = Math.hypot(dx, dy);
        if (dist <= CONST.WIND_GUST_R + b.r) {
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
          const falloff = Math.max(0.35, 1 - dist / (CONST.WIND_GUST_R + b.r + 20));
          const impulse = CONST.WIND_GUST_POWER * falloff;
          b.vx += ux * impulse;
          b.vy += uy * impulse;
          clampBallSpeed(b);
          pushed++;
        }
      }
      emit(events, { type: 'vfx_wind_gust', x: gx, y: gy, r: CONST.WIND_GUST_R });
      addLog(state, events, side, `💨 ${who}发动【仙气吹一口】：抽 1 牌，气浪吹动 ${pushed} 颗球！`);
      if (pushed > 0) {
        startSpecialSim(state, events, 'wind_gust');
      }
      break;
    }

    case 'pickpocket': {
      if (oppSide.hand.length > 0) {
        const rIdx = state.rng.nextInt(0, oppSide.hand.length - 1);
        const [stolenId] = oppSide.hand.splice(rIdx, 1);
        if (s.hand.length < CONST.HAND_LIMIT) {
          s.hand.push(stolenId);
        } else {
          s.discard.push(stolenId);
        }
        emit(events, { type: 'vfx_pickpocket', side, sfx: 'coin' });
        addLog(state, events, 'trap', `🦝 ${who}发动【空手套白狼】，从${sideLabel(state, opp)}手里顺走 1 张随机手牌！`);
      }
      break;
    }

    case 'pinball_bumpers': {
      const b = getPlayBounds(state);
      const spawned = [];
      for (let k = 0; k < 2; k++) {
        let chosen = null;
        for (let attempt = 0; attempt < 95; attempt++) {
          const tx = b.left + 90 + state.rng.next() * Math.max(40, b.width - 180);
          const ty = b.top + 72 + state.rng.next() * Math.max(40, b.height - 144);
          if (
            isLegalCircleSpot(state, tx, ty, CONST.BUMPER_R, {
              pocketPadding: 34,
              ballPadding: 18,
              extraCircles: spawned,
            })
          ) {
            chosen = { x: tx, y: ty, r: CONST.BUMPER_R };
            break;
          }
        }
        if (chosen) {
          spawned.push(chosen);
          while (state.bumpers.length >= CONST.MAX_BUMPERS) {
            const old = state.bumpers.shift();
            emit(events, { type: 'terrain_expired', kind: 'bumper', x: old.x, y: old.y });
          }
          state.bumpers.push({
            id: state.nextEffectId++,
            x: chosen.x,
            y: chosen.y,
            r: CONST.BUMPER_R,
            owner: side,
            usesLeft: CONST.BUMPER_MAX_USES,
            maxUses: CONST.BUMPER_MAX_USES,
          });
          emit(events, { type: 'vfx_ring', x: chosen.x, y: chosen.y, maxR: 52, color: '#e879f9', sfx: 'inflate' });
        }
      }
      addLog(state, events, side, `🟣 ${who}立起 ${spawned.length} 根【三维弹珠柱】（各耐撞 ${CONST.BUMPER_MAX_USES} 次，全场上限 ${CONST.MAX_BUMPERS} 根）！`);
      break;
    }

    case 'table_sweep': {
      let cleared = 0;
      cleared += state.moleHoles.length;
      cleared += state.overpasses.length;
      cleared += state.portals.length;
      cleared += state.bumpers.length;
      if (state.shrink) cleared++;
      if (state.timidEight) cleared++;
      if (state.bloatDebuff) cleared++;
      if (state.blackHolePartyTurn) cleared++;
      if (state.iceTableTurn) cleared++;

      state.moleHoles = [];
      state.overpasses = [];
      state.portals = [];
      state.bumpers = [];
      state.shrink = null;
      state.timidEight = null;
      state.bloatDebuff = null;
      state.blackHolePartyTurn = false;
      state.iceTableTurn = false;

      syncBallRadii(state);
      cleanupOrphanedLinks(state, events);

      const drawCount = Math.min(3, Math.max(1, cleared));
      for (let i = 0; i < drawCount; i++) {
        drawCard(state, events, side, '【保安大扫除】');
      }
      emit(events, { type: 'vfx_sweep', cleared, drawCount });
      addLog(state, events, side, `🧹 ${who}发动【保安大扫除】：清空 ${cleared} 项机关与场地异常，抽 ${drawCount} 张牌！`);
      break;
    }

    case 'super_bounce': {
      state.superBounceTurn = true;
      emit(events, { type: 'vfx_shake', shake: 8, sfx: 'inflate' });
      addLog(state, events, side, `🏀 ${who}开启【弹力球狂欢】：本杆全桌超弹乱撞！`);
      break;
    }

    case 'cue_magnet': {
      state.activeCueCard = 'cue_magnet';
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 60, color: '#ec4899', sfx: 'portal' });
      addLog(state, events, side, `🧲 ${who}激活【爱的魔力吸】：本杆首撞吸引周围己球冲向近袋！`);
      break;
    }

    case 'cue_twin': {
      state.activeCueCard = 'cue_twin';
      const cue = getCueBall(state);
      if (cue) emit(events, { type: 'vfx_ring', x: cue.x, y: cue.y, maxR: 62, color: '#22d3ee', sfx: 'portal' });
      addLog(state, events, side, `👥 ${who}结印【影分身之术】：本杆首撞分裂出 2 颗幻影白球冲撞群球！`);
      break;
    }

    case 'table_quake': {
      const len = Math.hypot(payload.dirX, payload.dirY) || 1;
      const ux = payload.dirX / len;
      const uy = payload.dirY / len;
      state.tableQuake = {
        active: true,
        ux,
        uy,
        timeLeft: CONST.QUAKE_DURATION,
        maxTime: CONST.QUAKE_DURATION,
      };
      emit(events, { type: 'vfx_quake', ux, uy });
      addLog(state, events, side, `🌋 ${who}发动【掀桌大地震】！球桌剧烈倾斜狂震，全场球同步滚冲！`);
      startSpecialSim(state, events, 'table_quake');
      break;
    }

    case 'gravity_well': {
      state.gravityWell = {
        active: true,
        x: payload.x,
        y: payload.y,
        timeLeft: CONST.GRAVITY_PULL_DURATION,
        maxTime: CONST.GRAVITY_PULL_DURATION,
        burstDone: false,
      };
      emit(events, { type: 'vfx_gravity_well', x: payload.x, y: payload.y, r: CONST.GRAVITY_PULL_R });
      addLog(state, events, side, `🌌 ${who}发动【地爆天星】！先强吸聚拢周边群球，随后轰然星爆炸散！`);
      startSpecialSim(state, events, 'gravity_well');
      break;
    }

    case 'chaos_lottery': {
      // Pick 5 unique legal effects from the entire pool; place at most 1 physics-sim finale at slot #5!
      const nonSimCands = [];
      const simCands = [];
      for (const c of CARD_DEFS) {
        if (c.id === 'chaos_lottery') continue;
        if (LOTTERY_SIM_CARDS.has(c.id)) simCands.push(c.id);
        else nonSimCands.push(c.id);
      }
      state.rng.shuffle(nonSimCands);
      state.rng.shuffle(simCands);

      const used = new Set();
      const rolledNames = [];
      let pendingFinale = null;

      // Reserve 1 eligible physics finale if available so the lottery ends with a dramatic bang!
      for (const cid of simCands) {
        if (isCardEligibleForLottery(state, side, cid)) {
          const autoPayload = pickAutoPayloadForCard(state, side, cid);
          if (autoPayload !== null) {
            pendingFinale = { cid, payload: autoPayload };
            used.add(cid);
            break;
          }
        }
      }

      const targetNonSimCount = pendingFinale ? 4 : 5;
      for (const cid of nonSimCands) {
        if (rolledNames.length >= targetNonSimCount) break;
        if (used.has(cid)) continue;
        if (!isCardEligibleForLottery(state, side, cid)) continue;
        const autoPayload = pickAutoPayloadForCard(state, side, cid);
        if (autoPayload === null) continue;
        used.add(cid);
        rolledNames.push(CARD_MAP[cid].name);
        applyCardEffect(state, events, side, cid, autoPayload, { fromLottery: true });
      }

      // Execute reserved finale last (re-verify eligibility in case wash_hands/etc. altered board state)
      if (pendingFinale && isCardEligibleForLottery(state, side, pendingFinale.cid)) {
        const freshPayload = pickAutoPayloadForCard(state, side, pendingFinale.cid);
        if (freshPayload !== null) {
          rolledNames.push(CARD_MAP[pendingFinale.cid].name);
          applyCardEffect(state, events, side, pendingFinale.cid, freshPayload, { fromLottery: true });
        }
      }

      // Fallback fill if finale became ineligible after wash_hands
      for (const cid of nonSimCands) {
        if (rolledNames.length >= 5) break;
        if (used.has(cid)) continue;
        if (!isCardEligibleForLottery(state, side, cid)) continue;
        const autoPayload = pickAutoPayloadForCard(state, side, cid);
        if (autoPayload === null) continue;
        used.add(cid);
        rolledNames.push(CARD_MAP[cid].name);
        applyCardEffect(state, events, side, cid, autoPayload, { fromLottery: true });
      }

      addLog(state, events, 'trap', `🎰 ${who}【疯癫大乐透】狂轰 ${rolledNames.length} 连发：${rolledNames.join(' · ')}！`);
      return { rolledNames };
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

  if (!validateCardPayload(state, cardId, payload)) {
    return { ok: false, error: '目标位置或参数无效' };
  }

  const def = CARD_MAP[cardId];
  const paidCost = getEffectiveCardCost(state, side, def);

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
    title: isSecretCard ? `🕵️ ${who}挂上一道【暗谋】` : `${def.icon} ${who}打出【${def.name}】`,
    subtitle: isSecretCard ? '消耗 2 费 · 隐藏生效' : def.shortDesc,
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
  if (cardId === 'chaos_lottery' && res && res.rolledNames && res.rolledNames.length > 0) {
    playEv.subtitle = `开奖：${res.rolledNames.join(' · ')}`;
  }

  return { ok: true, countered: false };
}

export function launchShot(state, events, side, payload) {
  if (state.turn !== side || state.phase !== 'aiming' || state.shotsRemaining <= 0) {
    return { ok: false, error: '当前不可出杆' };
  }
  const cue = getCueBall(state);
  if (!cue || cue.pocketed) return { ok: false, error: '白球不在台面' };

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

  const isBreakShot = state.totalShots === 0;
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

  for (const b of state.balls) {
    b.portalCount = 0;
    b.immunePocketUid = null;
    b.immuneTimer = 0;
    b.overpassRide = null;
    clearCueSpin(b);
  }

  cue.vx = ux * speed;
  cue.vy = uy * speed;

  // Strict Right-Handed Han (2005) Cue-Strike 3D Angular Velocity (X=right, Y=-y screen-up, Z=out):
  // Forward unit vector f = (ux, -uy); Left unit vector l = (-fy, fx) = (uy, ux)
  const fx = ux;
  const fy = -uy;
  const lx = -fy;
  const ly = fx;
  const R = cue.r;

  // 1) Follow / Draw spin around left-axis l:
  //    Pure roll is omega_l = +speed/R. High spin > +speed/R follows forward; low spin < 0 draws back!
  const followFactor = spinY >= 0 ? spinY * S.TIP_FOLLOW_GAIN : spinY * S.TIP_DRAW_GAIN;
  const omegaL = (speed / R) * followFactor;

  // 2) Massé roll spin around forward-axis f:
  //    Right English (spinX > 0) + Elevation -> positive omegaF -> cloth pushes ball RIGHT!
  //    Left English (spinX < 0) + Elevation -> negative omegaF -> cloth pushes ball LEFT!
  const omegaF =
    spinX * (Math.sin(elevRad) * S.TIP_MASSE_GAIN + S.TIP_FLAT_SWERVE) * (strikeSpeed / R);

  cue.wx = lx * omegaL + fx * omegaF;
  cue.wy = ly * omegaL + fy * omegaF;

  // 3) Z-axis Sidespin English (wz > 0 = CCW viewed from above = right English kicks right on top rail!)
  cue.wz = spinX * Math.cos(elevRad) * S.TIP_SIDE_GAIN * (strikeSpeed / R);

  state.ballInHand = false;
  state.kitchenOnlyPlacement = false;
  state.placedCueThisTurn = false;
  state.simMode = 'shot';
  state.phase = 'simulating';
  state.shotTracker = {
    actor: side,
    wasOpenBeforeShot: isOpenTable(state),
    isBreakShot,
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

export function finishSimulation(state, events) {
  const tracker = state.shotTracker;
  const actor = tracker.actor;
  const opponent = getOpponent(actor);

  // 1. Laser knockback finishes cleanly
  if (state.simMode === 'laser_knockback') {
    state.phase = state.ballInHand ? 'placing' : 'aiming';
    emit(events, { type: 'sim_finished', simMode: 'laser_knockback' });
    return;
  }

  // 2. Non-shot physics skill sims (snowball / wind_gust / table_quake / gravity_well)
  if (
    state.simMode === 'snowball' ||
    state.simMode === 'wind_gust' ||
    state.simMode === 'table_quake' ||
    state.simMode === 'gravity_well'
  ) {
    const modeFinished = state.simMode;
    const modeLabel =
      modeFinished === 'snowball'
        ? '【暴走雪球】'
        : modeFinished === 'wind_gust'
          ? '【仙气吹一口】'
          : modeFinished === 'table_quake'
            ? '【掀桌大地震】'
            : '【地爆天星】';
    state.snowball = null;
    state.tableQuake = null;
    state.gravityWell = null;
    state.phantomCues = [];

    const eightPocketed = tracker.pocketedBalls.some(x => x.ball.type === 'eight');
    if (eightPocketed) {
      if (tracker.wasOpenBeforeShot || tracker.ownRemainingBefore > 0 || tracker.cueScratched) {
        endGame(state, events, opponent, `${sideLabel(state, actor)}的${modeLabel}违规将黑 8 撞进袋，判负！`);
        return;
      }
      endGame(state, events, actor, `${sideLabel(state, actor)}清空己球后，${modeLabel}将黑 8 合法轰进袋口，获胜！`);
      return;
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
    state.phase = state.ballInHand ? 'placing' : 'aiming';
    emit(events, { type: 'sim_finished', simMode: modeFinished });
    return;
  }

  // 3. Normal Cue Shot Resolution
  state.activeCueCard = null;
  state.superBounceTurn = false;
  state.phantomCues = [];
  syncBallRadii(state);

  // Call Pocket miss penalty (+2 mana + 1 card to opponent!)
  if (state.callPocketBet && !state.callPocketBet.resolved) {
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

  if (tracker.cueScratched) {
    foulReason = '白球落袋（洗袋）';
  } else if (tracker.eightShieldTriggered) {
    foulReason = '未清台误将黑 8 打入袋口（触发护盾弹回）';
  } else if (!hitBall) {
    foulReason = '白球未碰到任何彩球';
  } else if (hitBall.type === 'gold_ball') {
    // Neutral Golden Ball is ALWAYS a legal first-hit target!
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
      // Defensive fallback (should normally trigger shield before pocketing)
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
    state.pendingFreeBallForOpponent = true;
    addLog(state, events, 'foul', `⚠️ ${sideLabel(state, actor)}犯规（${foulReason}）！出杆权归零，换手送自由球（仍可出牌后点结束回合）。`);
    emit(events, { type: 'banner', text: `⚠️ 犯规：${foulReason}（换手送自由球）`, color: '#fb7185' });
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
      addLog(state, events, 'sys', `${sideLabel(state, actor)}未进目标球，出杆权归零（可继续出牌，再点击【结束回合】）。`);
    }
  }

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
  state.activeCueCard = null;

  // 3. Expire Bloat debuff
  if (state.bloatDebuff && state.bloatDebuff.expiresAfterTurnOf === endingSide) {
    state.bloatDebuff = null;
    addLog(state, events, 'sys', `🎈 ${sideLabel(state, endingSide)}的【暴食膨胀】效果解除！`);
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

export function stepSimulationTick(state) {
  const events = [];
  if (state.phase !== 'simulating') return { settled: true, events };
  const settled = stepPhysicsTick(state, events);
  if (settled) {
    finishSimulation(state, events);
  }
  return { settled, events };
}

export function runSimulationToRest(state, maxTicks = 1200) {
  const allEvents = [];
  let ticks = 0;
  while (state.phase === 'simulating' && ticks < maxTicks) {
    const { settled, events } = stepSimulationTick(state);
    if (events.length) allEvents.push(...events);
    ticks++;
    if (settled) break;
  }
  return { ticks, events: allEvents };
}

export {
  getAllPockets,
  getStandardPockets,
  getPlayBounds,
  getCueBall,
  getEightBall,
  getGoldBall,
  getRemainingOwnBalls,
  isOpenTable,
  isMatchPoint,
  getPaintBombTargets,
  getStarLaserTargets,
  isLegalCircleSpot,
  isLegalCueSpot,
  findSafeSpot,
};
