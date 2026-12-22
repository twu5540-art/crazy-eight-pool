import test from 'node:test';
import assert from 'node:assert/strict';
import { CONST } from '../src/engine/constants.js';
import { CARD_MAP, getAllPockets, getCueBall, getEightBall, getGoldBall, getStandardPockets, isOpenTable } from '../src/engine/cards.js';
import { computeSafeEjectVector } from '../src/engine/helpers.js';
import { applyCommand, createGame, getCardPlayBlockReason, runSimulationToRest } from '../src/engine/engine.js';
import { redactStateForViewer } from '../src/engine/redact.js';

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

test('1. Open Table & Opening Hand Guarantee (never dead-hand on Turn 1)', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const { state } = createGame({ mode: 'pve', seed });
    assert.equal(isOpenTable(state), true);
    const p1Hand = state.sides.p1.hand;
    const playableNow = p1Hand.filter(cid => getCardPlayBlockReason(state, 'p1', cid) === null);
    assert.ok(playableNow.length >= 2, `seed ${seed} should have >=2 playable cards on Turn 1 Open Table`);

    // Faction-locked cards must be blocked during Open Table
    assert.equal(getCardPlayBlockReason(state, 'p1', 'airdrop_balls'), '定花色后可用');
    assert.equal(getCardPlayBlockReason(state, 'p1', 'secret_swap'), '定花色后可用');
  }
});

test('2. Break shot keeps Open Table; post-break legal colored pocket assigns factions', () => {
  const { state } = createGame({ mode: 'pvp', seed: 42 });
  clearTableExcept(state, [0, 1, 9, 8]);
  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b9 = state.balls.find(b => b.id === 9);
  const p2Pocket = getStandardPockets(state)[2]; // Top-Right

  // Place Ball 1 right in front of Top-Right pocket for Break Shot (#0)
  b1.x = p2Pocket.x - 42;
  b1.y = p2Pocket.y + 42;
  cue.x = b1.x - 60;
  cue.y = b1.y + 60;
  b9.x = 300;
  b9.y = 350;

  const angle = Math.atan2(b1.y - cue.y, b1.x - cue.x);
  let res = applyCommand(state, { type: 'shoot', side: 'p1', angle, power: 0.45 });
  assert.equal(res.ok, true);
  runSimulationToRest(state);

  assert.equal(b1.pocketed, true);
  assert.equal(isOpenTable(state), true, 'Break shot must NOT assign factions');
  assert.equal(state.shotsRemaining, 1, 'Pocketing ball on break keeps turn');

  // Now post-break shot pockets stripe Ball 9 -> assigns P1 = stripe, P2 = solid!
  const p3Pocket = getStandardPockets(state)[3]; // Bottom-Left
  b9.x = p3Pocket.x + 42;
  b9.y = p3Pocket.y - 42;
  cue.x = b9.x + 60;
  cue.y = b9.y - 60;
  const angle2 = Math.atan2(b9.y - cue.y, b9.x - cue.x);
  res = applyCommand(state, { type: 'shoot', side: 'p1', angle: angle2, power: 0.45 });
  assert.equal(res.ok, true);
  runSimulationToRest(state);

  assert.equal(b9.pocketed, true);
  assert.equal(state.sides.p1.faction, 'stripe');
  assert.equal(state.sides.p2.faction, 'solid');
});

test('3. Black 8 Unsealed Shield bounces back to center on non-match-point & wins on match-point', () => {
  const { state } = createGame({ mode: 'pvp', seed: 101 });
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.totalShots = 2; // Post-break
  clearTableExcept(state, [0, 1, 8]);

  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b8 = getEightBall(state);
  const p2Pocket = getStandardPockets(state)[2];

  // Non-match-point: P1 still has Ball 1 on table; knock Black 8 into pocket -> shield respot + foul, NOT gameover!
  b1.x = 220; b1.y = 380;
  b8.x = p2Pocket.x - 42; b8.y = p2Pocket.y + 42;
  cue.x = b8.x - 55; cue.y = b8.y + 55;

  applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(b8.y - cue.y, b8.x - cue.x), power: 0.48 });
  const sim1 = runSimulationToRest(state);

  assert.notEqual(state.phase, 'gameover', 'Non-match-point Black 8 must trigger shield, NOT instant loss!');
  assert.equal(b8.pocketed, false, 'Black 8 should be respotted on table');
  assert.equal(state.pendingFreeBallForOpponent, true, 'Shield bounce counts as foul granting free ball');
  assert.ok(sim1.events.some(e => e.type === 'eight_shield_bounce'));

  // Now clear P1's last ball (Match Point!) -> legally pocketing Black 8 WINS!
  b1.pocketed = true;
  state.shotsRemaining = 1;
  state.pendingFreeBallForOpponent = false;
  b8.x = p2Pocket.x - 42; b8.y = p2Pocket.y + 42;
  cue.x = b8.x - 55; cue.y = b8.y + 55;

  applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(b8.y - cue.y, b8.x - cue.x), power: 0.48 });
  runSimulationToRest(state);
  assert.equal(state.phase, 'gameover');
  assert.equal(state.winner, 'p1');
});

test('4. 2D Spin Physics: Topspin follows forward, Backspin draws backward, Sidespin kicks rail, Massé curves left/right', () => {
  // 4a. High vs Low Spin (Follow vs Draw shooting diagonally into Top-Right pocket with open felt behind!)
  const runFollowDraw = (spinY) => {
    const { state } = createGame({ mode: 'pvp', seed: 7 });
    clearTableExcept(state, [0, 1]);
    const cue = getCueBall(state);
    const b1 = state.balls.find(b => b.id === 1);
    const topRight = getStandardPockets(state)[2]; // (956, 68)
    // Line at -45 deg from (620, 404) through b1 (770, 254) directly into Top-Right pocket
    cue.x = 620; cue.y = 404;
    b1.x = 770; b1.y = 254;
    const ang = Math.atan2(topRight.y - cue.y, topRight.x - cue.x);
    applyCommand(state, { type: 'shoot', side: 'p1', angle: ang, power: 0.45, spinX: 0, spinY, elevation: 0 });
    runSimulationToRest(state);
    return { x: cue.x, y: cue.y, scratched: state.pendingFreeBallForOpponent };
  };
  const resDraw = runFollowDraw(-0.9);
  const resStun = runFollowDraw(0);
  const resFollow = runFollowDraw(0.9);
  assert.equal(resDraw.scratched, false);
  assert.ok(resDraw.x < resStun.x - 80, `Draw shot (x=${resDraw.x.toFixed(1)}) should pull back significantly behind stun (x=${resStun.x.toFixed(1)})`);
  assert.ok(resFollow.scratched || resFollow.x > resStun.x + 80, `Follow shot (x=${resFollow.x.toFixed(1)}, scratched=${resFollow.scratched}) should roll significantly ahead of stun (x=${resStun.x.toFixed(1)})`);

  // 4b. Sidespin Cushion English on straight-up hit into Top Rail
  const runRailSpin = (spinX) => {
    const { state } = createGame({ mode: 'pvp', seed: 8 });
    clearTableExcept(state, [0]);
    const cue = getCueBall(state);
    cue.x = 420; cue.y = 220;
    applyCommand(state, { type: 'shoot', side: 'p1', angle: -Math.PI / 2, power: 0.42, spinX, spinY: 0, elevation: 0 });
    runSimulationToRest(state);
    return cue.x;
  };
  const xLeftEng = runRailSpin(-0.9);
  const xRightEng = runRailSpin(0.9);
  assert.ok(xRightEng > xLeftEng + 40, `Right english (${xRightEng.toFixed(1)}) should rebound right of left english (${xLeftEng.toFixed(1)})`);

  // 4c. Elevated Massé Curve: shooting right (angle 0) with RIGHT english (spinX > 0) curves LEFT (smaller y in canvas!)
  const runMasse = (spinX) => {
    const { state } = createGame({ mode: 'pvp', seed: 9 });
    clearTableExcept(state, [0]);
    const cue = getCueBall(state);
    cue.x = 240; cue.y = 280;
    applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.45, spinX, spinY: 0, elevation: 60 });
    runSimulationToRest(state);
    return cue.y;
  };
  const yCurveLeft = runMasse(0.9);   // hit right side -> curves UP (smaller y)
  const yCurveRight = runMasse(-0.9); // hit left side -> curves DOWN (larger y)
  assert.ok(yCurveLeft < 260, `Elevated right english should curve upward (y=${yCurveLeft.toFixed(1)})`);
  assert.ok(yCurveRight > 300, `Elevated left english should curve downward (y=${yCurveRight.toFixed(1)})`);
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
  state.sides.p1.mana = 10;
  state.sides.p1.hand = ['cue_shovel'];
  clearTableExcept(state, [0, 1, 2, 3]);

  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const b2 = state.balls.find(b => b.id === 2);
  const b3 = state.balls.find(b => b.id === 3);

  // Cue shoots straight right at b1; b2 and b3 sit inside the forward impact fan behind b1 (not touching b1!)
  cue.x = 260; cue.y = 280;
  b1.x = 420; b1.y = 280;
  b2.x = 500; b2.y = 240;
  b3.x = 500; b3.y = 320;

  let res = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0 });
  assert.equal(res.ok, true);
  res = applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.6 });
  assert.equal(res.ok, true);
  const sim = runSimulationToRest(state);

  const blasts = sim.events.filter(e => e.type === 'shovel_blast');
  assert.equal(blasts.length, 1, 'Shovel fan must trigger exactly once at first impact');
  assert.ok(blasts[0].hitCount >= 3, `Shovel fan should blast b1, b2, b3 (got ${blasts[0].hitCount})`);
  assert.ok(b2.x > 550 && b3.x > 550, 'Balls inside forward cone should be violently blasted forward');
});

test('7. Neutral Golden Ball is legal first hit & awards +4 mana + 2 cards + shot right on pocket', () => {
  const { state } = createGame({ mode: 'pvp', seed: 77 });
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p1.mana = 6;
  state.sides.p1.hand = ['gold_ball'];
  state.totalShots = 1;
  clearTableExcept(state, [0, 1, 8]);

  const cue = getCueBall(state);
  cue.x = 240; cue.y = 280;
  const p2Pocket = getStandardPockets(state)[2];
  const gx = p2Pocket.x - 45;
  const gy = p2Pocket.y + 45;

  // Too close to cue ball must be rejected
  let bad = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: 290, y: 280 } });
  assert.equal(bad.ok, false, 'Cannot place Golden Ball right in front of cue ball');

  // Far placement succeeds
  let ok = applyCommand(state, { type: 'play_card', side: 'p1', handIndex: 0, payload: { x: gx, y: gy } });
  assert.equal(ok.ok, true);
  const gb = getGoldBall(state);
  assert.ok(gb);

  const manaBefore = state.sides.p1.mana;
  const handBefore = state.sides.p1.hand.length;
  cue.x = gx - 55; cue.y = gy + 55;
  applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(gy - cue.y, gx - cue.x), power: 0.45 });
  runSimulationToRest(state);

  assert.equal(gb.pocketed, true);
  assert.equal(state.sides.p1.mana, manaBefore + 4);
  assert.equal(state.sides.p1.hand.length, handBefore + 2);
  assert.equal(state.shotsRemaining, 1, 'Pocketing Golden Ball returns shot right');
  assert.equal(state.pendingFreeBallForOpponent, false, 'Hitting Golden Ball first is never a foul');
});

test('8. Relaxed Overheat (Shots 1-2 FREE; Shot 3 -> +1 mana; Shot 4 -> +1 mana +1 draw)', () => {
  const { state } = createGame({ mode: 'pvp', seed: 123 });
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.totalShots = 1;
  clearTableExcept(state, [0, 1, 2, 3, 4, 8]);

  const cue = getCueBall(state);
  const p2Pocket = getStandardPockets(state)[2];
  const sinkBall = (ballId) => {
    const b = state.balls.find(x => x.id === ballId);
    b.x = p2Pocket.x - 40; b.y = p2Pocket.y + 40;
    cue.x = b.x - 55; cue.y = b.y + 55;
    applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(b.y - cue.y, b.x - cue.x), power: 0.45 });
    runSimulationToRest(state);
  };

  sinkBall(1); // Shot 1 -> FREE
  assert.equal(state.sides.p2.nextTurnBonusMana, 0);
  assert.equal(state.sides.p2.nextTurnBonusDraw, 0);

  sinkBall(2); // Shot 2 -> FREE!
  assert.equal(state.sides.p2.nextTurnBonusMana, 0);
  assert.equal(state.sides.p2.nextTurnBonusDraw, 0);

  sinkBall(3); // Shot 3 -> +1 mana, 0 draw
  assert.equal(state.sides.p2.nextTurnBonusMana, 1);
  assert.equal(state.sides.p2.nextTurnBonusDraw, 0);

  sinkBall(4); // Shot 4 -> +2 mana total, +1 draw
  assert.equal(state.sides.p2.nextTurnBonusMana, 2);
  assert.equal(state.sides.p2.nextTurnBonusDraw, 1);
});

test('9. Secret Matryoshka triggers on opponent pocketing own ball & Redaction hides private state', () => {
  const { state } = createGame({ mode: 'online', seed: 303 });
  state.sides.p1.faction = 'solid';
  state.sides.p2.faction = 'stripe';
  state.sides.p2.traps.push({ id: 'secret_matryoshka', owner: 'p2' });
  state.totalShots = 2;

  // Verify F12 redaction: P1 must NEVER see P2 hand or P2 trap id!
  const p1View = redactStateForViewer(state, 'p1');
  assert.equal(p1View.sides.p2.hand, null);
  assert.equal(p1View.sides.p2.traps[0].id, null);
  assert.equal(p1View.sides.p2.traps[0].revealed, false);

  clearTableExcept(state, [0, 1, 2, 9, 8]);
  const cue = getCueBall(state);
  const b1 = state.balls.find(b => b.id === 1);
  const p2Pocket = getStandardPockets(state)[2];
  b1.x = p2Pocket.x - 42; b1.y = p2Pocket.y + 42;
  cue.x = b1.x - 55; cue.y = b1.y + 55;

  const beforeSolids = state.balls.filter(b => !b.pocketed && b.type === 'object' && b.faction === 'solid').length;
  applyCommand(state, { type: 'shoot', side: 'p1', angle: Math.atan2(b1.y - cue.y, b1.x - cue.x), power: 0.45 });
  const sim = runSimulationToRest(state);

  assert.ok(sim.events.some(e => e.type === 'secret_triggered' && e.cardId === 'secret_matryoshka'));
  const afterSolids = state.balls.filter(b => !b.pocketed && b.type === 'object' && b.faction === 'solid').length;
  assert.equal(afterSolids, beforeSolids - 1 + 2, 'Matryoshka secret should spawn 2 extra solid balls');
});

test('10. Mole Hole durability collapses after 2 balls & cleans up orphaned Overpass links', () => {
  const { state } = createGame({ mode: 'pvp', seed: 404 });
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
    applyCommand(state, { type: 'shoot', side: 'p1', angle: 0, power: 0.35 });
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
