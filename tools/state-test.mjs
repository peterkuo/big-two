// 1,000-game headless stability stress test for big-two (uses webapp-kit shared-invariants.mjs)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Invariants, runStressTest } from '../../webapp-kit/tools/shared-invariants.mjs';

const require = createRequire(import.meta.url);
const Core = require('../bigtwo-core.js');
const AI = require('../bigtwo-ai.js');

const PRESET_LIST = [
  Core.RULE_PRESETS.taiwan,
  Core.RULE_PRESETS.taipeiClassic,
  Core.RULE_PRESETS.hk,
  Core.RULE_PRESETS.casual,
  Core.normalizeRules({
    straightRule: 'no2',
    monsterChain: false,
    monsterBeat2: 'fiveOnly',
    doubleOn2: true,
    shutoutMultiplier: true
  })
];

// Regression checks for QA static audit fixes (duplicate record cards, stale epoch, sanitizer masking)
{
  const dupRec = [
    'BIG-TWO-RECORD v1',
    'RULES: CSTKF03NMSMC1G0STD1X1',
    'ROUND: 1',
    'TURN0: 0',
    'CLUB3: 1',
    'H0: C3 D4',
    'H1: C3 H5',
    'H2: S6',
    'H3: S7',
    'MOVES:'
  ].join('\n');
  assert.equal(Core.importRecord(dupRec).ok, false, 'importRecord must reject duplicate cards across hands');
  assert.equal(Core.importRecord(dupRec).error, 'duplicate_card');

  const st0 = Core.createGameState({ rng: Core.seededRandom(99), rules: Core.RULE_PRESETS.taiwan });
  const badTableRec = [
    'BIG-TWO-RECORD v1',
    'RULES: CSTKF03NMSMC1G0STD1X1',
    'ROUND: 1',
    'TURN0: 0',
    'CLUB3: 0',
    'H0: C3',
    'H1: D4',
    'H2: H5',
    'H3: S6',
    'TABLE: 3:C4 D5',
    'MOVES:'
  ].join('\n');
  assert.equal(Core.importRecord(badTableRec).error, 'bad_table_play');

  const san = Core.sanitizeStateForPlayer(st0, st0.turn);
  assert.equal(san.initialHands, undefined);
  assert.equal(san.hands, undefined);
  assert.equal(san.seenReqIds, undefined);
  assert.equal(san.deckCount, 0);
  Invariants.checkInfoIsolation(san, st0.turn);
}

let completedGames = 0;

const adapter = {
  createGame(seed) {
    const rng = Core.seededRandom(seed);
    const rules = PRESET_LIST[seed % PRESET_LIST.length];
    return Core.createGameState({
      rng,
      rules,
      roundNo: 1,
      seatTypes: ['human', 'ai', 'ai', 'ai'],
      aiLevels: [1, 3, 4, 4]
    });
  },

  getTotalResources(state) {
    return state.hands.reduce((acc, h) => acc + h.length, 0) + state.playedCards.length;
  },

  isGameOver(state) {
    return state.phase === 'ended';
  },

  getCurrentActor(state) {
    return state.turn;
  },

  generateRandomAction(state, actorId, actionSeed) {
    // Exercise real AI engine on a subset of moves while keeping 1,000 games fast
    if (actionSeed % 7 === 0) {
      const vis = Core.makeVisibleState(state, actorId);
      const lvl = (actionSeed % 2 === 0) ? 3 : 4;
      const mv = AI.chooseMove(vis, lvl, { seed: actionSeed, rollouts: 2, budgetMs: 25 });
      return { seat: actorId, cards: mv.cards.slice() };
    }

    const rng = Core.seededRandom(actionSeed);
    const legal = Core.generateLegalMoves(state.hands[actorId], state.lastPlay, state.rules, {
      mustContainClub3: state.mustContainClub3,
      compact: true,
      nextHandCount: state.hands[(actorId + 1) % 4].length
    });
    const canPass = Boolean(state.lastPlay);
    if (legal.length === 0) return { seat: actorId, cards: [] };
    if (canPass && rng() < 0.28) return { seat: actorId, cards: [] };
    const chosen = legal[Math.floor(rng() * legal.length)];
    return { seat: actorId, cards: chosen.cards.slice() };
  },

  applyAction(state, action) {
    const res = Core.applyMove(state, action.seat, action.cards, {
      reqId: action.reqId,
      seq: action.seq,
      controllerEpoch: action.controllerEpoch
    });
    assert.equal(res.ok, true, `applyMove failed: ${res.error}`);
    return res.state;
  },

  simulateReconnectTakeover(state, actorId) {
    const prevEpoch = state.controllerEpoch || 0;
    const next = Core.cloneState(state);
    next.controllerEpoch = prevEpoch + 1;
    next.seatTypes[actorId] = next.seatTypes[actorId] === 'human' ? 'ai' : 'human';
    // Verify stale controllerEpoch is strictly rejected after takeover
    const staleRes = Core.applyMove(next, next.turn, [], { controllerEpoch: prevEpoch });
    assert.equal(staleRes.ok, false, '[#3 controllerEpoch] Old epoch action must be rejected');
    assert.equal(staleRes.error, 'stale_epoch');
    return next;
  },

  checkCustomInvariants(state) {
    // 52-card uniqueness conservation
    const all = [...state.hands.flat(), ...state.playedCards];
    assert.equal(all.length, 52, 'Total cards must stay 52');
    assert.equal(new Set(all).size, 52, 'Duplicate card detected');
    assert.ok((state.seenReqIds || []).length <= 200, 'seenReqIds must stay bounded');

    if (state.phase === 'ended') {
      completedGames++;
      const sum = state.roundScores.reduce((a, b) => a + b, 0);
      assert.equal(sum, 0, 'Round scores must be zero-sum');
      assert.ok(state.winner >= 0 && state.winner <= 3);
      assert.equal(state.hands[state.winner].length, 0);
      // Verify end-game lock
      assert.equal(Core.applyMove(state, state.winner, []).ok, false);
      // Verify full record export/import roundtrip every 50 games
      if (completedGames % 50 === 0) {
        const rec = Core.exportRecord(state, { includeHands: true });
        const parsed = Core.importRecord(rec);
        assert.equal(parsed.ok, true, `Record roundtrip failed: ${parsed.error}`);
        assert.deepEqual(parsed.state.roundScores, state.roundScores);
        assert.equal(parsed.state.winner, state.winner);
      }
    }
  },

  serialize(state) {
    return JSON.stringify(state);
  },

  deserialize(raw) {
    return JSON.parse(raw);
  },

  sanitizeStateForPlayer(state, actorId) {
    return Core.sanitizeStateForPlayer(state, actorId);
  },

  deriveUIState(state, actorId) {
    // Read-only derivations mirroring app.js renderers
    const sorted = Core.sortCards(state.hands[actorId] || [], state.rules, 'rank');
    const vis = Core.makeVisibleState(state, actorId);
    const playedSet = new Set(state.playedCards);
    const unseenCount = 52 - playedSet.size - sorted.length;
    return { handCount: sorted.length, unseenCount, turn: vis.turn, phase: vis.phase };
  },

  cleanup() {
    if (completedGames > 0 && completedGames % 100 === 0 && typeof global.gc === 'function') {
      global.gc();
    }
  }
};

runStressTest(adapter, {
  games: 1000,
  maxActionsPerGame: 350,
  baseSeed: 20261226,
  allowedStates: ['playing', 'ended'],
  allowNegativeChips: true,
  maxHeapGrowthMB: 35,
  label: 'big-two'
});
