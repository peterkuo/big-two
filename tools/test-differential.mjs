// Gate 1: Independent Reference Model Differential Testing
// Does NOT reuse classifyHand / canBeat / calculateScores from bigtwo-core.js.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PC = require('../poker-cards.js');
const Core = require('../bigtwo-core.js');

// ---- Independent Reference Model ----
function refRank(id) {
  const f = id % 13; // 0=A,1=2,2=3..12=K
  return f === 0 ? 11 : f === 1 ? 12 : f - 2;
}
function refSuit(id) { return Math.floor(id / 13); }
function refSuitP(s, rules) { return rules.suitOrder === 'dchs' ? [1, 0, 2, 3][s] : s; }
function refNat(id) { return (id % 13) + 1; }

function refStraight(cards, rules) {
  if (cards.length !== 5) return null;
  const ns = cards.map(refNat).sort((a, b) => a - b);
  for (let i = 1; i < 5; i++) if (ns[i] === ns[i - 1]) return null;
  const key = ns.join('-');
  if (ns[4] - ns[0] === 4 && ns[0] >= 3) {
    const k = cards.find(c => refNat(c) === ns[4]);
    return { seq: ns[4] + 3, key: k };
  }
  if (key === '1-10-11-12-13') {
    return { seq: 17, key: cards.find(c => c % 13 === 0) };
  }
  if (key === '1-2-3-4-5') {
    if (rules.straightRule === 'no2') return null;
    const k5 = cards.find(c => c % 13 === 4);
    const k2 = cards.find(c => c % 13 === 1);
    return { seq: rules.straightRule === 'hk' ? 18 : 1, key: rules.straightCompare === 'maxSuit' ? k2 : k5 };
  }
  if (key === '2-3-4-5-6') {
    if (rules.straightRule === 'no2') return null;
    const k6 = cards.find(c => c % 13 === 5);
    const k2 = cards.find(c => c % 13 === 1);
    return { seq: 19, key: rules.straightCompare === 'maxSuit' ? k2 : (rules.straightRule === 'taiwan' ? k2 : k6) };
  }
  return null;
}

function refClassify(cards, rules) {
  if (!Array.isArray(cards) || !cards.length) return null;
  const s = new Set(cards);
  if (s.size !== cards.length || cards.some(c => c < 0 || c > 51)) return null;
  const n = cards.length;
  if (n === 1) return { t: 'single', sz: 1, fr: 0, mr: refRank(cards[0]), tie: refSuitP(refSuit(cards[0]), rules), mon: false };
  if (n === 2) {
    if (cards[0] % 13 !== cards[1] % 13) return null;
    return { t: 'pair', sz: 2, fr: 0, mr: refRank(cards[0]), tie: Math.max(refSuitP(refSuit(cards[0]), rules), refSuitP(refSuit(cards[1]), rules)), mon: false };
  }
  if (n === 3) {
    if (!rules.tripleEnabled) return null;
    if (cards[0] % 13 !== cards[1] % 13 || cards[1] % 13 !== cards[2] % 13) return null;
    return { t: 'triple', sz: 3, fr: 0, mr: refRank(cards[0]), tie: Math.max(...cards.map(c => refSuitP(refSuit(c), rules))), mon: false };
  }
  if (n !== 5) return null;
  const freq = {};
  for (const c of cards) { const r = refRank(c); freq[r] = (freq[r] || 0) + 1; }
  const groups = Object.entries(freq).map(([r, cnt]) => [Number(r), cnt]).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const flush = cards.every(c => refSuit(c) === refSuit(cards[0]));
  const st = refStraight(cards, rules);
  if (st && flush) return { t: 'straightFlush', sz: 5, fr: 5, mr: st.seq, tie: rules.straightCompare === 'maxSuit' ? refSuitP(refSuit(cards[0]), rules) : refSuitP(refSuit(st.key), rules), mon: true };
  if (groups[0][1] === 4) return { t: 'fourPlusOne', sz: 5, fr: 4, mr: groups[0][0], tie: 0, mon: true };
  if (groups[0][1] === 3 && groups[1][1] === 2) return { t: 'fullHouse', sz: 5, fr: 3, mr: groups[0][0], tie: 0, mon: false };
  if (flush && rules.flushEnabled) {
    const rs = cards.map(refRank).sort((a, b) => b - a);
    const score = rs[0] * 28561 + rs[1] * 2197 + rs[2] * 169 + rs[3] * 13 + rs[4];
    return { t: 'flush', sz: 5, fr: 2, mr: score, tie: refSuitP(refSuit(cards[0]), rules), mon: false };
  }
  if (st) {
    const maxS = Math.max(...cards.map(c => refSuitP(refSuit(c), rules)));
    return { t: 'straight', sz: 5, fr: 1, mr: st.seq, tie: rules.straightCompare === 'maxSuit' ? maxS : refSuitP(refSuit(st.key), rules), mon: false };
  }
  return null;
}

function refCanBeat(a, b, rules) {
  if (!a) return false;
  if (!b) return true;
  if (a.sz === 5 && b.sz === 5) {
    if (a.fr !== b.fr) {
      if (!rules.monsterChain && a.mon && b.mon) return false;
      return a.fr > b.fr;
    }
    return a.mr !== b.mr ? a.mr > b.mr : a.tie > b.tie;
  }
  if (a.mon && b.sz < 5) {
    if (rules.monsterBeat2 === 'fiveOnly') return false;
    if (rules.monsterBeat2 === 'any') return true;
    return b.sz === 1;
  }
  if (a.sz !== b.sz || a.t !== b.t) return false;
  return a.mr !== b.mr ? a.mr > b.mr : a.tie > b.tie;
}

function refScores(hands, winner, rules) {
  const out = [0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    if (i === winner) continue;
    const n = hands[i].length;
    if (!n) continue;
    let mult = 1;
    if (rules.scoreMode === 'taiwan' || rules.scoreMode === 'hk') {
      mult = n >= 13 ? 4 : n >= 10 ? 3 : n >= 8 ? 2 : 1;
    }
    if (rules.shutoutMultiplier && n === 13) mult *= 2;
    if (rules.doubleOn2) {
      const twos = hands[i].filter(c => c % 13 === 1).length;
      mult *= Math.pow(2, twos);
    }
    const pen = n * mult;
    out[i] = -pen;
    sum += pen;
  }
  out[winner] = sum;
  return out;
}

// Run deterministic differential sweep across all 4 presets + edge cases
const rng = Core.seededRandom(20261225);
const pickN = (n) => {
  const d = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d.slice(0, n);
};

const ruleSets = [
  Core.RULE_PRESETS.taiwan,
  Core.RULE_PRESETS.taipeiClassic,
  Core.RULE_PRESETS.hk,
  Core.RULE_PRESETS.casual,
  Core.normalizeRules({ straightRule: 'no2', monsterChain: false, monsterBeat2: 'fiveOnly', doubleOn2: true, shutoutMultiplier: true })
];

let classifyChecks = 0, beatChecks = 0, scoreChecks = 0;

// Targeted tricky combos (wraparounds, wheel, 23456, monsters, flushes, triples)
const trickyStrings = [
  'CA D2 H3 S4 C5', 'C2 D3 H4 S5 C6', 'C10 DJ HQ SK HA',
  'CJ DQ HK SA C2', 'CQ DK HA S2 C3', 'CK DA H2 S3 C4', // illegal wraparounds!
  'C3 D3 H3 S3 D9', 'H3 H4 H5 H6 H7', 'C2 C5 C8 CJ CK',
  'CA DA HA C7 D7', 'S2', 'C2', 'C3', 'S3', 'SA', 'HA',
  'S2 H2', 'C3 D3', 'C9 D9 H9', 'SA HA DA'
];
const tricky = trickyStrings.map(s => s.split(' ').map(PC.parseCard));

for (const rules of ruleSets) {
  const classifiedPairs = [];
  for (const cards of tricky) {
    const a = Core.classifyHand(cards, rules);
    const b = refClassify(cards, rules);
    assert.equal(Boolean(a), Boolean(b), `classify presence mismatch ${cards}`);
    if (a && b) {
      assert.equal(a.type, b.t);
      assert.equal(a.mainRank, b.mr);
      assert.equal(a.tie, b.tie);
      assert.equal(a.isMonster, b.mon);
      classifiedPairs.push([a, b]);
    }
    classifyChecks++;
  }
  // 1000 random hands per ruleset
  for (let i = 0; i < 1000; i++) {
    const sz = [1, 2, 3, 5][Math.floor(rng() * 4)];
    const cards = pickN(sz);
    const a = Core.classifyHand(cards, rules);
    const b = refClassify(cards, rules);
    assert.equal(Boolean(a), Boolean(b), `random classify mismatch ${sz}`);
    if (a && b) {
      assert.equal(a.type, b.t);
      assert.equal(a.mainRank, b.mr);
      assert.equal(a.tie, b.tie);
      classifiedPairs.push([a, b]);
    }
    classifyChecks++;
  }
  // Exhaustive canBeat across classified pairs
  for (let i = 0; i < classifiedPairs.length; i++) {
    for (let j = 0; j < Math.min(classifiedPairs.length, 30); j++) {
      const a = classifiedPairs[i], b = classifiedPairs[j];
      assert.equal(Core.canBeat(a[0], b[0], rules), refCanBeat(a[1], b[1], rules));
      beatChecks++;
    }
  }
  // Random full game scoring checks (500 per ruleset)
  for (let i = 0; i < 500; i++) {
    const winner = Math.floor(rng() * 4);
    const deck = pickN(52);
    let idx = 0;
    const hands = [0, 1, 2, 3].map(s => {
      if (s === winner) return [];
      const cnt = 1 + Math.floor(rng() * 13);
      const h = deck.slice(idx, idx + cnt);
      idx += cnt;
      return h;
    });
    assert.deepEqual(Core.calculateScores(hands, winner, rules), refScores(hands, winner, rules));
    scoreChecks++;
  }
  // Rule encode/decode roundtrip check
  const enc = Core.encodeRules(rules);
  assert.deepEqual(Core.decodeRules(enc), rules);
}

// Verify illegal wraparound straights are strictly rejected across ALL rulesets
for (const rules of ruleSets) {
  for (const illegal of ['CJ DQ HK SA C2', 'CQ DK HA S2 C3', 'CK DA H2 S3 C4']) {
    assert.equal(Core.classifyHand(illegal.split(' ').map(PC.parseCard), rules), null, 'wraparound must be illegal');
  }
}

console.log(`PASS differential: classify=${classifyChecks}, beat=${beatChecks}, score=${scoreChecks}, rules=${ruleSets.length} (100% match)`);
