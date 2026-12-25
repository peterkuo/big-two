// Gate 5: Mental Poker (SRA) Cryptographic & Adversarial P2P Tests
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MP = require('../mental-poker.js');

// Deterministic test RNG helper (real code uses crypto.getRandomValues)
function testRng() {
  return n => new Uint8Array(crypto.randomBytes(n));
}

// 1. Verify safe prime p = 2q + 1 really has both p and q prime (Miller-Rabin 48 rounds)
function isPrime(n, rounds = 48) {
  if (n < 2n) return false;
  for (const d of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n]) {
    if (n === d) return true;
    if (n % d === 0n) return false;
  }
  let d = n - 1n, s = 0;
  while ((d & 1n) === 0n) { d >>= 1n; s++; }
  for (let i = 0; i < rounds; i++) {
    const a = 2n + (BigInt('0x' + crypto.randomBytes(32).toString('hex')) % (n - 3n));
    let x = MP.modPow(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let ok = false;
    for (let r = 1; r < s; r++) {
      x = (x * x) % n;
      if (x === n - 1n) { ok = true; break; }
    }
    if (!ok) return false;
  }
  return true;
}

assert.equal(MP.P, 2n * MP.Q + 1n, 'P must equal 2Q + 1');
assert.equal(isPrime(MP.Q, 40), true, 'Q must be prime');
assert.equal(isPrime(MP.P, 40), true, 'P must be prime');

// 2. Quadratic residue privacy check: ALL 52 encoded cards have Legendre symbol == +1
const encoded = MP.encodeCardDeck(52);
for (const h of encoded) {
  const m = BigInt('0x' + h);
  assert.equal(MP.modPow(m, MP.Q, MP.P), 1n, 'Card encoding must lie in Q_p (no parity leak)');
}

// 3. Mode A: One-shot hand dealing (Big Two / Chinese Poker: 4 players x 13 cards)
const t0 = Date.now();
const sessionA = MP.runFullProtocol(['P0', 'P1', 'P2', 'P3'], { deckSize: 52, handSize: 13, rng: testRng() });
const hands = sessionA.dealHands();
const allDealt = [...hands.P0, ...hands.P1, ...hands.P2, ...hands.P3];
assert.equal(allDealt.length, 52);
assert.equal(new Set(allDealt).size, 52, 'All 52 cards must be unique across hands');
assert.equal(sessionA.plan.publicStock.length, 0);
const proofA = sessionA.buildProofBundle();
const verA = MP.verifyProofBundle(proofA);
assert.equal(verA.ok, true, 'Valid proof bundle must verify: ' + verA.errors.join(', '));
const modeAMs = Date.now() - t0;

// 4. Mode B: Progressive public stock flipping (Pick Red: 3 players x 8 cards + 28 public stock cards!)
const sessionB = MP.runFullProtocol(['A', 'B', 'C'], { deckSize: 52, handSize: 8, rng: testRng() });
const handsB = sessionB.dealHands();
assert.equal(handsB.A.length + handsB.B.length + handsB.C.length, 24);
assert.equal(sessionB.plan.publicStock.length, 28);
const flipped = [];
let nxt;
while ((nxt = sessionB.flipNextPublicCard()) !== null) flipped.push(nxt.card);
assert.equal(flipped.length, 28);
assert.equal(sessionB.flipNextPublicCard(), null);
const allB = [...handsB.A, ...handsB.B, ...handsB.C, ...flipped];
assert.equal(new Set(allB).size, 52, 'Hands + progressively flipped stock must equal 52 unique cards');
assert.equal(MP.verifyProofBundle(sessionB.buildProofBundle()).ok, true);

// 5. Partial key release NEVER decrypts un-shared slot
const lookup = MP.buildCardLookup(52);
const targetSlot = 0;
const otherSlot = 1;
const partialKeys = sessionA.participants.slice(0, 3).map(p => p.cardKeys[targetSlot].d);
assert.throws(() => MP.unsealSlotCard(sessionA.relockedDeck, targetSlot, partialKeys, lookup), '3 of 4 keys must fail to decrypt');
const wrongSlotKeys = sessionA.participants.map((p, idx) => idx === 0 ? p.cardKeys[otherSlot].d : p.cardKeys[targetSlot].d);
assert.throws(() => MP.unsealSlotCard(sessionA.relockedDeck, targetSlot, wrongSlotKeys, lookup), 'Mismatched slot key must fail');

// 6. Voluntary leave key handover: AI takes over remaining slots and proof stays valid
const leavingSeat = sessionA.participants[2];
const remainingSlots = sessionA.plan.hands.P2.slice(3);
const bundle = MP.exportRemainingKeys(leavingSeat, remainingSlots);
const substitute = { deckSize: 52, cardKeys: [] };
MP.importSeatKeys(substitute, bundle);
for (const slot of remainingSlots) {
  const ds = [
    sessionA.participants[0].cardKeys[slot].d,
    sessionA.participants[1].cardKeys[slot].d,
    substitute.cardKeys[slot].d,
    sessionA.participants[3].cardKeys[slot].d
  ];
  const card = MP.unsealSlotCard(sessionA.relockedDeck, slot, ds, lookup);
  assert.ok(card >= 0 && card < 52);
}

// 7. Adversarial Tamper Detection (ALL must be rejected!)
// 7a. Tampered prime
const badPrime = structuredClone(proofA); badPrime.primeHex = 'ff';
assert.equal(MP.verifyProofBundle(badPrime).ok, false);
// 7b. Tampered outer key
const badKey = structuredClone(proofA); badKey.participants[1].outerKey.e = '3';
assert.equal(MP.verifyProofBundle(badKey).ok, false);
// 7c. Shuffle card substitution
const badShuffle = structuredClone(proofA);
badShuffle.shuffleTranscript[1][0] = badShuffle.shuffleTranscript[1][1];
assert.equal(MP.verifyProofBundle(badShuffle).ok, false);
// 7d. Relock swap/tamper
const badRelock = structuredClone(proofA);
const tmpSlot = badRelock.relockTranscript[2][0];
badRelock.relockTranscript[2][0] = badRelock.relockTranscript[2][1];
badRelock.relockTranscript[2][1] = tmpSlot;
assert.equal(MP.verifyProofBundle(badRelock).ok, false);
// 7e. Tampered per-card key
const badCardKey = structuredClone(proofA);
badCardKey.participants[0].cardKeys[5].d = badCardKey.participants[0].cardKeys[6].d;
assert.equal(MP.verifyProofBundle(badCardKey).ok, false);

// 8. Spectator envelope filter blocks ALL private keys & private hands
assert.equal(MP.sanitizeForSpectator({ type: 'mp_card_key', scope: 'private', d: 'abc' }), null);
assert.equal(MP.sanitizeForSpectator({ type: 'mp_hand_private', cards: [1, 2] }), null);
assert.equal(MP.sanitizeForSpectator({ type: 'mp_key_handover', keys: {} }), null);
assert.ok(MP.sanitizeForSpectator({ type: 'mp_card_key', scope: 'public', d: 'abc' }));
assert.ok(MP.sanitizeForSpectator({ type: 'play', seat: 1, cards: [2] }));

console.log(`PASS crypto-p2p: safe-prime-257=OK, Qp-privacy=OK, modeA=${modeAMs}ms, modeB-stock=28/28, handover=OK, tamper-reject=5/5, spectator-filter=OK`);
