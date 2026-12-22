import test from 'node:test';
import assert from 'node:assert/strict';
import { CONST } from '../src/engine/constants.js';
import { getAllPockets, getCueBall, getEightBall, getGoldBall, getPlayBounds, getStandardPockets, isMatchPoint, isOpenTable } from '../src/engine/cards.js';
import { computeSafeEjectVector } from '../src/engine/helpers.js';
import { applyCommand, createGame, forfeitGame, getCardPlayBlockReason, runSimulationToRest, stepSimulationTick } from '../src/engine/engine.js';
import { redactStateForViewer } from '../src/engine/redact.js';
import { createBall3DTracker } from '../src/client/render/ball-3d.js';

function clearTableExcept(state, keepIds) {
  const keep = new Set(keepIds);
  for (const b of state.balls) {
    if (!keep.has(b.id)) {
      b.pocketed = true;
      b.vx = 0;
      b.vy = 0;
    }
  }
}

function readyAiming(state) {
  state.phase = 'aiming';
  state.ballInHand = false;
  state.kitchenOnlyPlacement = false;
}

test('1. Open Table, Break Kitchen Placement & Opening Hand Guarantee', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { state } = createGame({ mode: 'pve', seed });
    assert.equal(isOpenTable(state), true);
    assert.equal(state.phase, 'placing', 'Turn 1 starts in opening break kitchen placement');
    assert.equal(state.kitchenOnlyPlacement, true);

    const p1Hand = state.sides.p1.hand;
    const playableNow = p1Hand.filter(cid => getCardPlayBlockReason(state, 'p1', cid) === null);
    assert.ok(playableNow.length >= 2, `seed ${seed} should have >=2 playable cards on Turn 1 Open Table`);
    assert.equal(getCardPlayBlockReason(state, 'p1', 'airdrop_balls'), '定花色后可用');
    assert.equal(getCardPlayBlockReason(state, 'p1', 'secret_swap'), '定花色后可用');
  }

  // Kitchen enforcement: placing right of baulk line fails; left of baulk line succeeds!
  const { state } = createGame({ mode: 'pvp', seed: 12 });
  const b = getPlayBounds(state);
  const badRight = applyCommand(state, { type: 'place_cue', side: 'p1', x: b.left + b.width * 0.45, y: CONST.TABLE_CY });
  assert.equal(badRight.ok, false, 'Cannot place break cue ball past the baulk line');
  const okLeft = applyCommand(state, { type: 'place_cue', side: 'p1', x: b.left + b.width * 0.2, y: CONST.TABLE_CY - 40 });
  assert.equal(okLeft.ok, true, 'Placing break cue ball inside left kitchen succeeds');
  assert.equal(state.phase, 'aiming');
});

test('2. Break shot keeps Open Table; post-break legal colored pocket assigns factions', () => {
  const { state } = createGame({ mode: 'pvp', seed: 42 });
  readyAiming(state);
  clearTableExcept(state, [0, 1, 9, 8]);
  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b9 = state.balls.find(b => b.id === 9);
  const p2Pocket = getStandardPockets(state)[2]; // Top-Right

  b1.x = p2Pocket.x - 36;
  b1.y = p2Pocket.y + 36;
  cue.x = b1.x - 56;
  cue.y = b1.y + 56;
  b9.x = 300;
  b9.y = 350;

  const angle = Math.atan2(b1.y - cue.y, b1.x - cue.x);
  let res = applyCommand(state, { type: 'shoot', side: 'p1', angle, power: 0.52 });
  assert.equal(res.ok, true);
  runSimulationToRest(state);

  assert.equal(b1.pocketed, true);
  assert.equal(isOpenTable(state), true, 'Break shot must NOT assign factions');
  assert.equal(state.shotsRemaining, 1, 'Pocketing ball on break keeps turn');

  const p3Pocket = getStandardPockets(state)[3]; // Bottom-Left
  b9.x = p3Pocket.x + 36;
  b9.y = p3Pocket.y - 36;
  cue.x = b9.x + 56;
  cue.y = b9.y - 56;
  const angle2 = Math.atan2(b9.y - cue.y, b9.x - cue.x);
  res = applyCommand(state, { type: 'shoot', side: 'p1', angle: angle2, power: 0.52 });
  assert.equal(res.ok, true);
  runSimulationToRest(state);

  assert.equal(b9.pocketed, true);
  assert.equal(state.sides.p1.faction, 'stripe');
  assert.equal(state.sides.p2.faction, 'solid');
});

test('3. Black 8 Unsealed Shield bounces back to center on non-match-point & wins on match-point', () => {
  const { state } = createGame({ mode: 'pvp', seed: 101 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.totalShots = 2;
  clearTableExcept(state, [0, 1, 8]);

  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b8 = getEightBall(state);
  const p2Pocket = getStandardPockets(state)[2];

  b1.x = 220; b1.y = 380;
  b8.x = p2Pocket.x - 36; b8.y = p2Pocket.y + 36;
  cue.x = b8.x - 52; cue.y = b8.y + 52;

  applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(b8.y - cue.y, b8.x - cue.x), power: 0.52 });
  const sim1 = runSimulationToRest(state);

  assert.notEqual(state.phase, 'gameover', 'Non-match-point Black 8 must trigger shield, NOT instant loss!');
  assert.equal(b8.pocketed, false, 'Black 8 should be respotted on table');
  assert.equal(state.pendingFreeBallForOpponent, true, 'Shield bounce counts as foul granting free ball');
  assert.ok(sim1.events.some(e => e.type === 'eight_shield_bounce'));

  b1.pocketed = true;
  state.shotsRemaining = 1;
  state.pendingFreeBallForOpponent = false;
  b8.x = p2Pocket.x - 36; b8.y = p2Pocket.y + 36;
  cue.x = b8.x - 52; cue.y = b8.y + 52;

  applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(b8.y - cue.y, b8.x - cue.x), power: 0.52 });
  runSimulationToRest(state);
  assert.equal(state.phase, 'gameover');
  assert.equal(state.winner, 'p1');
});

test('4. Bold 2D Spin Physics: Follow/Draw, Strong Sidespin Rail Kick & Dramatic Banana Massé', () => {
  // 4a. High vs Low Spin shooting diagonally into Top-Right pocket
  const runFollowDraw = (spinY) => {
    const { state } = createGame({ mode: 'pvp', seed: 7 });
    readyAiming(state);
    clearTableExcept(state, [0, 1]);
    const cue = getCueBall(state);
    const b1 = state.balls.find(b => b.id === 1);
    const topRight = getStandardPockets(state)[2];
    cue.x = 620; cue.y = 404;
    b1.x = 770; b1.y = 254;
    const ang = Math.atan2(topRight.y - cue.y, topRight.x - cue.x);
    applyCommand(state, { type: 'shoot', side: 'p1', angle: ang, power: 0.52, spinX: 0, spinY, elevation: 0 });
    runSimulationToRest(state);
    return { x: cue.x, y: cue.y, scratched: state.pendingFreeBallForOpponent };
  };
  const resDraw = runFollowDraw(-0.95);
  const resStun = runFollowDraw(0);
  const resFollow = runFollowDraw(0.95);
  assert.equal(resDraw.scratched, false);
  assert.ok(resDraw.x < resStun.x - 95, `Draw (${resDraw.x.toFixed(1)}) should pull strongly behind stun (${resStun.x.toFixed(1)})`);
  assert.ok(resFollow.scratched || resFollow.x > resStun.x + 95, `Follow (${resFollow.x.toFixed(1)}) should roll strongly ahead of stun (${resStun.x.toFixed(1)})`);

  // 4b. Bold Sidespin Cushion English on Top Rail
  const runRailSpin = (spinX) => {
    const { state } = createGame({ mode: 'pvp', seed: 8 });
    readyAiming(state);
    clearTableExcept(state, [0]);
    const cue = getCueBall(state);
    cue.x = 420; cue.y = 220;
    applyCommand(state, { type: 'shoot', side: 'p1', angle: -Math.PI / 2, power: 0.48, spinX, spinY: 0, elevation: 0 });
    runSimulationToRest(state);
    return cue.x;
  };
  const xLeftEng = runRailSpin(-0.95);
  const xRightEng = runRailSpin(0.95);
  assert.ok(xRightEng > xLeftEng + 120, `Bold English should create unmistakable rail angle separation (${xLeftEng.toFixed(1)} vs ${xRightEng.toFixed(1)})`);

  // 4c. Dramatic Banana Massé Curve (Right-Handed Han 2005):
  //     Shooting RIGHT (angle = 0) with RIGHT English (spinX > 0) MUST curve RIGHT (larger canvas +y)!
  //     Shooting RIGHT (angle = 0) with LEFT English (spinX < 0) MUST curve LEFT (smaller canvas -y)!
  const runMassePeak = (spinX) => {
    const { state } = createGame({ mode: 'pvp', seed: 9 });
    readyAiming(state);
    clearTableExcept(state, [0]);
    const cue = getCueBall(state);
    cue.x = 220; cue.y = 280;
    applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.52, spinX, spinY: 0, elevation: 60 });
    let minY = cue.y;
    let maxY = cue.y;
    for (let t = 0; t < 75 && state.phase === 'simulating'; t++) {
      stepSimulationTick(state);
      if (cue.y < minY) minY = cue.y;
      if (cue.y > maxY) maxY = cue.y;
    }
    return { minY, maxY };
  };
  const curveRight = runMassePeak(0.95); // RIGHT english -> curves RIGHT (+y DOWN in canvas!)
  const curveLeft = runMassePeak(-0.95); // LEFT english -> curves LEFT (-y UP in canvas!)
  assert.ok(curveRight.maxY > 370, `Elevated RIGHT spin must carve dramatic RIGHT banana arc (maxY=${curveRight.maxY.toFixed(1)}, start=280)`);
  assert.ok(curveLeft.minY < 190, `Elevated LEFT spin must carve dramatic LEFT banana arc (minY=${curveLeft.minY.toFixed(1)}, start=280)`);
});

test('5. Portal & Weld Safe Eject NEVER snipes directly toward any opposite pocket', () => {
  const { state } = createGame({ mode: 'pvp', seed: 99 });
  const pockets = getAllPockets(state);

  for (const p of pockets) {
    for (let k = 0; k < 25; k++) {
      const { nx, ny, speed } = computeSafeEjectVector(state, p, 9, 14);
      const ejectAng = Math.atan2(ny, nx);
      assert.ok(speed >= 9 && speed <= 14);
      for (const other of pockets) {
        if (other.uid === p.uid) continue;
        const toOther = Math.atan2(other.y - p.y, other.x - p.x);
        let diff = Math.abs(ejectAng - toOther) % (Math.PI * 2);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        assert.ok(
          diff >= CONST.SAFE_EJECT_GUARD_RAD - 0.01,
          `Pocket ${p.uid} ejected too close (${((diff * 180) / Math.PI).toFixed(1)}°) to ${other.uid}`
        );
      }
    }
  }
});

test('6. Big Shovel triggers ONCE at first impact point along pre-collision direction', () => {
  const { state } = createGame({ mode: 'pvp', seed: 55 });
  readyAiming(state);
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['cue_shovel'];
  clearTableExcept(state, [0, 1, 2, 3]);

  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b2 = state.balls.find(b => b.id === 2);
  const b3 = state.balls.find(b => b.id === 3);

  cue.x = 260; cue.y = 280;
  b1.x = 420; b1.y = 280;
  b2.x = 500; b2.y = 240;
  b3.x = 500; b3.y = 320;

  let res = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 });
  assert.equal(res.ok, true);
  res = applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.65 });
  assert.equal(res.ok, true);
  const sim = runSimulationToRest(state);

  const blasts = sim.events.filter(e => e.type === 'shovel_blast');
  assert.equal(blasts.length, 1, 'Shovel fan must trigger exactly once at first impact');
  assert.ok(blasts[0].hitCount >= 3, `Shovel fan should blast b1, b2, b3 (got ${blasts[0].hitCount})`);
  assert.ok(b2.pocketed || Math.hypot(b2.x - 500, b2.y - 240) > 120, 'b2 inside forward cone should be violently blasted');
  assert.ok(b3.pocketed || Math.hypot(b3.x - 500, b3.y - 320) > 120, 'b3 inside forward cone should be violently blasted');
});

test('7. Neutral Golden Ball (1 cost) rejects pocket-camping & awards +3 mana +2 cards on pocket', () => {
  const { state } = createGame({ mode: 'pvp', seed: 77 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 6;
  state.sides.p1.hand = ['gold_ball'];
  state.totalShots = 1;
  clearTableExcept(state, [0, 1, 8]);

  const cue = getCueBall(state);
  cue.x = 240; cue.y = 280;
  const p2Pocket = getStandardPockets(state)[2];

  // Too close to cue ball must be rejected
  let badCue = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: 290, y: 280 } });
  assert.equal(badCue.ok, false, 'Cannot place Golden Ball right in front of cue ball');

  // Too close to corner pocket (pocket-camping exploit!) MUST be rejected!
  let badPocket = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: p2Pocket.x - 45, y: p2Pocket.y + 45 } });
  assert.equal(badPocket.ok, false, 'Cannot camp Golden Ball right in front of a pocket!');

  // Legal mid-table spot (avoiding Ball 8 at ~712,280) succeeds and costs 1 mana
  let ok = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: 520, y: 280 } });
  assert.equal(ok.ok, true);
  assert.equal(state.sides.p1.mana, 5, 'Golden Ball costs 1 mana');
  const gb = getGoldBall(state);
  assert.ok(gb);

  // Move Golden Ball in front of pocket to test pocketing payout (+3 mana +2 cards + shot right)
  const gx = p2Pocket.x - 36;
  const gy = p2Pocket.y + 36;
  gb.x = gx; gb.y = gy;
  const manaBefore = state.sides.p1.mana;
  const handBefore = state.sides.p1.hand.length;
  cue.x = gx - 55; cue.y = gy + 55;
  applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(gy - cue.y, gx - cue.x), power: 0.52 });
  runSimulationToRest(state);

  assert.equal(gb.pocketed, true);
  assert.equal(state.sides.p1.mana, manaBefore + 3);
  assert.equal(state.sides.p1.hand.length, handBefore + 2);
  assert.equal(state.shotsRemaining, 1, 'Pocketing Golden Ball returns shot right');
  assert.equal(state.pendingFreeBallForOpponent, false, 'Hitting Golden Ball first is never a foul');
});

test('8. Relaxed Overheat (Shots 1-2 FREE; Shot 3 -> +1 mana; Shot 4 -> +1 mana +1 draw)', () => {
  const { state } = createGame({ mode: 'pvp', seed: 123 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.totalShots = 1;
  clearTableExcept(state, [0, 1, 2, 3, 4, 8]);

  const cue = getCueBall(state);
  const p2Pocket = getStandardPockets(state)[2];
  const sinkBall = (ballId) => {
    const b = state.balls.find(x => x.id === ballId);
    b.x = p2Pocket.x - 36; b.y = p2Pocket.y + 36;
    cue.x = b.x - 52; cue.y = b.y + 52;
    applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(b.y - cue.y, b.x - cue.x), power: 0.52 });
    runSimulationToRest(state);
  };

  sinkBall(1);
  assert.equal(state.sides.p2.nextTurnBonusMana, 0);
  assert.equal(state.sides.p2.nextTurnBonusDraw, 0);

  sinkBall(2);
  assert.equal(state.sides.p2.nextTurnBonusMana, 0);
  assert.equal(state.sides.p2.nextTurnBonusDraw, 0);

  sinkBall(3);
  assert.equal(state.sides.p2.nextTurnBonusMana, 1);
  assert.equal(state.sides.p2.nextTurnBonusDraw, 0);

  sinkBall(4);
  assert.equal(state.sides.p2.nextTurnBonusMana, 2);
  assert.equal(state.sides.p2.nextTurnBonusDraw, 1);
});

test('9. Secret Matryoshka triggers on opponent pocketing own ball & Redaction hides private state', () => {
  const { state } = createGame({ mode: 'online', seed: 303 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p2.traps.push({ id: 'secret_matryoshka', owner: 'p2' });
  state.totalShots = 2;

  const p1View = redactStateForViewer(state, 'p1');
  assert.equal(p1View.sides.p2.hand, null);
  assert.equal(p1View.sides.p2.traps[0].id, null);
  assert.equal(p1View.sides.p2.traps[0].revealed, false);

  clearTableExcept(state, [0, 1, 2, 9, 8]);
  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const p2Pocket = getStandardPockets(state)[2];
  b1.x = p2Pocket.x - 36; b1.y = p2Pocket.y + 36;
  cue.x = b1.x - 52; cue.y = b1.y + 52;

  const beforeSolids = state.balls.filter(b => !b.pocketed && b.type === 'object' && b.faction === 'solid').length;
  applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(b1.y - cue.y, b1.x - cue.x), power: 0.52 });
  const sim = runSimulationToRest(state);

  assert.ok(sim.events.some(e => e.type === 'secret_triggered' && e.cardId === 'secret_matryoshka'));
  const afterSolids = state.balls.filter(b => !b.pocketed && b.type === 'object' && b.faction === 'solid').length;
  assert.equal(afterSolids, beforeSolids - 1 + 2, 'Matryoshka secret should spawn 2 extra solid balls');
});

test('10. Mole Hole durability collapses after 2 balls & cleans up orphaned Overpass links', () => {
  const { state } = createGame({ mode: 'pvp', seed: 404 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.totalShots = 2;
  clearTableExcept(state, [0, 1, 2, 8]);

  const hole = { id: 99, x: 520, y: 280, r: CONST.MOLE_HOLE_R, owner: 'p1', usesLeft: 2, maxUses: 2 };
  state.moleHoles.push(hole);
  state.overpasses.push({
    id: 88, entryX: 300, entryY: 160, entryR: CONST.OVERPASS_ENTRY_R,
    exitUid: 'h99', owner: 'p1', usesLeft: 3, maxUses: 3,
  });

  const cue = getCueBall(state);
  const sinkIntoHole = (ballId) => {
    const b = state.balls.find(x => x.id === ballId);
    b.x = 480; b.y = 280;
    cue.x = 420; cue.y = 280;
    applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.42 });
    runSimulationToRest(state);
  };

  sinkIntoHole(1);
  assert.equal(state.moleHoles.length, 1);
  assert.equal(state.moleHoles[0].usesLeft, 1);
  assert.equal(state.overpasses.length, 1);

  sinkIntoHole(2);
  assert.equal(state.moleHoles.length, 0, 'Mole hole must collapse after 2 balls');
  assert.equal(state.overpasses.length, 0, 'Overpass pointing to collapsed mole hole must be cleaned up automatically');
});

test('11. Timid Black 8 lasts 2 rounds, auto-clears on Double Match Point, and is blocked when both sides are on Black 8', () => {
  const { state } = createGame({ mode: 'pvp', seed: 505 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['timid_eight', 'timid_eight'];
  state.totalShots = 2;
  // P2 already cleared all stripes; P1 has only Ball 1 left
  clearTableExcept(state, [0, 1, 8]);

  // Single-sided match point: casting timid_eight succeeds and lasts 2 rounds
  const res1 = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 });
  assert.equal(res1.ok, true);
  assert.equal(state.timidEight.roundsLeft, CONST.TIMID_EIGHT_ROUNDS);
  assert.equal(CONST.TIMID_EIGHT_ROUNDS, 2);

  // P1 sinks their last colored ball (Ball 1) -> BOTH sides now on Black 8 Match Point!
  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const p2Pocket = getStandardPockets(state)[2];
  b1.x = p2Pocket.x - 36; b1.y = p2Pocket.y + 36;
  cue.x = b1.x - 52; cue.y = b1.y + 52;
  applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(b1.y - cue.y, b1.x - cue.x), power: 0.52 });
  const sim = runSimulationToRest(state);

  assert.equal(b1.pocketed, true);
  assert.equal(state.timidEight, null, 'Timid Black 8 must auto-clear the moment both players enter Black 8 Match Point');
  assert.ok(sim.events.some(e => e.type === 'banner' && e.text.includes('胆小黑 8')));

  // Casting a second timid_eight while both players are on Black 8 must be blocked!
  assert.equal(getCardPlayBlockReason(state, 'p1', 'timid_eight'), '双方均在黑8赛点');
  const res2 = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 });
  assert.equal(res2.ok, false);
});

test('12. Ball3DTracker handles dynamically spawned Gold Ball rendered during Hit-Stop before update()', () => {
  const { state } = createGame({ mode: 'pvp', seed: 606 });
  readyAiming(state);
  state.sides.p1.mana = 6;
  state.sides.p1.hand = ['gold_ball'];

  const tracker = createBall3DTracker();
  tracker.update(state, 1 / 60); // Initial rack tracked

  // Spawn Golden Ball while simulation/update is frozen during card splash
  const res = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: 520, y: 280 } });
  assert.equal(res.ok, true);
  const gb = getGoldBall(state);
  assert.ok(gb);

  // Simulate frame rendered during freezeSim (calls getQuat BEFORE tracker.update ever saw gb.id!)
  const q = tracker.getQuat(gb);
  assert.equal(q.length, 4);

  // Simulate unfreeze: tracker.update() runs on stationary newly-spawned gold ball -> MUST NOT throw!
  assert.doesNotThrow(() => {
    tracker.update(state, 1 / 60);
    gb.x += 5;
    tracker.update(state, 1 / 60);
  });
});

test('13. Blind Box redacted view hides ball identities yet preserves Match-Point & card-play checks', () => {
  const { state } = createGame({ mode: 'online', seed: 707 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['blind_box', 'paint_bomb', 'timid_eight'];
  state.totalShots = 2;

  const castRes = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 });
  assert.equal(castRes.ok, true);

  const view = redactStateForViewer(state, 'p1');
  const maskedBalls = view.balls.filter(b => !b.pocketed && b.type === 'masked');
  assert.equal(maskedBalls.length, 15, 'All 15 non-cue balls must be strictly masked in redacted view');
  for (const mb of maskedBalls) {
    assert.equal(mb.num, 0);
    assert.equal(mb.faction, null);
  }

  // Must NOT falsely claim Match Point or block paint_bomb / timid_eight!
  assert.equal(view.sides.p1.remainingOwnCount, 7);
  assert.equal(view.sides.p2.remainingOwnCount, 7);
  assert.equal(view.eightBallPocketed, false);
  assert.equal(isMatchPoint(view, 'p1'), false);
  assert.equal(isMatchPoint(view, 'p2'), false);
  assert.equal(getCardPlayBlockReason(view, 'p1', 'paint_bomb'), null);
  assert.equal(getCardPlayBlockReason(view, 'p1', 'timid_eight'), null);
});

test('14. Alternating startingSide, forfeitGame, and NaN network input sanitization', () => {
  const { state } = createGame({ mode: 'online', seed: 808, startingSide: 'p2', playerNames: { p1: '甲', p2: '乙' } });
  assert.equal(state.turn, 'p2');
  assert.equal(state.startingSide, 'p2');

  // Reject NaN coordinates on place_cue
  const badPlace = applyCommand(state, { type: 'place_cue', side: 'p2', x: NaN, y: 280 });
  assert.equal(badPlace.ok, false);

  // Legal place & reject NaN angle on shoot
  const b = getPlayBounds(state);
  assert.equal(applyCommand(state, { type: 'place_cue', side: 'p2', x: b.left + b.width * 0.25, y: CONST.TABLE_CY }).ok, true);
  const badShot = applyCommand(state, { type: 'shoot', side: 'p2', angle: NaN, power: 0.5 });
  assert.equal(badShot.ok, false);

  // Forfeit ends match cleanly with winner = opponent
  const events = [];
  const fRes = forfeitGame(state, events, 'p2', '乙主动认输');
  assert.equal(fRes.ok, true);
  assert.equal(state.phase, 'gameover');
  assert.equal(state.winner, 'p1');
  assert.ok(events.some(e => e.type === 'game_over' && e.winner === 'p1'));
});
