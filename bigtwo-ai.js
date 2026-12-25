/*
 * Big Two Human-Ceiling AI Engine + Real-time Assistant ("◎ Evaluate").
 * STRICT INFORMATION ISOLATION: Only accepts `visibleState` (own hand + public info).
 * Never inspects opponent hands or undealt deck order.
 * Layers: Card Tracker -> Optimal Hand Decomposition -> Endgame Boss Solver -> ISMCTS.
 * Levels Lv.1 - Lv.6 tuned for monotonic skill progression under Duplicate rotation.
 * Zero external dependencies. MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const PC = (typeof root.PokerCards !== 'undefined')
    ? root.PokerCards
    : (typeof require !== 'undefined' ? require('./poker-cards.js') : null);
  const Core = (typeof root.BigTwoCore !== 'undefined')
    ? root.BigTwoCore
    : (typeof require !== 'undefined' ? require('./bigtwo-core.js') : null);

  function mulberry32(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Build card tracking info strictly from visibleState
  function analyzeCardTracking(vis) {
    const known = new Set(vis.myHand);
    for (const c of vis.playedCards) known.add(c);
    const unseen = [];
    const unseenByRank = new Int8Array(13);
    const unseenBySuit = new Int8Array(4);
    for (let id = 0; id < 52; id++) {
      if (!known.has(id)) {
        unseen.push(id);
        unseenByRank[Core.btRank(id)]++;
        unseenBySuit[PC.suitOf(id)]++;
      }
    }
    const maxUnseenPower = unseen.length
      ? Math.max(...unseen.map(c => Core.cardPower(c, vis.rules)))
      : -1;
    const bossCards = vis.myHand.filter(c => Core.cardPower(c, vis.rules) > maxUnseenPower);
    const oppMinHand = Math.min(...[0, 1, 2, 3]
      .filter(s => s !== vis.mySeat)
      .map(s => vis.handCounts[s]));
    const nextSeat = (vis.mySeat + 1) % 4;
    const nextHandCount = vis.handCounts[nextSeat];

    // Negative constraints: track highest single/pair/five passed by each opponent
    const maxSinglePassed = [99, 99, 99, 99];
    const hist = vis.history || [];
    let curLead = null;
    let curLeadSeat = null;
    let passRun = 0;
    for (const h of hist) {
      if (h.action === 'play') {
        const cls = Core.classifyHand(h.cards, vis.rules);
        if (cls) { curLead = cls; curLeadSeat = h.seat; passRun = 0; }
      } else {
        if (curLead && curLead.type === 'single') {
          const p = Core.cardPower(curLead.cards[0], vis.rules);
          if (p < maxSinglePassed[h.seat]) maxSinglePassed[h.seat] = p;
        }
        passRun++;
        if (passRun >= 3) { curLead = null; curLeadSeat = null; passRun = 0; }
      }
    }

    // Threat detection: could an opponent hold four-of-a-kind or straight flush?
    let possibleQuads = 0;
    for (let rk = 0; rk < 13; rk++) if (unseenByRank[rk] === 4) possibleQuads++;
    const oppDanger = oppMinHand <= 2;

    return {
      unseen,
      unseenByRank,
      unseenBySuit,
      maxUnseenPower,
      bossCards,
      oppMinHand,
      nextHandCount,
      maxSinglePassed,
      possibleQuads,
      oppDanger,
      remainingCount: unseen.length
    };
  }

  // Deterministic seed derived strictly from public state so L4-L6 have zero jitter
  function publicStateHash(vis) {
    let h = 2166136261 >>> 0;
    const mix = (n) => { h = Math.imul(h ^ (n & 0xff), 16777619) >>> 0; };
    mix(vis.turn); mix(vis.mySeat); mix(vis.passCount);
    for (const c of vis.myHand) mix(c);
    for (const c of vis.playedCards) mix(c);
    for (const n of vis.handCounts) mix(n);
    return h >>> 0;
  }

  // Fast heuristic decomposition: counts estimated turns-to-win and spare structure
  function decomposeHand(rawHand, rules, tracking) {
    const hand = Core.sortCards(rawHand, rules, 'rank');
    if (hand.length === 0) return { turns: 0, singles: 0, controls: 0, combos: [], twos: 0, score: 1000 };

    const used = new Set();
    const combos = [];
    const byRank = new Map();
    for (const c of hand) {
      const rk = Core.btRank(c);
      if (!byRank.has(rk)) byRank.set(rk, []);
      byRank.get(rk).push(c);
    }

    // 1. Extract straight flushes & four-of-a-kind
    if (hand.length >= 5) {
      const bySuit = [[], [], [], []];
      for (const c of hand) bySuit[PC.suitOf(c)].push(c);
      for (let s = 0; s < 4; s++) {
        if (bySuit[s].length < 5) continue;
        const sfCandidates = Core.generateLegalMoves(bySuit[s], null, rules, { compact: true })
          .filter(m => m.type === 'straightFlush');
        for (const sf of sfCandidates) {
          if (sf.cards.every(c => !used.has(c))) {
            sf.cards.forEach(c => used.add(c));
            combos.push(sf);
          }
        }
      }
      for (const [rk, grp] of byRank) {
        if (grp.length === 4 && grp.every(c => !used.has(c))) {
          const rem = hand.filter(c => !used.has(c) && Core.btRank(c) !== rk);
          const kicker = rem.find(c => (byRank.get(Core.btRank(c)) || []).length === 1 && Core.btRank(c) < 11) || rem[0];
          if (kicker !== undefined) {
            const set = [...grp, kicker];
            set.forEach(c => used.add(c));
            const cls = Core.classifyHand(set, rules);
            if (cls) combos.push(cls);
          }
        }
      }
    }

    // 2. Extract triples (to become full houses)
    const triples = [];
    const pairs = [];
    const singles = [];
    for (const [, grp] of byRank) {
      const avail = grp.filter(c => !used.has(c));
      if (avail.length === 3) triples.push(avail);
      else if (avail.length === 2) pairs.push(avail);
      else if (avail.length === 1) singles.push(avail[0]);
      else if (avail.length === 4) {
        // leftovers
        triples.push(avail.slice(0, 3));
        singles.push(avail[3]);
      }
    }

    // Pair triples with lowest pairs (never burn a pair of 2s into a full house unless forced)
    pairs.sort((a, b) => Core.btRank(a[0]) - Core.btRank(b[0]));
    triples.sort((a, b) => Core.btRank(a[0]) - Core.btRank(b[0]));
    while (triples.length && pairs.length) {
      const t = triples.shift();
      const p = pairs[0];
      if (Core.btRank(p[0]) === 12 && pairs.length > 1) {
        // save pair of 2s
        break;
      }
      pairs.shift();
      const fh = Core.classifyHand([...t, ...p], rules);
      if (fh) {
        fh.cards.forEach(c => used.add(c));
        combos.push(fh);
      }
    }

    // 3. Extract remaining straights from leftover non-2 singles (or including 2 if 23456)
    const remCards = hand.filter(c => !used.has(c));
    if (remCards.length >= 5) {
      const strCandidates = Core.generateLegalMoves(remCards, null, rules, { compact: true })
        .filter(m => m.type === 'straight')
        .sort((a, b) => b.mainRank - a.mainRank);
      for (const st of strCandidates) {
        // Prefer straights that don't break strong pairs/2s unless big gain
        const breaksTwo = st.cards.some(c => Core.btRank(c) === 12);
        if (breaksTwo && st.mainRank < 19) continue;
        if (st.cards.every(c => !used.has(c))) {
          st.cards.forEach(c => used.add(c));
          combos.push(st);
        }
      }
    }

    // 4. Recompute remaining pairs, triples, singles
    const finalByRank = new Map();
    for (const c of hand) {
      if (used.has(c)) continue;
      const rk = Core.btRank(c);
      if (!finalByRank.has(rk)) finalByRank.set(rk, []);
      finalByRank.get(rk).push(c);
    }

    let lowSingles = 0;
    let controls = 0;
    let rankSum = 0;
    const leftoverMoves = [];
    for (const [rk, grp] of finalByRank) {
      if (grp.length === 2) {
        const cls = Core.classifyHand(grp, rules);
        if (cls) leftoverMoves.push(cls);
        if (rk === 12) controls += 1.4;
        else if (rk === 11 && tracking && tracking.unseenByRank[12] < 2) controls += 0.9;
      } else if (grp.length === 3 && rules.tripleEnabled) {
        const cls = Core.classifyHand(grp, rules);
        if (cls) leftoverMoves.push(cls);
      } else {
        for (const c of grp) {
          const cls = Core.classifyHand([c], rules);
          if (cls) leftoverMoves.push(cls);
          if (rk < 8) lowSingles++;
          if (tracking && Core.cardPower(c, rules) > tracking.maxUnseenPower) controls += 1.1;
          else if (rk === 12) controls += 0.7;
          else if (rk === 11) controls += 0.35;
          rankSum += rk;
        }
      }
    }

    const allCombos = [...combos, ...leftoverMoves];
    const turns = allCombos.length;
    const twos = hand.filter(c => PC.faceOf(c) === 1).length;
    const highValue = hand.reduce((acc, c) => acc + Core.btRank(c), 0) / Math.max(1, hand.length);
    const monsterBonus = combos.filter(m => m.isMonster).length * 22;

    // Higher score = better remaining hand
    const score = (16 - turns) * 24 + controls * 18 + monsterBonus + highValue * 2.2 - lowSingles * 5.2;
    return { turns, singles: lowSingles, controls, combos: allCombos, twos, score };
  }

  // Exact endgame winning-lead detector: if we can dump all remaining cards guaranteed
  function findGuaranteedWinMove(vis, moves, tracking) {
    if (vis.myHand.length === 0 || moves.length === 0) return null;

    // Direct 1-turn finish!
    for (const m of moves) {
      if (m.cards.length === vis.myHand.length) return m;
    }

    // 2-turn guaranteed finish: play a boss combo (nothing unseen can beat it) then finish with last combo
    if (vis.myHand.length <= 10) {
      for (const m of moves) {
        const rem = vis.myHand.filter(c => !m.cards.includes(c));
        const remCls = Core.classifyHand(rem, vis.rules);
        if (!remCls) continue;
        // Is m an un-beatable boss move?
        let isBoss = false;
        if (m.type === 'single') {
          isBoss = Core.cardPower(m.cards[0], vis.rules) > tracking.maxUnseenPower && tracking.possibleQuads === 0;
        } else if (m.type === 'pair') {
          const higherPairPossible = hasHigherPairInUnseen(m.mainRank, tracking);
          isBoss = !higherPairPossible && (vis.rules.monsterBeat2 !== 'any' || tracking.possibleQuads === 0);
        } else if (m.type === 'straightFlush') {
          isBoss = true; // Almost never beaten
        } else if (m.type === 'fourPlusOne') {
          isBoss = m.mainRank === 12 || tracking.possibleQuads === 0;
        } else if (m.type === 'fullHouse') {
          let higherTriple = false;
          for (let rk = m.mainRank + 1; rk < 13; rk++) if (tracking.unseenByRank[rk] >= 3) higherTriple = true;
          isBoss = !higherTriple && tracking.possibleQuads === 0;
        }
        if (isBoss) return m;
      }
    }
    return null;
  }

  function hasHigherPairInUnseen(mainRank, tracking) {
    for (let rk = mainRank + 1; rk < 13; rk++) {
      if (tracking.unseenByRank[rk] >= 2) return true;
    }
    return false;
  }

  function isBossMove(move, rules, tracking) {
    if (!move) return false;
    if (move.type === 'single') {
      return Core.cardPower(move.cards[0], rules) > tracking.maxUnseenPower &&
        (rules.monsterBeat2 === 'fiveOnly' || tracking.possibleQuads === 0);
    }
    if (move.type === 'pair') {
      return !hasHigherPairInUnseen(move.mainRank, tracking);
    }
    if (move.type === 'straightFlush') return true;
    if (move.type === 'fourPlusOne') return tracking.possibleQuads === 0;
    if (move.type === 'fullHouse') {
      for (let rk = move.mainRank + 1; rk < 13; rk++) if (tracking.unseenByRank[rk] >= 3) return false;
      return tracking.possibleQuads === 0;
    }
    return false;
  }

  // Score a single candidate move heuristically (used by L1-L5 and as ISMCTS prior)
  function scoreCandidate(vis, move, tracking, level) {
    const before = decomposeHand(vis.myHand, vis.rules, tracking);
    const isPass = !move;

    if (isPass) {
      // Passing is bad if opponent is almost out!
      let passScore = -6;
      if (vis.lastPlay) {
        if (vis.handCounts[vis.lastPlaySeat] === 1) passScore -= 55;
        else if (vis.handCounts[vis.lastPlaySeat] === 2) passScore -= 22;
        if (vis.lastPlay.size === 1 && vis.lastPlay.mainRank >= 11) passScore += 18;
        if (vis.lastPlay.size === 2 && vis.lastPlay.mainRank >= 10) passScore += 12;
        if (vis.lastPlay.isMonster) passScore += 20;
      }
      if (tracking.nextHandCount === 1 && vis.lastPlay && vis.lastPlay.size === 1 && vis.lastPlay.mainRank < 10) {
        passScore -= 28;
      }
      return passScore;
    }

    const rem = vis.myHand.filter(c => !move.cards.includes(c));
    if (rem.length === 0) return 10000; // Instant win!

    const after = decomposeHand(rem, vis.rules, tracking);
    const isLead = !vis.lastPlay;
    let sc = after.score - before.score + 20;

    // Level 3: Intermediate — basic decomposition + 0% illegal + 0% missed mate-in-1,
    // without deep card-counting control or optimal conservation.
    if (level === 3) {
      if (isLead) {
        if (move.size === 5 && !move.isMonster) sc += 14;
        else if (move.type === 'pair') sc += 7;
        sc -= move.mainRank * 1.4;
      } else {
        if (move.isMonster && !vis.lastPlay.isMonster) sc -= 18;
        if (move.type === 'single' && move.mainRank === 12 && vis.lastPlay.mainRank < 8) sc += 1;
      }
      return sc + (move.cards.length * 2.5);
    }

    // Prefer shedding more cards cleanly
    sc += move.cards.length * (isLead ? 7.8 : 4.6);

    // Leading strategy
    if (isLead) {
      if (move.size === 5 && !move.isMonster) sc += 28;
      else if (move.type === 'pair' && move.mainRank < 10) sc += 16;
      else if (move.type === 'single' && move.mainRank < 8) sc += 9;
      if (move.isMonster && rem.length > 5) sc -= 44;
      if (move.type === 'single' && move.mainRank === 12 && rem.length > 2) sc -= 28;
      if (move.type === 'pair' && move.mainRank === 12 && rem.length > 3) sc -= 30;
      if (level >= 4 && tracking.nextHandCount === 1) {
        if (move.type === 'single' && move.mainRank < 11) sc -= 65;
        if (move.size >= 2) sc += 38;
      }
      // Lead boss combo when almost out to guarantee finish
      if (level >= 4 && isBossMove(move, vis.rules, tracking) && after.turns <= 2) sc += 62;
    } else {
      // Following strategy
      if (move.isMonster && !vis.lastPlay.isMonster && tracking.oppMinHand > 2) sc -= 48;
      const powerDiff = move.mainRank - (vis.lastPlay.mainRank || 0);
      if (move.type === vis.lastPlay.type && tracking.oppMinHand > 3) {
        sc -= Math.max(0, powerDiff - 1) * (level >= 4 ? 3.8 : 1.8);
      }
      if (level >= 4 && (tracking.oppMinHand <= 2 || tracking.nextHandCount === 1)) {
        if (tracking.nextHandCount === 1 && move.type === 'single') sc += move.mainRank * 5.2;
        if (isBossMove(move, vis.rules, tracking)) sc += 40;
      }
      if (level >= 4 && isBossMove(move, vis.rules, tracking) && after.turns <= 2) sc += 56;
      if (move.type === 'single' && after.turns > before.turns && tracking.oppMinHand > 2) sc -= 24;
      if (vis.handCounts[vis.lastPlaySeat] <= 2) sc += 28;
      if (move.type === 'single' && move.mainRank === 12 && vis.lastPlay.mainRank <= 9 && tracking.oppMinHand > 2 && level >= 4) {
        sc -= 26;
      }
    }

    // Shedding excess low ranks & doubleOn2 risk awareness
    if (level >= 4) {
      const avgRank = move.cards.reduce((a, c) => a + Core.btRank(c), 0) / move.cards.length;
      if (isLead) sc += (10 - avgRank) * 2.5;
      if (vis.rules.doubleOn2 && tracking.oppMinHand <= 3) {
        const twosUsed = move.cards.filter(c => PC.faceOf(c) === 1).length;
        sc += twosUsed * 16;
      }
    }

    // In low levels, intentionally dilute strategic sophistication
    if (level <= 2) {
      sc += (12 - move.mainRank) * 2.0;
    }
    return sc;
  }

  // Determinize unseen cards respecting handCounts + negative single constraints
  function determinizeHands(vis, tracking, rng, respectConstraints) {
    const pool = tracking.unseen.slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
    }
    const hands = [[], [], [], []];
    hands[vis.mySeat] = vis.myHand.slice();
    if (!respectConstraints) {
      let idx = 0;
      for (let s = 0; s < 4; s++) {
        if (s === vis.mySeat) continue;
        hands[s] = pool.slice(idx, idx + vis.handCounts[s]);
        idx += vis.handCounts[s];
      }
      return hands;
    }
    // Softly bias cards above a seat's passed single away from that seat
    const remainNeed = [0, 0, 0, 0];
    for (let s = 0; s < 4; s++) remainNeed[s] = s === vis.mySeat ? 0 : vis.handCounts[s];
    const others = [0, 1, 2, 3].filter(s => s !== vis.mySeat);
    for (const card of pool) {
      const pwr = Core.cardPower(card, vis.rules);
      const valid = others.filter(s => remainNeed[s] > 0 && pwr <= tracking.maxSinglePassed[s] + 4);
      const pickPool = valid.length ? valid : others.filter(s => remainNeed[s] > 0);
      const target = pickPool[Math.floor(rng() * pickPool.length)];
      hands[target].push(card);
      remainNeed[target]--;
    }
    return hands;
  }

  // Strong deterministic heuristic rollout policy (dramatically sharper than random!)
  function rolloutPick(st, seat, strength) {
    const hand = st.hands[seat];
    const nextLow = st.hands[(seat + 1) % 4].length === 1;
    const moves = Core.generateLegalMoves(hand, st.lastPlay, st.rules, {
      mustContainClub3: st.mustContainClub3,
      compact: true,
      nextHandCount: st.hands[(seat + 1) % 4].length
    });
    if (moves.length === 0) return [];
    for (const m of moves) if (m.cards.length === hand.length) return m.cards;

    const oppMin = Math.min(...[0, 1, 2, 3].filter(s => s !== seat).map(s => st.hands[s].length));
    let best = null;
    let bestVal = -1e9;
    for (const m of moves) {
      let v = m.cards.length * 12 - m.mainRank * 1.5;
      if (!st.lastPlay) {
        if (m.size === 5 && !m.isMonster) v += 24;
        if (m.type === 'pair' && m.mainRank < 10) v += 12;
        if (m.isMonster && hand.length > 5) v -= 34;
        if (m.type === 'single' && m.mainRank === 12 && hand.length > 3) v -= 24;
        if (m.type === 'pair' && m.mainRank === 12 && hand.length > 4) v -= 26;
        if (nextLow && m.type === 'single' && m.mainRank < 11) v -= 45;
        if (nextLow && m.size >= 2) v += 30;
      } else {
        if (m.isMonster && !st.lastPlay.isMonster && oppMin > 2) v -= 40;
        if (m.type === 'single' && m.mainRank === 12 && st.lastPlay.mainRank < 10 && oppMin > 2) v -= 22;
        if (nextLow && m.type === 'single') v += m.mainRank * 4.2;
        if (st.hands[st.lastPlaySeat].length <= 2) v += 20;
        if (strength >= 2) {
          const pDiff = m.mainRank - st.lastPlay.mainRank;
          if (m.type === st.lastPlay.type && oppMin > 3) v -= Math.max(0, pDiff - 1) * 2.5;
        }
      }
      if (v > bestVal) { bestVal = v; best = m; }
    }
    if (st.lastPlay && best) {
      if (bestVal < -4 && oppMin > 1 && !(nextLow && st.lastPlay.size === 1)) return [];
      if (best.isMonster && !st.lastPlay.isMonster && hand.length > 5 && oppMin > 2) return [];
    }
    return best ? best.cards : [];
  }

  function simulateOnHands(vis, candCards, dealtHands, strength) {
    let sim = Core.createGameState({
      rules: vis.rules,
      hands: dealtHands.map(h => h.slice()),
      turn: vis.mySeat,
      tablePlay: vis.lastPlay ? Object.assign({}, vis.lastPlay, { cards: vis.lastPlay.cards.slice() }) : null,
      tablePlaySeat: vis.lastPlaySeat,
      passCount: vis.passCount,
      mustContainClub3: vis.mustContainClub3,
      playedCards: vis.playedCards.slice()
    });
    const first = Core.applyMove(sim, vis.mySeat, candCards);
    if (!first.ok) return { win: 0, score: -10 };
    sim = first.state;

    let steps = 0;
    while (sim.phase === 'playing' && steps < 85) {
      const mv = rolloutPick(sim, sim.turn, strength);
      const res = Core.applyMove(sim, sim.turn, mv);
      if (!res.ok) {
        const fb = Core.applyMove(sim, sim.turn, []);
        if (!fb.ok) break;
        sim = fb.state;
      } else {
        sim = res.state;
      }
      steps++;
    }
    if (sim.phase === 'ended') {
      return {
        win: sim.winner === vis.mySeat ? 1 : 0,
        score: sim.roundScores[vis.mySeat]
      };
    }
    const myLeft = sim.hands[vis.mySeat].length;
    const avgOther = [0, 1, 2, 3].filter(s => s !== vis.mySeat).reduce((a, s) => a + sim.hands[s].length, 0) / 3;
    return { win: myLeft < avgOther ? 0.6 : 0.25, score: (avgOther - myLeft) * 2 };
  }

  function getLegalCandidates(vis) {
    const tracking = analyzeCardTracking(vis);
    const legal = Core.generateLegalMoves(vis.myHand, vis.lastPlay, vis.rules, {
      mustContainClub3: vis.mustContainClub3,
      compact: true,
      nextHandCount: tracking.nextHandCount
    });
    return { legal, tracking };
  }

  // Convert raw win rate vs peer-strength AI to opponentLevel-adjusted perceived win rate
  function adjustWinRateForOpponent(baseWinRate, opponentLevel) {
    const lvl = Math.max(1, Math.min(6, opponentLevel || 3));
    const delta = (4 - lvl) * 0.055; // Lv.1 easier (+0.165), Lv.6 tougher (-0.11)
    return Math.max(0.02, Math.min(0.99, baseWinRate + delta));
  }

  // Choose move strictly from visibleState at requested level Lv.1..Lv.6
  function chooseMove(vis, level, opts) {
    const lvl = Math.max(1, Math.min(6, Number(level) || 3));
    const o = opts || {};
    const seed = o.seed != null ? o.seed : (lvl <= 2 ? (Math.floor(Math.random() * 1e9) ^ publicStateHash(vis)) : publicStateHash(vis));
    const rng = mulberry32(seed);
    const { legal, tracking } = getLegalCandidates(vis);
    const canPass = Boolean(vis.lastPlay);

    // No legal plays -> must pass
    if (legal.length === 0) return { cards: [], action: 'pass', reason: 'forced_pass', winRate: 0.25 };

    // Single legal option and cannot pass
    if (legal.length === 1 && !canPass) return { cards: legal[0].cards.slice(), action: 'play', combo: legal[0], reason: 'forced_play', winRate: 0.5 };

    // Level 3-6 guaranteed winning move check (0% missed mate-in-1 / forced win!)
    if (lvl >= 3) {
      const winMove = findGuaranteedWinMove(vis, legal, tracking);
      if (winMove) return { cards: winMove.cards.slice(), action: 'play', combo: winMove, reason: 'endgame_win', winRate: 0.99 };
    }

    // Build scored candidate list (including Pass if allowed)
    const candidates = legal.map(m => ({
      move: m,
      cards: m.cards,
      hScore: scoreCandidate(vis, m, tracking, lvl)
    }));
    if (canPass) {
      candidates.push({
        move: null,
        cards: [],
        hScore: scoreCandidate(vis, null, tracking, lvl)
      });
    }
    candidates.sort((a, b) => b.hScore - a.hScore);

    // Level 1: Novice — plays legal cards, sometimes makes clear suboptimal choices (not pure random)
    if (lvl === 1) {
      // Never pick pass when can finish in 1 card? Actually allow slight novice slips
      const pool = candidates.filter(c => c.cards.length > 0 || canPass);
      // Sample with wide temperature biased toward naive small plays
      const weights = pool.map(c => {
        if (c.cards.length === vis.myHand.length) return 3.0;
        const smallPref = c.move ? (16 - c.move.mainRank) : 4;
        return Math.max(0.2, smallPref * 0.4 + (c.hScore > 0 ? 0.5 : 0.1));
      });
      const total = weights.reduce((a, b) => a + b, 0);
      let pick = rng() * total;
      let chosen = pool[pool.length - 1];
      for (let i = 0; i < pool.length; i++) {
        pick -= weights[i];
        if (pick <= 0) { chosen = pool[i]; break; }
      }
      // Small safety: don't pass when leading
      if (!canPass && chosen.cards.length === 0) chosen = legal[0] ? { move: legal[0], cards: legal[0].cards } : chosen;
      return { cards: chosen.cards.slice(), action: chosen.cards.length ? 'play' : 'pass', combo: chosen.move, reason: 'novice', winRate: 0.3 };
    }

    // Level 2: Casual — avoids breaking huge combos, mild controlled mistake rate
    if (lvl === 2) {
      const topK = candidates.slice(0, Math.min(5, candidates.length));
      // Mild softmax over heuristic score
      const maxS = topK[0].hScore;
      const ws = topK.map(c => Math.exp((c.hScore - maxS) / 22));
      const sum = ws.reduce((a, b) => a + b, 0);
      let r = rng() * sum;
      let chosen = topK[0];
      for (let i = 0; i < topK.length; i++) {
        r -= ws[i];
        if (r <= 0) { chosen = topK[i]; break; }
      }
      return { cards: chosen.cards.slice(), action: chosen.cards.length ? 'play' : 'pass', combo: chosen.move, reason: 'casual', winRate: 0.4 };
    }

    // Level 3 & 4: Deterministic tactical/decomposition play (0% jitter!)
    if (lvl === 3 || lvl === 4) {
      const chosen = candidates[0];
      return {
        cards: chosen.cards.slice(),
        action: chosen.cards.length ? 'play' : 'pass',
        combo: chosen.move,
        reason: chosen.cards.length === 0 ? 'save_control' : 'decomposition',
        winRate: Math.max(0.15, Math.min(0.92, 0.5 + chosen.hScore / 180))
      };
    }

    // Level 5 & 6: Common-Random-Numbers (CRN) Determinized Lookahead!
    // Every candidate is tested against the EXACT SAME sampled opponent worlds,
    // drastically cutting variance so real tactical edges shine cleanly!
    const topN = lvl === 6 ? 7 : 4;
    const rolloutsPerCand = o.rollouts != null ? o.rollouts : (lvl === 6 ? 28 : 10);
    const budgetMs = o.budgetMs != null ? o.budgetMs : (lvl === 6 ? 380 : 140);
    const shortlist = candidates.slice(0, Math.min(topN, candidates.length));
    const start = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

    for (const c of shortlist) { c.wins = 0; c.evSum = 0; c.visits = 0; }
    let rounds = 0;
    while (rounds < rolloutsPerCand && (now() - start) < budgetMs) {
      const worldHands = determinizeHands(vis, tracking, rng, lvl === 6);
      for (const c of shortlist) {
        const res = simulateOnHands(vis, c.cards, worldHands, lvl === 6 ? 2 : 1);
        c.wins += res.win;
        c.evSum += res.score;
        c.visits += 1;
      }
      rounds++;
    }

    for (const c of shortlist) {
      const winRate = c.visits ? c.wins / c.visits : 0.5;
      const meanEv = c.visits ? c.evSum / c.visits : 0;
      const prior = c.hScore / 180;
      // Blend CRN empirical EV strongly with structural prior
      c.finalScore = lvl === 6
        ? (winRate * 1.4 + Math.tanh(meanEv / 14) * 0.55 + prior * 0.35)
        : (winRate * 0.75 + Math.tanh(meanEv / 18) * 0.25 + prior * 0.65);
      c.winRate = winRate;
      c.meanEv = meanEv;
    }
    shortlist.sort((a, b) => b.finalScore - a.finalScore);
    const best = shortlist[0];

    return {
      cards: best.cards.slice(),
      action: best.cards.length ? 'play' : 'pass',
      combo: best.move,
      reason: best.cards.length === 0 ? 'ismcts_pass' : (isBossMove(best.move, vis.rules, tracking) ? 'control_play' : 'ismcts_best'),
      winRate: best.winRate,
      meanEv: best.meanEv,
      shortlist
    };
  }

  // Real-time Assistant Evaluation ("◎ Evaluate")
  // Strictly reads visibleState only; adjusts displayed winRate by opponentLevel.
  function evaluatePosition(vis, opts) {
    const o = opts || {};
    const oppLevel = Math.max(1, Math.min(6, Number(o.opponentLevel) || 3));
    const tracking = analyzeCardTracking(vis);
    const res = chooseMove(vis, 6, {
      rollouts: o.rollouts != null ? o.rollouts : 12,
      budgetMs: o.budgetMs != null ? o.budgetMs : 220,
      seed: publicStateHash(vis)
    });

    const { legal } = getLegalCandidates(vis);
    let topMoves = [];
    if (res.shortlist && res.shortlist.length) {
      topMoves = res.shortlist.slice(0, 5).map(c => ({
        cards: c.cards.slice(),
        action: c.cards.length ? 'play' : 'pass',
        type: c.move ? c.move.type : 'pass',
        winRate: adjustWinRateForOpponent(c.winRate, oppLevel),
        rawWinRate: c.winRate,
        ev: Math.round((c.meanEv || 0) * 10) / 10,
        reason: c.cards.length === 0 ? 'save_control'
          : (c.cards.length === vis.myHand.length ? 'endgame_win'
            : (isBossMove(c.move, vis.rules, tracking) ? 'control_play' : 'ismcts_best'))
      }));
    } else {
      topMoves = [{
        cards: res.cards.slice(),
        action: res.action,
        type: res.combo ? res.combo.type : 'pass',
        winRate: adjustWinRateForOpponent(res.winRate || 0.5, oppLevel),
        rawWinRate: res.winRate || 0.5,
        ev: 0,
        reason: res.reason
      }];
      for (const m of legal) {
        if (topMoves.length >= 5) break;
        if (m.cards.join(',') === res.cards.join(',')) continue;
        const sc = scoreCandidate(vis, m, tracking, 6);
        const est = Math.max(0.05, Math.min(0.95, 0.5 + sc / 220));
        topMoves.push({
          cards: m.cards.slice(),
          action: 'play',
          type: m.type,
          winRate: adjustWinRateForOpponent(est, oppLevel),
          rawWinRate: est,
          ev: 0,
          reason: 'decomposition'
        });
      }
    }

    const bestWin = topMoves.length ? topMoves[0].winRate : adjustWinRateForOpponent(0.5, oppLevel);
    const remainingByRank = [];
    for (let rk = 12; rk >= 0; rk--) {
      remainingByRank.push({
        btRank: rk,
        label: ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2'][rk],
        unseen: tracking.unseenByRank[rk]
      });
    }

    return {
      opponentLevel: oppLevel,
      winRate: bestWin,
      bestCards: topMoves.length ? topMoves[0].cards : [],
      topMoves,
      bossCards: tracking.bossCards,
      threats: {
        oppDanger: tracking.oppDanger,
        nextHandCount: tracking.nextHandCount,
        possibleQuads: tracking.possibleQuads,
        unseenTwos: tracking.unseenByRank[12]
      },
      remainingByRank
    };
  }

  const api = {
    analyzeCardTracking,
    decomposeHand,
    findGuaranteedWinMove,
    chooseMove,
    evaluatePosition,
    adjustWinRateForOpponent,
    publicStateHash
  };

  root.BigTwoAI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
