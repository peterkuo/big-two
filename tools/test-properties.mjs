// Gate 2: Property-Based Invariants, Undo/Redo Symmetry, Puzzle Integrity & AI Sight Isolation
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PC = require('../poker-cards.js');
const Core = require('../bigtwo-core.js');
const AI = require('../bigtwo-ai.js');

const rng = Core.seededRandom(424242);

// 1. 52-card conservation + zero-sum score + end-game lock over 120 full games
let totalMoves = 0;
for (let g = 0; g < 120; g++) {
  let st = Core.createGameState({ rng, rules: Core.RULE_PRESETS.taiwan });
  const snapshots = [Core.cloneState(st)];

  const initAll = st.hands.flat();
  assert.equal(initAll.length, 52);
  assert.equal(new Set(initAll).size, 52, 'Duplicate card in initial deal');
  assert.ok(st.hands[st.turn].includes(Core.CLUB_3), 'First player must hold Club 3');
  if (g === 0) {
    const nonClub3 = st.hands[st.turn].find(c => c !== Core.CLUB_3);
    const badLead = Core.applyMove(st, st.turn, [nonClub3]);
    assert.equal(badLead.ok, false, 'First play without Club 3 must be rejected');
    assert.equal(badLead.error, 'must_play_club3');
  }

  let steps = 0;
  while (st.phase === 'playing' && steps < 220) {
    const allCards = [...st.hands.flat(), ...st.playedCards];
    assert.equal(allCards.length, 52, `Conservation failed at game ${g} step ${steps}`);
    assert.equal(new Set(allCards).size, 52, `Duplicate card at game ${g} step ${steps}`);

    const seat = st.turn;
    const vis = Core.makeVisibleState(st, seat);

    // STRICT AI SIGHT ISOLATION: visibleState must never contain other players' cards
    assert.equal(vis.hands, undefined, 'hands leaked into visibleState');
    assert.equal(vis.initialHands, undefined, 'initialHands leaked into visibleState');
    const visKeys = Object.keys(vis);
    for (const k of visKeys) {
      assert.ok(!/initial|deck|secret|opponentHand/i.test(k), 'Forbidden key in visibleState: ' + k);
    }

    const mv = AI.chooseMove(vis, (g % 6) + 1, { seed: 1000 + g * 100 + steps, rollouts: 4, budgetMs: 60 });
    const res = Core.applyMove(st, seat, mv.cards);
    assert.equal(res.ok, true, `AI produced illegal move at g=${g} s=${steps} err=${res.error}`);
    st = res.state;
    snapshots.push(Core.cloneState(st));
    steps++;
    totalMoves++;
  }

  assert.equal(st.phase, 'ended', `Game ${g} did not terminate`);
  // Zero-sum scoring
  const sum = st.roundScores.reduce((a, b) => a + b, 0);
  assert.equal(sum, 0, `Non-zero-sum scores at game ${g}: ${st.roundScores}`);

  // End-game lock
  const lockRes = Core.applyMove(st, st.winner, []);
  assert.equal(lockRes.ok, false);
  assert.equal(lockRes.error, 'game_ended');

  // Strict Undo/Redo symmetry on exported/replayed game record (every 5th game)
  if (g % 5 === 0) {
    const rec = Core.exportRecord(st, { includeHands: true });
    const parsed = Core.importRecord(rec);
    assert.equal(parsed.ok, true, `Record import failed at game ${g}: ${parsed.error}`);
    assert.deepEqual(parsed.state.roundScores, st.roundScores);
    assert.equal(parsed.state.winner, st.winner);
    assert.equal(parsed.snapshots.length, snapshots.length);
    for (let k = 0; k < snapshots.length; k++) {
      assert.deepEqual(parsed.snapshots[k].hands, snapshots[k].hands);
      assert.equal(parsed.snapshots[k].turn, snapshots[k].turn);
    }
  }
}

// 2. AI Anti-Cheat / Sight-Invariance Proof:
// Give AI two states with identical visibleState but completely different opponent hands.
// Deterministic AI (L3-L6) MUST return the exact same move!
for (let t = 0; t < 20; t++) {
  const stA = Core.createGameState({ rng, rules: Core.RULE_PRESETS.taiwan });
  const visA = Core.makeVisibleState(stA, stA.turn);
  // Swap unseen cards among the other 3 seats (impossible for AI to observe)
  const stB = Core.cloneState(stA);
  const others = [0, 1, 2, 3].filter(s => s !== stA.turn);
  const tmp = stB.hands[others[0]];
  stB.hands[others[0]] = stB.hands[others[1]];
  stB.hands[others[1]] = stB.hands[others[2]];
  stB.hands[others[2]] = tmp;
  const visB = Core.makeVisibleState(stB, stB.turn);
  assert.deepEqual(visA, visB, 'Visible state changed when hidden cards swapped!');
  for (const lvl of [3, 4, 5, 6]) {
    const mA = AI.chooseMove(visA, lvl, { rollouts: 8, budgetMs: 120 });
    const mB = AI.chooseMove(visB, lvl, { rollouts: 8, budgetMs: 120 });
    assert.deepEqual(mA.cards, mB.cards, `L${lvl} output varied on hidden cards!`);
  }
}

// 3. Puzzle Integrity & Custom Puzzle URL roundtrip
assert.equal(Core.PUZZLES.length, 8);
for (const pz of Core.PUZZLES) {
  const all = [...pz.hands.flat(), ...(pz.tableCards || [])];
  assert.equal(new Set(all).size, all.length, `Duplicate card in puzzle ${pz.id}`);
  const st = Core.createPuzzleState(pz.id);
  const vis = Core.makeVisibleState(st, st.turn);
  const evalRes = AI.evaluatePosition(vis, { opponentLevel: 5, rollouts: 8, budgetMs: 100 });
  assert.ok(evalRes.topMoves.length > 0, `Puzzle ${pz.id} has no evaluated move`);
  const enc = Core.encodeCustomPuzzle(st);
  const dec = Core.decodeCustomPuzzle(enc);
  assert.ok(dec, `Custom puzzle roundtrip failed for ${pz.id}`);
  assert.deepEqual(dec.hands, st.hands);
}

// 4. opponentLevel win-rate calibration check (same spot vs Lv.1 >= vs Lv.6)
const sampleVis = Core.makeVisibleState(Core.createPuzzleState('p2-endgame-control'), 0);
const evLow = AI.evaluatePosition(sampleVis, { opponentLevel: 1, rollouts: 8, budgetMs: 80 });
const evHigh = AI.evaluatePosition(sampleVis, { opponentLevel: 6, rollouts: 8, budgetMs: 80 });
assert.ok(evLow.winRate >= evHigh.winRate, 'Win rate vs Lv.1 must be >= vs Lv.6');

// 5. Corrupt record import fails gracefully (including strict header check)
assert.equal(Core.importRecord('garbage').ok, false);
assert.equal(Core.importRecord('').ok, false);
const validRec = Core.exportRecord(Core.createPuzzleState('p1-four-beat-two'), { includeHands: true });
const badHeaderRec = validRec.replace('BIG-TWO-RECORD v1', 'BAD-HEADER v9');
const badHeaderRes = Core.importRecord(badHeaderRec);
assert.equal(badHeaderRes.ok, false);
assert.equal(badHeaderRes.error, 'bad_header');
assert.equal(Core.decodeCustomPuzzle('not-base64!!!'), null);

console.log(`PASS properties: games=120, moves=${totalMoves}, puzzles=8, zero-sum=OK, sight-isolation=OK, undo/record-roundtrip=OK`);
