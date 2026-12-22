// End-to-End Authoritative Online Server Integration Tests (Node HTTP + Dual WebSocket Clients)
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createAppServer } from '../src/server/index.js';
import { ROOM_CODE_ALPHABET } from '../src/server/protocol.js';
import { CONST } from '../src/engine/constants.js';
import { getPlayBounds } from '../src/engine/cards.js';

class TestWsClient {
  constructor(url) {
    this.url = url;
    this.messages = [];
    this.waiters = [];
    this.ws = null;
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.once('open', resolve);
      ws.once('error', reject);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        this.messages.push(msg);
        for (let i = this.waiters.length - 1; i >= 0; i--) {
          const w = this.waiters[i];
          if (w.predicate(msg)) {
            clearTimeout(w.timer);
            this.waiters.splice(i, 1);
            w.resolve(msg);
          }
        }
      });
    });
  }

  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }

  waitFor(predicate, timeoutMs = 4000, label = 'message') {
    const existingIdx = this.messages.findIndex(predicate);
    if (existingIdx !== -1) {
      const [found] = this.messages.splice(existingIdx, 1);
      return Promise.resolve(found);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(entry);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error(`Timeout waiting for ${label} (${timeoutMs}ms)`));
      }, timeoutMs);
      const entry = {
        predicate: (msg) => {
          if (!predicate(msg)) return false;
          const idx = this.messages.indexOf(msg);
          if (idx !== -1) this.messages.splice(idx, 1);
          return true;
        },
        resolve,
        timer,
      };
      this.waiters.push(entry);
    });
  }

  drain(predicate = null) {
    if (!predicate) {
      const all = this.messages.splice(0);
      return all;
    }
    const matched = [];
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (predicate(this.messages[i])) {
        matched.unshift(this.messages.splice(i, 1)[0]);
      }
    }
    return matched;
  }

  async close() {
    if (!this.ws) return;
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise((resolve) => {
      this.ws.once('close', resolve);
      this.ws.close();
    });
  }
}

async function startTestServer(roomManagerOptions = {}) {
  let seedSeq = 1001;
  const app = createAppServer({
    heartbeatIntervalMs: 60_000,
    roomManagerOptions: {
      seedFactory: () => seedSeq++,
      ...roomManagerOptions,
    },
  });
  const addr = await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
  return { app, baseUrl, wsUrl };
}

test('S1. Health check, room create/join, ready auto-start & strict per-viewer privacy redaction', async () => {
  const { app, baseUrl, wsUrl } = await startTestServer();
  const c1 = new TestWsClient(wsUrl);
  const c2 = new TestWsClient(wsUrl);
  try {
    // 1. /health probe
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.service, 'crazy-eight-pool');

    // 2. P1 creates room -> readable 6-char room code without 0/O/1/I
    await c1.connect();
    await c2.connect();
    c1.send({ type: 'create_room', nickname: '球王老张' });
    const joined1 = await c1.waitFor(m => m.type === 'room_joined', 3000, 'p1 room_joined');
    assert.equal(joined1.side, 'p1');
    assert.equal(joined1.roomCode.length, 6);
    assert.ok(joined1.token && joined1.token.length >= 16);
    for (const ch of joined1.roomCode) {
      assert.ok(ROOM_CODE_ALPHABET.includes(ch), `Room code char ${ch} must be unambiguous`);
    }

    // 3. P2 joins by pasting full invite URL!
    c2.send({ type: 'join_room', roomCode: `https://demo.trycloudflare.com/?room=${joined1.roomCode}`, nickname: '杆法小李' });
    const joined2 = await c2.waitFor(m => m.type === 'room_joined', 3000, 'p2 room_joined');
    assert.equal(joined2.side, 'p2');
    assert.equal(joined2.roomCode, joined1.roomCode);

    // 4. Both ready -> match auto-starts
    c1.send({ type: 'set_ready', ready: true });
    c2.send({ type: 'set_ready', ready: true });
    const [start1, start2] = await Promise.all([
      c1.waitFor(m => m.type === 'match_started', 3000, 'p1 match_started'),
      c2.waitFor(m => m.type === 'match_started', 3000, 'p2 match_started'),
    ]);
    assert.equal(start1.startingSide, 'p1');
    assert.equal(start2.startingSide, 'p1');

    const [st1, st2] = await Promise.all([
      c1.waitFor(m => m.type === 'state', 3000, 'p1 initial state'),
      c2.waitFor(m => m.type === 'state', 3000, 'p2 initial state'),
    ]);

    // 5. Strict privacy assertions
    assert.ok(Array.isArray(st1.state.sides.p1.hand) && st1.state.sides.p1.hand.length >= 4);
    assert.equal(st1.state.sides.p2.hand, null, 'P1 must NEVER receive P2 hand');
    assert.ok(Array.isArray(st2.state.sides.p2.hand) && st2.state.sides.p2.hand.length >= 4);
    assert.equal(st2.state.sides.p1.hand, null, 'P2 must NEVER receive P1 hand');
    assert.equal(st1.state.playerNames.p1, '球王老张');
    assert.equal(st1.state.playerNames.p2, '杆法小李');

    // 6. P1 plays a secret -> P2 sees revealed:false & id:null
    const secIdx = st1.state.sides.p1.hand.findIndex(cid => cid.startsWith('secret_'));
    assert.ok(secIdx !== -1, 'Opening hand guarantee provides a playable secret');
    c1.send({ type: 'cmd', cmd: { type: 'play_card', handIndex: secIdx } });
    const [afterSec1, afterSec2] = await Promise.all([
      c1.waitFor(m => m.type === 'state' && m.state.sides.p1.traps.length === 1, 3000, 'p1 secret state'),
      c2.waitFor(m => m.type === 'state' && m.state.sides.p1.traps.length === 1, 3000, 'p2 secret state'),
    ]);
    assert.equal(afterSec1.state.sides.p1.traps[0].revealed, true);
    assert.ok(afterSec1.state.sides.p1.traps[0].id);
    assert.equal(afterSec2.state.sides.p1.traps[0].revealed, false);
    assert.equal(afterSec2.state.sides.p1.traps[0].id, null, 'P2 must NEVER see P1 secret id');
  } finally {
    await c1.close();
    await c2.close();
    await app.close();
  }
});

test('S2. Authoritative shoot, 25Hz frames, 12Hz aim preview, emotes & unauthorized/NaN rejection', async () => {
  const { app, wsUrl } = await startTestServer({ hitstopScale: 0.2 });
  const c1 = new TestWsClient(wsUrl);
  const c2 = new TestWsClient(wsUrl);
  try {
    await c1.connect();
    await c2.connect();
    c1.send({ type: 'create_room', nickname: 'P1' });
    const j1 = await c1.waitFor(m => m.type === 'room_joined');
    c2.send({ type: 'join_room', roomCode: j1.roomCode, nickname: 'P2' });
    await c2.waitFor(m => m.type === 'room_joined');
    c1.send({ type: 'set_ready', ready: true });
    c2.send({ type: 'set_ready', ready: true });
    const init1 = await c1.waitFor(m => m.type === 'state');
    await c2.waitFor(m => m.type === 'state');

    // Out-of-turn command by P2 must be rejected even if P2 tries to spoof side:'p1'!
    c2.send({ type: 'cmd', cmd: { type: 'place_cue', side: 'p1', x: 250, y: 280 } });
    const err2 = await c2.waitFor(m => m.type === 'cmd_error', 2000, 'spoofed side rejection');
    assert.ok(err2.error);

    // NaN coordinate by P1 must be rejected cleanly
    c1.send({ type: 'cmd', cmd: { type: 'place_cue', x: NaN, y: 280 } });
    const nanErr = await c1.waitFor(m => m.type === 'cmd_error', 2000, 'NaN rejection');
    assert.ok(nanErr.error);

    // Legal cue placement by P1
    const b = getPlayBounds(init1.state);
    c1.send({ type: 'cmd', cmd: { type: 'place_cue', x: b.left + b.width * 0.25, y: CONST.TABLE_CY } });
    await c1.waitFor(m => m.type === 'state' && m.state.phase === 'aiming', 2000);
    await c2.waitFor(m => m.type === 'state' && m.state.phase === 'aiming', 2000);

    // 12Hz live aim preview forwarded to P2
    c1.send({ type: 'aim_preview', aim: { active: true, angle: 0.12, power: 0.65, locked: true, ghostDist: 210 } });
    const peerAim = await c2.waitFor(m => m.type === 'peer_aim' && m.aim && m.aim.locked === true, 2000, 'peer_aim');
    assert.equal(peerAim.aim.side, 'p1');
    assert.ok(Math.abs(peerAim.aim.angle - 0.12) < 1e-6);

    // Quick emote broadcast + cooldown throttle
    c1.send({ type: 'emote', emoteId: 'nice' });
    const em2 = await c2.waitFor(m => m.type === 'emote', 2000, 'emote');
    assert.equal(em2.emoteId, 'nice');
    assert.equal(em2.side, 'p1');
    // Immediate spam emote should be dropped by server cooldown
    c1.send({ type: 'emote', emoteId: 'troll' });

    // Shoot break shot -> receive ONE Server-Precomputed Replay Tape (`sim_replay`) with zero jitter!
    c1.send({ type: 'cmd', cmd: { type: 'shoot', angle: 0, power: 0.55, spinX: 0.3, spinY: 0.2, elevation: 0 } });
    const [rep1, rep2] = await Promise.all([
      c1.waitFor(m => m.type === 'sim_replay', 3000, 'p1 sim_replay'),
      c2.waitFor(m => m.type === 'sim_replay', 3000, 'p2 sim_replay'),
    ]);
    assert.ok(rep1.totalTicks > 10, 'Replay tape must contain simulated physics ticks');
    assert.ok(Array.isArray(rep1.frames) && rep1.frames.length >= 2, 'Replay must include 30Hz keyframes');
    // Keyframe 0 must carry full 7-int ball rows [id, x10, y10, wx100, wy100, wz100, flags]
    assert.equal(rep1.frames[0].b[0].length, 7);
    assert.equal(rep1.endState.totalShots, 1);
    assert.equal(rep2.endState.totalShots, 1);
    // Strict per-viewer privacy inside replay startState & endState
    assert.equal(rep1.endState.sides.p2.hand, null, 'P1 replay endState must NEVER leak P2 hand');
    assert.equal(rep2.endState.sides.p1.hand, null, 'P2 replay endState must NEVER leak P1 hand');

    // Acknowledge replay completion cleanly
    c1.send({ type: 'replay_done', replayId: rep1.replayId });
    c2.send({ type: 'replay_done', replayId: rep2.replayId });
    assert.equal(c2.drain(m => m.type === 'emote' && m.emoteId === 'troll').length, 0, 'Spam emote must be rate-limited');
  } finally {
    await c1.close();
    await c2.close();
    await app.close();
  }
});

test('S3. Replay Tape bundles card splash Hit-Stop metadata, preEvents, Snowball frames & authoritative endState', async () => {
  const { app, wsUrl } = await startTestServer({ hitstopScale: 0.28 });
  const c1 = new TestWsClient(wsUrl);
  const c2 = new TestWsClient(wsUrl);
  try {
    await c1.connect();
    await c2.connect();
    c1.send({ type: 'create_room', nickname: '冰法师' });
    const j1 = await c1.waitFor(m => m.type === 'room_joined');
    c2.send({ type: 'join_room', roomCode: j1.roomCode, nickname: '对手' });
    await c2.waitFor(m => m.type === 'room_joined');
    c1.send({ type: 'set_ready', ready: true });
    c2.send({ type: 'set_ready', ready: true });
    await c1.waitFor(m => m.type === 'state');
    await c2.waitFor(m => m.type === 'state');

    // Inject snowball into P1 hand on authoritative room
    const room = app.roomManager.getRoomDebug(j1.roomCode);
    room.state.phase = 'aiming';
    room.state.ballInHand = false;
    room.state.kitchenOnlyPlacement = false;
    room.state.sides.p1.mana = 10;
    room.state.sides.p1.hand = ['snowball'];

    c1.send({ type: 'cmd', cmd: { type: 'play_card', handIndex: 0, payload: { dirX: 1, dirY: 0 } } });
    const [rep1, rep2] = await Promise.all([
      c1.waitFor(m => m.type === 'sim_replay', 2000, 'p1 snowball replay'),
      c2.waitFor(m => m.type === 'sim_replay', 2000, 'p2 snowball replay'),
    ]);
    assert.equal(rep1.startState.simMode, 'snowball');
    assert.ok(rep1.hitstopMs >= 300, 'Replay must carry Hit-Stop duration for card splash');
    assert.ok(rep1.preEvents.some(e => e.type === 'card_played' && e.cardId === 'snowball'));
    assert.ok(rep1.frames.some(f => Array.isArray(f.sb)), 'Snowball kinematics must be recorded in replay frames');
    assert.equal(rep1.endState.phase, 'aiming', 'Authoritative endState must already be settled');
    assert.equal(rep2.endState.sides.p1.hand, null, 'P2 replay must keep P1 hand strictly redacted');
  } finally {
    await c1.close();
    await c2.close();
    await app.close();
  }
});

test('S4. Disconnect token reconnect, claim-win after grace, and Rematch alternating starter', async () => {
  const { app, wsUrl } = await startTestServer({
    claimWinAfterMs: 120,
    disconnectGraceMs: 5000,
    cleanupIntervalMs: 80,
  });
  const c1 = new TestWsClient(wsUrl);
  const c2 = new TestWsClient(wsUrl);
  const c2Re = new TestWsClient(wsUrl);
  const c2Re2 = new TestWsClient(wsUrl);
  try {
    await c1.connect();
    await c2.connect();
    c1.send({ type: 'create_room', nickname: '房主甲' });
    const j1 = await c1.waitFor(m => m.type === 'room_joined');
    c2.send({ type: 'join_room', roomCode: j1.roomCode, nickname: '好友乙' });
    const j2 = await c2.waitFor(m => m.type === 'room_joined');
    c1.send({ type: 'set_ready', ready: true });
    c2.send({ type: 'set_ready', ready: true });
    await c1.waitFor(m => m.type === 'state');
    const st2Before = await c2.waitFor(m => m.type === 'state');

    // 1. P2 unexpectedly disconnects -> P1 sees P2 offline
    await c2.close();
    const offUpdate = await c1.waitFor(m => m.type === 'room_update' && m.room.players.p2?.connected === false, 2000);
    assert.equal(offUpdate.room.players.p2.connected, false);

    // 2. P2 reconnects with saved roomCode + token -> recovers exact hand!
    await c2Re.connect();
    c2Re.send({ type: 'reconnect', roomCode: j2.roomCode, token: j2.token });
    const rej = await c2Re.waitFor(m => m.type === 'room_joined' && m.reconnected === true, 2000);
    assert.equal(rej.side, 'p2');
    const st2After = await c2Re.waitFor(m => m.type === 'state' && m.reconnected === true, 2000);
    assert.deepEqual(st2After.state.sides.p2.hand, st2Before.state.sides.p2.hand);
    assert.equal(st2After.state.sides.p1.hand, null);

    // 3. P2 drops again and exceeds claimWinAfterMs (120ms) -> P1 claims disconnect victory
    await c2Re.close();
    await c1.waitFor(m => m.type === 'room_update' && m.room.players.p2?.canClaimDisconnectWin === true, 2000);
    c1.send({ type: 'claim_disconnect_win' });
    const overState = await c1.waitFor(m => m.type === 'state' && m.state.phase === 'gameover', 2000);
    assert.equal(overState.state.winner, 'p1');

    // 4. P2 comes back and both request Rematch -> Match #2 alternates starter to P2!
    await c2Re2.connect();
    c2Re2.send({ type: 'reconnect', roomCode: j2.roomCode, token: j2.token });
    await c2Re2.waitFor(m => m.type === 'room_joined', 2000);
    await c2Re2.waitFor(m => m.type === 'state', 2000);

    c1.send({ type: 'request_rematch' });
    await c2Re2.waitFor(m => m.type === 'room_update' && m.room.players.p1?.rematchRequested === true, 2000);
    c2Re2.send({ type: 'request_rematch' });

    const [m2Start1, m2Start2] = await Promise.all([
      c1.waitFor(m => m.type === 'match_started' && m.matchIndex === 2, 3000, 'rematch start p1'),
      c2Re2.waitFor(m => m.type === 'match_started' && m.matchIndex === 2, 3000, 'rematch start p2'),
    ]);
    assert.equal(m2Start1.startingSide, 'p2', 'Match 2 must alternate break starter to P2');
    assert.equal(m2Start2.startingSide, 'p2');
    const m2State = await c2Re2.waitFor(m => m.type === 'state' && m.state.phase === 'placing', 3000);
    assert.equal(m2State.state.turn, 'p2');
    assert.equal(m2State.state.startingSide, 'p2');
  } finally {
    await c1.close();
    await c2.close();
    await c2Re.close();
    await c2Re2.close();
    await app.close();
  }
});

test('S5. M4 Sequential Chaos Lottery packs tick-exact lottery_step events & patches cleanly in sim_replay', async () => {
  const { app, wsUrl } = await startTestServer({ seedFactory: () => 40404 });
  const c1 = new TestWsClient(wsUrl);
  const c2 = new TestWsClient(wsUrl);

  try {
    await Promise.all([c1.connect(), c2.connect()]);
    c1.send({ type: 'create_room', nickname: '乐透房主' });
    const j1 = await c1.waitFor(m => m.type === 'room_joined');
    c2.send({ type: 'join_room', roomCode: j1.roomCode, nickname: '乐透好友' });
    await c2.waitFor(m => m.type === 'room_joined');
    c1.send({ type: 'set_ready', ready: true });
    c2.send({ type: 'set_ready', ready: true });
    await Promise.all([
      c1.waitFor(m => m.type === 'state'),
      c2.waitFor(m => m.type === 'state'),
    ]);

    const room = app.roomManager.getRoomDebug(j1.roomCode);
    room.state.sides.p1.faction = 'solid';
    room.state.sides.p2.faction = 'stripe';
    room.state.sides.p1.mana = 10;
    room.state.sides.p1.hand = ['chaos_lottery'];
    room.state.phase = 'aiming';
    room.state.ballInHand = false;
    room.state.kitchenOnlyPlacement = false;

    c1.send({ type: 'cmd', cmd: { type: 'play_card', handIndex: 0, payload: {} } });
    const [rep1, rep2] = await Promise.all([
      c1.waitFor(m => m.type === 'sim_replay', 3000, 'p1 lottery replay'),
      c2.waitFor(m => m.type === 'sim_replay', 3000, 'p2 lottery replay'),
    ]);

    const lotteryEvs = [];
    for (const item of rep1.timelineEvents) {
      for (const ev of item.evs) {
        if (ev.type === 'lottery_step') lotteryEvs.push(ev);
      }
    }
    assert.ok(lotteryEvs.length >= 1 && lotteryEvs.length <= 5, `Expected 1..5 lottery_step events, got ${lotteryEvs.length}`);
    assert.ok(rep1.patches.length >= lotteryEvs.length - 1, 'Each mid-lottery step must emit a redacted board patch');
    assert.ok(rep1.totalHitstopMs >= rep1.hitstopMs + 1000, 'totalHitstopMs must include per-card lottery_step hit-stops');
    assert.notEqual(rep1.endState.phase, 'simulating', 'Lottery replay must settle cleanly without hitting maxTicks lock');
    assert.equal(rep2.endState.sides.p1.hand, null, 'P2 endState must still hide P1 hand');
  } finally {
    await c1.close();
    await c2.close();
    await app.close();
  }
});
