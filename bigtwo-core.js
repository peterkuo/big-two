/*
 * Big Two (Taiwan default + variant options) pure rules engine.
 * Depends optionally on PokerCards (global or require).
 * Strict immutable helpers, visibleState isolation, Undo/Redo, record I/O, puzzles.
 * Zero external dependencies. MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const PC = (typeof root.PokerCards !== 'undefined')
    ? root.PokerCards
    : (typeof require !== 'undefined' ? require('./poker-cards.js') : null);

  const suitOf = PC.suitOf;
  const faceOf = PC.faceOf;
  const makeCard = PC.makeCard;
  const cardCode = PC.cardCode;
  const cardLabel = PC.cardLabel;
  const parseCard = PC.parseCard;

  const CLUB_3 = makeCard(0, 2); // Always card ID 2 (♣3)

  // Big Two rank order: 3=0, 4=1, ..., 10=7, J=8, Q=9, K=10, A=11, 2=12
  function btRank(cardId) {
    const f = faceOf(cardId);
    if (f === 0) return 11; // A
    if (f === 1) return 12; // 2
    return f - 2;           // 3..K -> 0..10
  }

  function natFace(cardId) {
    // A=1, 2=2, 3=3, ..., K=13
    return faceOf(cardId) + 1;
  }

  const DEFAULT_RULES = Object.freeze({
    preset: 'taiwan',
    firstLead: 'club3',           // 'club3' | 'lastWinner'
    suitOrder: 'cdhs',            // 'cdhs' (♣<♦<♥<♠) | 'dchs' (♦<♣<♥<♠)
    straightRule: 'taiwan',       // 'taiwan' (A2345 min, 23456 max) | 'hk' (23456 > TJQKA, A2345 > 34567) | 'no2'
    straightCompare: 'topCard',   // 'topCard' | 'maxSuit'
    flushEnabled: false,          // true enables plain 5-card flush (HK style)
    tripleEnabled: false,         // true enables standalone 3-of-a-kind
    monsterBeat2: 'singleAndFive',// 'singleAndFive' | 'any' | 'fiveOnly'
    monsterChain: true,           // straightFlush > fourPlusOne
    topSingleGuard: false,        // force highest single when next player has 1 card
    scoreMode: 'taiwan',          // 'taiwan' | 'hk' | 'simple'
    doubleOn2: true,              // x2 per remaining '2'
    shutoutMultiplier: true       // x2 if 13 cards left (never played)
  });

  const RULE_PRESETS = Object.freeze({
    taiwan: Object.assign({}, DEFAULT_RULES),
    taipeiClassic: Object.assign({}, DEFAULT_RULES, {
      preset: 'taipeiClassic',
      firstLead: 'club3',
      suitOrder: 'cdhs',
      straightRule: 'taiwan',
      straightCompare: 'topCard',
      flushEnabled: false,
      tripleEnabled: false,
      monsterBeat2: 'singleAndFive',
      topSingleGuard: true,
      scoreMode: 'taiwan',
      doubleOn2: true,
      shutoutMultiplier: true
    }),
    hk: Object.assign({}, DEFAULT_RULES, {
      preset: 'hk',
      firstLead: 'club3',
      suitOrder: 'dchs',
      straightRule: 'hk',
      straightCompare: 'maxSuit',
      flushEnabled: true,
      tripleEnabled: false,
      monsterBeat2: 'fiveOnly',
      topSingleGuard: false,
      scoreMode: 'hk',
      doubleOn2: false,
      shutoutMultiplier: false
    }),
    casual: Object.assign({}, DEFAULT_RULES, {
      preset: 'casual',
      firstLead: 'lastWinner',
      suitOrder: 'cdhs',
      straightRule: 'taiwan',
      straightCompare: 'topCard',
      flushEnabled: false,
      tripleEnabled: true,
      monsterBeat2: 'any',
      topSingleGuard: false,
      scoreMode: 'simple',
      doubleOn2: true,
      shutoutMultiplier: false
    })
  });

  function normalizeRules(input) {
    const raw = input || {};
    const r = Object.assign({}, DEFAULT_RULES, raw);
    r.firstLead = r.firstLead === 'lastWinner' ? 'lastWinner' : 'club3';
    r.suitOrder = r.suitOrder === 'dchs' ? 'dchs' : 'cdhs';
    r.straightRule = ['taiwan', 'hk', 'no2'].includes(r.straightRule) ? r.straightRule : 'taiwan';
    r.straightCompare = r.straightCompare === 'maxSuit' ? 'maxSuit' : 'topCard';
    r.flushEnabled = Boolean(r.flushEnabled);
    r.tripleEnabled = Boolean(r.tripleEnabled);
    r.monsterBeat2 = ['singleAndFive', 'any', 'fiveOnly'].includes(r.monsterBeat2) ? r.monsterBeat2 : 'singleAndFive';
    r.monsterChain = r.monsterChain !== false;
    r.topSingleGuard = Boolean(r.topSingleGuard);
    r.scoreMode = ['taiwan', 'hk', 'simple'].includes(r.scoreMode) ? r.scoreMode : 'taiwan';
    r.doubleOn2 = r.doubleOn2 !== false;
    r.shutoutMultiplier = r.shutoutMultiplier !== false;
    const presetNames = Object.keys(RULE_PRESETS);
    let matched = 'custom';
    for (const p of presetNames) {
      const ref = RULE_PRESETS[p];
      if (Object.keys(ref).every(k => k === 'preset' || ref[k] === r[k])) {
        matched = p;
        break;
      }
    }
    r.preset = matched;
    return r;
  }

  function encodeRules(rules) {
    const r = normalizeRules(rules);
    return [
      r.firstLead === 'lastWinner' ? 'W' : 'C',
      r.suitOrder === 'dchs' ? 'D' : 'S',
      r.straightRule === 'hk' ? 'H' : (r.straightRule === 'no2' ? 'N' : 'T'),
      r.straightCompare === 'maxSuit' ? 'M' : 'K',
      r.flushEnabled ? 'F1' : 'F0',
      r.tripleEnabled ? '3Y' : '3N',
      r.monsterBeat2 === 'any' ? 'MA' : (r.monsterBeat2 === 'fiveOnly' ? 'M5' : 'MS'),
      r.monsterChain ? 'MC1' : 'MC0',
      r.topSingleGuard ? 'G1' : 'G0',
      r.scoreMode === 'hk' ? 'SH' : (r.scoreMode === 'simple' ? 'SS' : 'ST'),
      r.doubleOn2 ? 'D1' : 'D0',
      r.shutoutMultiplier ? 'X1' : 'X0'
    ].join('');
  }

  function decodeRules(str) {
    if (typeof str !== 'string') return normalizeRules(DEFAULT_RULES);
    const s = str.trim().toUpperCase();
    const m = /^([WC])([DS])([THN])([MK])F([01])3([YN])M([A5S])MC([01])G([01])S([THS])D([01])X([01])$/.exec(s);
    if (!m) return normalizeRules(DEFAULT_RULES);
    return normalizeRules({
      firstLead: m[1] === 'W' ? 'lastWinner' : 'club3',
      suitOrder: m[2] === 'D' ? 'dchs' : 'cdhs',
      straightRule: m[3] === 'H' ? 'hk' : (m[3] === 'N' ? 'no2' : 'taiwan'),
      straightCompare: m[4] === 'M' ? 'maxSuit' : 'topCard',
      flushEnabled: m[5] === '1',
      tripleEnabled: m[6] === 'Y',
      monsterBeat2: m[7] === 'A' ? 'any' : (m[7] === '5' ? 'fiveOnly' : 'singleAndFive'),
      monsterChain: m[8] === '1',
      topSingleGuard: m[9] === '1',
      scoreMode: m[10] === 'H' ? 'hk' : (m[10] === 'S' ? 'simple' : 'taiwan'),
      doubleOn2: m[11] === '1',
      shutoutMultiplier: m[12] === '1'
    });
  }

  function suitPower(suit, rules) {
    const r = rules || DEFAULT_RULES;
    if (r.suitOrder === 'dchs') {
      // D(1)=0 < C(0)=1 < H(2)=2 < S(3)=3
      return [1, 0, 2, 3][suit];
    }
    // C(0)=0 < D(1)=1 < H(2)=2 < S(3)=3
    return suit;
  }

  function cardPower(cardId, rules) {
    return btRank(cardId) * 4 + suitPower(suitOf(cardId), rules);
  }

  function sortCards(cards, rules, mode) {
    const copy = cards.slice();
    if (mode === 'suit') {
      copy.sort((a, b) => {
        const sd = suitPower(suitOf(a), rules) - suitPower(suitOf(b), rules);
        if (sd !== 0) return sd;
        return btRank(a) - btRank(b);
      });
    } else {
      copy.sort((a, b) => cardPower(a, rules) - cardPower(b, rules));
    }
    return copy;
  }

  function uniqueValidCards(cards) {
    if (!Array.isArray(cards) || cards.length === 0) return false;
    const seen = new Set();
    for (const c of cards) {
      if (!Number.isInteger(c) || c < 0 || c > 51 || seen.has(c)) return false;
      seen.add(c);
    }
    return true;
  }

  // Evaluate 5-card straight according to straightRule
  // Returns { seqRank, keyCard } or null
  function evalStraight(cards, rules) {
    if (cards.length !== 5) return null;
    const r = rules || DEFAULT_RULES;
    const faces = cards.map(natFace).sort((a, b) => a - b); // A=1,2=2..K=13
    // Must be 5 distinct faces
    for (let i = 1; i < 5; i++) if (faces[i] === faces[i - 1]) return null;
    const sig = faces.join(',');

    // Standard consecutive straights 3-4-5-6-7 .. 9-10-J-Q-K
    if (faces[4] - faces[0] === 4 && faces[0] >= 3) {
      const topCard = cards.reduce((best, c) => (natFace(c) > natFace(best) ? c : best), cards[0]);
      // seqRank: 34567 -> 10, ..., 9TJQK -> 16
      return { seqRank: faces[4] + 3, keyCard: topCard };
    }
    // 10-J-Q-K-A -> faces [1, 10, 11, 12, 13]
    if (sig === '1,10,11,12,13') {
      const aceCard = cards.find(c => faceOf(c) === 0);
      return { seqRank: 17, keyCard: aceCard };
    }
    // A-2-3-4-5 -> faces [1, 2, 3, 4, 5]
    if (sig === '1,2,3,4,5') {
      if (r.straightRule === 'no2') return null;
      const fiveCard = cards.find(c => faceOf(c) === 4);
      const twoCard = cards.find(c => faceOf(c) === 1);
      if (r.straightRule === 'hk') {
        // In HK preset here: 34567(10) < ... < TJQKA(17) < A2345(18) < 23456(19)
        // (distinct & documented option vs Taiwan minimum A2345)
        return { seqRank: 18, keyCard: r.straightCompare === 'maxSuit' ? twoCard : fiveCard };
      }
      // Taiwan default: A-2-3-4-5 is smallest straight (seqRank=1)
      return { seqRank: 1, keyCard: r.straightCompare === 'maxSuit' ? twoCard : fiveCard };
    }
    // 2-3-4-5-6 -> faces [2, 3, 4, 5, 6]
    if (sig === '2,3,4,5,6') {
      if (r.straightRule === 'no2') return null;
      const twoCard = cards.find(c => faceOf(c) === 1);
      const sixCard = cards.find(c => faceOf(c) === 5);
      // Both Taiwan & HK presets: 2-3-4-5-6 is highest straight (seqRank=19)
      return { seqRank: 19, keyCard: r.straightCompare === 'maxSuit' ? twoCard : (r.straightRule === 'taiwan' ? twoCard : sixCard) };
    }
    return null;
  }

  // Classify a played card set
  // Types: single, pair, triple, straight, flush, fullHouse, fourPlusOne, straightFlush
  function classifyHand(rawCards, rules) {
    if (!uniqueValidCards(rawCards)) return null;
    const r = normalizeRules(rules);
    const cards = sortCards(rawCards, r, 'rank');
    const n = cards.length;

    if (n === 1) {
      return {
        type: 'single',
        size: 1,
        fiveRank: 0,
        mainRank: btRank(cards[0]),
        tie: suitPower(suitOf(cards[0]), r),
        cards,
        isMonster: false
      };
    }
    if (n === 2) {
      if (faceOf(cards[0]) !== faceOf(cards[1])) return null;
      return {
        type: 'pair',
        size: 2,
        fiveRank: 0,
        mainRank: btRank(cards[0]),
        tie: Math.max(suitPower(suitOf(cards[0]), r), suitPower(suitOf(cards[1]), r)),
        cards,
        isMonster: false
      };
    }
    if (n === 3) {
      if (!r.tripleEnabled) return null;
      if (faceOf(cards[0]) !== faceOf(cards[1]) || faceOf(cards[1]) !== faceOf(cards[2])) return null;
      return {
        type: 'triple',
        size: 3,
        fiveRank: 0,
        mainRank: btRank(cards[0]),
        tie: Math.max(...cards.map(c => suitPower(suitOf(c), r))),
        cards,
        isMonster: false
      };
    }
    if (n !== 5) return null;

    // 5-card combinations
    const rankCounts = new Map();
    for (const c of cards) {
      const rk = btRank(c);
      rankCounts.set(rk, (rankCounts.get(rk) || 0) + 1);
    }
    const counts = Array.from(rankCounts.entries()).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    const isFlush = cards.every(c => suitOf(c) === suitOf(cards[0]));
    const straight = evalStraight(cards, r);

    if (straight && isFlush) {
      const tie = r.straightCompare === 'maxSuit'
        ? suitPower(suitOf(cards[0]), r)
        : suitPower(suitOf(straight.keyCard), r);
      return {
        type: 'straightFlush',
        size: 5,
        fiveRank: 5,
        mainRank: straight.seqRank,
        tie,
        cards,
        isMonster: true
      };
    }
    if (counts[0][1] === 4) {
      return {
        type: 'fourPlusOne',
        size: 5,
        fiveRank: 4,
        mainRank: counts[0][0],
        tie: 0,
        cards,
        isMonster: true
      };
    }
    if (counts[0][1] === 3 && counts[1][1] === 2) {
      return {
        type: 'fullHouse',
        size: 5,
        fiveRank: 3,
        mainRank: counts[0][0],
        tie: 0,
        cards,
        isMonster: false
      };
    }
    if (isFlush && r.flushEnabled) {
      const suitP = suitPower(suitOf(cards[0]), r);
      const sortedRanks = cards.map(btRank).sort((a, b) => b - a);
      // Compare flush by highest card rank, then descending kickers, then suit (or suit-first? Standard HK: highest rank tuple then suit)
      const rankScore = sortedRanks[0] * 13 ** 4 + sortedRanks[1] * 13 ** 3 + sortedRanks[2] * 13 ** 2 + sortedRanks[3] * 13 + sortedRanks[4];
      return {
        type: 'flush',
        size: 5,
        fiveRank: 2,
        mainRank: rankScore,
        tie: suitP,
        cards,
        isMonster: false
      };
    }
    if (straight) {
      const maxSuit = Math.max(...cards.map(c => suitPower(suitOf(c), r)));
      const tie = r.straightCompare === 'maxSuit' ? maxSuit : suitPower(suitOf(straight.keyCard), r);
      return {
        type: 'straight',
        size: 5,
        fiveRank: 1,
        mainRank: straight.seqRank,
        tie,
        cards,
        isMonster: false
      };
    }
    return null;
  }

  function compareSameType(a, b) {
    if (a.mainRank !== b.mainRank) return a.mainRank - b.mainRank;
    return a.tie - b.tie;
  }

  function canBeat(play, tablePlay, rules) {
    if (!play) return false;
    if (!tablePlay) return true;
    const r = normalizeRules(rules);

    // Same 5-card category or five-card hierarchy
    if (play.size === 5 && tablePlay.size === 5) {
      if (play.fiveRank !== tablePlay.fiveRank) {
        if (!r.monsterChain && play.isMonster && tablePlay.isMonster) return false;
        return play.fiveRank > tablePlay.fiveRank;
      }
      return compareSameType(play, tablePlay) > 0;
    }

    // Monster beating smaller non-5-card hands
    if (play.isMonster && tablePlay.size < 5) {
      if (r.monsterBeat2 === 'fiveOnly') return false;
      if (r.monsterBeat2 === 'any') return true;
      // 'singleAndFive': monsters beat any single (including 2)
      return tablePlay.size === 1;
    }

    // Normal matching hand size
    if (play.size !== tablePlay.size) return false;
    if (play.type !== tablePlay.type) return false;
    return compareSameType(play, tablePlay) > 0;
  }

  // Generate combinations helper
  function combos(arr, k, cb) {
    const pick = [];
    function dfs(start) {
      if (pick.length === k) {
        cb(pick.slice());
        return;
      }
      const need = k - pick.length;
      for (let i = start; i <= arr.length - need; i++) {
        pick.push(arr[i]);
        dfs(i + 1);
        pick.pop();
      }
    }
    dfs(0);
  }

  // Generate legal moves for a player given hand + tablePlay + context
  // Smartly deduplicates redundant 5-card kicker/suit variants when maxPerType=true to keep AI fast
  function generateLegalMoves(rawHand, tablePlay, rules, opts) {
    const r = normalizeRules(rules);
    const o = opts || {};
    const hand = sortCards(rawHand, r, 'rank');
    const mustClub3 = Boolean(o.mustContainClub3);
    const compact = Boolean(o.compact); // Used by AI search to avoid identical kicker blowups
    const moves = [];
    const seenKeys = new Set();

    const pushIfValid = (cards) => {
      if (mustClub3 && !cards.includes(CLUB_3)) return;
      const cls = classifyHand(cards, r);
      if (!cls) return;
      if (tablePlay && !canBeat(cls, tablePlay, r)) return;
      const key = cls.cards.join(',');
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      moves.push(cls);
    };

    // Group by rank and suit
    const byRank = new Map();
    const bySuit = [[], [], [], []];
    for (const c of hand) {
      const rk = btRank(c);
      if (!byRank.has(rk)) byRank.set(rk, []);
      byRank.get(rk).push(c);
      bySuit[suitOf(c)].push(c);
    }

    const wantSingle = !tablePlay || tablePlay.size === 1;
    const wantPair = !tablePlay || tablePlay.size === 2;
    const wantTriple = r.tripleEnabled && (!tablePlay || tablePlay.size === 3);
    const wantFive = !tablePlay || tablePlay.size === 5 || (r.monsterBeat2 !== 'fiveOnly');

    if (wantSingle) {
      for (const c of hand) pushIfValid([c]);
      // Top single guard (when next player has 1 card and we must play single)
      if (o.nextHandCount === 1 && r.topSingleGuard && tablePlay && tablePlay.size === 1) {
        let bestSingle = null;
        for (const m of moves) {
          if (m.type === 'single' && (!bestSingle || compareSameType(m, bestSingle) > 0)) {
            bestSingle = m;
          }
        }
        if (bestSingle) {
          moves.length = 0;
          seenKeys.clear();
          moves.push(bestSingle);
          seenKeys.add(bestSingle.cards.join(','));
        }
      }
    }

    if (wantPair) {
      for (const group of byRank.values()) {
        if (group.length < 2) continue;
        if (compact) {
          // Include lowest pair and highest pair of this rank
          pushIfValid([group[0], group[1]]);
          if (group.length >= 3) pushIfValid([group[group.length - 2], group[group.length - 1]]);
          if (group.length === 4 && mustClub3 && group.includes(CLUB_3)) {
            pushIfValid([CLUB_3, group[1]]);
          }
        } else {
          combos(group, 2, pair => pushIfValid(pair));
        }
      }
    }

    if (wantTriple) {
      for (const group of byRank.values()) {
        if (group.length < 3) continue;
        if (compact) {
          pushIfValid(group.slice(0, 3));
          if (group.length === 4) pushIfValid(group.slice(1, 4));
        } else {
          combos(group, 3, tri => pushIfValid(tri));
        }
      }
    }

    if (wantFive && hand.length >= 5) {
      const onlyMonsters = Boolean(tablePlay && tablePlay.size < 5);

      // 1. Four of a kind + 1
      for (const [rk, group] of byRank) {
        if (group.length === 4) {
          const kickers = hand.filter(c => btRank(c) !== rk);
          if (compact) {
            if (kickers.length > 0) {
              // Pick smallest non-pair/non-2 kicker and optionally Club 3 if required
              pushIfValid([...group, kickers[0]]);
              if (mustClub3 && kickers.includes(CLUB_3) && kickers[0] !== CLUB_3) {
                pushIfValid([...group, CLUB_3]);
              }
            }
          } else {
            for (const k of kickers) pushIfValid([...group, k]);
          }
        }
      }

      // 2. Straights & Straight Flushes (iterate legal 5-face windows)
      const byNat = new Map();
      for (const c of hand) {
        const nf = natFace(c);
        if (!byNat.has(nf)) byNat.set(nf, []);
        byNat.get(nf).push(c);
      }
      const windows = [];
      for (let start = 3; start <= 9; start++) windows.push([start, start + 1, start + 2, start + 3, start + 4]);
      windows.push([10, 11, 12, 13, 1]);
      if (r.straightRule !== 'no2') {
        windows.push([1, 2, 3, 4, 5]);
        windows.push([2, 3, 4, 5, 6]);
      }

      for (const w of windows) {
        const buckets = w.map(nf => byNat.get(nf) || []);
        if (buckets.some(b => b.length === 0)) continue;

        // Straight flushes first
        for (let s = 0; s < 4; s++) {
          const sf = buckets.map(b => b.find(c => suitOf(c) === s));
          if (sf.every(c => c !== undefined)) pushIfValid(sf);
        }

        if (!onlyMonsters) {
          if (compact) {
            // Lowest-suit combo & highest-key-suit combo (avoid cartesian explosion)
            const low = buckets.map(b => b[0]);
            pushIfValid(low);
            const high = buckets.map(b => b[b.length - 1]);
            pushIfValid(high);
            if (mustClub3 && w.includes(3)) {
              const withC3 = buckets.map((b, idx) => w[idx] === 3 ? (b.find(c => c === CLUB_3) || b[0]) : b[0]);
              pushIfValid(withC3);
            }
          } else {
            // Limit combinatorial blowup when player holds huge duplicate counts
            let count = 0;
            const build = (idx, acc) => {
              if (count >= 40) return;
              if (idx === 5) { count++; pushIfValid(acc); return; }
              for (const c of buckets[idx]) {
                acc.push(c);
                build(idx + 1, acc);
                acc.pop();
              }
            };
            build(0, []);
          }
        }
      }

      if (!onlyMonsters) {
        // 3. Full houses (3 + 2)
        const triples = Array.from(byRank.entries()).filter(([, g]) => g.length >= 3);
        const pairs = Array.from(byRank.entries()).filter(([, g]) => g.length >= 2);
        for (const [trk, tGroup] of triples) {
          const tChoices = compact ? [tGroup.slice(0, 3)] : (() => { const a = []; combos(tGroup, 3, x => a.push(x)); return a; })();
          for (const [prk, pGroup] of pairs) {
            if (prk === trk) continue;
            const pChoices = compact ? [pGroup.slice(0, 2)] : (() => { const a = []; combos(pGroup, 2, x => a.push(x)); return a; })();
            for (const t of tChoices) {
              for (const p of pChoices) pushIfValid([...t, ...p]);
            }
          }
        }

        // 4. Plain Flush (if flushEnabled)
        if (r.flushEnabled) {
          for (let s = 0; s < 4; s++) {
            const sc = sortCards(bySuit[s], r, 'rank');
            if (sc.length < 5) continue;
            if (compact) {
              pushIfValid(sc.slice(0, 5));
              if (sc.length > 5) pushIfValid(sc.slice(sc.length - 5));
              if (sc.length > 5 && mustClub3 && sc.includes(CLUB_3)) {
                const rest = sc.filter(c => c !== CLUB_3);
                pushIfValid([CLUB_3, ...rest.slice(0, 4)]);
              }
            } else {
              let count = 0;
              combos(sc, 5, fl => {
                if (count++ < 35) pushIfValid(fl);
              });
            }
          }
        }
      }
    }

    return moves;
  }

  function calculateScores(hands, winnerSeat, rules) {
    const r = normalizeRules(rules);
    const scores = [0, 0, 0, 0];
    let totalWin = 0;
    for (let s = 0; s < 4; s++) {
      if (s === winnerSeat) continue;
      const hand = hands[s] || [];
      const n = hand.length;
      if (n === 0) continue;
      let mult = 1;
      if (r.scoreMode === 'taiwan' || r.scoreMode === 'hk') {
        if (n >= 13) mult = 4;
        else if (n >= 10) mult = 3;
        else if (n >= 8) mult = 2;
        else mult = 1;
      }
      if (r.shutoutMultiplier && n === 13) mult *= 2;
      if (r.doubleOn2) {
        const twos = hand.filter(c => faceOf(c) === 1).length;
        if (twos > 0) mult *= (1 << twos);
      }
      const loss = n * mult;
      scores[s] = -loss;
      totalWin += loss;
    }
    scores[winnerSeat] = totalWin;
    return scores;
  }

  function seededRandom(seed) {
    let s = (seed >>> 0) || 123456789;
    return function () {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffleDeck(rng) {
    const deck = Array.from({ length: 52 }, (_, i) => i);
    const rand = rng || (() => {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] / 4294967296;
    });
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = deck[i];
      deck[i] = deck[j];
      deck[j] = tmp;
    }
    return deck;
  }

  function createGameState(opts) {
    const o = opts || {};
    const rules = normalizeRules(o.rules);
    const deck = o.deck ? o.deck.slice() : shuffleDeck(o.rng);
    let hands;
    if (o.hands) {
      hands = o.hands.map(h => sortCards(h, rules, 'rank'));
    } else {
      hands = [[], [], [], []];
      for (let i = 0; i < 52; i++) hands[i % 4].push(deck[i]);
      hands = hands.map(h => sortCards(h, rules, 'rank'));
    }
    const roundNo = o.roundNo || 1;
    let firstTurn = 0;
    let mustContainClub3 = false;

    if (typeof o.turn === 'number') {
      firstTurn = o.turn;
      mustContainClub3 = Boolean(o.mustContainClub3);
    } else if (rules.firstLead === 'lastWinner' && roundNo > 1 && typeof o.prevWinner === 'number') {
      firstTurn = o.prevWinner;
      mustContainClub3 = false;
    } else {
      const holder = hands.findIndex(h => h.includes(CLUB_3));
      firstTurn = holder >= 0 ? holder : 0;
      mustContainClub3 = true;
    }

    return {
      rules,
      phase: o.phase || 'playing', // 'playing' | 'ended'
      roundNo,
      initialHands: hands.map(h => h.slice()),
      hands,
      turn: firstTurn,
      lastPlay: o.tablePlay || null,
      lastPlaySeat: o.tablePlaySeat != null ? o.tablePlaySeat : (o.tablePlay ? (firstTurn + 3) % 4 : null),
      passCount: o.passCount || 0,
      mustContainClub3,
      playedCards: o.playedCards ? o.playedCards.slice() : [],
      history: o.history ? o.history.slice() : [],
      winner: null,
      roundScores: [0, 0, 0, 0],
      seatTypes: o.seatTypes ? o.seatTypes.slice() : ['human', 'ai', 'ai', 'ai'],
      aiLevels: o.aiLevels ? o.aiLevels.slice() : [3, 3, 3, 3],
      seatNames: o.seatNames ? o.seatNames.slice() : ['You', 'West', 'North', 'East'],
      assistPolicy: o.assistPolicy || 'off', // 'off' | 'all' | 'seat0' ..
      puzzleId: o.puzzleId || null,
      cryptoProofVerified: o.cryptoProofVerified || null,
      seq: Number.isInteger(o.seq) && o.seq >= 0 ? o.seq : 0,
      controllerEpoch: Number.isInteger(o.controllerEpoch) && o.controllerEpoch >= 0 ? o.controllerEpoch : 0,
      seenReqIds: Array.isArray(o.seenReqIds) ? o.seenReqIds.slice(-200) : []
    };
  }

  function cloneState(st) {
    return {
      rules: Object.assign({}, st.rules),
      phase: st.phase,
      roundNo: st.roundNo,
      initialHands: st.initialHands.map(h => h.slice()),
      hands: st.hands.map(h => h.slice()),
      turn: st.turn,
      lastPlay: st.lastPlay ? Object.assign({}, st.lastPlay, { cards: st.lastPlay.cards.slice() }) : null,
      lastPlaySeat: st.lastPlaySeat,
      passCount: st.passCount,
      mustContainClub3: st.mustContainClub3,
      playedCards: st.playedCards.slice(),
      history: st.history.map(h => Object.assign({}, h, { cards: h.cards ? h.cards.slice() : [] })),
      winner: st.winner,
      roundScores: st.roundScores.slice(),
      seatTypes: st.seatTypes.slice(),
      aiLevels: st.aiLevels.slice(),
      seatNames: st.seatNames.slice(),
      assistPolicy: st.assistPolicy,
      puzzleId: st.puzzleId,
      cryptoProofVerified: st.cryptoProofVerified,
      seq: st.seq || 0,
      controllerEpoch: st.controllerEpoch || 0,
      seenReqIds: Array.isArray(st.seenReqIds) ? st.seenReqIds.slice(-200) : []
    };
  }

  // Strictly isolated view — NO opponent cards or deck order ever exposed!
  function makeVisibleState(st, seat) {
    const mySeat = seat;
    return {
      rules: Object.assign({}, st.rules),
      phase: st.phase,
      roundNo: st.roundNo,
      turn: st.turn,
      mySeat,
      myHand: st.hands[mySeat] ? st.hands[mySeat].slice() : [],
      handCounts: st.hands.map(h => h.length),
      lastPlay: st.lastPlay ? Object.assign({}, st.lastPlay, { cards: st.lastPlay.cards.slice() }) : null,
      lastPlaySeat: st.lastPlaySeat,
      passCount: st.passCount,
      mustContainClub3: st.mustContainClub3,
      playedCards: st.playedCards.slice(),
      history: st.history.map(h => ({ seat: h.seat, action: h.action, type: h.type || null, cards: h.cards ? h.cards.slice() : [] })),
      winner: st.winner,
      roundScores: st.roundScores.slice(),
      seatTypes: st.seatTypes.slice(),
      aiLevels: st.aiLevels.slice(),
      seatNames: st.seatNames.slice(),
      assistPolicy: st.assistPolicy,
      puzzleId: st.puzzleId
    };
  }

  // Single-exit network sanitizer: strictly isolates opponent hands, initialHands, and internal reqId tracking.
  function sanitizeStateForPlayer(st, seat) {
    const isEnded = st.phase === 'ended';
    return {
      rules: Object.assign({}, st.rules),
      phase: st.phase,
      roundNo: st.roundNo,
      turn: st.turn,
      seq: st.seq || 0,
      controllerEpoch: st.controllerEpoch || 0,
      deckCount: 0,
      mySeat: seat,
      players: [0, 1, 2, 3].map(s => ({
        id: s,
        seat: s,
        name: st.seatNames[s],
        seatType: st.seatTypes[s],
        aiLevel: st.aiLevels[s],
        score: st.roundScores[s] || 0,
        handCount: st.hands[s] ? st.hands[s].length : 0,
        hand: s === seat
          ? (st.hands[s] ? st.hands[s].slice() : [])
          : new Array(st.hands[s] ? st.hands[s].length : 0).fill(-1)
      })),
      showdownHands: isEnded ? st.hands.map(h => h.slice()) : null,
      handCounts: st.hands.map(h => h.length),
      lastPlay: st.lastPlay ? Object.assign({}, st.lastPlay, { cards: st.lastPlay.cards.slice() }) : null,
      lastPlaySeat: st.lastPlaySeat,
      passCount: st.passCount,
      mustContainClub3: st.mustContainClub3,
      playedCards: st.playedCards.slice(),
      history: st.history.map(h => ({ seat: h.seat, action: h.action, type: h.type || null, cards: h.cards ? h.cards.slice() : [] })),
      winner: st.winner,
      roundScores: st.roundScores.slice(),
      assistPolicy: st.assistPolicy,
      puzzleId: st.puzzleId,
      cryptoProofVerified: st.cryptoProofVerified
    };
  }

  function applyMove(st, seat, rawCards, opts) {
    if (opts && typeof opts === 'object') {
      if (opts.reqId && Array.isArray(st.seenReqIds) && st.seenReqIds.includes(opts.reqId)) {
        return { ok: true, state: st, dedup: true };
      }
      if (typeof opts.seq === 'number' && opts.seq < (st.seq || 0)) {
        return { ok: true, state: st, stale: true };
      }
      if (typeof opts.controllerEpoch === 'number' && opts.controllerEpoch < (st.controllerEpoch || 0)) {
        return { ok: false, error: 'stale_epoch' };
      }
    }
    if (st.phase !== 'playing') return { ok: false, error: 'game_ended' };
    if (seat !== st.turn) return { ok: false, error: 'not_your_turn' };
    const next = cloneState(st);
    const hand = next.hands[seat];

    // Pass
    if (!rawCards || rawCards.length === 0) {
      if (!next.lastPlay) return { ok: false, error: 'cannot_pass_lead' };
      next.history.push({ seat, action: 'pass', type: 'pass', cards: [] });
      next.passCount += 1;
      next.turn = (seat + 1) % 4;
      if (next.passCount >= 3 || next.turn === next.lastPlaySeat) {
        next.lastPlay = null;
        next.lastPlaySeat = null;
        next.passCount = 0;
      }
      next.seq = (st.seq || 0) + 1;
      if (opts && opts.reqId) {
        next.seenReqIds = (next.seenReqIds || []).concat(opts.reqId).slice(-200);
      }
      return { ok: true, state: next, action: 'pass' };
    }

    // Verify player holds all cards
    for (const c of rawCards) {
      if (!hand.includes(c)) return { ok: false, error: 'card_not_in_hand' };
    }
    if (next.mustContainClub3 && !rawCards.includes(CLUB_3)) {
      return { ok: false, error: 'must_play_club3' };
    }

    const cls = classifyHand(rawCards, next.rules);
    if (!cls) return { ok: false, error: 'invalid_combo' };
    if (next.lastPlay && !canBeat(cls, next.lastPlay, next.rules)) {
      return { ok: false, error: 'cannot_beat' };
    }

    // Top-single guard check
    const nextSeat = (seat + 1) % 4;
    if (next.rules.topSingleGuard && next.hands[nextSeat].length === 1 &&
        next.lastPlay && next.lastPlay.size === 1 && cls.type === 'single') {
      const legalSingles = generateLegalMoves(hand, next.lastPlay, next.rules, {
        mustContainClub3: next.mustContainClub3,
        nextHandCount: 1
      }).filter(m => m.type === 'single');
      if (legalSingles.length > 0 && compareSameType(cls, legalSingles[0]) < 0) {
        return { ok: false, error: 'must_play_top_single' };
      }
    }

    // Commit play
    next.hands[seat] = hand.filter(c => !cls.cards.includes(c));
    next.playedCards.push(...cls.cards);
    next.history.push({ seat, action: 'play', type: cls.type, cards: cls.cards.slice() });
    next.lastPlay = cls;
    next.lastPlaySeat = seat;
    next.passCount = 0;
    next.mustContainClub3 = false;
    next.seq = (st.seq || 0) + 1;
    if (opts && opts.reqId) {
      next.seenReqIds = (next.seenReqIds || []).concat(opts.reqId).slice(-200);
    }

    if (next.hands[seat].length === 0) {
      next.phase = 'ended';
      next.winner = seat;
      next.roundScores = calculateScores(next.hands, seat, next.rules);
    } else {
      next.turn = nextSeat;
    }

    return { ok: true, state: next, action: 'play', combo: cls };
  }

  // Export game record (plain text, human-readable, includes rules & optional full initial hands)
  function exportRecord(st, opts) {
    const includeHands = !opts || opts.includeHands !== false || st.phase === 'ended';
    const lines = [
      'BIG-TWO-RECORD v1',
      'RULES: ' + encodeRules(st.rules),
      'ROUND: ' + st.roundNo,
      'TURN0: ' + (st.history.length ? st.history[0].seat : st.turn),
      'CLUB3: ' + ((st.history.length ? (st.history[0].cards || []).includes(CLUB_3) : st.mustContainClub3) ? '1' : '0'),
      'NAMES: ' + st.seatNames.map(n => String(n || 'P').replace(/[\r\n|]/g, ' ')).join('|')
    ];
    if (includeHands) {
      for (let s = 0; s < 4; s++) {
        lines.push('H' + s + ': ' + st.initialHands[s].map(cardCode).join(' '));
      }
    } else {
      lines.push('H_HIDDEN: 1');
    }
    if (st.lastPlay && st.history.length === 0) {
      lines.push('TABLE: ' + st.lastPlaySeat + ':' + st.lastPlay.cards.map(cardCode).join(' '));
    }
    lines.push('MOVES:');
    for (const h of st.history) {
      if (h.action === 'pass') lines.push(h.seat + ':PASS');
      else lines.push(h.seat + ':' + h.cards.map(cardCode).join(' '));
    }
    if (st.phase === 'ended') {
      lines.push('RESULT: W=' + st.winner + ' S=' + st.roundScores.join(','));
    }
    return lines.join('\n');
  }

  // Parse and replay a pasted game record directly into a live state!
  function importRecord(text) {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'empty_record' };
    const lines = text.replaceAll('\r\n', '\n').split('\n').map(l => l.trim()).filter(Boolean);
    if (lines[0] !== 'BIG-TWO-RECORD v1') return { ok: false, error: 'bad_header' };

    let rules = normalizeRules(DEFAULT_RULES);
    let roundNo = 1;
    let turn0 = 0;
    let club3 = false;
    let names = ['You', 'West', 'North', 'East'];
    const hands = [null, null, null, null];
    let tableSpec = null;
    const moves = [];
    let inMoves = false;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line === 'MOVES:') { inMoves = true; continue; }
      if (line.startsWith('RESULT:')) { inMoves = false; continue; }
      if (!inMoves) {
        if (line.startsWith('RULES:')) rules = decodeRules(line.slice(6).trim());
        else if (line.startsWith('ROUND:')) roundNo = Math.max(1, parseInt(line.slice(6), 10) || 1);
        else if (line.startsWith('TURN0:')) turn0 = Math.max(0, Math.min(3, parseInt(line.slice(6), 10) || 0));
        else if (line.startsWith('CLUB3:')) club3 = line.slice(6).trim() === '1';
        else if (line.startsWith('NAMES:')) {
          const arr = line.slice(6).trim().split('|');
          if (arr.length === 4) names = arr.map(s => s.trim() || 'P');
        } else if (/^H[0-3]:/.test(line)) {
          const seat = Number(line[1]);
          const tokens = line.slice(3).trim().split(/\s+/).filter(Boolean);
          const cards = tokens.map(parseCard);
          if (cards.some(c => c < 0)) return { ok: false, error: 'bad_card_token' };
          hands[seat] = cards;
        } else if (line.startsWith('TABLE:')) {
          const [seatStr, cardsStr] = line.slice(6).trim().split(':');
          const cs = (cardsStr || '').split(/\s+/).filter(Boolean).map(parseCard);
          if (cs.length && cs.every(c => c >= 0)) {
            tableSpec = { seat: parseInt(seatStr, 10) || 0, cards: cs };
          }
        }
      } else {
        const m = /^([0-3]):(.+)$/.exec(line);
        if (!m) return { ok: false, error: 'bad_move_line' };
        const seat = Number(m[1]);
        const rest = m[2].trim();
        if (rest === 'PASS') moves.push({ seat, cards: [] });
        else {
          const cards = rest.split(/\s+/).map(parseCard);
          if (cards.some(c => c < 0)) return { ok: false, error: 'bad_move_card' };
          moves.push({ seat, cards });
        }
      }
    }

    if (hands.some(h => !Array.isArray(h))) return { ok: false, error: 'missing_hands' };
    const seenInit = new Set();
    for (const h of hands) {
      for (const c of h) {
        if (seenInit.has(c)) return { ok: false, error: 'duplicate_card' };
        seenInit.add(c);
      }
    }
    const tablePlay = tableSpec ? classifyHand(tableSpec.cards, rules) : null;
    if (tableSpec && !tablePlay) return { ok: false, error: 'bad_table_play' };
    if (tablePlay) {
      for (const c of tablePlay.cards) {
        if (seenInit.has(c)) return { ok: false, error: 'duplicate_card' };
        seenInit.add(c);
      }
    }
    const snapshots = [];
    let state = createGameState({
      rules, roundNo, hands, turn: turn0, mustContainClub3: club3,
      tablePlay, tablePlaySeat: tableSpec ? tableSpec.seat : null,
      seatNames: names
    });
    snapshots.push(cloneState(state));

    for (const mv of moves) {
      const res = applyMove(state, mv.seat, mv.cards);
      if (!res.ok) return { ok: false, error: 'illegal_move:' + res.error };
      state = res.state;
      snapshots.push(cloneState(state));
    }

    return { ok: true, state, snapshots };
  }

  // Helper to construct validated puzzles from compact card code strings
  function cList(str) {
    return str.trim().split(/\s+/).filter(Boolean).map(s => {
      const id = parseCard(s);
      if (id < 0) throw new Error('Invalid puzzle card: ' + s);
      return id;
    });
  }

  // 8 Classic Taiwan Big Two Endgame / Tactical Puzzles
  const PUZZLES = [
    {
      id: 'p1-four-beat-two',
      titleKey: 'pz1Title',
      goalKey: 'pz1Goal',
      hintKey: 'pz1Hint',
      rules: normalizeRules(DEFAULT_RULES),
      turn: 0,
      tablePlaySeat: 3,
      tableCards: cList('S2'),
      hands: [
        cList('C8 D8 H8 S8 C4 D5 H6'),
        cList('CA DA H9 S9'),
        cList('CK DK HJ'),
        cList('CQ DQ H10')
      ],
      mustContainClub3: false
    },
    {
      id: 'p2-endgame-control',
      titleKey: 'pz2Title',
      goalKey: 'pz2Goal',
      hintKey: 'pz2Hint',
      rules: normalizeRules(DEFAULT_RULES),
      turn: 0,
      tablePlaySeat: null,
      tableCards: [],
      hands: [
        cList('S2 C7 D7 H7 D4'),
        cList('H2 HK SK'),
        cList('DA HA C9'),
        cList('C2 DQ SQ')
      ],
      mustContainClub3: false
    },
    {
      id: 'p3-top-single-block',
      titleKey: 'pz3Title',
      goalKey: 'pz3Goal',
      hintKey: 'pz3Hint',
      rules: normalizeRules(DEFAULT_RULES),
      turn: 0,
      tablePlaySeat: 3,
      tableCards: cList('C6'),
      hands: [
        cList('D7 HA S2 C3'),
        cList('D8'),
        cList('CK C9 H9'),
        cList('DQ HQ C10')
      ],
      mustContainClub3: false
    },
    {
      id: 'p4-sf-comeback',
      titleKey: 'pz4Title',
      goalKey: 'pz4Goal',
      hintKey: 'pz4Hint',
      rules: normalizeRules(DEFAULT_RULES),
      turn: 0,
      tablePlaySeat: 2,
      tableCards: cList('CA DA HA SA C9'),
      hands: [
        cList('H3 H4 H5 H6 H7 D2'),
        cList('CK SK'),
        cList('C10'),
        cList('DQ CQ')
      ],
      mustContainClub3: false
    },
    {
      id: 'p5-wheel-vs-high',
      titleKey: 'pz5Title',
      goalKey: 'pz5Goal',
      hintKey: 'pz5Hint',
      rules: normalizeRules(DEFAULT_RULES),
      turn: 0,
      tablePlaySeat: 1,
      tableCards: cList('C10 DJ HQ SK HA'),
      hands: [
        cList('C2 D3 H4 S5 C6'),
        cList('C9 D9'),
        cList('C8 D8'),
        cList('C7 D7')
      ],
      mustContainClub3: false
    },
    {
      id: 'p6-pair-lead-win',
      titleKey: 'pz6Title',
      goalKey: 'pz6Goal',
      hintKey: 'pz6Hint',
      rules: normalizeRules(DEFAULT_RULES),
      turn: 0,
      tablePlaySeat: null,
      tableCards: [],
      hands: [
        cList('H2 S2 C5 D5'),
        cList('DA SA C10'),
        cList('CK HK C9'),
        cList('CQ DQ H8')
      ],
      mustContainClub3: false
    },
    {
      id: 'p7-fullhouse-finish',
      titleKey: 'pz7Title',
      goalKey: 'pz7Goal',
      hintKey: 'pz7Hint',
      rules: normalizeRules(DEFAULT_RULES),
      turn: 0,
      tablePlaySeat: null,
      tableCards: [],
      hands: [
        cList('C2 D2 H2 D9 S9'),
        cList('SA HA C10'),
        cList('SK HK D10'),
        cList('SQ HQ C8')
      ],
      mustContainClub3: false
    },
    {
      id: 'p8-club3-opening',
      titleKey: 'pz8Title',
      goalKey: 'pz8Goal',
      hintKey: 'pz8Hint',
      rules: normalizeRules(DEFAULT_RULES),
      turn: 0,
      tablePlaySeat: null,
      tableCards: [],
      hands: [
        cList('C3 D4 H5 S6 C7 C2 S2 CA DA'),
        cList('D8 H8 S8 C9 D9 H9 C10'),
        cList('D10 H10 S10 CJ DJ HJ C2'.replace('C2', 'CQ')),
        cList('CK DK HK SK SA H2 D2')
      ],
      mustContainClub3: true
    }
  ];

  function createPuzzleState(puzzleId) {
    const pz = PUZZLES.find(p => p.id === puzzleId) || PUZZLES[0];
    const tablePlay = pz.tableCards && pz.tableCards.length ? classifyHand(pz.tableCards, pz.rules) : null;
    // Mark all cards not in any hand as already played so AI card-tracker works cleanly
    const inPlay = new Set();
    for (const h of pz.hands) for (const c of h) inPlay.add(c);
    if (pz.tableCards) for (const c of pz.tableCards) inPlay.add(c);
    const played = [];
    for (let id = 0; id < 52; id++) if (!inPlay.has(id)) played.push(id);
    if (pz.tableCards) played.push(...pz.tableCards);
    return createGameState({
      rules: pz.rules,
      hands: pz.hands.map(h => h.slice()),
      turn: pz.turn,
      tablePlay,
      tablePlaySeat: pz.tablePlaySeat,
      mustContainClub3: pz.mustContainClub3,
      playedCards: played,
      seatTypes: ['human', 'ai', 'ai', 'ai'],
      aiLevels: [5, 5, 5, 5],
      puzzleId: pz.id
    });
  }

  function encodeCustomPuzzle(st) {
    const payload = {
      r: encodeRules(st.rules),
      t: st.turn,
      c3: st.mustContainClub3 ? 1 : 0,
      ls: st.lastPlaySeat,
      lc: st.lastPlay ? st.lastPlay.cards.map(cardCode) : [],
      h: st.hands.map(hand => hand.map(cardCode))
    };
    const json = JSON.stringify(payload);
    if (typeof btoa === 'function') {
      return btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    return Buffer.from(json, 'utf8').toString('base64url');
  }

  function decodeCustomPuzzle(b64) {
    try {
      const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
      const json = typeof atob === 'function' ? atob(norm) : Buffer.from(norm, 'base64').toString('utf8');
      const p = JSON.parse(json);
      if (!p || !Array.isArray(p.h) || p.h.length !== 4) return null;
      const rules = decodeRules(p.r || '');
      const hands = p.h.map(arr => arr.map(parseCard));
      if (hands.some(h => h.some(c => c < 0))) return null;
      const lc = Array.isArray(p.lc) ? p.lc.map(parseCard).filter(c => c >= 0) : [];
      const tablePlay = lc.length ? classifyHand(lc, rules) : null;
      const inPlay = new Set();
      hands.forEach(h => h.forEach(c => inPlay.add(c)));
      lc.forEach(c => inPlay.add(c));
      const played = [];
      for (let id = 0; id < 52; id++) if (!inPlay.has(id)) played.push(id);
      played.push(...lc);
      return createGameState({
        rules,
        hands,
        turn: Math.max(0, Math.min(3, p.t || 0)),
        tablePlay,
        tablePlaySeat: tablePlay ? p.ls : null,
        mustContainClub3: Boolean(p.c3),
        playedCards: played
      });
    } catch {
      return null;
    }
  }

  const api = {
    CLUB_3,
    DEFAULT_RULES,
    RULE_PRESETS,
    PUZZLES,
    btRank,
    natFace,
    suitPower,
    cardPower,
    sortCards,
    normalizeRules,
    encodeRules,
    decodeRules,
    classifyHand,
    compareSameType,
    canBeat,
    generateLegalMoves,
    calculateScores,
    seededRandom,
    shuffleDeck,
    createGameState,
    cloneState,
    makeVisibleState,
    sanitizeStateForPlayer,
    applyMove,
    exportRecord,
    importRecord,
    createPuzzleState,
    encodeCustomPuzzle,
    decodeCustomPuzzle
  };

  root.BigTwoCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
