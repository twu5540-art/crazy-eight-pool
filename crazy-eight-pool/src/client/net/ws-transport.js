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

  // 50ms interpolation buffer
  const frameBuffer = []; // [{ clientTime, t, seq, balls: Map, sb }]
  let clockOffsetMs = null; // smoothed (localPerf - serverPerf)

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
        saveSession(null);
        if (onRemoteAimPreview) onRemoteAimPreview(null);
        if (onRoomUpdate) onRoomUpdate(null, null, { left: true });
        return;
      }

      case 'match_started': {
        roomInfo = msg.room || roomInfo;
        frameBuffer.length = 0;
        clockOffsetMs = null;
        lastAimSig = '';
        if (onRemoteAimPreview) onRemoteAimPreview(null);
        if (presentationQueue) presentationQueue.clear();
        if (onMatchStarted) onMatchStarted(roomInfo, session, msg);
        if (onRoomUpdate) onRoomUpdate(roomInfo, session, { matchStarted: true });
        return;
      }

      case 'state': {
        const nextView = msg.state;
        if (session && nextView) {
          nextView.localSide = session.side;
        }
        stateView = nextView;
        // Reset interpolation buffer on authoritative structural snapshot so ball positions stay exact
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
        if (onRemoteAimPreview) onRemoteAimPreview(msg.aim || null);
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

    if (fA.sb && fB.sb) {
      stateView.snowball = {
        active: true,
        x: fA.sb.x + (fB.sb.x - fA.sb.x) * alpha,
        y: fA.sb.y + (fB.sb.y - fA.sb.y) * alpha,
        r: fA.sb.r + (fB.sb.r - fA.sb.r) * alpha,
        rot: fA.sb.rot + (fB.sb.rot - fA.sb.rot) * alpha,
      };
    } else if (fB.sb || fA.sb) {
      stateView.snowball = fB.sb || fA.sb;
    } else {
      stateView.snowball = null;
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

    // Interpolate Gravity Well countdown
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
    stateView.snowball = frame.sb ? { ...frame.sb } : null;
    stateView.phantomCues = (frame.pc || []).map(p => ({ ...p }));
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
      saveSession(null);
      if (ws) {
        try { ws.close(1000, 'Client disconnected'); } catch {}
        ws = null;
      }
      connected = false;
      if (onRemoteAimPreview) onRemoteAimPreview(null);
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
      saveSession(null);
      if (onRemoteAimPreview) onRemoteAimPreview(null);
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

    tick(_dtSec) {
      if (!stateView) return;
      // Hold interpolation cleanly while PresentationQueue is playing a Hit-Stop freeze-frame!
      if (presentationQueue && presentationQueue.isSimFrozen()) {
        return;
      }
      applyInterpolatedFrames(performance.now());
    },
  };
}
