// Viewer-specific state redaction (zero private info leak for online & local PvP)
import { getEightBall, getRemainingOwnBalls, isEggBall, isFrozenBall, isMaskedBall, isPowderKegBall } from './cards.js';

export function redactStateForViewer(state, viewerSide, opts = {}) {
  const { revealAiTraps = false, hideAllForCurtain = false } = opts;
  const blindActive = !!(state.blindBox && state.blindBox.turnsLeft > 0);
  const eight = getEightBall(state);

  const redactSide = (sideKey) => {
    const s = state.sides[sideKey];
    const isSelf = !hideAllForCurtain && viewerSide === sideKey;
    const canSeeTraps =
      !hideAllForCurtain &&
      (viewerSide === sideKey || (revealAiTraps && state.mode === 'pve' && sideKey === 'p2'));

    return {
      faction: s.faction,
      mana: s.mana,
      maxMana: s.maxMana,
      effectiveMaxMana: s.effectiveMaxMana,
      nextTurnBonusMana: s.nextTurnBonusMana,
      nextTurnBonusDraw: s.nextTurnBonusDraw,
      nextTurnCardDiscount: s.nextTurnCardDiscount,
      turnCardDiscount: s.turnCardDiscount,
      prevTurnLastCard: s.prevTurnLastCard || null,
      deckCount: s.deck.length,
      discardCount: s.discard.length,
      handCount: s.hand.length,
      freeBonusCount: (s.freeBonusCards || []).length,
      remainingOwnCount: getRemainingOwnBalls(state, sideKey).length,
      hand: isSelf ? [...s.hand] : null,
      freeBonusCards: isSelf ? [...(s.freeBonusCards || [])] : null,
      traps: s.traps.map((t) =>
        canSeeTraps
          ? { id: t.id, owner: t.owner, revealed: true }
          : { id: null, owner: t.owner, revealed: false }
      ),
    };
  };

  const balls = state.balls.map((b) => {
    const masked = blindActive && isMaskedBall(state, b);
    if (masked) {
      // Strictly strip true num/type/faction/color while masked so F12 cannot peek!
      return {
        id: b.id,
        num: 0,
        isExtra: false,
        type: 'masked',
        faction: null,
        style: 'masked',
        color: '#1e1b4b',
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        r: b.r,
        pocketed: b.pocketed,
        masked: true,
        frozen: isFrozenBall(state, b),
        isEgg: false,
        eggAngle: 0,
        powderKeg: isPowderKegBall(state, b),
        overpassRide: b.overpassRide ? { ...b.overpassRide } : null,
        wx: b.wx || 0,
        wy: b.wy || 0,
        wz: b.wz || 0,
      };
    }
    return {
      id: b.id,
      num: b.num,
      isExtra: b.isExtra,
      type: b.type,
      faction: b.faction,
      style: b.style,
      color: b.color,
      x: b.x,
      y: b.y,
      vx: b.vx,
      vy: b.vy,
      r: b.r,
      pocketed: b.pocketed,
      masked: false,
      frozen: isFrozenBall(state, b),
      isEgg: isEggBall(state, b),
      eggAngle: isEggBall(state, b) ? (b.eggAngle || 0) : 0,
      powderKeg: isPowderKegBall(state, b),
      overpassRide: b.overpassRide ? { ...b.overpassRide } : null,
      wx: b.wx || 0,
      wy: b.wy || 0,
      wz: b.wz || 0,
    };
  });

  return {
    mode: state.mode,
    startingSide: state.startingSide || 'p1',
    turn: state.turn,
    eightBallPocketed: !!(eight && eight.pocketed),
    roundNumber: state.roundNumber,
    totalTurns: state.totalTurns,
    totalShots: state.totalShots,
    phase: state.phase,
    simMode: state.simMode,
    shotsRemaining: state.shotsRemaining,
    shotsTakenThisTurn: state.shotsTakenThisTurn,
    washHandsUnlockedEndTurn: state.washHandsUnlockedEndTurn,
    pendingFreeBallForOpponent: state.pendingFreeBallForOpponent,
    ballInHand: state.ballInHand,
    kitchenOnlyPlacement: !!state.kitchenOnlyPlacement,
    placedCueThisTurn: state.placedCueThisTurn,
    winner: state.winner,
    winReason: state.winReason,
    playerNames: { ...state.playerNames },

    activeCueCard: state.activeCueCard,
    doubleCastActive: !!state.doubleCastActive,
    blackHolePartyTurn: state.blackHolePartyTurn,
    iceTableTurnsLeft: state.iceTableTurnsLeft || 0,
    iceTableTurn: (state.iceTableTurnsLeft || 0) > 0,
    superBounceTurn: !!state.superBounceTurn,
    loanSharkDebts: state.loanSharkDebts.map(d => ({ cleared: d.cleared })),
    callPocketBet: state.callPocketBet ? { ...state.callPocketBet } : null,
    snowballs: (state.snowballs || []).map(sb => ({ ...sb })),
    tornado: state.tornado ? { ...state.tornado } : null,
    cannonBallId: state.cannonBallId != null ? state.cannonBallId : null,
    phantomCues: (state.phantomCues || []).map(pc => ({ ...pc })),
    pendingPhantomCues: (state.pendingPhantomCues || []).map(pc => ({ ...pc })),
    activePhantomShooter: state.activePhantomShooter ? { ...state.activePhantomShooter } : null,
    meteorShower: state.meteorShower
      ? {
          active: !!state.meteorShower.active,
          owner: state.meteorShower.owner,
          strikes: (state.meteorShower.strikes || []).map(st => ({
            x: st.x,
            y: st.y,
            delay: st.delay,
            impacted: !!st.impacted,
          })),
        }
      : null,
    gravityWell: state.gravityWell ? { ...state.gravityWell } : null,
    tableQuake: state.tableQuake ? { ...state.tableQuake } : null,
    lotteryQueue: state.lotteryQueue
      ? { stepIndex: state.lotteryQueue.stepIndex, stepsRemaining: state.lotteryQueue.stepsRemaining, subSimMode: state.lotteryQueue.subSimMode }
      : null,

    shrink: state.shrink ? { ...state.shrink } : null,
    snookerTable: state.snookerTable ? { ...state.snookerTable } : null,
    moleHoles: state.moleHoles.map(h => ({ ...h })),
    overpasses: state.overpasses.map(o => ({ ...o })),
    portals: state.portals.map(p => ({ ...p })),
    bumpers: (state.bumpers || []).map(bp => ({ ...bp })),
    tethers: (state.tethers || []).map(t => ({ ...t })),
    powderKegs: (state.powderKegs || []).map(k => ({ ...k })),
    timidEight: state.timidEight ? { ...state.timidEight } : null,
    bloatDebuff: state.bloatDebuff ? { ...state.bloatDebuff } : null,
    eggDebuff: state.eggDebuff ? { ...state.eggDebuff } : null,
    frozenBalls: (state.frozenBalls || []).map(f => ({ ...f })),
    blindBox: state.blindBox ? { turnsLeft: state.blindBox.turnsLeft } : null,
    tableModifiers: (state.tableModifiers || []).map(m => ({ ...m })),

    balls,
    sides: {
      p1: redactSide('p1'),
      p2: redactSide('p2'),
    },
    logs: state.logs.slice(0, 60),
  };
}
