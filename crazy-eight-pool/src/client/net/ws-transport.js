// WebSocket Online Transport (shares the exact same UI contract as LocalTransport!)
// - 50ms smooth interpolation buffer over 25Hz server compact frames (including 3D spin wx/wy/wz!)
// - Snap guard (>90px single-frame jump) for portals, Secret Swap & Black 8 Shield
// - Per-tab sessionStorage reconnect token (safe for two-tab local testing + F5 recovery)
// - 12Hz throttled opponent aim preview broadcast + quick emotes + Rematch
import { decodeCompactFrame } from '../../server/protocol.js';

const SESSION_KEY = 'crazy_eight_pool_online_session_v1';
const INTERP_DELAY_MS = 50;
const SNAP_JUMP_DIST = 90;
const AIM_SEND_INTERVAL_MS = 83; // ~12Hz

function buildWsUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

function saveSession(data) {
  try {
    if (!data) {
      sessionStorage.removeItem(SESSION_KEY);
    } else {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(data));
    }
  } catch {
    // Ignore storage quota / privacy mode restrictions
  }
}

export function loadSavedOnlineSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.roomCode && parsed.token) return parsed;
  } catch {
    // Ignore malformed storage
  }
  return null;
}

export function createWsTransport({
  presentationQueue,
  onState,
  onEvents,
  onRemoteAimPreview,
  onRoomUpdate,
  onEmote,
  onConnectionStatus,
  onError,
  onMatchStarted,
}) {
  let ws = null;
  let connected = false;
  let manualClose = false;
  let reconnectTimer = null;
  let reconnectAttempt = 0;

  let session = null;     // { roomCode, side, token, nickname }
  let roomInfo = null;
  let stateView = null;

  // Legacy live-frame fallback buffer + Server-Precomputed Replay Tape player (zero jitter!)
  const frameBuffer = [];
  let clockOffsetMs = null;
  let activeReplay = null;

  // Smooth opponent aim interpolation (eliminates jerky cue rotation over high-latency links!)
  let targetPeerAim = null;
  let smoothedPeerAim = null;

  // 12Hz aim throttle state
  let lastAimSentMs = 0;
  let lastAimSig = '';

  // Queue of pending actions while socket is connecting
  const pendingOutbound = [];

  function setStatus(status, detail = '') {
    if (onConnectionStatus) onConnectionStatus(status, detail);
  }

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function flushPending() {
    while (pendingOutbound.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(pendingOutbound.shift()));
    }
  }

  function sendPacket(payload, queueIfConnecting = true) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    if (queueIfConnecting) {
      pendingOutbound.push(payload);
      ensureSocket();
      return true;
    }
    return false;
  }

  function updateClockOffset(serverMs) {
    const localMs = performance.now();
    const sample = localMs - serverMs;
    if (clockOffsetMs === null || Math.abs(sample - clockOffsetMs) > 250) {
      clockOffsetMs = sample;
    } else {
      clockOffsetMs = clockOffsetMs * 0.9 + sample * 0.1;
    }
    return serverMs + clockOffsetMs;
  }

  function clearPeerAim() {
    targetPeerAim = null;
    smoothedPeerAim = null;
    if (onRemoteAimPreview) onRemoteAimPreview(null);
  }

  function expandReplayFrames(rawFrames) {
    const expanded = [];
    const rollingBalls = new Map();
    for (const raw of rawFrames || []) {
      if (Array.isArray(raw.b)) {
        for (const row of raw.b) {
          rollingBalls.set(row[0], {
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
      const sb = Array.isArray(raw.sb)
        ? raw.sb.map(r => ({ id: r[0], active: true, x: r[1] / 10, y: r[2] / 10, r: r[3] / 10, rot: r[4] / 100 }))
        : [];
      const pc = Array.isArray(raw.pc)
        ? raw.pc.map(r => ({ id: r[0], x: r[1] / 10, y: r[2] / 10, r: r[3] / 10, isBullet: !!r[4] }))
        : [];
      const ap = Array.isArray(raw.ap)
        ? { id: raw.ap[0], x: raw.ap[1] / 10, y: raw.ap[2] / 10, r: raw.ap[3] / 10, dead: false }
        : null;
      const tn = Array.isArray(raw.tn)
        ? { active: true, x: raw.tn[0] / 10, y: raw.tn[1] / 10, r: raw.tn[2] / 10, spinPhase: raw.tn[3] / 100 }
        : null;
      const gw = Array.isArray(raw.gw)
        ? { active: true, x: raw.gw[0] / 10, y: raw.gw[1] / 10, timeLeft: raw.gw[2] / 100, maxTime: raw.gw[3] / 100 }
        : null;
      const ms = Array.isArray(raw.ms)
        ? {
            active: true,
            strikes: raw.ms.map(r => ({ x: r[0] / 10, y: r[1] / 10, delay: r[2] / 100, impacted: false })),
          }
        : null;
      expanded.push({
        k: raw.k,
        balls: new Map(rollingBalls),
        sb,
        pc,
        ap,
        tn,
        gw,
        ms,
        tq: !!raw.tq,
      });
    }
    return expanded;
  }

  function applyBoardPatch(patch) {
    if (!stateView || !patch) return;
    stateView.balls = patch.balls;
    stateView.moleHoles = patch.moleHoles;
    stateView.overpasses = patch.overpasses;
    stateView.portals = patch.portals;
    stateView.bumpers = patch.bumpers;
    stateView.tethers = patch.tethers || [];
    stateView.powderKegs = patch.powderKegs || [];
    stateView.snowballs = patch.snowballs || [];
    stateView.tornado = patch.tornado || null;
    stateView.cannonBallId = patch.cannonBallId != null ? patch.cannonBallId : null;
    stateView.phantomCues = patch.phantomCues || [];
    stateView.pendingPhantomCues = patch.pendingPhantomCues || [];
    stateView.activePhantomShooter = patch.activePhantomShooter || null;
    stateView.meteorShower = patch.meteorShower || null;
    stateView.gravityWell = patch.gravityWell;
    stateView.tableQuake = patch.tableQuake;
    stateView.activeCueCard = patch.activeCueCard;
    stateView.activeCueDoubled = !!patch.activeCueDoubled;
    stateView.doubleCastActive = !!patch.doubleCastActive;
    stateView.blackHolePartyTurn = patch.blackHolePartyTurn;
    stateView.iceTableTurnsLeft = patch.iceTableTurnsLeft || 0;
    stateView.iceTableTurn = patch.iceTableTurn;
    stateView.superBounceTurn = patch.superBounceTurn;
    stateView.shrink = patch.shrink;
    stateView.snookerTable = patch.snookerTable || null;
    stateView.timidEight = patch.timidEight;
    stateView.bloatDebuff = patch.bloatDebuff;
    stateView.eggDebuff = patch.eggDebuff || null;
    stateView.frozenBalls = patch.frozenBalls || [];
    stateView.blindBox = patch.blindBox;
    if (patch.sides) {
      if (patch.sides.p1 && stateView.sides.p1) Object.assign(stateView.sides.p1, patch.sides.p1);
      if (patch.sides.p2 && stateView.sides.p2) Object.assign(stateView.sides.p2, patch.sides.p2);
    }
  }

  function finishActiveReplay(opts = {}) {
    if (!activeReplay) return;
    const { sendAck = true } = opts;
    const finished = activeReplay;
    activeReplay = null;

    if (finished.endState) {
      const endView = finished.endState;
      if (session) endView.localSide = session.side;
      stateView = endView;
      if (onState) onState(stateView, null);
    }
    if (sendAck && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'replay_done', replayId: finished.replayId }));
    }
  }

  function interpolateReplayAtTick(replay, tick) {
    const frames = replay.frames;
    if (!stateView || !frames || frames.length === 0) return;

    while (replay.frameCursor + 1 < frames.length && frames[replay.frameCursor + 1].k <= tick) {
      replay.frameCursor++;
    }
    const fA = frames[replay.frameCursor];
    const fB = replay.frameCursor + 1 < frames.length ? frames[replay.frameCursor + 1] : null;

    if (!fB || fB.k <= fA.k || tick <= fA.k) {
      applySingleFrameToView(fA);
      if (stateView.tableQuake) stateView.tableQuake.active = !!fA.tq;
      return;
    }

    const alpha = Math.max(0, Math.min(1, (tick - fA.k) / (fB.k - fA.k)));
    for (const ball of stateView.balls) {
      if (ball.pocketed) continue;
      const a = fA.balls.get(ball.id);
      const b = fB.balls.get(ball.id);
      if (a && b) {
        const jump = Math.hypot(b.x - a.x, b.y - a.y);
        if (jump > SNAP_JUMP_DIST) {
          ball.x = b.x;
          ball.y = b.y;
        } else {
          ball.x = a.x + (b.x - a.x) * alpha;
          ball.y = a.y + (b.y - a.y) * alpha;
        }
        ball.wx = a.wx + (b.wx - a.wx) * alpha;
        ball.wy = a.wy + (b.wy - a.wy) * alpha;
        ball.wz = a.wz + (b.wz - a.wz) * alpha;
        if (typeof a.eggAngle === 'number' && typeof b.eggAngle === 'number') {
          let diff = (b.eggAngle - a.eggAngle) % (Math.PI * 2);
          if (diff > Math.PI) diff -= Math.PI * 2;
          if (diff < -Math.PI) diff += Math.PI * 2;
          ball.eggAngle = a.eggAngle + diff * alpha;
        }
        ball.overpassRide = b.overpassRide ? (ball.overpassRide || { active: true }) : null;
      } else if (b) {
        ball.x = b.x; ball.y = b.y;
        ball.wx = b.wx; ball.wy = b.wy; ball.wz = b.wz;
        if (typeof b.eggAngle === 'number') ball.eggAngle = b.eggAngle;
        ball.overpassRide = b.overpassRide ? (ball.overpassRide || { active: true }) : null;
      } else if (a) {
        ball.x = a.x; ball.y = a.y;
        ball.wx = a.wx; ball.wy = a.wy; ball.wz = a.wz;
        if (typeof a.eggAngle === 'number') ball.eggAngle = a.eggAngle;
      }
    }

    if (fB.sb && fB.sb.length > 0) {
      const aMap = new Map((fA.sb || []).map(s => [s.id, s]));
      stateView.snowballs = fB.sb.map((bs) => {
        const as = aMap.get(bs.id);
        if (!as) return { ...bs };
        return {
          id: bs.id,
          active: true,
          x: as.x + (bs.x - as.x) * alpha,
          y: as.y + (bs.y - as.y) * alpha,
          r: as.r + (bs.r - as.r) * alpha,
          rot: as.rot + (bs.rot - as.rot) * alpha,
        };
      });
    } else if (fA.sb && fA.sb.length > 0 && alpha < 0.5) {
      stateView.snowballs = fA.sb.map(s => ({ ...s }));
    } else {
      stateView.snowballs = [];
    }

    if (fB.pc && fB.pc.length > 0) {
      const aMap = new Map((fA.pc || []).map(p => [p.id, p]));
      stateView.phantomCues = fB.pc.map((bp) => {
        const ap = aMap.get(bp.id);
        if (!ap) return { ...bp };
        return { id: bp.id, x: ap.x + (bp.x - ap.x) * alpha, y: ap.y + (bp.y - ap.y) * alpha, r: bp.r, isBullet: !!bp.isBullet };
      });
    } else if (fA.pc && fA.pc.length > 0 && alpha < 0.5) {
      stateView.phantomCues = fA.pc.map(p => ({ ...p }));
    } else {
      stateView.phantomCues = [];
    }

    if (fA.ap && fB.ap && fA.ap.id === fB.ap.id) {
      stateView.activePhantomShooter = {
        id: fB.ap.id,
        x: fA.ap.x + (fB.ap.x - fA.ap.x) * alpha,
        y: fA.ap.y + (fB.ap.y - fA.ap.y) * alpha,
        r: fB.ap.r,
        dead: false,
      };
    } else if (fB.ap || fA.ap) {
      stateView.activePhantomShooter = fB.ap || fA.ap;
    } else {
      stateView.activePhantomShooter = null;
    }

    if (fA.tn && fB.tn) {
      stateView.tornado = {
        active: true,
        x: fA.tn.x + (fB.tn.x - fA.tn.x) * alpha,
        y: fA.tn.y + (fB.tn.y - fA.tn.y) * alpha,
        r: fB.tn.r,
        spinPhase: fA.tn.spinPhase + (fB.tn.spinPhase - fA.tn.spinPhase) * alpha,
      };
    } else if (fB.tn || fA.tn) {
      stateView.tornado = fB.tn || fA.tn;
    } else {
      stateView.tornado = null;
    }

    if (fB.ms || fA.ms) {
      stateView.meteorShower = fB.ms || fA.ms;
    } else {
      stateView.meteorShower = null;
    }

    if (fA.gw && fB.gw) {
      stateView.gravityWell = {
        active: true,
        x: fB.gw.x,
        y: fB.gw.y,
        timeLeft: fA.gw.timeLeft + (fB.gw.timeLeft - fA.gw.timeLeft) * alpha,
        maxTime: fB.gw.maxTime,
      };
    } else if (fB.gw || fA.gw) {
      stateView.gravityWell = fB.gw || fA.gw;
    } else {
      stateView.gravityWell = null;
    }

    if (stateView.tableQuake) {
      stateView.tableQuake.active = !!fB.tq;
    }
  }

  function stepActiveReplay(dtSec) {
    if (!activeReplay || !stateView) return;
    if (presentationQueue && presentationQueue.isSimFrozen()) {
      return;
    }

    const r = activeReplay;
    const targetTick = Math.min(r.totalTicks, r.playbackTick + dtSec * 60);

    // Step chronologically through any patches & timeline events up to targetTick,
    // pausing immediately on exact tick if an event triggers a Hit-Stop freeze!
    while (true) {
      const nextPatch = r.nextPatchIdx < r.patches.length ? r.patches[r.nextPatchIdx] : null;
      const nextEv = r.nextEventIdx < r.timelineEvents.length ? r.timelineEvents[r.nextEventIdx] : null;
      const pTick = nextPatch ? nextPatch.k : Infinity;
      const eTick = nextEv ? nextEv.k : Infinity;
      const soonest = Math.min(pTick, eTick);

      if (soonest > targetTick) break;

      // Apply structural patch at this tick BEFORE firing events at the same tick
      if (nextPatch && pTick <= eTick) {
        applyBoardPatch(nextPatch.patch);
        r.nextPatchIdx++;
        if (onState) onState(stateView, null);
        continue;
      }

      if (nextEv) {
        r.nextEventIdx++;
        if (onEvents && nextEv.evs && nextEv.evs.length > 0) {
          onEvents(nextEv.evs, stateView);
        }
        if (presentationQueue && presentationQueue.isSimFrozen()) {
          // Freeze playback at the EXACT collision/trigger tick!
          r.playbackTick = nextEv.k;
          interpolateReplayAtTick(r, r.playbackTick);
          return;
        }
      }
    }

    r.playbackTick = targetTick;
    interpolateReplayAtTick(r, r.playbackTick);

    if (
      r.playbackTick >= r.totalTicks &&
      r.nextEventIdx >= r.timelineEvents.length &&
      r.nextPatchIdx >= r.patches.length &&
      !(presentationQueue && presentationQueue.isSimFrozen())
    ) {
      finishActiveReplay({ sendAck: true });
    }
  }

  function stepPeerAimSmoothing(dtSec) {
    if (!targetPeerAim || !smoothedPeerAim) return;
    const t = Math.min(1, dtSec * 18);
    const dAng = Math.atan2(
      Math.sin(targetPeerAim.angle - smoothedPeerAim.angle),
      Math.cos(targetPeerAim.angle - smoothedPeerAim.angle)
    );
    smoothedPeerAim.angle += dAng * t;
    smoothedPeerAim.power += (targetPeerAim.power - smoothedPeerAim.power) * t;
    smoothedPeerAim.ghostDist += (targetPeerAim.ghostDist - smoothedPeerAim.ghostDist) * t;
    smoothedPeerAim.locked = targetPeerAim.locked;
    smoothedPeerAim.side = targetPeerAim.side;
    if (onRemoteAimPreview) onRemoteAimPreview({ ...smoothedPeerAim });
  }

  function handleServerMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'room_joined': {
        session = {
          roomCode: msg.roomCode,
          side: msg.side,
          token: msg.token,
          nickname: msg.room?.players?.[msg.side]?.nickname || session?.nickname || '台球手',
        };
        saveSession(session);
        roomInfo = msg.room || roomInfo;
        reconnectAttempt = 0;
        if (onRoomUpdate) onRoomUpdate(roomInfo, session, { joined: true, reconnected: !!msg.reconnected });
        return;
      }

      case 'room_update': {
        roomInfo = msg.room;
        if (onRoomUpdate) onRoomUpdate(roomInfo, session, {});
        return;
      }

      case 'room_left': {
        session = null;
        roomInfo = null;
        stateView = null;
        frameBuffer.length = 0;
        activeReplay = null;
        saveSession(null);
        clearPeerAim();
        if (onRoomUpdate) onRoomUpdate(null, null, { left: true });
        return;
      }

      case 'match_started': {
        roomInfo = msg.room || roomInfo;
        frameBuffer.length = 0;
        activeReplay = null;
        clockOffsetMs = null;
        lastAimSig = '';
        clearPeerAim();
        if (presentationQueue) presentationQueue.clear();
        if (onMatchStarted) onMatchStarted(roomInfo, session, msg);
        if (onRoomUpdate) onRoomUpdate(roomInfo, session, { matchStarted: true });
        return;
      }

      case 'sim_replay': {
        // If previous replay was still on its tail, finalize it cleanly first
        if (activeReplay) {
          finishActiveReplay({ sendAck: false });
        }
        frameBuffer.length = 0;
        clearPeerAim();

        const startView = msg.startState;
        if (session && startView) {
          startView.localSide = session.side;
        }
        stateView = startView;
        if (msg.preEvents && msg.preEvents.length > 0 && onEvents) {
          onEvents(msg.preEvents, stateView);
        }
        if (onState && stateView) {
          onState(stateView, null);
        }

        activeReplay = {
          replayId: msg.replayId,
          totalTicks: Math.max(1, msg.totalTicks || 1),
          frames: expandReplayFrames(msg.frames),
          timelineEvents: Array.isArray(msg.timelineEvents) ? msg.timelineEvents : [],
          patches: Array.isArray(msg.patches) ? msg.patches : [],
          endState: msg.endState || null,
          playbackTick: 0,
          nextEventIdx: 0,
          nextPatchIdx: 0,
          frameCursor: 0,
        };
        return;
      }

      case 'state': {
        // Authoritative state update supersedes any trailing replay
        activeReplay = null;
        const nextView = msg.state;
        if (session && nextView) {
          nextView.localSide = session.side;
        }
        stateView = nextView;
        frameBuffer.length = 0;
        if (typeof msg.serverTime === 'number') {
          updateClockOffset(msg.serverTime);
        }
        if (msg.events && msg.events.length > 0 && onEvents) {
          onEvents(msg.events, stateView);
        }
        if (onState && stateView) {
          onState(stateView, null);
        }
        return;
      }

      case 'events': {
        if (msg.events && msg.events.length > 0 && onEvents) {
          onEvents(msg.events, stateView);
        }
        return;
      }

      case 'frame': {
        if (!stateView || !msg.frame) return;
        const decoded = decodeCompactFrame(msg.frame);
        const mappedClientTime = updateClockOffset(decoded.t);
        frameBuffer.push({
          clientTime: mappedClientTime,
          t: decoded.t,
          seq: decoded.seq,
          balls: decoded.balls,
          sb: decoded.sb,
          pc: decoded.pc || [],
          gw: decoded.gw || null,
        });
        // Keep buffer bounded (~15 frames = 600ms max)
        while (frameBuffer.length > 15) {
          frameBuffer.shift();
        }
        return;
      }

      case 'peer_aim': {
        const aim = msg.aim;
        if (!aim || !aim.active) {
          clearPeerAim();
        } else {
          targetPeerAim = { ...aim };
          if (!smoothedPeerAim || smoothedPeerAim.side !== aim.side) {
            smoothedPeerAim = { ...aim };
            if (onRemoteAimPreview) onRemoteAimPreview({ ...smoothedPeerAim });
          }
        }
        return;
      }

      case 'emote': {
        if (onEmote) onEmote(msg);
        return;
      }

      case 'reconnect_failed': {
        session = null;
        saveSession(null);
        if (onError) onError(msg.error || '重连失败，房间已关闭');
        if (onRoomUpdate) onRoomUpdate(null, null, { reconnectFailed: true });
        return;
      }

      case 'cmd_error':
      case 'error': {
        if (onError) onError(msg.error || '服务端拒绝该操作');
        return;
      }
    }
  }

  function scheduleReconnect() {
    if (manualClose || !session) return;
    clearReconnectTimer();
    const delay = Math.min(4000, 500 * Math.pow(2, reconnectAttempt));
    reconnectAttempt++;
    setStatus('reconnecting', `网络波动，${(delay / 1000).toFixed(1)}s 后自动重连…`);
    reconnectTimer = setTimeout(() => {
      ensureSocket();
    }, delay);
  }

  function ensureSocket() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    manualClose = false;
    setStatus('connecting', '正在连接联机服务器…');
    try {
      ws = new WebSocket(buildWsUrl());
    } catch {
      setStatus('error', '无法创建 WebSocket 连接');
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      connected = true;
      clearReconnectTimer();
      setStatus('connected', '已连接服务器');
      // If we have an active session, automatically re-authenticate first!
      if (session && session.roomCode && session.token) {
        ws.send(JSON.stringify({
          type: 'reconnect',
          roomCode: session.roomCode,
          token: session.token,
        }));
      }
      flushPending();
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        handleServerMessage(msg);
      } catch {
        // Ignore malformed server payload
      }
    };

    ws.onerror = () => {
      if (!connected) {
        setStatus('error', '无法连接到联机服务（请确认服务端已启动）');
      }
    };

    ws.onclose = () => {
      connected = false;
      ws = null;
      if (manualClose) {
        setStatus('disconnected', '已断开连接');
        return;
      }
      if (session) {
        scheduleReconnect();
      } else {
        setStatus('disconnected', '连接已断开');
      }
    };
  }

  function applyInterpolatedFrames(nowPerf) {
    if (!stateView || stateView.phase !== 'simulating' || frameBuffer.length === 0) return;

    const renderTime = nowPerf - INTERP_DELAY_MS;

    // Drop stale frames strictly behind the bracketing pair
    while (frameBuffer.length >= 2 && frameBuffer[1].clientTime <= renderTime) {
      frameBuffer.shift();
    }

    const fA = frameBuffer[0];
    const fB = frameBuffer.length >= 2 ? frameBuffer[1] : null;

    let alpha = 0;
    if (fB && fB.clientTime > fA.clientTime) {
      alpha = Math.max(0, Math.min(1, (renderTime - fA.clientTime) / (fB.clientTime - fA.clientTime)));
    }

    // If tab was backgrounded and buffer is way behind, snap straight to latest frame
    if (frameBuffer.length >= 2 && renderTime - frameBuffer[frameBuffer.length - 1].clientTime > 250) {
      const latest = frameBuffer[frameBuffer.length - 1];
      frameBuffer.length = 0;
      frameBuffer.push(latest);
      applySingleFrameToView(latest);
      return;
    }

    if (!fB || alpha <= 0.001) {
      applySingleFrameToView(fA);
      return;
    }

    for (const ball of stateView.balls) {
      if (ball.pocketed) continue;
      const a = fA.balls.get(ball.id);
      const b = fB.balls.get(ball.id);
      if (a && b) {
        const jump = Math.hypot(b.x - a.x, b.y - a.y);
        if (jump > SNAP_JUMP_DIST) {
          // Teleport (portal / swap / shield bounce): snap cleanly without sliding across table!
          ball.x = b.x;
          ball.y = b.y;
        } else {
          ball.x = a.x + (b.x - a.x) * alpha;
          ball.y = a.y + (b.y - a.y) * alpha;
        }
        ball.wx = a.wx + (b.wx - a.wx) * alpha;
        ball.wy = a.wy + (b.wy - a.wy) * alpha;
        ball.wz = a.wz + (b.wz - a.wz) * alpha;
        ball.overpassRide = b.overpassRide ? (ball.overpassRide || { active: true }) : null;
      } else if (b) {
        ball.x = b.x;
        ball.y = b.y;
        ball.wx = b.wx;
        ball.wy = b.wy;
        ball.wz = b.wz;
        ball.overpassRide = b.overpassRide ? (ball.overpassRide || { active: true }) : null;
      } else if (a) {
        ball.x = a.x;
        ball.y = a.y;
        ball.wx = a.wx;
        ball.wy = a.wy;
        ball.wz = a.wz;
      }
    }

    if (fB.sb && fB.sb.length > 0) {
      const aMap = new Map((fA.sb || []).map(s => [s.id, s]));
      stateView.snowballs = fB.sb.map((bs) => {
        const as = aMap.get(bs.id);
        if (!as) return { ...bs };
        return {
          id: bs.id,
          active: true,
          x: as.x + (bs.x - as.x) * alpha,
          y: as.y + (bs.y - as.y) * alpha,
          r: as.r + (bs.r - as.r) * alpha,
          rot: as.rot + (bs.rot - as.rot) * alpha,
        };
      });
    } else if (fA.sb && fA.sb.length > 0 && alpha < 0.5) {
      stateView.snowballs = fA.sb.map(s => ({ ...s }));
    } else {
      stateView.snowballs = [];
    }

    // Interpolate shadow-clone phantom cue balls
    if (fB.pc && fB.pc.length > 0) {
      const aMap = new Map((fA.pc || []).map(p => [p.id, p]));
      stateView.phantomCues = fB.pc.map((bp) => {
        const ap = aMap.get(bp.id);
        if (!ap) return { ...bp };
        return {
          id: bp.id,
          x: ap.x + (bp.x - ap.x) * alpha,
          y: ap.y + (bp.y - ap.y) * alpha,
          r: bp.r,
        };
      });
    } else if (fA.pc && fA.pc.length > 0 && alpha < 0.5) {
      stateView.phantomCues = fA.pc.map(p => ({ ...p }));
    } else {
      stateView.phantomCues = [];
    }

    if (fA.ap && fB.ap && fA.ap.id === fB.ap.id) {
      stateView.activePhantomShooter = {
        id: fB.ap.id,
        x: fA.ap.x + (fB.ap.x - fA.ap.x) * alpha,
        y: fA.ap.y + (fB.ap.y - fA.ap.y) * alpha,
        r: fB.ap.r,
        dead: false,
      };
    } else if (fB.ap || fA.ap) {
      stateView.activePhantomShooter = fB.ap || fA.ap;
    } else {
      stateView.activePhantomShooter = null;
    }

    if (fA.tn && fB.tn) {
      stateView.tornado = {
        active: true,
        x: fA.tn.x + (fB.tn.x - fA.tn.x) * alpha,
        y: fA.tn.y + (fB.tn.y - fA.tn.y) * alpha,
        r: fB.tn.r,
        spinPhase: fA.tn.spinPhase + (fB.tn.spinPhase - fA.tn.spinPhase) * alpha,
      };
    } else if (fB.tn || fA.tn) {
      stateView.tornado = fB.tn || fA.tn;
    } else {
      stateView.tornado = null;
    }

    // Interpolate Gravity Well countdown
    if (fB.ms || fA.ms) {
      stateView.meteorShower = fB.ms || fA.ms;
    } else {
      stateView.meteorShower = null;
    }

    if (fA.gw && fB.gw) {
      stateView.gravityWell = {
        active: true,
        x: fB.gw.x,
        y: fB.gw.y,
        timeLeft: fA.gw.timeLeft + (fB.gw.timeLeft - fA.gw.timeLeft) * alpha,
        maxTime: fB.gw.maxTime,
      };
    } else if (fB.gw || fA.gw) {
      stateView.gravityWell = fB.gw || fA.gw;
    } else {
      stateView.gravityWell = null;
    }
  }

  function applySingleFrameToView(frame) {
    for (const ball of stateView.balls) {
      if (ball.pocketed) continue;
      const d = frame.balls.get(ball.id);
      if (!d) continue;
      ball.x = d.x;
      ball.y = d.y;
      ball.wx = d.wx;
      ball.wy = d.wy;
      ball.wz = d.wz;
      ball.overpassRide = d.overpassRide ? (ball.overpassRide || { active: true }) : null;
    }
    stateView.snowballs = (frame.sb || []).map(s => ({ ...s }));
    stateView.phantomCues = (frame.pc || []).map(p => ({ ...p }));
    stateView.activePhantomShooter = frame.ap ? { ...frame.ap } : null;
    stateView.tornado = frame.tn ? { ...frame.tn } : null;
    stateView.gravityWell = frame.gw ? { ...frame.gw } : null;
  }

  return {
    isOnline: true,

    connect() {
      ensureSocket();
    },

    disconnect() {
      manualClose = true;
      clearReconnectTimer();
      pendingOutbound.length = 0;
      session = null;
      roomInfo = null;
      stateView = null;
      frameBuffer.length = 0;
      activeReplay = null;
      saveSession(null);
      if (ws) {
        try { ws.close(1000, 'Client disconnected'); } catch {}
        ws = null;
      }
      connected = false;
      clearPeerAim();
    },

    createRoom(nickname) {
      session = null;
      saveSession(null);
      sendPacket({ type: 'create_room', nickname });
    },

    joinRoom(roomCode, nickname) {
      session = null;
      saveSession(null);
      sendPacket({ type: 'join_room', roomCode, nickname });
    },

    tryReconnectSession(saved) {
      if (!saved || !saved.roomCode || !saved.token) return false;
      session = saved;
      ensureSocket();
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'reconnect',
          roomCode: saved.roomCode,
          token: saved.token,
        }));
      }
      return true;
    },

    leaveRoom() {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'leave_room' }));
      }
      session = null;
      roomInfo = null;
      stateView = null;
      frameBuffer.length = 0;
      activeReplay = null;
      saveSession(null);
      clearPeerAim();
    },

    setReady(ready) {
      sendPacket({ type: 'set_ready', ready: !!ready });
    },

    requestRematch() {
      sendPacket({ type: 'request_rematch' });
    },

    forfeit() {
      sendPacket({ type: 'forfeit' });
    },

    claimDisconnectWin() {
      sendPacket({ type: 'claim_disconnect_win' });
    },

    sendEmote(emoteId) {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: 'emote', emoteId }));
    },

    sendAimPreview(aim) {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (!this.isHumanTurn() || !stateView || stateView.phase !== 'aiming') return;
      const now = performance.now();
      const sig = aim && aim.active
        ? `1:${Math.round(aim.angle * 200)}:${Math.round(aim.power * 100)}:${aim.locked ? 1 : 0}:${Math.round(aim.ghostDist)}`
        : '0';
      if (sig === lastAimSig) return;
      if (sig !== '0' && now - lastAimSentMs < AIM_SEND_INTERVAL_MS) return;
      lastAimSig = sig;
      lastAimSentMs = now;
      ws.send(JSON.stringify({ type: 'aim_preview', aim }));
    },

    getSession() {
      return session;
    },

    getRoomInfo() {
      return roomInfo;
    },

    isConnected() {
      return connected;
    },

    // --- Shared LocalTransport-compatible contract ---
    getStateView() {
      return stateView;
    },

    isHumanTurn() {
      if (!stateView || !session) return false;
      if (stateView.phase === 'gameover') return false;
      return stateView.turn === session.side;
    },

    sendCommand(cmd) {
      if (activeReplay) return { ok: false, error: '回放结算中，请稍候…' };
      if (!this.isHumanTurn()) return { ok: false, error: '当前非你的回合' };
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return { ok: false, error: '网络重连中，请稍候…' };
      }
      ws.send(JSON.stringify({ type: 'cmd', cmd }));
      if (cmd.type === 'shoot' || cmd.type === 'end_turn') {
        lastAimSig = '';
      }
      return { ok: true, pending: true };
    },

    tick(dtSec) {
      if (!stateView) return;
      stepPeerAimSmoothing(dtSec);
      if (activeReplay) {
        stepActiveReplay(dtSec);
        return;
      }
      // Fallback for legacy live-frame mode
      if (presentationQueue && presentationQueue.isSimFrozen()) {
        return;
      }
      applyInterpolatedFrames(performance.now());
    },
  };
}
