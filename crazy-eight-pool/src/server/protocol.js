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
  const b = [];
  for (const ball of state.balls) {
    if (ball.pocketed) continue;
    let flags = 0;
    if (ball.overpassRide) flags |= 1;
    if (blindActive && ball.masked) flags |= 2;
    b.push([
      ball.id,
      Math.round(ball.x * 10),
      Math.round(ball.y * 10),
      Math.round((ball.wx || 0) * 100),
      Math.round((ball.wy || 0) * 100),
      Math.round((ball.wz || 0) * 100),
      flags,
    ]);
  }

  let sb = null;
  if (state.snowball && state.snowball.active) {
    sb = [
      Math.round(state.snowball.x * 10),
      Math.round(state.snowball.y * 10),
      Math.round(state.snowball.r * 10),
      Math.round((state.snowball.rot || 0) * 100),
    ];
  }

  let pc = null;
  if (state.phantomCues && state.phantomCues.length > 0) {
    pc = state.phantomCues.map(p => [
      p.id,
      Math.round(p.x * 10),
      Math.round(p.y * 10),
      Math.round((p.r || 12.5) * 10),
    ]);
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
      });
    }
  }
  let sb = null;
  if (frame && Array.isArray(frame.sb)) {
    sb = {
      active: true,
      x: frame.sb[0] / 10,
      y: frame.sb[1] / 10,
      r: frame.sb[2] / 10,
      rot: frame.sb[3] / 100,
    };
  }
  const pc = [];
  if (frame && Array.isArray(frame.pc)) {
    for (const row of frame.pc) {
      pc.push({
        id: row[0],
        x: row[1] / 10,
        y: row[2] / 10,
        r: row[3] / 10,
      });
    }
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
    gw,
  };
}
