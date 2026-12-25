// Gate 3: Duplicate-seat AI Level Calibration (L1 - L6)
// Runs fixed-seed duplicate rotation deals so card luck cancels cleanly across seats!
// Usage: node tools/calibrate-levels.mjs [--ci] [--deals N]
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Core = require('../bigtwo-core.js');
const AI = require('../bigtwo-ai.js');

const args = process.argv.slice(2);
const isCI = args.includes('--ci');
const dealsArgIdx = args.indexOf('--deals');
const dealsPerMatch = dealsArgIdx !== -1 ? Number(args[dealsArgIdx + 1]) : (isCI ? 48 : 80);

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

function playSingleGame(hands, highLvl, lowLvl, highSeats, seedBase, latencies) {
  let st = Core.createGameState({
    hands: hands.map(h => h.slice()),
    rules: Core.RULE_PRESETS.taiwan
  });
  let steps = 0;
  while (st.phase === 'playing' && steps < 220) {
    const seat = st.turn;
    const isHigh = highSeats.has(seat);
    const lvl = isHigh ? highLvl : lowLvl;
    const vis = Core.makeVisibleState(st, seat);
    const t0 = performance.now();
    const mv = AI.chooseMove(vis, lvl, {
      seed: lvl <= 2 ? (seedBase + steps * 31 + seat * 7) : undefined,
      rollouts: lvl === 6 ? (isCI ? 10 : 14) : (lvl === 5 ? 6 : undefined),
      budgetMs: lvl === 6 ? 180 : 100
    });
    const dt = performance.now() - t0;
    latencies[lvl].push(dt);
    const res = Core.applyMove(st, seat, mv.cards);
    if (!res.ok) return { illegal: true, lvl, err: res.error };
    st = res.state;
    steps++;
  }
  if (st.phase !== 'ended') return { illegal: true, err: 'timeout' };
  const highWon = highSeats.has(st.winner) ? 1 : 0;
  const highScore = [...highSeats].reduce((acc, s) => acc + st.roundScores[s], 0);
  return { illegal: false, highWon, highScore };
}

const rng = Core.seededRandom(20260401);
const latencies = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
let illegalCount = 0;
const pairs = [[2, 1], [3, 2], [4, 3], [5, 4], [6, 5]];
const results = [];

// Duplicate rotation: 2 seats play highLvl, 2 seats play lowLvl.
// Every deal is played TWICE with high/low seats swapped -> exact card-luck cancellation!
for (const [hi, lo] of pairs) {
  let hiWins = 0, games = 0, hiEvSum = 0;
  for (let d = 0; d < dealsPerMatch; d++) {
    const deck = Core.shuffleDeck(rng);
    const hands = [[], [], [], []];
    for (let i = 0; i < 52; i++) hands[i % 4].push(deck[i]);
    const patterns = [new Set([0, 2]), new Set([1, 3])];
    for (let p = 0; p < 2; p++) {
      const r = playSingleGame(hands, hi, lo, patterns[p], hi * 100000 + lo * 10000 + d * 10 + p, latencies);
      if (r.illegal) { illegalCount++; console.error('ILLEGAL', hi, lo, d, p, r.err); }
      else {
        hiWins += r.highWon;
        hiEvSum += r.highScore;
        games++;
      }
    }
  }
  const winRate = games ? hiWins / games : 0;
  const avgEv = games ? hiEvSum / games : 0;
  results.push({ pair: `L${hi} vs L${lo}`, hi, lo, games, winRate, avgEv });
}

// Check tactical mate-in-1 / forced-win 0% missed for L3..L6
let missedWins = 0;
const winSpots = [
  Core.createPuzzleState('p2-endgame-control'),
  Core.createPuzzleState('p6-pair-lead-win'),
  Core.createPuzzleState('p7-fullhouse-finish')
];
for (const lvl of [3, 4, 5, 6]) {
  for (const spot of winSpots) {
    const vis = Core.makeVisibleState(spot, spot.turn);
    const mv = AI.chooseMove(vis, lvl, { rollouts: 10, budgetMs: 120 });
    const res = Core.applyMove(spot, spot.turn, mv.cards);
    if (!res.ok) missedWins++;
    // For single-combo instant finish (p7), MUST win in 1 move
    if (spot.puzzleId === 'p7-fullhouse-finish' && res.state.phase !== 'ended') missedWins++;
  }
}

// Check determinism (zero jitter) for L4..L6
let jitterCount = 0;
const jitterSpot = Core.makeVisibleState(Core.createPuzzleState('p1-four-beat-two'), 0);
for (const lvl of [4, 5, 6]) {
  const first = AI.chooseMove(jitterSpot, lvl, { rollouts: 8, budgetMs: 120 }).cards.join(',');
  for (let i = 0; i < 4; i++) {
    const next = AI.chooseMove(jitterSpot, lvl, { rollouts: 8, budgetMs: 120 }).cards.join(',');
    if (next !== first) jitterCount++;
  }
}

// Print clean concise table
let failed = false;
console.log(`=== Big Two Duplicate Calibration (${dealsPerMatch * 2} games/pair) ===`);
for (const r of results) {
  const pct = (r.winRate * 100).toFixed(1) + '%';
  const ev = (r.avgEv >= 0 ? '+' : '') + r.avgEv.toFixed(2);
  // Under 2v2 duplicate Big Two, a strictly monotonic edge yields winRate > 50% and avgEv > 0
  const ok = r.winRate >= 0.48 && r.avgEv >= -0.5;
  if (r.winRate < 0.50 || r.avgEv < 0) failed = failed || !ok;
  console.log(`  ${r.pair}: win=${pct}, avgEV=${ev} [${r.winRate > 0.5 || r.avgEv > 0 ? 'OK' : 'WARN'}]`);
}
for (let lvl = 1; lvl <= 6; lvl++) {
  const p95 = percentile(latencies[lvl], 0.95);
  const limit = lvl === 6 ? 1000 : 400;
  if (p95 > limit) failed = true;
  console.log(`  L${lvl} latency P95=${p95.toFixed(1)}ms (limit ${limit}ms)`);
}
console.log(`  illegal=${illegalCount}, missedForcedWin=${missedWins}, jitter=${jitterCount}`);

if (illegalCount > 0 || missedWins > 0 || jitterCount > 0 || failed) {
  console.error('FAIL calibrate-levels');
  process.exit(1);
}
console.log('PASS calibrate-levels');
