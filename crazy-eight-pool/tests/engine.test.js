import test from 'node:test';
import assert from 'node:assert/strict';
import { CONST, EMOTES } from '../src/engine/constants.js';
import { CARD_DEFS, CARD_MAP, getAllPockets, getCueBall, getEightBall, getGoldBall, getPlayBounds, getStandardPockets, isMatchPoint, isOpenTable } from '../src/engine/cards.js';
import { computeSafeEjectVector, isLegalCircleSpot } from '../src/engine/helpers.js';
import { applyCommand, createGame, forfeitGame, getCardPlayBlockReason, runSimulationToRest, stepSimulationTick } from '../src/engine/engine.js';
import { redactStateForViewer } from '../src/engine/redact.js';
import { STRIPE_CAP_HALF_ANGLE, computeSphericalCapPolygon, createBall3DTracker } from '../src/client/render/ball-3d.js';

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

test('6. Big Shovel (6-cost) shatters <=3 own balls as legal pots & violently blasts remaining balls', () => {
  const { state } = createGame({ mode: 'pvp', seed: 55 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['cue_shovel'];
  clearTableExcept(state, [0, 1, 2, 3, 4, 9, 8]);

  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b2 = state.balls.find(b => b.id === 2);
  const b3 = state.balls.find(b => b.id === 3);
  const b4 = state.balls.find(b => b.id === 4);
  const b9 = state.balls.find(b => b.id === 9);

  cue.x = 260; cue.y = 280;
  b1.x = 420; b1.y = 280;
  b2.x = 480; b2.y = 240;
  b3.x = 480; b3.y = 320;
  b4.x = 530; b4.y = 280; // 4th own ball should NOT be shattered (cap = 3), should be blasted!
  b9.x = 520; b9.y = 250; // Enemy ball should NOT be shattered, should be violently blasted!

  let res = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 });
  assert.equal(res.ok, true);
  res = applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.65 });
  assert.equal(res.ok, true);
  const sim = runSimulationToRest(state);

  const blasts = sim.events.filter(e => e.type === 'shovel_blast');
  assert.equal(blasts.length, 1, 'Shovel fan must trigger exactly once at first impact');
  assert.equal(blasts[0].shatteredCount, 3, 'Should shatter at most 3 own balls');
  assert.ok(b1.pocketed && b2.pocketed && b3.pocketed, 'Nearest 3 own balls must be shattered as pots');
  assert.ok(b9.pocketed || Math.hypot(b9.x - 520, b9.y - 250) > 150, 'Enemy ball in fan must be violently blasted');
  assert.equal(state.shotsRemaining, 1, 'Shattering own balls counts as pocketing and refunds shot');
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

function polygonArea(pts) {
  if (!pts || pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) * 0.5;
}

test('15. 3D Stripe Ball spherical cap geometry NEVER whitewashes ball at any SO(3) orientation', () => {
  // Exhaustively sweep sphere orientations including the old back-hemisphere wrap bug band (-0.85 < nz < -0.50)
  const unitCircleArea = Math.PI;
  let checked = 0;
  for (let latIdx = -18; latIdx <= 18; latIdx++) {
    const lat = (latIdx / 18) * (Math.PI * 0.5);
    const nz = Math.sin(lat);
    const rxy = Math.cos(lat);
    const lonCount = Math.max(1, Math.round(rxy * 18));
    for (let lonIdx = 0; lonIdx < lonCount; lonIdx++) {
      const lon = (lonIdx / lonCount) * Math.PI * 2;
      const axis = [rxy * Math.cos(lon), rxy * Math.sin(lon), nz];
      const negAxis = [-axis[0], -axis[1], -axis[2]];

      const polyPos = computeSphericalCapPolygon(axis, STRIPE_CAP_HALF_ANGLE, 32);
      const polyNeg = computeSphericalCapPolygon(negAxis, STRIPE_CAP_HALF_ANGLE, 32);

      // Every vertex must stay inside or on the unit disc (radius <= 1.001)
      for (const poly of [polyPos, polyNeg]) {
        if (!poly) continue;
        for (const [px, py] of poly) {
          assert.ok(Math.hypot(px, py) <= 1.005, `Cap vertex (${px},${py}) exceeded unit silhouette`);
        }
      }

      const coveredRatio = (polygonArea(polyPos) + polygonArea(polyNeg)) / unitCircleArea;
      // With capHalfAngle = 0.90 rad (sin=0.783), max coverage when pole faces camera is sin^2(0.90) ≈ 61.4%
      assert.ok(
        coveredRatio < 0.72,
        `Stripe ball white coverage too high (${(coveredRatio * 100).toFixed(1)}%) at nz=${nz.toFixed(3)} — whitewash regression!`
      );
      checked++;
    }
  }
  assert.ok(checked > 300, 'Must sweep hundreds of 3D orientations');

  // Verify the exact old failing orientation nz = -0.70 produces a tiny crescent (< 12% area), NOT 100% white!
  const bugPoly = computeSphericalCapPolygon([0, Math.sqrt(1 - 0.49), -0.70], STRIPE_CAP_HALF_ANGLE, 32);
  const bugRatio = polygonArea(bugPoly) / unitCircleArea;
  assert.ok(bugRatio > 0 && bugRatio < 0.12, `Expected small crescent at nz=-0.70, got ${(bugRatio * 100).toFixed(1)}%`);
});

test('16. M3 Low-Cost Cards: Cue Brake, Ice Table, Wind Gust & Pickpocket (incl. redacted check)', () => {
  // A. Cue Brake stops cue dead on first impact and draws 1 card
  const { state: s1 } = createGame({ mode: 'pvp', seed: 901 });
  readyAiming(s1);
  s1.sides.p1.faction = 'solid';
  s1.sides.p2.faction = 'stripe';
  s1.sides.p1.mana = 10;
  s1.sides.p1.hand = ['cue_brake'];
  clearTableExcept(s1, [0, 1, 8]);
  const cue1 = getCueBall(s1);
  const b1 = s1.balls.find(b => b.id === 1);
  cue1.x = 300; cue1.y = 280;
  b1.x = 420; b1.y = 280;

  assert.equal(applyCommand(s1, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.equal(s1.sides.p1.hand.length, 1, 'Cue Brake should draw 1 card');
  // Shoot with strong topspin (would normally follow far forward!)
  applyCommand(s1, { type: 'shoot', side: 'p1', angle: 0, power: 0.7, spinY: 0.9 });
  const sim1 = runSimulationToRest(s1);
  assert.ok(sim1.events.some(e => e.type === 'cue_brake_stop'), 'Cue Brake must fire on impact');
  assert.ok(cue1.x < 405, `Cue ball should stop near impact (~395), not follow through (got x=${cue1.x})`);

  // B. Ice Table increases roll distance + Wind Gust nudges ball without consuming shot
  const { state: s2 } = createGame({ mode: 'pvp', seed: 902 });
  readyAiming(s2);
  s2.sides.p1.mana = 10;
  s2.sides.p1.hand = ['ice_table', 'wind_gust'];
  clearTableExcept(s2, [0, 1, 8]);
  const bIce = s2.balls.find(b => b.id === 1);
  bIce.x = 500; bIce.y = 280;
  assert.equal(applyCommand(s2, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.equal(s2.iceTableTurnsLeft, 2, 'Ice Table should last 2 turns (caster turn + opponent turn)');
  const gustIdx = s2.sides.p1.hand.indexOf('wind_gust');
  assert.equal(applyCommand(s2, { type: 'play_card', side: 'p1', handIndex: gustIdx, payload: { x: 470, y: 280 } }).ok, true);
  runSimulationToRest(s2);
  assert.ok(bIce.x > 540, `Wind Gust + Ice Table should push ball far right (got x=${bIce.x})`);
  assert.equal(s2.shotsRemaining, 1, 'Wind Gust must not consume shot権');

  // C. Pickpocket steals 1 card from opponent & respects empty hand on redacted view
  const { state: s3 } = createGame({ mode: 'online', seed: 903 });
  readyAiming(s3);
  s3.sides.p1.mana = 10;
  s3.sides.p1.hand = ['pickpocket'];
  s3.sides.p2.hand = ['snowball', 'table_quake'];
  assert.equal(applyCommand(s3, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.equal(s3.sides.p2.hand.length, 1, 'Opponent must lose 1 card');
  assert.equal(s3.sides.p1.hand.length, 1, 'Caster must receive the stolen card');
  assert.ok(['snowball', 'table_quake'].includes(s3.sides.p1.hand[0]));

  s3.sides.p2.hand = [];
  const redacted = redactStateForViewer(s3, 'p1');
  assert.equal(getCardPlayBlockReason(redacted, 'p1', 'pickpocket'), '对手手牌为空');
});

test('17. M3 Terrain & Chaos: Pinball Bumpers, Table Sweep (preserves secrets) & Super Bounce', () => {
  const { state } = createGame({ mode: 'pvp', seed: 904 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['pinball_bumpers', 'pinball_bumpers', 'table_sweep', 'super_bounce'];
  state.sides.p2.traps.push({ id: 'secret_counter', owner: 'p2' });
  state.shrink = { owner: 'p2', roundsLeft: 2 };
  state.timidEight = { owner: 'p2', roundsLeft: 2 };

  // First pinball_bumpers gets countered by opponent's secret_counter; re-add a fresh secret to test table_sweep preserves it
  const validSpots = [{ x: 420, y: 240 }, { x: 600, y: 310 }];
  applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { spots: validSpots } });
  assert.equal(state.bumpers.length, 0);
  state.sides.p2.traps.push({ id: 'secret_weld', owner: 'p2' });

  // Reject pinball bumper too close to pocket (<110px)
  const p0 = getStandardPockets(state)[0];
  const badBump = applyCommand(state, {
    type: 'play_card',
    side: 'p1',
    handIndex: 0,
    payload: { spots: [{ x: p0.x + 55, y: p0.y + 55 }, { x: 600, y: 310 }] },
  });
  assert.equal(badBump.ok, false, 'Must reject bumper placed within 110px of a pocket');

  // Cast pinball_bumpers manually -> spawns 2 bumpers, legal spot check avoids overlapping them
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { spots: validSpots } }).ok, true);
  assert.equal(state.bumpers.length, 2);
  const bp0 = state.bumpers[0];
  assert.equal(isLegalCircleSpot(state, bp0.x, bp0.y, CONST.BALL_R), false, 'Cannot place ball on top of a bumper');

  // Cast table_sweep -> clears bumpers, shrink, timidEight, draws up to 3, preserves opponent secret!
  const beforeHand = state.sides.p1.hand.length;
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.equal(state.bumpers.length, 0);
  assert.equal(state.shrink, null);
  assert.equal(state.timidEight, null);
  assert.equal(state.sides.p2.traps.length, 1, 'Table Sweep must NOT destroy hidden secrets');
  assert.equal(state.sides.p1.hand.length, beforeHand - 1 + 3, 'Clearing 4 effects caps draw at 3');

  // Cast super_bounce -> shoots cleanly & settles without infinite bounce deadlock
  state.sides.p1.mana = 10;
  const sbIdx = state.sides.p1.hand.indexOf('super_bounce');
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: sbIdx }).ok, true);
  assert.equal(state.superBounceTurn, true);
  applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.95 });
  const sim = runSimulationToRest(state, 1000);
  assert.equal(state.phase, 'aiming', 'Super Bounce must settle cleanly without deadlock');
  assert.equal(state.superBounceTurn, false);
  assert.ok(sim.ticks < 900);
});

test('18. M3 Twin Shadow Clones (x2), Magnet Pulse, Table Quake & Gravity Well', () => {
  // A. Shadow Clone splits into 2 phantom cue balls that never cause cue scratch
  const { state: s1 } = createGame({ mode: 'pvp', seed: 905 });
  readyAiming(s1);
  s1.sides.p1.faction = 'solid';
  s1.sides.p2.faction = 'stripe';
  s1.sides.p1.mana = 10;
  s1.sides.p1.hand = ['cue_twin'];
  clearTableExcept(s1, [0, 1, 2, 8]);
  const cue1 = getCueBall(s1);
  const b1 = s1.balls.find(b => b.id === 1);
  cue1.x = 340; cue1.y = 280;
  b1.x = 460; b1.y = 280;
  assert.equal(applyCommand(s1, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  applyCommand(s1, { type: 'shoot', side: 'p1', angle: 0, power: 0.72 });
  const sim1 = runSimulationToRest(s1);
  const spawnEv = sim1.events.find(e => e.type === 'twin_spawn');
  assert.ok(spawnEv && spawnEv.count === 2, 'Shadow Clone must spawn 2 phantom cue balls');
  assert.equal(s1.phantomCues.length, 0, 'Phantom cues must clean up when simulation finishes');

  // B. Magnet Pulse triggers on impact
  const { state: s2 } = createGame({ mode: 'pvp', seed: 906 });
  readyAiming(s2);
  s2.sides.p1.faction = 'solid';
  s2.sides.p2.faction = 'stripe';
  s2.sides.p1.mana = 10;
  s2.sides.p1.hand = ['cue_magnet'];
  clearTableExcept(s2, [0, 1, 2, 8]);
  const cue2 = getCueBall(s2);
  s2.balls.find(b => b.id === 1).x = 420; s2.balls.find(b => b.id === 1).y = 280;
  cue2.x = 340; cue2.y = 280;
  assert.equal(applyCommand(s2, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  applyCommand(s2, { type: 'shoot', side: 'p1', angle: 0, power: 0.6 });
  const sim2 = runSimulationToRest(s2);
  assert.ok(sim2.events.some(e => e.type === 'magnet_pulse'), 'Cue Magnet must trigger pulse on first hit');

  // C. Table Quake & Gravity Well execute cleanly and fire burst
  const { state: s3 } = createGame({ mode: 'pvp', seed: 907 });
  readyAiming(s3);
  s3.sides.p1.mana = 10;
  s3.sides.p1.hand = ['table_quake'];
  const beforeX = s3.balls.find(b => b.id === 1).x;
  assert.equal(applyCommand(s3, { type: 'play_card', side: 'p1', handIndex: 0, payload: { dirX: -100, dirY: 0 } }).ok, true);
  runSimulationToRest(s3);
  assert.ok(s3.balls.find(b => b.id === 1).x < beforeX - 30, 'Table Quake must tilt-roll balls along chosen direction');

  s3.sides.p1.mana = 10;
  s3.sides.p1.hand = ['gravity_well'];
  assert.equal(applyCommand(s3, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: 520, y: 280 } }).ok, true);
  const simGw = runSimulationToRest(s3);
  assert.ok(simGw.events.some(e => e.type === 'gravity_burst'), 'Gravity Well must trigger implosion burst');
});

test('19. 10-Cost Chaos Lottery resolves 5 unique cards SEQUENTIALLY (Hearthstone style) across seeds', () => {
  assert.equal(CARD_DEFS.length, 50, 'M5 card pool must have exactly 50 unique cards');
  assert.equal(EMOTES.length, 8, 'EMOTES must include 8 DaSima quick lines');

  for (let seed = 950; seed < 962; seed++) {
    const { state } = createGame({ mode: 'pvp', seed });
    readyAiming(state);
    state.sides.p1.faction = 'solid';
    state.sides.p2.faction = 'stripe';
    state.sides.p1.mana = 10;
    state.sides.p1.hand = ['chaos_lottery'];

    const res = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 });
    assert.equal(res.ok, true);
    assert.equal(state.phase, 'simulating', 'Chaos Lottery must enter sequential lottery simMode');
    assert.equal(state.simMode, 'lottery');

    const sim = runSimulationToRest(state, 4500);
    const steps = sim.events.filter(e => e.type === 'lottery_step');
    if (state.phase !== 'gameover') {
      assert.equal(steps.length, 5, `Expected 5 sequential lottery_step events, got ${steps.length} (seed ${seed})`);
    } else {
      assert.ok(steps.length >= 1 && steps.length <= 5, 'Early gameover cancels remaining lottery cards');
    }
    const titles = steps.map(s => s.cardId || s.title);
    assert.equal(new Set(titles).size, steps.length, 'Sequential lottery cards must be unique');
    assert.ok(state.phase === 'aiming' || state.phase === 'placing' || state.phase === 'gameover');
  }
});

test('20. Pre-shot non-cue skill triggering Black 8 Shield unlocks end_turn (zero softlock)', () => {
  const { state } = createGame({ mode: 'pvp', seed: 999 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['wind_gust'];
  clearTableExcept(state, [0, 1, 8]);

  // Put Black 8 right next to top-left pocket so wind_gust pushes it in before any cue shot!
  const p0 = getStandardPockets(state)[0];
  const e8 = getEightBall(state);
  e8.x = p0.x + 28;
  e8.y = p0.y + 28;

  const res = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: p0.x + 60, y: p0.y + 60 } });
  assert.equal(res.ok, true);
  const sim = runSimulationToRest(state);
  assert.ok(sim.events.some(e => e.type === 'eight_shield_bounce'), 'Black 8 Shield must trigger');
  assert.equal(state.shotsRemaining, 0);
  assert.equal(state.shotsTakenThisTurn, 0);
  assert.equal(state.pendingFreeBallForOpponent, true);

  // Player MUST be allowed to end turn cleanly instead of softlocking!
  const endRes = applyCommand(state, { type: 'end_turn', side: 'p1' });
  assert.equal(endRes.ok, true, 'end_turn must succeed after pre-shot Black 8 Shield foul');
  assert.equal(state.turn, 'p2');
  assert.equal(state.ballInHand, true);
});

test('21. M4/M5 Pacing: Singleton 50-card deck, Start Mana 4, Comeback Bonus & 2-turn Ice Table', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1001 });
  // Singleton 50-card deck: hand (5 after turn-1 draw) + deck = 50 unique cards
  const allP1Cards = [...state.sides.p1.hand, ...state.sides.p1.deck];
  assert.equal(allP1Cards.length, 50, 'Singleton deck total must equal 50');
  assert.equal(new Set(allP1Cards).size, 50, 'Every card in singleton deck must be unique');
  assert.equal(state.sides.p1.mana, 4, 'Starting mana must be 4');

  // Ice table lasts caster turn + opponent turn
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.hand = ['ice_table'];
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.equal(state.iceTableTurnsLeft, 2);

  // Set P2 trailing by 4 balls (P1 has 2 own balls, P2 has 6 own balls) -> P2 triggers comeback bonus!
  clearTableExcept(state, [0, 1, 2, 8, 9, 10, 11, 12, 13, 14]);
  state.shotsTakenThisTurn = 1;
  state.shotsRemaining = 0;
  const p2HandBefore = state.sides.p2.hand.length;
  const endP1 = applyCommand(state, { type: 'end_turn', side: 'p1' });
  assert.equal(endP1.ok, true);
  assert.equal(state.turn, 'p2');
  assert.equal(state.iceTableTurnsLeft, 1, 'Ice Table must persist through opponent turn');
  assert.equal(state.sides.p2.mana, 5, 'P2 should get 4 base + 1 comeback mana = 5');
  assert.equal(state.sides.p2.hand.length, Math.min(CONST.HAND_LIMIT, p2HandBefore + 2), 'P2 should draw 1 base + 1 comeback card');

  // After P2 ends turn, Ice Table melts back to 0
  state.shotsTakenThisTurn = 1;
  state.shotsRemaining = 0;
  applyCommand(state, { type: 'end_turn', side: 'p2' });
  assert.equal(state.iceTableTurnsLeft, 0, 'Ice Table must melt after 2 turns');
});

test('22. M4 Shadow Clone surviving phantoms grant free shots (no overheat, no scratch, enforces first-hit)', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1002 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['cue_twin'];
  clearTableExcept(state, [0, 1, 2, 9, 8]);

  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b2 = state.balls.find(b => b.id === 2);
  const b9 = state.balls.find(b => b.id === 9);
  cue.x = 340; cue.y = 280;
  b1.x = 460; b1.y = 280;
  b2.x = 760; b2.y = 200;
  b9.x = 760; b9.y = 360;

  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.45 });
  runSimulationToRest(state);

  assert.ok(state.pendingPhantomCues.length >= 1, 'Surviving phantom clones must stay on table as free bonus shots');
  const shotsTakenBefore = state.shotsTakenThisTurn;
  const shotsRemBefore = state.shotsRemaining;
  const phantom0 = state.pendingPhantomCues[0];
  // Shoot phantom0 straight into own ball b2 (legal hit!)
  const angToOwn = Math.atan2(b2.y - phantom0.y, b2.x - phantom0.x);
  const pRes = applyCommand(state, { type: 'shoot', side: 'p1', angle: angToOwn, power: 0.55 });
  assert.equal(pRes.ok, true, 'Must allow shooting pending phantom even when shotsRemaining is 0');
  runSimulationToRest(state);
  assert.equal(state.shotsTakenThisTurn, shotsTakenBefore, 'Phantom shot must NOT increment shotsTakenThisTurn/overheat');
  assert.equal(state.shotsRemaining, shotsRemBefore, 'Phantom shot must NOT change real cue shotsRemaining');

  // If a second phantom survived, deliberately miss everything -> first-hit foul clears remaining phantoms!
  if (state.pendingPhantomCues.length > 0) {
    state.pendingPhantomCues[0].x = 200;
    state.pendingPhantomCues[0].y = 140;
    const foulShot = applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.PI, power: 0.15 });
    assert.equal(foulShot.ok, true);
    runSimulationToRest(state);
    assert.equal(state.pendingFreeBallForOpponent, true, 'Phantom missing all balls must commit standard first-hit foul');
    assert.equal(state.pendingPhantomCues.length, 0, 'Foul must clear any remaining phantoms');
  }
});

test('23. M4 Bouncing Thin Star Laser (3 reflections from cue) + Snooker Table mutual cancel', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1003 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['star_laser', 'snooker_table', 'shrink_table'];

  const cue = getCueBall(state);
  cue.x = 300; cue.y = 280;
  const res = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { dirX: 120, dirY: 45 } });
  assert.equal(res.ok, true);
  const vfxEv = res.events.find(e => e.type === 'vfx_star_laser');
  assert.ok(vfxEv && Array.isArray(vfxEv.segments) && vfxEv.segments.length === 4, 'Laser must emit 4 segments (3 cushion bounces)');
  if (state.phase === 'simulating') runSimulationToRest(state);

  // Snooker table shrinks ball radii & cancels Shrink Table!
  state.sides.p1.mana = 10;
  const normalR = cue.r;
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.ok(state.snookerTable && state.snookerTable.roundsLeft === 3);
  assert.ok(cue.r < normalR * 0.9, 'Snooker table must scale down ball radius');

  // Playing Shrink Table cancels Snooker Table back to normal!
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.equal(state.snookerTable, null, 'Shrink Table must cancel Snooker Table');
  assert.equal(state.shrink, null, 'Mutual cancel leaves standard table');
  assert.ok(Math.abs(cue.r - CONST.BALL_R) < 0.1, 'Ball radius restored to standard');
});

test('24. M4 New Cards: Freeze Balls (keep >=1), Ball Cannon (projectile never pots), Copy Homework, Tornado, Snowball Trio', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1004 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  clearTableExcept(state, [0, 1, 2, 9, 10, 8]);

  // A. Freeze Balls: opponent has 2 balls (9, 10) -> freezing 2 must fail, freezing 1 succeeds & stays immovable!
  state.sides.p1.hand = ['freeze_balls'];
  assert.equal(
    applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { ballIds: [9, 10] } }).ok,
    false,
    'Must leave at least 1 unfrozen enemy ball'
  );
  assert.equal(
    applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { ballIds: [9] } }).ok,
    true
  );
  const b9 = state.balls.find(b => b.id === 9);
  const b9x = b9.x;
  const b9y = b9.y;

  // B. Ball Cannon: launch ball #1 straight at top-right pocket -> projectile bounces out & NEVER pots!
  const p2 = getStandardPockets(state)[2];
  const b1 = state.balls.find(b => b.id === 1);
  b1.x = p2.x - 75;
  b1.y = p2.y + 75;
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['ball_cannon'];
  assert.equal(
    applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { ballId: 1, dirX: p2.x - b1.x, dirY: p2.y - b1.y } }).ok,
    true
  );
  const cannonSim = runSimulationToRest(state);
  assert.equal(b1.pocketed, false, 'Ball Cannon projectile itself must NEVER pocket');
  assert.ok(cannonSim.events.some(e => e.type === 'oversized_bounce' && e.label === '炮弹不进袋!'));
  assert.equal(b9.x, b9x);
  assert.equal(b9.y, b9y);

  // C. Snowball Trio launches 3 active snowballs simultaneously
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['snowball_trio'];
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { dirX: 100, dirY: 0 } }).ok, true);
  assert.equal(state.snowballs.length, 3, 'Snowball Trio must spawn 3 snowballs');
  runSimulationToRest(state);

  // D. Tornado Sweep runs & ends cleanly
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['tornado_sweep'];
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: 400, y: 280, dirX: 100, dirY: 20 } }).ok, true);
  const tnSim = runSimulationToRest(state);
  assert.ok(tnSim.events.some(e => e.type === 'tornado_end'));

  // E. Copy Homework copies opponent's prevTurnLastCard cleanly!
  state.shotsTakenThisTurn = 1;
  state.shotsRemaining = 0;
  applyCommand(state, { type: 'end_turn', side: 'p1' });
  assert.equal(state.sides.p1.prevTurnLastCard, 'tornado_sweep', 'P1 last non-secret card must be recorded');
  state.sides.p2.mana = 10;
  state.sides.p2.hand = ['copy_homework'];
  const copyRes = applyCommand(state, {
    type: 'play_card',
    side: 'p2',
    handIndex: 0,
    payload: { x: 500, y: 280, dirX: -100, dirY: 0 },
  });
  assert.equal(copyRes.ok, true, 'P2 Copy Homework should copy P1 Tornado Sweep for 2 mana');
  runSimulationToRest(state);

  // F. Rename & Cost checks: 良子大胃袋 & 金盆洗手 8 cost & 万宁大铁锹 6 cost
  assert.equal(CARD_MAP.bloat_enemy.name, '良子大胃袋');
  assert.equal(CARD_MAP.wash_hands.cost, 8);
  assert.equal(CARD_MAP.cue_shovel.cost, 6);
});

test('25. M5 Frenzy Phase (Round 4+): +2 maxMana straight to 10 & base draw 2/turn', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1101 });
  readyAiming(state);
  const p1ManaByRound = [state.sides.p1.maxMana]; // R1 = 4

  for (let r = 1; r <= 4; r++) {
    state.sides.p1.hand = [];
    state.shotsTakenThisTurn = 1;
    state.shotsRemaining = 0;
    applyCommand(state, { type: 'end_turn', side: 'p1' });
    state.sides.p2.hand = [];
    state.shotsTakenThisTurn = 1;
    state.shotsRemaining = 0;
    const endP2 = applyCommand(state, { type: 'end_turn', side: 'p2' });
    p1ManaByRound.push(state.sides.p1.maxMana);
    if (r === 3) {
      // Entering Round 4 -> Frenzy Phase starts!
      assert.equal(state.roundNumber, 4);
      assert.equal(state.sides.p1.maxMana, 8, 'R4 Frenzy must jump maxMana from 6 -> 8');
      assert.equal(state.sides.p1.hand.length, 2, 'R4 Frenzy must draw 2 base cards');
      assert.ok(endP2.events.some(e => e.type === 'banner' && e.text.includes('狂热时刻')));
    }
  }
  assert.deepEqual(p1ManaByRound, [4, 5, 6, 8, 10], 'Mana ramp must follow 4 -> 5 -> 6 -> 8 -> 10');
});

test('26. M5 Egg-Shaped Balls (滚蛋吧！): 2 enemy turns, wobble/deflect/sideways pocket jam & Blind Box zero-leak', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1102 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  clearTableExcept(state, [0, 1, 9, 10, 8]);
  state.sides.p1.hand = ['egg_enemy', 'blind_box'];

  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.ok(state.eggDebuff && state.eggDebuff.targetSide === 'p2' && state.eggDebuff.turnsLeft === 2);

  // Sideways egg approaching pocket mouth at moderate speed jams & bounces out!
  const p2Pocket = getStandardPockets(state)[2];
  const b9 = state.balls.find(b => b.id === 9);
  b9.x = p2Pocket.x - 18;
  b9.y = p2Pocket.y + 18;
  const toPocketAng = Math.atan2(p2Pocket.y - b9.y, p2Pocket.x - b9.x);
  // Orient egg perpendicular to pocket axis -> sideways jam!
  b9.eggAngle = toPocketAng + Math.PI * 0.5;
  b9.vx = Math.cos(toPocketAng) * 7;
  b9.vy = Math.sin(toPocketAng) * 7;
  state.simMode = 'wind_gust';
  state.phase = 'simulating';
  state.shotTracker = {
    actor: 'p1', wasOpenBeforeShot: false, isBreakShot: false, isPhantomShot: false,
    ownRemainingBefore: 1, firstHitBall: null, pocketedBalls: [], pocketedGoldBall: false,
    cueScratched: false, eightShieldTriggered: false, baitSwitchExempt: true, blindBoxExempt: true,
    tableSecretTriggered: false, simElapsed: 0, simTicks: 0,
  };
  const jamSim = runSimulationToRest(state, 400);
  assert.equal(b9.pocketed, false, 'Sideways egg must jam & bounce off normal pocket');
  assert.ok(jamSim.events.some(e => e.type === 'oversized_bounce' && e.label === '🥚横卡袋口!'));

  // Blind Box privacy redline: masked balls MUST NOT leak egg shape/angle in redacted state!
  state.sides.p1.mana = 10;
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  const view = redactStateForViewer(state, 'p2');
  const maskedB9 = view.balls.find(b => b.id === 9);
  assert.equal(maskedB9.masked, true);
  assert.equal(maskedB9.isEgg, false, 'Blind Box must suppress egg appearance so identity never leaks');
  assert.equal(maskedB9.eggAngle, 0);

  // Countdown: lasts 2 full P2 turns!
  state.shotsTakenThisTurn = 1; state.shotsRemaining = 0;
  applyCommand(state, { type: 'end_turn', side: 'p1' });
  assert.equal(state.eggDebuff.turnsLeft, 2);
  state.shotsTakenThisTurn = 1; state.shotsRemaining = 0;
  applyCommand(state, { type: 'end_turn', side: 'p2' });
  assert.equal(state.eggDebuff.turnsLeft, 1, 'After 1st P2 turn, eggDebuff must have 1 turn left');
  state.shotsTakenThisTurn = 1; state.shotsRemaining = 0;
  applyCommand(state, { type: 'end_turn', side: 'p1' });
  state.shotsTakenThisTurn = 1; state.shotsRemaining = 0;
  applyCommand(state, { type: 'end_turn', side: 'p2' });
  assert.equal(state.eggDebuff, null, 'After 2nd P2 turn, eggDebuff must expire');
});

test('27. M5 True Buy-One-Get-One (买一送一 4-cost): grants 0-cost temp copy (incl. high-cost & self), zero discard pollution, privacy-safe & turn expiry', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1103 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 12;
  state.sides.p1.hand = ['double_cast', 'snowball_trio'];
  assert.equal(CARD_MAP.double_cast.cost, 4);

  // 1. Cast double_cast (4 mana) -> activates BOGO
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.equal(state.doubleCastActive, true);
  assert.equal(state.sides.p1.mana, 8);

  // 2. Cast high-cost Snowball Trio (8 mana) -> spends remaining mana & grants 0-cost bonus Snowball Trio!
  const discardBefore = state.sides.p1.discard.length;
  assert.equal(
    applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { dirX: 100, dirY: 0 } }).ok,
    true
  );
  assert.equal(state.doubleCastActive, false);
  assert.equal(state.sides.p1.mana, 0);
  assert.deepEqual(state.sides.p1.freeBonusCards, ['snowball_trio']);
  assert.equal(state.snowballs.length, 3);
  runSimulationToRest(state);

  // 3. Cast the 0-cost bonus Snowball Trio even at 0 mana (with new target direction) & verify zero discard pollution!
  const discardAfterFirst = state.sides.p1.discard.length;
  assert.equal(discardAfterFirst, discardBefore + 1);
  assert.equal(
    applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { dirX: 0, dirY: 100 } }).ok,
    true
  );
  assert.equal(state.sides.p1.freeBonusCards.length, 0);
  assert.equal(state.sides.p1.discard.length, discardAfterFirst, 'Bonus copy must vanish without polluting discard pile');
  runSimulationToRest(state);

  // 4. Copying double_cast itself works & bonus double_cast cannot self-loop infinitely
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['double_cast', 'double_cast', 'pinball_bumpers'];
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.equal(state.doubleCastActive, true);
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.equal(state.doubleCastActive, true, '2nd real double_cast re-arms doubleCastActive');
  assert.deepEqual(state.sides.p1.freeBonusCards, ['double_cast'], '1st double_cast copies 2nd real double_cast');

  // Playing bonus double_cast while already armed is blocked to prevent accidental waste / infinite loop
  assert.equal(
    applyCommand(state, { type: 'play_card', side: 'p1', handIndex: state.sides.p1.hand.length }).ok,
    false
  );

  // 5. Copying a secret hides bonus copy from opponent view & expires at end of turn
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['secret_weld'];
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  assert.ok(state.sides.p1.freeBonusCards.includes('secret_weld'));
  const oppView = redactStateForViewer(state, 'p2');
  assert.equal(oppView.sides.p1.freeBonusCards, null, 'Opponent must never see private bonus card IDs');
  assert.equal(oppView.sides.p1.freeBonusCount, 2);

  state.shotsTakenThisTurn = 1;
  state.shotsRemaining = 0;
  applyCommand(state, { type: 'end_turn', side: 'p1' });
  assert.equal(state.sides.p1.freeBonusCards.length, 0, 'Unspent bonus copies must expire at end of turn');
});

test('27b. Upgraded Tornado (big vortex + finale centrifugal fling) & Pinball Bumpers cap = 6', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1199 });
  readyAiming(state);
  state.sides.p1.mana = 10;
  clearTableExcept(state, [0, 1, 2, 3, 8]);

  // Place 3 balls right around the tornado path
  const b1 = state.balls.find(b => b.id === 1);
  const b2 = state.balls.find(b => b.id === 2);
  const b3 = state.balls.find(b => b.id === 3);
  b1.x = 520; b1.y = 260;
  b2.x = 560; b2.y = 300;
  b3.x = 600; b3.y = 280;

  assert.equal(CONST.TORNADO_R, 108);
  assert.equal(CONST.MAX_BUMPERS, 6);

  state.sides.p1.hand = ['tornado_sweep'];
  assert.equal(
    applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: 480, y: 280, dirX: 100, dirY: 0 } }).ok,
    true
  );
  assert.equal(state.tornado.r, 108);
  const tnSim = runSimulationToRest(state);
  const endEv = tnSim.events.find(e => e.type === 'tornado_end');
  assert.ok(endEv, 'Tornado must emit tornado_end');
  assert.equal(endEv.r, 108);

  // Pinball Bumpers cap = 6: casting 3 cards (6 bumpers) keeps all 6 without eviction; 4th card evicts oldest 2
  const { state: s2 } = createGame({ mode: 'pvp', seed: 1200 });
  readyAiming(s2);
  clearTableExcept(s2, [0, 8]);
  s2.balls[0].x = 220; s2.balls[0].y = 180;
  s2.balls[1].x = 220; s2.balls[1].y = 380;
  s2.sides.p1.mana = 10;
  s2.sides.p1.hand = ['pinball_bumpers', 'pinball_bumpers', 'pinball_bumpers', 'pinball_bumpers'];
  const pairs = [
    [{ x: 340, y: 200 }, { x: 340, y: 340 }],
    [{ x: 460, y: 200 }, { x: 460, y: 340 }],
    [{ x: 660, y: 200 }, { x: 660, y: 340 }],
    [{ x: 780, y: 200 }, { x: 780, y: 340 }],
  ];
  for (let i = 0; i < 3; i++) {
    s2.sides.p1.mana = 10;
    assert.equal(applyCommand(s2, { type: 'play_card', side: 'p1', handIndex: 0, payload: { spots: pairs[i] } }).ok, true);
  }
  assert.equal(s2.bumpers.length, 6, 'All 6 bumpers from 3 cards must coexist');
  s2.sides.p1.mana = 10;
  assert.equal(applyCommand(s2, { type: 'play_card', side: 'p1', handIndex: 0, payload: { spots: pairs[3] } }).ok, true);
  assert.equal(s2.bumpers.length, 6, 'Bumper count must cap cleanly at 6');
});

test('28. M5 Fate Tether (命运锁链): elastic pull, pocket snap yank & Table Sweep cleanup', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1104 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  clearTableExcept(state, [0, 1, 2, 9, 8]);
  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b2 = state.balls.find(b => b.id === 2);
  cue.x = 260; cue.y = 280;
  b1.x = 420; b1.y = 280;
  b2.x = 420; b2.y = 340;
  state.sides.p1.hand = ['fate_tether', 'table_sweep'];

  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { ballIdA: 1, ballIdB: 2 } }).ok, true);
  assert.equal(state.tethers.length, 1);

  // Shoot b1 hard to the right -> tethered b2 must be pulled significantly to the right!
  const b2StartX = b2.x;
  applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.78 });
  runSimulationToRest(state);
  assert.ok(b2.x > b2StartX + 25, `Tethered partner b2 should be dragged right (was ${b2StartX}, now ${b2.x})`);

  // Table Sweep removes tethers cleanly
  if (state.tethers.length > 0) {
    state.sides.p1.mana = 10;
    assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
    assert.equal(state.tethers.length, 0);
  }
});

test('29. M5 Powder Keg (连环火药桶): impact detonation, finite chain reaction & keg ball stays on table', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1105 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  clearTableExcept(state, [0, 1, 9, 10, 8]);
  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b9 = state.balls.find(b => b.id === 9);
  const b10 = state.balls.find(b => b.id === 10);
  cue.x = 300; cue.y = 280;
  b1.x = 420; b1.y = 280;
  b9.x = 480; b9.y = 280; // Within 185px of b1 -> chain detonation!
  b10.x = 540; b10.y = 280;
  state.sides.p1.hand = ['powder_keg'];

  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { ballIds: [1, 9] } }).ok, true);
  assert.equal(state.powderKegs.length, 2);

  applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.65 });
  const sim = runSimulationToRest(state);
  const explosions = sim.events.filter(e => e.type === 'keg_explode');
  assert.equal(explosions.length, 2, 'Hitting keg #1 must chain-detonate adjacent keg #2');
  assert.equal(explosions[1].chain, true, 'Second explosion must be marked as chain detonation');
  assert.equal(state.powderKegs.length, 0, 'Detonated kegs must be removed');
});

test('30. M5 Gatling Cue (加特林母球, no free bonus turns) & Meteor Shower (灭世陨石雨, 4 strikes + craters + Black 8 Shield)', () => {
  const { state } = createGame({ mode: 'pvp', seed: 1106 });
  readyAiming(state);
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 10;
  clearTableExcept(state, [0, 1, 2, 9, 8]);
  const cue = getCueBall(state);
  cue.x = 240; cue.y = 280;
  state.balls.find(b => b.id === 1).x = 520; state.balls.find(b => b.id === 1).y = 280;
  state.sides.p1.hand = ['cue_gatling', 'meteor_shower'];

  // A. Gatling Cue fires 5 rapid bullets and NEVER promotes them into pendingPhantomCues!
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 }).ok, true);
  applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.55 });
  const gatSim = runSimulationToRest(state);
  const fires = gatSim.events.filter(e => e.type === 'gatling_fire');
  assert.equal(fires.length, 5, 'Gatling Cue must fire exactly 5 tracer bullets');
  assert.equal(state.pendingPhantomCues.length, 0, 'Gatling bullets must NEVER become free shadow-clone turns');

  // B. 9-cost Meteor Shower drops 4 meteors & spawns molten craters!
  state.sides.p1.mana = 10;
  assert.equal(applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: 560, y: 280 } }).ok, true);
  assert.equal(state.simMode, 'meteor_shower');
  const metSim = runSimulationToRest(state, 1200);
  const impacts = metSim.events.filter(e => e.type === 'meteor_impact');
  assert.equal(impacts.length, 4, 'Meteor Shower must land 4 meteor impacts');
  assert.ok(state.moleHoles.some(h => h.kind === 'crater'), 'Meteor Shower must leave molten crater pockets');
  assert.ok(state.phase === 'aiming' || state.phase === 'placing' || state.phase === 'gameover');
});
