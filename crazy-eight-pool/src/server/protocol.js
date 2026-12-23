// Shared Online Protocol Helpers & Compact Frame Codec (zero Node-only dependencies — usable in Browser & Node!)

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LEN = 6;

export function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  // Allow pasting a full invite URL like https://host/?room=ABCDEF
  const m = s.match(/[?&]room=([A-Za-z0-9]+)/i);
  if (m) s = m[1];
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LEN);
}

export function sanitizeNickname(raw, fallback = '台球手') {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n\t<>]/g, '').trim().slice(0, 12);
  return cleaned || fallback;
}

/**
 * Compact 25Hz simulation frame:
 * Only transmits public kinematics (x, y, 3D angular velocity wx/wy/wz, overpass/masked flags)
 * for non-pocketed balls + optional runaway snowball. Zero private info!
 */
export function encodeCompactFrame(state, serverTimeMs, seq) {
  const blindActive = !!(state.blindBox && state.blindBox.turnsLeft > 0);
  const eggActive = !!(state.eggDebuff && state.eggDebuff.turnsLeft > 0);
  const b = [];
  for (const ball of state.balls) {
    if (ball.pocketed) continue;
    let flags = 0;
    if (ball.overpassRide) flags |= 1;
    if (blindActive && ball.masked) flags |= 2;
    const row = [
      ball.id,
      Math.round(ball.x * 10),
      Math.round(ball.y * 10),
      Math.round((ball.wx || 0) * 100),
      Math.round((ball.wy || 0) * 100),
      Math.round((ball.wz || 0) * 100),
      flags,
    ];
    if (eggActive && !(blindActive && ball.masked)) {
      row.push(Math.round((ball.eggAngle || 0) * 100));
    }
    b.push(row);
  }

  let sb = null;
  if (state.snowballs && state.snowballs.length > 0) {
    const act = state.snowballs.filter(s => s.active);
    if (act.length > 0) {
      sb = act.map(s => [
        s.id || 0,
        Math.round(s.x * 10),
        Math.round(s.y * 10),
        Math.round(s.r * 10),
        Math.round((s.rot || 0) * 100),
      ]);
    }
  }

  let pc = null;
  if (state.phantomCues && state.phantomCues.length > 0) {
    pc = state.phantomCues.map(p => [
      p.id,
      Math.round(p.x * 10),
      Math.round(p.y * 10),
      Math.round((p.r || 12.5) * 10),
      p.isBullet ? 1 : 0,
    ]);
  }

  let ap = null;
  if (state.activePhantomShooter && !state.activePhantomShooter.dead) {
    const p = state.activePhantomShooter;
    ap = [p.id, Math.round(p.x * 10), Math.round(p.y * 10), Math.round((p.r || 12.5) * 10)];
  }

  let tn = null;
  if (state.tornado && state.tornado.active) {
    tn = [
      Math.round(state.tornado.x * 10),
      Math.round(state.tornado.y * 10),
      Math.round(state.tornado.r * 10),
      Math.round((state.tornado.spinPhase || 0) * 100),
    ];
  }

  let gw = null;
  if (state.gravityWell && state.gravityWell.active) {
    gw = [
      Math.round(state.gravityWell.x * 10),
      Math.round(state.gravityWell.y * 10),
      Math.round(Math.max(0, state.gravityWell.timeLeft) * 100),
      Math.round((state.gravityWell.maxTime || 0.85) * 100),
    ];
  }

  return {
    t: Math.round(serverTimeMs),
    seq,
    b,
    sb,
    pc,
    ap,
    tn,
    gw,
  };
}

/**
 * Decodes compact frame into a fast lookup map for client 50ms interpolation buffer.
 */
export function decodeCompactFrame(frame) {
  const balls = new Map();
  if (frame && Array.isArray(frame.b)) {
    for (const row of frame.b) {
      balls.set(row[0], {
        id: row[0],
        x: row[1] / 10,
        y: row[2] / 10,
        wx: row[3] / 100,
        wy: row[4] / 100,
        wz: row[5] / 100,
        overpassRide: !!(row[6] & 1),
        masked: !!(row[6] & 2),
        eggAngle: row.length > 7 ? row[7] / 100 : undefined,
      });
    }
  }
  const sb = [];
  if (frame && Array.isArray(frame.sb)) {
    for (const row of frame.sb) {
      if (Array.isArray(row)) {
        sb.push({
          id: row[0],
          active: true,
          x: row[1] / 10,
          y: row[2] / 10,
          r: row[3] / 10,
          rot: row[4] / 100,
        });
      }
    }
  }
  const pc = [];
  if (frame && Array.isArray(frame.pc)) {
    for (const row of frame.pc) {
      pc.push({
        id: row[0],
        x: row[1] / 10,
        y: row[2] / 10,
        r: row[3] / 10,
        isBullet: !!row[4],
      });
    }
  }
  let ap = null;
  if (frame && Array.isArray(frame.ap)) {
    ap = { id: frame.ap[0], x: frame.ap[1] / 10, y: frame.ap[2] / 10, r: frame.ap[3] / 10, dead: false };
  }
  let tn = null;
  if (frame && Array.isArray(frame.tn)) {
    tn = {
      active: true,
      x: frame.tn[0] / 10,
      y: frame.tn[1] / 10,
      r: frame.tn[2] / 10,
      spinPhase: frame.tn[3] / 100,
    };
  }
  let gw = null;
  if (frame && Array.isArray(frame.gw)) {
    gw = {
      active: true,
      x: frame.gw[0] / 10,
      y: frame.gw[1] / 10,
      timeLeft: frame.gw[2] / 100,
      maxTime: frame.gw[3] / 100,
    };
  }
  return {
    t: frame.t,
    seq: frame.seq,
    balls,
    sb,
    pc,
    ap,
    tn,
    gw,
  };
}

/**
 * Encodes one keyframe inside a Server-Precomputed Replay Tape (`sim_replay`).
 * Uses delta encoding against `prevSnap` (Map<ballId, sig>) unless `forceFull` is true,
 * keeping a full 5-second shot replay under ~15 KB!
 */
export function encodeReplayKeyframe(state, tick, prevSnap = null, forceFull = false) {
  const blindActive = !!(state.blindBox && state.blindBox.turnsLeft > 0);
  const eggActive = !!(state.eggDebuff && state.eggDebuff.turnsLeft > 0);
  const b = [];
  const aliveIds = new Set();

  for (const ball of state.balls) {
    if (ball.pocketed) continue;
    aliveIds.add(ball.id);
    let flags = 0;
    if (ball.overpassRide) flags |= 1;
    if (blindActive && ball.masked) flags |= 2;

    const x10 = Math.round(ball.x * 10);
    const y10 = Math.round(ball.y * 10);
    const wx100 = Math.round((ball.wx || 0) * 100);
    const wy100 = Math.round((ball.wy || 0) * 100);
    const wz100 = Math.round((ball.wz || 0) * 100);
    const includeEgg = eggActive && !(blindActive && ball.masked);
    const egg100 = includeEgg ? Math.round((ball.eggAngle || 0) * 100) : 0;
    const sig = `${x10},${y10},${wx100},${wy100},${wz100},${flags},${egg100}`;

    if (forceFull || !prevSnap || prevSnap.get(ball.id) !== sig) {
      const row = [ball.id, x10, y10, wx100, wy100, wz100, flags];
      if (includeEgg) row.push(egg100);
      b.push(row);
      if (prevSnap) prevSnap.set(ball.id, sig);
    }
  }

  if (prevSnap) {
    for (const id of [...prevSnap.keys()]) {
      if (!aliveIds.has(id)) prevSnap.delete(id);
    }
  }

  let sb = null;
  if (state.snowballs && state.snowballs.length > 0) {
    const act = state.snowballs.filter(s => s.active);
    if (act.length > 0) {
      sb = act.map(s => [
        s.id || 0,
        Math.round(s.x * 10),
        Math.round(s.y * 10),
        Math.round(s.r * 10),
        Math.round((s.rot || 0) * 100),
      ]);
    }
  }

  let pc = null;
  if (state.phantomCues && state.phantomCues.length > 0) {
    pc = state.phantomCues.map(p => [
      p.id,
      Math.round(p.x * 10),
      Math.round(p.y * 10),
      Math.round((p.r || 12.5) * 10),
      p.isBullet ? 1 : 0,
    ]);
  }

  let ap = null;
  if (state.activePhantomShooter && !state.activePhantomShooter.dead) {
    const p = state.activePhantomShooter;
    ap = [p.id, Math.round(p.x * 10), Math.round(p.y * 10), Math.round((p.r || 12.5) * 10)];
  }

  let tn = null;
  if (state.tornado && state.tornado.active) {
    tn = [
      Math.round(state.tornado.x * 10),
      Math.round(state.tornado.y * 10),
      Math.round(state.tornado.r * 10),
      Math.round((state.tornado.spinPhase || 0) * 100),
    ];
  }

  let gw = null;
  if (state.gravityWell && state.gravityWell.active) {
    gw = [
      Math.round(state.gravityWell.x * 10),
      Math.round(state.gravityWell.y * 10),
      Math.round(Math.max(0, state.gravityWell.timeLeft) * 100),
      Math.round((state.gravityWell.maxTime || 0.85) * 100),
    ];
  }

  let ms = null;
  if (state.meteorShower && state.meteorShower.active) {
    const pending = (state.meteorShower.strikes || []).filter(st => !st.impacted);
    if (pending.length > 0) {
      ms = pending.map(st => [Math.round(st.x * 10), Math.round(st.y * 10), Math.round(Math.max(0, st.delay) * 100)]);
    }
  }

  const frame = { k: tick, b };
  if (sb) frame.sb = sb;
  if (pc) frame.pc = pc;
  if (ap) frame.ap = ap;
  if (tn) frame.tn = tn;
  if (gw) frame.gw = gw;
  if (ms) frame.ms = ms;
  if (state.tableQuake && state.tableQuake.active) frame.tq = 1;
  return frame;
}

/**
 * Extracts a lightweight, already-redacted public board patch for mid-shot structural ticks
 * (e.g., ball pocketed, Matryoshka spawn, Blind Box reveal, bumper/mole hole collapse, lottery_step).
 */
export function extractPublicBoardPatch(redactedView) {
  return {
    balls: redactedView.balls,
    moleHoles: redactedView.moleHoles,
    overpasses: redactedView.overpasses,
    portals: redactedView.portals,
    bumpers: redactedView.bumpers,
    tethers: redactedView.tethers,
    powderKegs: redactedView.powderKegs,
    snowballs: redactedView.snowballs,
    tornado: redactedView.tornado,
    cannonBallId: redactedView.cannonBallId,
    phantomCues: redactedView.phantomCues,
    pendingPhantomCues: redactedView.pendingPhantomCues,
    activePhantomShooter: redactedView.activePhantomShooter,
    meteorShower: redactedView.meteorShower,
    gravityWell: redactedView.gravityWell,
    tableQuake: redactedView.tableQuake,
    activeCueCard: redactedView.activeCueCard,
    doubleCastActive: redactedView.doubleCastActive,
    blackHolePartyTurn: redactedView.blackHolePartyTurn,
    iceTableTurnsLeft: redactedView.iceTableTurnsLeft,
    iceTableTurn: redactedView.iceTableTurn,
    superBounceTurn: redactedView.superBounceTurn,
    shrink: redactedView.shrink,
    snookerTable: redactedView.snookerTable,
    timidEight: redactedView.timidEight,
    bloatDebuff: redactedView.bloatDebuff,
    eggDebuff: redactedView.eggDebuff,
    frozenBalls: redactedView.frozenBalls,
    blindBox: redactedView.blindBox,
    sides: {
      p1: {
        faction: redactedView.sides.p1.faction,
        mana: redactedView.sides.p1.mana,
        handCount: redactedView.sides.p1.handCount,
        freeBonusCount: redactedView.sides.p1.freeBonusCount || 0,
        freeBonusCards: redactedView.sides.p1.freeBonusCards ?? null,
        remainingOwnCount: redactedView.sides.p1.remainingOwnCount,
        prevTurnLastCard: redactedView.sides.p1.prevTurnLastCard,
        traps: redactedView.sides.p1.traps,
      },
      p2: {
        faction: redactedView.sides.p2.faction,
        mana: redactedView.sides.p2.mana,
        handCount: redactedView.sides.p2.handCount,
        freeBonusCount: redactedView.sides.p2.freeBonusCount || 0,
        freeBonusCards: redactedView.sides.p2.freeBonusCards ?? null,
        remainingOwnCount: redactedView.sides.p2.remainingOwnCount,
        prevTurnLastCard: redactedView.sides.p2.prevTurnLastCard,
        traps: redactedView.sides.p2.traps,
      },
    },
  };
}
