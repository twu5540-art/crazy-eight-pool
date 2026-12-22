// Authoritative 1v1 Room Manager:
// - 6-char readable room codes & reconnect tokens
// - 60Hz deterministic engine loop (lazy: 0% CPU when idle!)
// - Server-driven Hit-Stop pause alignment so both clients freeze in sync
// - Strict per-viewer state redaction (zero private info leak)
// - 25Hz compact kinematics frames + 12Hz opponent aim preview + emotes + Rematch
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { CONST, EMOTES, computeHitstopSeconds } from '../engine/constants.js';
import { applyCommand, createGame, forfeitGame, stepSimulationTick } from '../engine/engine.js';
import { redactStateForViewer } from '../engine/redact.js';
import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LEN,
  encodeReplayKeyframe,
  extractPublicBoardPatch,
  normalizeRoomCode,
  sanitizeNickname,
} from './protocol.js';

const VALID_EMOTE_IDS = new Set(EMOTES.map(e => e.id));

const STRUCTURAL_EVENT_TYPES = new Set([
  'ball_pocketed',
  'ball_spawned',
  'blind_reveal',
  'terrain_expired',
  'portal_teleport',
  'faction_assigned',
  'secret_triggered',
  'eight_shield_bounce',
  'gold_ball_pocketed',
  'bumper_hit',
  'twin_spawn',
  'phantom_vanish',
  'phantom_shot_ready',
  'shovel_shatter',
  'tornado_end',
  'lottery_step',
  'gravity_burst',
  'keg_explode',
  'tether_snap',
  'meteor_impact',
  'game_over',
  'sim_finished',
  'banner',
  'turn_started',
]);

function hasStructuralEvent(events) {
  for (const ev of events) {
    if (STRUCTURAL_EVENT_TYPES.has(ev.type)) return true;
  }
  return false;
}

function generateRoomCode(existingRooms) {
  for (let attempt = 0; attempt < 64; attempt++) {
    const bytes = crypto.randomBytes(ROOM_CODE_LEN);
    let code = '';
    for (let i = 0; i < ROOM_CODE_LEN; i++) {
      code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    if (!existingRooms.has(code)) return code;
  }
  return crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, ROOM_CODE_LEN);
}

function generateToken() {
  return crypto.randomBytes(16).toString('hex');
}

function sendJson(ws, payload) {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore transient send errors on closing sockets
  }
}

export function createRoomManager(options = {}) {
  const {
    disconnectGraceMs = 120_000,
    claimWinAfterMs = 30_000,
    idleRoomTtlMs = 300_000,
    tickIntervalMs = 10,
    frameIntervalMs = 40, // 25Hz
    aimMinIntervalMs = 60, // ~16Hz server cap for 12Hz clients
    emoteCooldownMs = 1400,
    hitstopScale = 1,
    cleanupIntervalMs = 2000,
    seedFactory = () => crypto.randomBytes(4).readUInt32BE(0),
    nowFn = () => Date.now(),
  } = options;

  const rooms = new Map();       // roomCode -> Room
  const socketToSeat = new Map(); // ws -> { roomCode, side }

  function serializeRoomInfo(room) {
    const now = nowFn();
    const serializeSeat = (side) => {
      const p = room.players[side];
      if (!p) return null;
      const disconnectedMs = !p.connected && p.disconnectedAt ? Math.max(0, now - p.disconnectedAt) : 0;
      return {
        side: p.side,
        nickname: p.nickname,
        ready: p.ready,
        connected: p.connected,
        rematchRequested: p.rematchRequested,
        disconnectedMs,
        graceRemainingSec: !p.connected && p.disconnectedAt
          ? Math.max(0, Math.ceil((disconnectGraceMs - disconnectedMs) / 1000))
          : null,
        canClaimDisconnectWin:
          room.status === 'playing' &&
          !p.connected &&
          p.disconnectedAt != null &&
          disconnectedMs >= claimWinAfterMs,
      };
    };

    return {
      code: room.code,
      status: room.status,
      matchIndex: room.matchIndex,
      nextStarter: room.nextStarter,
      disconnectGraceSec: Math.round(disconnectGraceMs / 1000),
      claimWinAfterSec: Math.round(claimWinAfterMs / 1000),
      players: {
        p1: serializeSeat('p1'),
        p2: serializeSeat('p2'),
      },
    };
  }

  function broadcastRoomUpdate(room) {
    const info = serializeRoomInfo(room);
    for (const side of ['p1', 'p2']) {
      const p = room.players[side];
      if (p && p.connected && p.ws) {
        sendJson(p.ws, { type: 'room_update', room: info });
      }
    }
  }

  function sendRedactedStateToSeat(room, side, events = [], extra = {}) {
    const p = room.players[side];
    if (!p || !p.connected || !p.ws || !room.state) return;
    const view = redactStateForViewer(room.state, side);
    view.localSide = side;
    sendJson(p.ws, {
      type: 'state',
      state: view,
      events,
      seq: room.seq,
      serverTime: Math.round(performance.now()),
      ...extra,
    });
  }

  function broadcastRedactedState(room, events = [], extra = {}) {
    if (!room.state) return;
    room.seq++;
    sendRedactedStateToSeat(room, 'p1', events, extra);
    sendRedactedStateToSeat(room, 'p2', events, extra);
  }

  function broadcastEventsOnly(room, events) {
    if (!events || events.length === 0) return;
    room.seq++;
    const payload = {
      type: 'events',
      events,
      seq: room.seq,
      serverTime: Math.round(performance.now()),
    };
    for (const side of ['p1', 'p2']) {
      const p = room.players[side];
      if (p && p.connected && p.ws) sendJson(p.ws, payload);
    }
  }

  function broadcastCompactFrame(room, nowPerf) {
    if (!room.state) return;
    room.seq++;
    const frame = encodeCompactFrame(room.state, nowPerf, room.seq);
    const payload = { type: 'frame', frame };
    for (const side of ['p1', 'p2']) {
      const p = room.players[side];
      if (p && p.connected && p.ws) sendJson(p.ws, payload);
    }
  }

  function clearOpponentAim(room, actorSide) {
    const opp = actorSide === 'p1' ? room.players.p2 : room.players.p1;
    if (opp && opp.connected && opp.ws) {
      sendJson(opp.ws, { type: 'peer_aim', aim: null });
    }
  }

  function clearReplayGuard(room) {
    room.replayGuard = null;
  }

  function destroyRoom(roomCode) {
    const room = rooms.get(roomCode);
    if (!room) return;
    clearReplayGuard(room);
    for (const side of ['p1', 'p2']) {
      const p = room.players[side];
      if (p && p.ws) {
        socketToSeat.delete(p.ws);
      }
    }
    rooms.delete(roomCode);
  }

  /**
   * Server-Precomputed Deterministic Replay Tape:
   * Runs the entire shot/skill physics synchronously in ~2-6ms on authoritative state,
   * records 30Hz delta keyframes + tick-exact events & per-seat redacted structural patches,
   * and sends ONE compact `sim_replay` packet per player so both clients play back locally
   * at silky-smooth 60-144 FPS with ZERO jitter, ZERO teleporting, and 100% privacy!
   */
  function runAndBroadcastSimReplay(room, preEvents = []) {
    if (!room.state || room.state.phase !== 'simulating') return;

    const replayId = ++room.replaySeq;
    const startStates = {
      p1: { ...redactStateForViewer(room.state, 'p1'), localSide: 'p1' },
      p2: { ...redactStateForViewer(room.state, 'p2'), localSide: 'p2' },
    };

    const prevSnap = new Map();
    const frames = [encodeReplayKeyframe(room.state, 0, prevSnap, true)];
    const timelineEvents = [];
    const patchesBySide = { p1: [], p2: [] };

    const preHsSec = computeHitstopSeconds(preEvents, true);
    let midHsSec = 0;
    let totalTicks = 0;
    const maxTicks = room.state.simMode === 'lottery' ? 4500 : 1100;

    while (room.state.phase === 'simulating' && totalTicks < maxTicks) {
      totalTicks++;
      const { settled, events } = stepSimulationTick(room.state);

      if (events.length > 0) {
        timelineEvents.push({ k: totalTicks, evs: events });
        midHsSec += computeHitstopSeconds(events, true);
      }

      const structural = !settled && events.length > 0 && hasStructuralEvent(events);
      if (structural) {
        for (const side of ['p1', 'p2']) {
          const red = redactStateForViewer(room.state, side);
          patchesBySide[side].push({ k: totalTicks, patch: extractPublicBoardPatch(red) });
        }
        frames.push(encodeReplayKeyframe(room.state, totalTicks, prevSnap, true));
      } else if (settled || totalTicks % 2 === 0) {
        const kf = encodeReplayKeyframe(room.state, totalTicks, prevSnap, false);
        if (settled || kf.b.length > 0 || kf.sb || kf.pc || kf.ap || kf.tn || kf.gw || kf.tq) {
          frames.push(kf);
        }
      }

      if (settled) break;
    }

    if (room.state.phase === 'gameover') {
      room.status = 'finished';
    }

    const hitstopMs = Math.round(preHsSec * 1000 * hitstopScale);
    const totalHitstopMs = Math.round((preHsSec + midHsSec) * 1000 * hitstopScale);
    const expectedDurationMs = Math.round((totalTicks / 60) * 1000 + totalHitstopMs);

    room.seq++;
    room.replayGuard = {
      replayId,
      acked: new Set(),
      unlockAtMs: nowFn() + expectedDurationMs + 1500,
    };

    const serverTime = Math.round(performance.now());
    for (const side of ['p1', 'p2']) {
      const p = room.players[side];
      if (!p || !p.connected || !p.ws) continue;
      const endState = redactStateForViewer(room.state, side);
      endState.localSide = side;
      sendJson(p.ws, {
        type: 'sim_replay',
        replayId,
        seq: room.seq,
        serverTime,
        totalTicks,
        hitstopMs,
        totalHitstopMs,
        expectedDurationMs,
        startState: startStates[side],
        preEvents,
        frames,
        timelineEvents,
        patches: patchesBySide[side],
        endState,
      });
    }

    if (room.status === 'finished') {
      broadcastRoomUpdate(room);
    }
  }

  function startMatch(room, startingSide = 'p1') {
    clearReplayGuard(room);
    room.matchIndex++;
    room.status = 'playing';
    room.lastActivityAt = nowFn();

    if (room.players.p1) {
      room.players.p1.ready = false;
      room.players.p1.rematchRequested = false;
    }
    if (room.players.p2) {
      room.players.p2.ready = false;
      room.players.p2.rematchRequested = false;
    }

    const playerNames = {
      p1: room.players.p1?.nickname || 'P1',
      p2: room.players.p2?.nickname || 'P2',
    };
    const created = createGame({
      mode: 'online',
      seed: seedFactory(),
      playerNames,
      startingSide,
    });
    room.state = created.state;

    const roomInfo = serializeRoomInfo(room);
    for (const side of ['p1', 'p2']) {
      const p = room.players[side];
      if (p && p.connected && p.ws) {
        sendJson(p.ws, {
          type: 'match_started',
          room: roomInfo,
          startingSide,
          matchIndex: room.matchIndex,
        });
      }
    }
    broadcastRedactedState(room, created.events);
  }

  function detachSocketFromCurrentRoom(ws, explicitLeave = false) {
    const binding = socketToSeat.get(ws);
    if (!binding) return;
    socketToSeat.delete(ws);

    const room = rooms.get(binding.roomCode);
    if (!room) return;
    const seat = room.players[binding.side];
    if (!seat || seat.ws !== ws) return;

    seat.ws = null;
    seat.connected = false;
    seat.disconnectedAt = nowFn();
    room.lastActivityAt = nowFn();

    if (explicitLeave) {
      if (room.status === 'waiting') {
        room.players[binding.side] = null;
        const otherSide = binding.side === 'p1' ? 'p2' : 'p1';
        if (room.players[otherSide]) {
          room.players[otherSide].ready = false;
          broadcastRoomUpdate(room);
        } else {
          destroyRoom(room.code);
        }
        return;
      }

      if (room.status === 'playing' && room.state && room.state.phase !== 'gameover') {
        clearReplayGuard(room);
        const events = [];
        forfeitGame(room.state, events, binding.side, `${seat.nickname} 主动离开房间，对手获胜！`);
        room.status = 'finished';
        broadcastRedactedState(room, events);
        broadcastRoomUpdate(room);
        return;
      }

      // Finished room: remove leaving player; destroy if both gone
      room.players[binding.side] = null;
      const otherSide = binding.side === 'p1' ? 'p2' : 'p1';
      if (!room.players[otherSide]) {
        destroyRoom(room.code);
      } else {
        room.players[otherSide].rematchRequested = false;
        broadcastRoomUpdate(room);
      }
      return;
    }

    // Unexpected disconnect: keep seat alive for reconnect grace period
    broadcastRoomUpdate(room);
  }

  function handleMessage(ws, rawData) {
    let msg;
    try {
      const str = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
      msg = JSON.parse(str);
    } catch {
      sendJson(ws, { type: 'error', error: '消息格式错误' });
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ping') {
      sendJson(ws, { type: 'pong', t: msg.t || 0, serverTime: Math.round(performance.now()) });
      return;
    }

    if (msg.type === 'create_room') {
      detachSocketFromCurrentRoom(ws, true);
      const code = generateRoomCode(rooms);
      const nickname = sanitizeNickname(msg.nickname, '房主');
      const token = generateToken();
      const now = nowFn();

      const room = {
        code,
        createdAt: now,
        lastActivityAt: now,
        status: 'waiting',
        matchIndex: 0,
        nextStarter: 'p1',
        state: null,
        seq: 0,
        replaySeq: 0,
        replayGuard: null,
        players: {
          p1: {
            side: 'p1',
            nickname,
            token,
            ws,
            ready: false,
            connected: true,
            disconnectedAt: null,
            lastAimAt: 0,
            lastEmoteAt: 0,
            rematchRequested: false,
          },
          p2: null,
        },
      };

      rooms.set(code, room);
      socketToSeat.set(ws, { roomCode: code, side: 'p1' });
      sendJson(ws, {
        type: 'room_joined',
        roomCode: code,
        side: 'p1',
        token,
        room: serializeRoomInfo(room),
      });
      return;
    }

    if (msg.type === 'join_room') {
      const code = normalizeRoomCode(msg.roomCode);
      if (code.length !== ROOM_CODE_LEN) {
        sendJson(ws, { type: 'error', error: '请输入有效的 6 位房间码' });
        return;
      }
      const room = rooms.get(code);
      if (!room) {
        sendJson(ws, { type: 'error', error: `房间 ${code} 不存在或已解散` });
        return;
      }
      if (room.status !== 'waiting') {
        sendJson(ws, { type: 'error', error: '该房间对局已开始，无法新加入' });
        return;
      }

      detachSocketFromCurrentRoom(ws, true);
      const freeSide = !room.players.p2 ? 'p2' : !room.players.p1 ? 'p1' : null;
      if (!freeSide) {
        sendJson(ws, { type: 'error', error: '房间已满（2/2）' });
        return;
      }

      const nickname = sanitizeNickname(msg.nickname, freeSide === 'p2' ? '挑战者' : '房主');
      const token = generateToken();
      room.lastActivityAt = nowFn();
      room.players[freeSide] = {
        side: freeSide,
        nickname,
        token,
        ws,
        ready: false,
        connected: true,
        disconnectedAt: null,
        lastAimAt: 0,
        lastEmoteAt: 0,
        rematchRequested: false,
      };
      socketToSeat.set(ws, { roomCode: code, side: freeSide });

      const info = serializeRoomInfo(room);
      sendJson(ws, {
        type: 'room_joined',
        roomCode: code,
        side: freeSide,
        token,
        room: info,
      });
      broadcastRoomUpdate(room);
      return;
    }

    if (msg.type === 'reconnect') {
      const code = normalizeRoomCode(msg.roomCode);
      const token = typeof msg.token === 'string' ? msg.token : '';
      const room = rooms.get(code);
      if (!room || !token) {
        sendJson(ws, { type: 'reconnect_failed', error: '房间已失效或凭证无效' });
        return;
      }
      const seat =
        room.players.p1?.token === token
          ? room.players.p1
          : room.players.p2?.token === token
            ? room.players.p2
            : null;
      if (!seat) {
        sendJson(ws, { type: 'reconnect_failed', error: '重连身份校验失败' });
        return;
      }

      detachSocketFromCurrentRoom(ws, true);
      // Cleanly replace old socket if still lingering
      if (seat.ws && seat.ws !== ws) {
        socketToSeat.delete(seat.ws);
        try { seat.ws.close(4001, 'Replaced by reconnected session'); } catch {}
      }
      seat.ws = ws;
      seat.connected = true;
      seat.disconnectedAt = null;
      room.lastActivityAt = nowFn();
      socketToSeat.set(ws, { roomCode: code, side: seat.side });

      const info = serializeRoomInfo(room);
      sendJson(ws, {
        type: 'room_joined',
        roomCode: code,
        side: seat.side,
        token: seat.token,
        reconnected: true,
        room: info,
      });
      broadcastRoomUpdate(room);
      if (room.state) {
        sendRedactedStateToSeat(room, seat.side, [], { reconnected: true });
      }
      return;
    }

    // All remaining messages require an active room binding
    const binding = socketToSeat.get(ws);
    if (!binding) {
      sendJson(ws, { type: 'error', error: '尚未加入任何房间' });
      return;
    }
    const room = rooms.get(binding.roomCode);
    if (!room) {
      socketToSeat.delete(ws);
      sendJson(ws, { type: 'error', error: '房间已关闭' });
      return;
    }
    const seat = room.players[binding.side];
    if (!seat) return;
    room.lastActivityAt = nowFn();

    switch (msg.type) {
      case 'leave_room': {
        detachSocketFromCurrentRoom(ws, true);
        sendJson(ws, { type: 'room_left' });
        return;
      }

      case 'set_ready': {
        if (room.status !== 'waiting') return;
        seat.ready = !!msg.ready;
        broadcastRoomUpdate(room);
        if (
          room.players.p1?.connected &&
          room.players.p2?.connected &&
          room.players.p1.ready &&
          room.players.p2.ready
        ) {
          startMatch(room, room.nextStarter);
        }
        return;
      }

      case 'cmd': {
        if (room.status !== 'playing' || !room.state) {
          sendJson(ws, { type: 'cmd_error', error: '当前不在对局中' });
          return;
        }
        const rawCmd = msg.cmd && typeof msg.cmd === 'object' ? msg.cmd : {};
        // Always enforce authoritative side from socket seat — NEVER trust client cmd.side!
        const res = applyCommand(room.state, { ...rawCmd, side: seat.side });
        if (!res.ok) {
          sendJson(ws, { type: 'cmd_error', error: res.error || '操作无效' });
          return;
        }

        if (rawCmd.type === 'shoot' || rawCmd.type === 'end_turn' || rawCmd.type === 'play_card') {
          clearOpponentAim(room, seat.side);
        }

        const events = res.events || [];

        if (room.state.phase === 'simulating') {
          runAndBroadcastSimReplay(room, events);
          return;
        }

        const hsSec = computeHitstopSeconds(events, false) * hitstopScale;
        if (room.state.phase === 'gameover') {
          clearReplayGuard(room);
          room.status = 'finished';
        }

        broadcastRedactedState(room, events, hsSec > 0 ? { hitstopMs: Math.round(hsSec * 1000) } : {});
        if (room.status === 'finished') {
          broadcastRoomUpdate(room);
        }
        return;
      }

      case 'replay_done': {
        if (room.replayGuard && msg.replayId === room.replayGuard.replayId) {
          room.replayGuard.acked.add(seat.side);
          const allAcked = ['p1', 'p2'].every((s) => {
            const p = room.players[s];
            return !p || !p.connected || room.replayGuard.acked.has(s);
          });
          if (allAcked) {
            clearReplayGuard(room);
          }
        }
        return;
      }

      case 'aim_preview': {
        if (room.status !== 'playing' || !room.state) return;
        if (room.state.turn !== seat.side || room.state.phase !== 'aiming') return;
        const now = nowFn();
        if (now - seat.lastAimAt < aimMinIntervalMs) return;
        seat.lastAimAt = now;

        const oppSide = seat.side === 'p1' ? 'p2' : 'p1';
        const opp = room.players[oppSide];
        if (!opp || !opp.connected || !opp.ws) return;

        const a = msg.aim;
        if (!a || !a.active) {
          sendJson(opp.ws, { type: 'peer_aim', aim: null });
          return;
        }
        if (!Number.isFinite(a.angle)) return;
        sendJson(opp.ws, {
          type: 'peer_aim',
          aim: {
            active: true,
            side: seat.side,
            angle: a.angle,
            power: Number.isFinite(a.power) ? Math.max(0, Math.min(1, a.power)) : 0.08,
            locked: !!a.locked,
            ghostDist: Number.isFinite(a.ghostDist) ? Math.max(20, Math.min(900, a.ghostDist)) : 220,
          },
        });
        return;
      }

      case 'emote': {
        const emoteId = typeof msg.emoteId === 'string' ? msg.emoteId : '';
        if (!VALID_EMOTE_IDS.has(emoteId)) return;
        const now = nowFn();
        if (now - seat.lastEmoteAt < emoteCooldownMs) return;
        seat.lastEmoteAt = now;

        const emoteObj = EMOTES.find(e => e.id === emoteId);
        const payload = {
          type: 'emote',
          side: seat.side,
          nickname: seat.nickname,
          emoteId,
          label: emoteObj.label,
        };
        for (const s of ['p1', 'p2']) {
          const p = room.players[s];
          if (p && p.connected && p.ws) sendJson(p.ws, payload);
        }
        return;
      }

      case 'forfeit': {
        if (room.status !== 'playing' || !room.state || room.state.phase === 'gameover') return;
        clearReplayGuard(room);
        const events = [];
        forfeitGame(room.state, events, seat.side, `${seat.nickname} 主动认输，对手获胜！`);
        room.status = 'finished';
        broadcastRedactedState(room, events);
        broadcastRoomUpdate(room);
        return;
      }

      case 'claim_disconnect_win': {
        if (room.status !== 'playing' || !room.state || room.state.phase === 'gameover') return;
        const oppSide = seat.side === 'p1' ? 'p2' : 'p1';
        const opp = room.players[oppSide];
        if (!opp || opp.connected || !opp.disconnectedAt) {
          sendJson(ws, { type: 'cmd_error', error: '对手当前在线，无法判负' });
          return;
        }
        const elapsed = nowFn() - opp.disconnectedAt;
        if (elapsed < claimWinAfterMs) {
          sendJson(ws, {
            type: 'cmd_error',
            error: `需等待对手断线满 ${Math.ceil((claimWinAfterMs - elapsed) / 1000)} 秒后方可判胜`,
          });
          return;
        }
        clearReplayGuard(room);
        const events = [];
        forfeitGame(room.state, events, oppSide, `${opp.nickname} 断线超时未归，${seat.nickname} 获胜！`);
        room.status = 'finished';
        broadcastRedactedState(room, events);
        broadcastRoomUpdate(room);
        return;
      }

      case 'request_rematch': {
        if (room.status !== 'finished') return;
        if (!room.players.p1?.connected || !room.players.p2?.connected) {
          sendJson(ws, { type: 'cmd_error', error: '对方已离开房间，无法再来一局' });
          return;
        }
        seat.rematchRequested = true;
        if (room.players.p1.rematchRequested && room.players.p2.rematchRequested) {
          // Fairly alternate break starter on rematch!
          room.nextStarter = room.nextStarter === 'p1' ? 'p2' : 'p1';
          startMatch(room, room.nextStarter);
        } else {
          broadcastRoomUpdate(room);
        }
        return;
      }
    }
  }

  function handleDisconnect(ws) {
    detachSocketFromCurrentRoom(ws, false);
  }

  // Periodic sweep: disconnect grace timeout, countdown updates & idle room GC
  const cleanupTimer = setInterval(() => {
    const now = nowFn();
    for (const [code, room] of rooms.entries()) {
      const p1 = room.players.p1;
      const p2 = room.players.p2;
      const anyConnected = !!(p1?.connected || p2?.connected);

      // 1. Check playing match disconnect grace expiry & refresh UI countdown
      if (room.status === 'playing' && room.state && room.state.phase !== 'gameover') {
        let forfeited = false;
        let shouldRefresh = false;
        for (const side of ['p1', 'p2']) {
          const seat = room.players[side];
          if (seat && !seat.connected && seat.disconnectedAt) {
            const elapsed = now - seat.disconnectedAt;
            if (elapsed >= disconnectGraceMs) {
              clearReplayGuard(room);
              const events = [];
              const other = room.players[side === 'p1' ? 'p2' : 'p1'];
              forfeitGame(
                room.state,
                events,
                side,
                `${seat.nickname} 断线超过 ${Math.round(disconnectGraceMs / 1000)} 秒未重连，${other?.nickname || '对手'} 获胜！`
              );
              room.status = 'finished';
              broadcastRedactedState(room, events);
              broadcastRoomUpdate(room);
              forfeited = true;
              break;
            } else {
              shouldRefresh = true;
            }
          }
        }
        if (!forfeited && shouldRefresh && anyConnected) {
          broadcastRoomUpdate(room);
        }
      }

      // 2. Waiting room disconnected seat cleanup after grace period
      if (room.status === 'waiting') {
        let changed = false;
        for (const side of ['p1', 'p2']) {
          const seat = room.players[side];
          if (seat && !seat.connected && seat.disconnectedAt && now - seat.disconnectedAt >= disconnectGraceMs) {
            room.players[side] = null;
            changed = true;
          }
        }
        if (changed) {
          if (!room.players.p1 && !room.players.p2) {
            destroyRoom(code);
            continue;
          }
          broadcastRoomUpdate(room);
        }
      }

      // 3. Garbage collect completely empty or long-abandoned rooms
      if (!anyConnected && now - room.lastActivityAt >= Math.max(disconnectGraceMs, idleRoomTtlMs)) {
        destroyRoom(code);
      } else if (!p1 && !p2) {
        destroyRoom(code);
      }
    }
  }, cleanupIntervalMs);

  // Prevent cleanup timer from keeping short-lived Node processes alive unnecessarily if unref'd on shutdown
  if (cleanupTimer.unref) cleanupTimer.unref();

  return {
    handleMessage,
    handleDisconnect,
    getStats() {
      return {
        rooms: rooms.size,
        activeSockets: socketToSeat.size,
      };
    },
    getRoomDebug(code) {
      return rooms.get(code) || null;
    },
    shutdown() {
      clearInterval(cleanupTimer);
      for (const code of [...rooms.keys()]) {
        destroyRoom(code);
      }
    },
  };
}
