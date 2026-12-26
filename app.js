/*
 * Big Two — Main UI & Session Controller (Template Mother for Poker Family)
 * Features:
 *   - 1-4 Humans + AI backfill (Lv.1-6) across Solo / Pass & Play / Online P2P
 *   - Pass & Play fullscreen anti-peek curtain
 *   - Undo iron law: AI always grants; Human-to-Human uses Request -> Accept/Decline
 *   - Online P2P (4-char room, QR, up to 8 spectators, Mental Poker SRA, reconnect, key handover)
 *   - Real-time Assistant ("◎ Eval") with opponentLevel calibration + room consent policy
 *   - Full variants synced to URL hash, record export/import, puzzles, and P2P room
 *   - Dual-pane desktop / 4-tab full-viewport mobile preserving card selections
 *   - Safe persistent storage wrapper (schemaVersion: 1, solo/multi separated) + fatal error escape hatch
 * Zero external dependencies. MIT License (c) 2026 TaiOne.
 */
(() => {
  'use strict';

  const PC = window.PokerCards;
  const Core = window.BigTwoCore;
  const AI = window.BigTwoAI;
  const MP = window.MentalPoker;

  const STORAGE_KEY = 'big-two:state:v1';
  const SCHEMA_VERSION = 1;
  const DEFAULT_PREFS = {
    schemaVersion: SCHEMA_VERSION,
    lang: null,
    felt: 'pine',
    fourColor: false,
    sortMode: 'rank',
    trackerSort: 'order',
    aiLevel: 3,
    evalOn: false,
    soloScores: [0, 0, 0, 0],
    multiScores: [0, 0, 0, 0],
    soloRounds: 0,
    multiRounds: 0
  };

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return Object.assign({}, DEFAULT_PREFS);
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== SCHEMA_VERSION) {
        return Object.assign({}, DEFAULT_PREFS);
      }
      return Object.assign({}, DEFAULT_PREFS, parsed, {
        soloScores: Array.isArray(parsed.soloScores) && parsed.soloScores.length === 4 ? parsed.soloScores.slice() : [0, 0, 0, 0],
        multiScores: Array.isArray(parsed.multiScores) && parsed.multiScores.length === 4 ? parsed.multiScores.slice() : [0, 0, 0, 0]
      });
    } catch {
      return Object.assign({}, DEFAULT_PREFS);
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch { /* Safe fallback in restricted/private mode */ }
  }

  // Fatal error escape hatch
  function showFatal(msg) {
    const ov = document.getElementById('fatalOverlay');
    const txt = document.getElementById('fatalMsg');
    if (txt) txt.textContent = String(msg || 'Unknown error');
    if (ov) ov.hidden = false;
  }
  window.addEventListener('error', ev => { if (ev?.error) showFatal(ev.error.message); });
  window.addEventListener('unhandledrejection', ev => {
    const msg = ev?.reason?.message || String(ev?.reason || '');
    if (msg && !/AbortError|NotAllowedError|clipboard/i.test(msg)) console.warn('Unhandled:', msg);
  });

  // ---- App Runtime State ----
  let prefs = loadPrefs();
  let currentLang = 'en';
  let playMode = 'solo'; // 'solo' | 'local' | 'p2p'
  let viewingSeat = 0;   // local perspective seat
  let isSpectator = false;
  let rules = Core.normalizeRules(Core.DEFAULT_RULES);
  let seatTypes = ['human', 'ai', 'ai', 'ai'];
  let aiLevels = [3, 3, 3, 3];
  let assistPolicy = 'off'; // 'off' | 'all' | 'seat0'
  let gameState = null;
  let undoStack = [];
  let redoStack = [];
  let selectedCards = new Set();
  let hintedCards = new Set();
  let lastEval = null;
  let aiTimer = null;
  let toastTimer = null;
  let activeTab = 'table';
  let activeSideTab = 'tracker';
  let curtainLocked = false;
  let pendingUndoFrom = null;
  let pendingUndoActive = false;
  let reviewOverlayHidden = false;
  let controllerEpoch = 0;
  let lastShareReport = '';
  const confirmTimers = new Map();

  function clearConfirm(key, btnIds) {
    if (confirmTimers.has(key)) {
      clearTimeout(confirmTimers.get(key));
      confirmTimers.delete(key);
    }
    for (const id of btnIds) $(id)?.classList.remove('confirm-danger');
  }

  function requestTwoStepConfirm(key, btnIds, toastKey, onConfirm) {
    if (confirmTimers.has(key)) {
      clearConfirm(key, btnIds);
      onConfirm();
      return;
    }
    for (const id of btnIds) $(id)?.classList.add('confirm-danger');
    showToast(t(toastKey));
    const timer = setTimeout(() => {
      confirmTimers.delete(key);
      for (const id of btnIds) $(id)?.classList.remove('confirm-danger');
    }, 3200);
    confirmTimers.set(key, timer);
  }

  // P2P State
  let transport = null;
  let p2pRoomCode = '';
  let p2pPeers = new Map(); // peerId -> { seat, role, name, connected, timer }
  let p2pIsHost = false;
  let p2pMySeat = 0;
  let p2pSpectatorCount = 0;
  let p2pReconnectTimers = new Map();
  let p2pMpSession = null;
  let p2pLastSeq = -1;
  let p2pMoveSeq = 0;

  // Centralized cleanup: cancels all timers, invalidates async AI turns, and optionally tears down P2P transport.
  function cleanup(opts) {
    controllerEpoch++;
    clearTimeout(aiTimer);
    aiTimer = null;
    p2pReconnectTimers.forEach(clearTimeout);
    p2pReconnectTimers.clear();
    pendingUndoFrom = null;
    pendingUndoActive = false;
    if (opts && opts.closeTransport) {
      if (transport) { transport.close(); transport = null; }
      p2pPeers.clear();
      p2pSpectatorCount = 0;
      p2pRoomCode = '';
      p2pLastSeq = -1;
    }
  }

  const $ = id => document.getElementById(id);

  function t(key, vars) {
    const dict = messages[currentLang] || messages.en;
    let str = dict[key] || messages.en[key] || key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) str = str.replaceAll('{' + k + '}', String(v));
    }
    return str;
  }

  function formatPlainCard(id) {
    return PC.cardLabel(id);
  }

  function comboLabel(type) {
    const map = {
      single: 'comboSingle',
      pair: 'comboPair',
      triple: 'comboTriple',
      straight: 'comboStraight',
      flush: 'comboFlush',
      fullHouse: 'comboFullHouse',
      fourPlusOne: 'comboFourPlusOne',
      straightFlush: 'comboStraightFlush'
    };
    return map[type] ? t(map[type]) : type;
  }

  function showToast(text) {
    const el = $('appToast');
    if (!el) return;
    el.textContent = text;
    if (typeof el.showPopover === 'function') {
      try { el.showPopover(); } catch { el.hidden = false; }
    } else {
      el.hidden = false;
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (typeof el.hidePopover === 'function') {
        try { el.hidePopover(); } catch { el.hidden = true; }
      } else {
        el.hidden = true;
      }
    }, 1850);
  }

  function resolveInitialLang() {
    const qLang = new URLSearchParams(location.search).get('lang');
    if (qLang && messages[qLang]) return qLang;
    if (qLang) {
      const m = matchLanguage(qLang);
      if (m) return m;
    }
    if (prefs.lang && messages[prefs.lang]) return prefs.lang;
    return detectLanguage(navigator.languages, navigator.language);
  }

  function applyLanguage(lang) {
    currentLang = messages[lang] ? lang : 'en';
    document.documentElement.lang = currentLang;
    document.documentElement.dir = currentLang === 'ar' ? 'rtl' : 'ltr';
    document.title = t('appTitle');

    for (const el of document.querySelectorAll('[data-text]')) {
      const k = el.dataset.text;
      if (k === 'helpSections') continue;
      if (messages.en[k]) el.textContent = t(k);
    }

    // Format bold segments cleanly in help dialog (R034)
    for (const k of ['helpPlay', 'helpUndo', 'helpEval', 'helpCrypto', 'helpLeisure']) {
      const p = document.querySelector('.help-sections [data-text="' + k + '"]');
      if (p) {
        p.replaceChildren();
        const raw = t(k);
        const parts = raw.split(/\*\*([^*]+)\*\*/g);
        parts.forEach((part, idx) => {
          if (idx % 2 === 1) {
            const strong = document.createElement('strong');
            strong.textContent = part;
            p.append(strong);
          } else if (part) {
            p.append(document.createTextNode(part));
          }
        });
      }
    }

    // Version tag (R042: plain selectable text, non-clickable)
    const verEl = $('version');
    if (verEl) verEl.textContent = RELEASE + ' by TaiOne';

    // Update level selector labels
    const lvlSel = $('levelSelect');
    if (lvlSel) {
      const curVal = String(prefs.aiLevel);
      lvlSel.replaceChildren();
      for (let i = 1; i <= 6; i++) {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = t('aiLevel', { n: i });
        lvlSel.append(opt);
      }
      lvlSel.value = curVal;
      lvlSel.setAttribute('aria-label', t('levelLabel'));
    }

    // Sync language selector
    const langSel = $('language');
    if (langSel && !langSel.options.length) populateLangSelect();
    if (langSel) {
      langSel.options[0].textContent = t('auto');
      langSel.value = prefs.lang || '';
      langSel.setAttribute('aria-label', t('language'));
    }

    // Update sort button label dynamically
    const sortBtn = $('sortBtn');
    if (sortBtn) sortBtn.textContent = prefs.sortMode === 'suit' ? t('sortSuit') : t('sortRank');
    const trSortBtn = $('trackerSortBtn');
    if (trSortBtn) trSortBtn.textContent = prefs.trackerSort === 'rank' ? t('trackerSortRank') : t('trackerSortOrder');

    // Sync seat names to locale defaults if unmodified
    if (gameState && playMode !== 'p2p') {
      gameState.seatNames = defaultSeatNames();
    }

    // Update offline download filename
    const offlineEl = $('offline');
    if (offlineEl) offlineEl.setAttribute('download', 'big-two.html');

    renderAll();
  }

  function populateLangSelect() {
    const sel = $('language');
    if (!sel) return;
    sel.replaceChildren();
    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = t('auto');
    sel.append(autoOpt);
    for (const [code, dict] of Object.entries(messages)) {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = dict.name;
      sel.append(opt);
    }
  }

  function defaultSeatNames() {
    if (playMode === 'local') {
      return [t('seatLabel', { n: 1 }), t('seatLabel', { n: 2 }), t('seatLabel', { n: 3 }), t('seatLabel', { n: 4 })];
    }
    return [t('you'), t('west'), t('north'), t('east')];
  }

  function applyAppearance() {
    document.documentElement.dataset.felt = prefs.felt || 'pine';
    const feltEl = $('helpFeltSelect');
    if (feltEl) feltEl.value = prefs.felt || 'pine';
    const fcEl = $('helpFourColor');
    if (fcEl) fcEl.checked = Boolean(prefs.fourColor);
  }

  function isEvalAllowed() {
    if (isSpectator) return false;
    if (playMode === 'solo' || (gameState && gameState.puzzleId)) return true;
    if (assistPolicy === 'all') return true;
    if (assistPolicy === 'seat0' && viewingSeat === 0) return true;
    return false;
  }

  function isMultiScoreMode() {
    return playMode === 'local' || playMode === 'p2p';
  }

  function currentTotals() {
    return isMultiScoreMode() ? prefs.multiScores : prefs.soloScores;
  }

  function addRoundScores(roundScores) {
    if (gameState && gameState.puzzleId) return; // Puzzles don't skew cumulative scoreboard
    const arr = isMultiScoreMode() ? prefs.multiScores : prefs.soloScores;
    for (let s = 0; s < 4; s++) arr[s] = (arr[s] || 0) + (roundScores[s] || 0);
    if (isMultiScoreMode()) prefs.multiRounds = (prefs.multiRounds || 0) + 1;
    else prefs.soloRounds = (prefs.soloRounds || 0) + 1;
    savePrefs();
  }

  function ruleSummaryLabel() {
    const presetKey = {
      taiwan: 'presetTaiwan',
      taipeiClassic: 'presetTaipei',
      hk: 'presetHK',
      casual: 'presetCasual'
    }[rules.preset];
    if (presetKey) return t(presetKey);
    return Core.encodeRules(rules);
  }

  // Expose safe reload check for Service Worker manual update button
  window.bigTwoCanReload = () => !gameState || gameState.history.length === 0 || gameState.phase === 'ended';

  // ---- Start New Round / Puzzle ----
  function startNewRound(opts) {
    cleanup();
    p2pLastSeq = -1;
    selectedCards.clear();
    hintedCards.clear();
    lastEval = null;
    reviewOverlayHidden = false;
    undoStack = [];
    redoStack = [];

    const o = opts || {};
    const prevWinner = gameState ? gameState.winner : null;
    const roundNo = (o.resetRound || !gameState) ? 1 : (gameState.roundNo + 1);

    let hands = o.hands || null;
    let cryptoProofVerified = null;

    // For P2P host, run Mental Poker SRA protocol to deal fairly & keep verifiable proof bundle
    if (playMode === 'p2p' && p2pIsHost && MP) {
      p2pMpSession = MP.runFullProtocol(['S0', 'S1', 'S2', 'S3'], { deckSize: 52, handSize: 13 });
      const dealt = p2pMpSession.dealHands();
      hands = [dealt.S0, dealt.S1, dealt.S2, dealt.S3];
      cryptoProofVerified = null;
    }

    if (o.puzzleId) {
      gameState = Core.createPuzzleState(o.puzzleId);
      gameState.seatNames = defaultSeatNames();
      viewingSeat = gameState.turn;
      playMode = 'solo';
    } else if (o.customState) {
      gameState = o.customState;
      gameState.seatNames = defaultSeatNames();
      viewingSeat = 0;
    } else {
      gameState = Core.createGameState({
        rules,
        hands,
        roundNo,
        prevWinner,
        seatTypes: seatTypes.slice(),
        aiLevels: aiLevels.slice(),
        seatNames: defaultSeatNames(),
        assistPolicy,
        cryptoProofVerified
      });
      viewingSeat = playMode === 'local'
        ? (gameState.seatTypes[gameState.turn] === 'human' ? gameState.turn : gameState.seatTypes.indexOf('human'))
        : (playMode === 'p2p' ? p2pMySeat : 0);
      if (viewingSeat < 0) viewingSeat = 0;
    }

    if (playMode === 'local' && gameState.seatTypes[gameState.turn] === 'human') {
      curtainLocked = true;
    } else {
      curtainLocked = false;
    }

    if (playMode === 'p2p' && p2pIsHost) {
      broadcastP2PDeal();
    }

    renderAll();
    if (prefs.evalOn && isEvalAllowed() && isMyActiveTurn()) refreshEval();
    scheduleAIIfNeeded();
  }

  function isMyActiveTurn() {
    if (!gameState || gameState.phase !== 'playing' || isSpectator) return false;
    if (playMode === 'local') {
      return !curtainLocked && gameState.seatTypes[gameState.turn] === 'human';
    }
    return gameState.turn === viewingSeat && gameState.seatTypes[viewingSeat] === 'human';
  }

  function scheduleAIIfNeeded() {
    clearTimeout(aiTimer);
    if (!gameState || gameState.phase !== 'playing') return;
    if (playMode === 'p2p' && !p2pIsHost) return; // Only host runs AI seats (transparently labeled)
    const seat = gameState.turn;
    if (gameState.seatTypes[seat] !== 'ai') return;
    const epoch = controllerEpoch;
    aiTimer = setTimeout(() => {
      if (epoch !== controllerEpoch || !gameState || gameState.phase !== 'playing' || gameState.turn !== seat || gameState.seatTypes[seat] !== 'ai') return;
      const vis = Core.makeVisibleState(gameState, seat);
      const lvl = gameState.aiLevels[seat] || prefs.aiLevel || 3;
      const move = AI.chooseMove(vis, lvl, { rollouts: lvl === 6 ? 16 : 8, budgetMs: lvl === 6 ? 260 : 120 });
      if (epoch !== controllerEpoch) return;
      commitMove(seat, move.cards, { fromAI: true });
    }, 420);
  }

  function commitMove(seat, cards, meta) {
    if (!gameState || gameState.phase !== 'playing') return false;
    if (playMode === 'p2p' && !p2pIsHost && !(meta && meta.fromNet)) {
      const reqId = 'mv_' + Date.now().toString(36) + '_' + (++p2pMoveSeq);
      transport.sendTo(transport.hostPeerId, {
        type: 'move',
        seat,
        cards,
        reqId,
        seq: gameState.seq || 0,
        controllerEpoch: gameState.controllerEpoch || 0
      });
      selectedCards.clear();
      renderHand();
      return true;
    }
    const prevSnapshot = Core.cloneState(gameState);
    const moveOpts = meta ? { reqId: meta.reqId, seq: meta.seq, controllerEpoch: meta.controllerEpoch } : undefined;
    const res = Core.applyMove(gameState, seat, cards, moveOpts);
    if (!res.ok) {
      const errMap = {
        must_play_club3: 'errClub3',
        must_play_top_single: 'errTopGuard',
        invalid_combo: 'comboInvalid',
        cannot_beat: 'comboCannotBeat'
      };
      showToast(t(errMap[res.error] || 'comboInvalid'));
      return false;
    }
    if (res.dedup || res.stale) return true;
    undoStack.push(prevSnapshot);
    redoStack = [];
    gameState = res.state;
    selectedCards.clear();
    hintedCards.clear();
    lastEval = null;

    if (gameState.phase === 'ended') {
      // Run post-round Mental Poker verification if P2P session active!
      if (playMode === 'p2p' && p2pMpSession) {
        const proof = p2pMpSession.buildProofBundle();
        const ver = MP.verifyProofBundle(proof);
        gameState.cryptoProofVerified = ver.ok;
        if (p2pIsHost) {
          transport.broadcast({ type: 'proof', proof, verified: ver.ok });
        }
      }
      addRoundScores(gameState.roundScores);
      reviewOverlayHidden = false;
    }

    if (playMode === 'p2p' && p2pIsHost) {
      broadcastP2PState();
    }

    // Pass-and-Play anti-peek curtain whenever turn moves to a human player
    if (playMode === 'local' && gameState.phase === 'playing') {
      const nextSeat = gameState.turn;
      if (gameState.seatTypes[nextSeat] === 'human') {
        viewingSeat = nextSeat;
        curtainLocked = true;
      }
    }

    renderAll();
    if (prefs.evalOn && isEvalAllowed() && isMyActiveTurn()) refreshEval();
    scheduleAIIfNeeded();
    return true;
  }

  // ---- Undo / Forward Iron Law ----
  function handleUndo() {
    if (!undoStack.length) return;
    if (playMode === 'p2p') {
      // Human-to-human P2P: if only 1 human (host+3 AI), grant immediately; otherwise request consent
      const humanCount = gameState.seatTypes.filter(x => x === 'human').length;
      if (humanCount <= 1) {
        applyUndoStep();
        if (p2pIsHost) broadcastP2PState();
      } else {
        pendingUndoActive = true;
        const msg = { type: 'undo_req', fromSeat: viewingSeat, name: gameState.seatNames[viewingSeat] };
        if (p2pIsHost) transport.broadcast(msg, 'player');
        else transport.sendTo(transport.hostPeerId, msg);
        showToast(t('undoRequestTitle') + '…');
      }
      return;
    }
    if (playMode === 'local') {
      const humanCount = gameState.seatTypes.filter(x => x === 'human').length;
      if (humanCount >= 2) {
        // Ask the previous human seat for consent
        const target = undoStack[undoStack.length - 1];
        pendingUndoFrom = 'local';
        $('undoReqDesc').textContent = t('undoRequestDesc', { name: gameState.seatNames[viewingSeat] });
        $('undoReqDialog').showModal();
        void target;
        return;
      }
    }
    // Solo vs AI: ALWAYS granted freely (undo back to player's own turn!)
    controllerEpoch++;
    clearTimeout(aiTimer);
    let popped = undoStack.pop();
    redoStack.push(Core.cloneState(gameState));
    while (undoStack.length && popped.seatTypes[popped.turn] === 'ai') {
      redoStack.push(popped);
      popped = undoStack.pop();
    }
    gameState = popped;
    selectedCards.clear();
    hintedCards.clear();
    lastEval = null;
    reviewOverlayHidden = true;
    renderAll();
    if (prefs.evalOn && isEvalAllowed() && isMyActiveTurn()) refreshEval();
    scheduleAIIfNeeded();
  }

  function applyUndoStep() {
    if (!undoStack.length) return;
    controllerEpoch++;
    clearTimeout(aiTimer);
    redoStack.push(Core.cloneState(gameState));
    gameState = undoStack.pop();
    if (playMode === 'local' && gameState.phase === 'playing' && gameState.seatTypes[gameState.turn] === 'human' && viewingSeat !== gameState.turn) {
      viewingSeat = gameState.turn;
      curtainLocked = true;
    }
    selectedCards.clear();
    hintedCards.clear();
    lastEval = null;
    reviewOverlayHidden = true;
    renderAll();
    if (prefs.evalOn && isEvalAllowed() && isMyActiveTurn()) refreshEval();
    scheduleAIIfNeeded();
  }

  function handleRedo() {
    if (!redoStack.length) return;
    if (playMode === 'p2p' && !p2pIsHost) return;
    controllerEpoch++;
    clearTimeout(aiTimer);
    undoStack.push(Core.cloneState(gameState));
    gameState = redoStack.pop();
    selectedCards.clear();
    hintedCards.clear();
    lastEval = null;
    if (gameState.phase === 'ended') reviewOverlayHidden = false;
    if (playMode === 'p2p' && p2pIsHost) broadcastP2PState();
    renderAll();
    if (prefs.evalOn && isEvalAllowed() && isMyActiveTurn()) refreshEval();
    scheduleAIIfNeeded();
  }

  // ---- Evaluation ("◎ Eval") ----
  function refreshEval() {
    if (!gameState || !isEvalAllowed() || curtainLocked || gameState.phase !== 'playing') {
      lastEval = null;
      renderEval();
      return;
    }
    const vis = Core.makeVisibleState(gameState, viewingSeat);
    const oppLevels = [0, 1, 2, 3]
      .filter(s => s !== viewingSeat)
      .map(s => gameState.aiLevels[s] || prefs.aiLevel || 3);
    const avgOpp = Math.round(oppLevels.reduce((a, b) => a + b, 0) / Math.max(1, oppLevels.length));
    lastEval = AI.evaluatePosition(vis, { opponentLevel: avgOpp, rollouts: 10, budgetMs: 180 });
    renderEval();
  }

  function handleHint() {
    if (!gameState || !isMyActiveTurn()) return;
    const vis = Core.makeVisibleState(gameState, viewingSeat);
    const ev = AI.evaluatePosition(vis, { opponentLevel: prefs.aiLevel, rollouts: 8, budgetMs: 120 });
    hintedCards = new Set(ev.bestCards);
    selectedCards = new Set(ev.bestCards);
    renderHand();
    if (!ev.bestCards.length) showToast(t('passed'));
  }

  // ---- Rendering ----
  function renderAll() {
    if (!gameState) return;
    renderHeader();
    renderSeats();
    renderCenter();
    renderPuzzleBanner();
    renderHand();
    renderScoreboard();
    renderTracker();
    renderLog();
    renderEval();
    renderResultOverlay();
    renderCurtain();
    renderToolbarState();
  }

  function renderHeader() {
    const badge = $('modeBadge');
    if (badge) {
      if (isSpectator) badge.textContent = t('modeSpectate');
      else if (gameState.puzzleId) badge.textContent = t('modePuzzle');
      else if (playMode === 'local') badge.textContent = t('modeLocal');
      else if (playMode === 'p2p') badge.textContent = t('modeP2P') + (p2pRoomCode ? ' · ' + p2pRoomCode : '');
      else badge.textContent = t('modeSolo');
    }
    $('ruleTag').textContent = ruleSummaryLabel();
    const cb = $('cryptoBadge');
    if (cb) {
      if (playMode === 'p2p') {
        cb.hidden = false;
        cb.textContent = gameState.cryptoProofVerified === false ? t('cryptoFailed') : t('cryptoVerified');
      } else {
        cb.hidden = true;
      }
    }
    const hb = $('hostAiBadge');
    if (hb) {
      const hasAi = gameState.seatTypes.includes('ai');
      hb.hidden = !(playMode === 'p2p' && hasAi);
      hb.textContent = t('hostAiNotice');
    }
    $('levelSelect').value = String(prefs.aiLevel);
  }

  function renderSeats() {
    const totals = currentTotals();
    // Determine which seats passed since the last play in the current trick
    const passedSeats = new Set();
    if (gameState.phase === 'playing' && gameState.lastPlay && Array.isArray(gameState.history)) {
      for (let i = gameState.history.length - 1; i >= 0; i--) {
        const h = gameState.history[i];
        if (h.action === 'play') break;
        if (h.action === 'pass') passedSeats.add(h.seat);
      }
    }

    // Map relative seats to UI positions: 0=bottom(self/viewingSeat), 1=left, 2=top, 3=right
    for (let rel = 0; rel < 4; rel++) {
      const realSeat = isSpectator ? rel : (viewingSeat + rel) % 4;
      const el = $('seat' + rel);
      const nameEl = $('seat' + rel + 'Name');
      const roleEl = $('seat' + rel + 'Role');
      const cntEl = $('seat' + rel + 'Count');
      const scEl = $('seat' + rel + 'Score');
      const alertEl = $('seat' + rel + 'Alert');
      const passEl = $('seat' + rel + 'Pass');
      const backsEl = $('seat' + rel + 'Backs');
      if (!el || !nameEl) continue;

      el.classList.toggle('active-turn', gameState.phase === 'playing' && gameState.turn === realSeat);
      nameEl.textContent = gameState.seatNames[realSeat];
      const isAi = gameState.seatTypes[realSeat] === 'ai';
      roleEl.textContent = isAi ? (t('ai') + ' ' + gameState.aiLevels[realSeat]) : t('human');
      const cnt = gameState.hands[realSeat].length;
      cntEl.textContent = String(cnt);
      const tot = totals[realSeat] || 0;
      scEl.textContent = (tot > 0 ? '+' : '') + tot;

      if (alertEl) {
        if (cnt === 1 && gameState.phase === 'playing') {
          alertEl.hidden = false;
          alertEl.textContent = t('alertOne');
        } else if (cnt === 2 && gameState.phase === 'playing') {
          alertEl.hidden = false;
          alertEl.textContent = t('alertTwo');
        } else {
          alertEl.hidden = true;
        }
      }
      if (passEl) {
        const showPass = passedSeats.has(realSeat);
        passEl.hidden = !showPass;
        if (showPass) passEl.textContent = t('passed');
      }
      if (backsEl && rel > 0) {
        backsEl.replaceChildren();
        const show = Math.min(cnt, 10);
        for (let i = 0; i < show; i++) {
          const sp = document.createElement('span');
          sp.className = 'pcard-mini-back';
          backsEl.append(sp);
        }
      }
    }
  }

  function renderCenter() {
    const turnBanner = $('turnBanner');
    const cc = $('centerCards');
    const cm = $('centerMeta');
    const meb = $('mobileEvalBar');

    if (gameState.phase === 'ended') {
      turnBanner.textContent = t('winnerText', { name: gameState.seatNames[gameState.winner], r: gameState.roundNo });
    } else if (isMyActiveTurn()) {
      turnBanner.textContent = t('yourTurn') + (gameState.mustContainClub3 ? ' · ' + t('mustClub3') : '');
    } else {
      turnBanner.textContent = t('seatTurn', { name: gameState.seatNames[gameState.turn] });
    }

    cc.replaceChildren();
    if (gameState.lastPlay && gameState.lastPlay.cards.length) {
      for (const c of gameState.lastPlay.cards) {
        const w = document.createElement('span');
        w.className = 'pcard-wrap';
        w.innerHTML = PC.renderCardSVG(c, { fourColor: prefs.fourColor });
        cc.append(w);
      }
      const seatName = gameState.seatNames[gameState.lastPlaySeat] || '';
      cm.textContent = t('lastPlayedBy', { name: seatName, type: comboLabel(gameState.lastPlay.type) });
    } else {
      cm.textContent = gameState.mustContainClub3 ? t('mustClub3') : t('leadFree');
    }

    if (meb) {
      if (prefs.evalOn && isEvalAllowed() && lastEval && isMyActiveTurn()) {
        const pct = Math.round(lastEval.winRate * 100);
        const rec = lastEval.bestCards.length ? lastEval.bestCards.map(formatPlainCard).join(' ') : t('passed');
        meb.hidden = false;
        meb.textContent = `◎ ${pct}% · ${rec}`;
      } else {
        meb.hidden = true;
      }
    }
  }

  function renderPuzzleBanner() {
    const pb = $('puzzleBanner');
    if (!gameState.puzzleId) { pb.hidden = true; return; }
    const pz = Core.PUZZLES.find(p => p.id === gameState.puzzleId);
    if (!pz) { pb.hidden = true; return; }
    pb.hidden = false;
    $('puzzleTitle').textContent = t(pz.titleKey) + ' — ' + t(pz.goalKey);
  }

  function renderHand() {
    const handEl = $('playerHand');
    handEl.replaceChildren();
    const myTurn = isMyActiveTurn();
    const rawHand = gameState.hands[viewingSeat] || [];
    const sorted = Core.sortCards(rawHand, gameState.rules, prefs.sortMode);

    if (curtainLocked || isSpectator) {
      const showCount = sorted.length;
      for (let i = 0; i < Math.min(showCount, 13); i++) {
        const btn = document.createElement('div');
        btn.className = 'card-btn';
        btn.innerHTML = PC.renderCardSVG(0, { faceDown: true });
        handEl.append(btn);
      }
    } else {
      for (const id of sorted) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'card-btn';
        if (selectedCards.has(id)) btn.classList.add('selected');
        if (prefs.evalOn && hintedCards.has(id)) btn.classList.add('hinted');
        btn.dataset.cardId = String(id);
        btn.setAttribute('aria-pressed', selectedCards.has(id) ? 'true' : 'false');
        btn.setAttribute('aria-label', formatPlainCard(id));
        btn.innerHTML = PC.renderCardSVG(id, {
          fourColor: prefs.fourColor,
          selected: selectedCards.has(id),
          hinted: prefs.evalOn && hintedCards.has(id)
        });
        btn.onclick = () => {
          if (selectedCards.has(id)) selectedCards.delete(id);
          else selectedCards.add(id);
          renderHand();
        };
        handEl.append(btn);
      }
    }

    // Live combo preview + Play/Pass enable state
    const sel = Array.from(selectedCards);
    const preview = $('comboPreview');
    let canPlayNow = false;
    if (myTurn && sel.length > 0) {
      const cls = Core.classifyHand(sel, gameState.rules);
      if (!cls) {
        preview.textContent = t('comboInvalid');
      } else if (gameState.mustContainClub3 && !sel.includes(Core.CLUB_3)) {
        preview.textContent = t('errClub3');
      } else if (gameState.lastPlay && !Core.canBeat(cls, gameState.lastPlay, gameState.rules)) {
        preview.textContent = comboLabel(cls.type) + ' · ' + t('comboCannotBeat');
      } else {
        preview.textContent = comboLabel(cls.type) + ' · ' + cls.cards.map(formatPlainCard).join(' ');
        canPlayNow = true;
      }
    } else {
      preview.textContent = '';
    }

    $('playBtn').disabled = !canPlayNow;
    $('passBtn').disabled = !(myTurn && gameState.lastPlay);
    $('hintBtn').disabled = !myTurn;
    $('clearSelBtn').disabled = sel.length === 0;
  }

  function renderScoreboard() {
    const grid = $('scoreboardGrid');
    grid.replaceChildren();
    const totals = currentTotals();
    for (let s = 0; s < 4; s++) {
      const cell = document.createElement('div');
      cell.className = 'sb-cell';
      const nm = document.createElement('span');
      nm.className = 'sb-name';
      nm.textContent = gameState.seatNames[s];
      const val = document.createElement('span');
      val.className = 'sb-val ' + (totals[s] > 0 ? 'pos' : totals[s] < 0 ? 'neg' : '');
      val.dir = 'ltr';
      val.textContent = (totals[s] > 0 ? '+' : '') + (totals[s] || 0);
      cell.append(nm, val);
      grid.append(cell);
    }
    $('scoreScopeNote').textContent = isMultiScoreMode() ? t('scoreMulti') : t('scoreSolo');
  }

  // Card Tracker Assistant ("記牌輔助頁") — strictly uses public played history + own hand (never opponents' hidden cards)
  function renderTracker() {
    const matrixEl = $('deckMatrix');
    const sumEl = $('trackerSummary');
    const listEl = $('playerPlayedList');
    const mineLegendWrap = $('trackerLegendMineWrap');
    if (!matrixEl || !listEl || !gameState) return;

    const playedSet = new Set(gameState.playedCards || []);
    const showMine = !isSpectator && !curtainLocked && gameState.hands[viewingSeat];
    const mySet = new Set(showMine ? gameState.hands[viewingSeat] : []);
    if (mineLegendWrap) mineLegendWrap.hidden = !showMine;

    const playedCount = playedSet.size;
    const myCount = mySet.size;
    const unseenCount = Math.max(0, 52 - playedCount - myCount);
    if (sumEl) {
      sumEl.textContent = showMine
        ? t('trackerStats', { p: playedCount, m: myCount, u: unseenCount })
        : t('trackerStatsPublic', { p: playedCount, u: Math.max(0, 52 - playedCount) });
    }

    // 1. 52-card 4 suits x 13 ranks matrix (2 A K Q J 10 9 8 7 6 5 4 3)
    const faceOrder = [1, 0, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]; // 2, A, K..3
    const suitOrder = [3, 2, 1, 0]; // ♠ ♥ ♦ ♣
    matrixEl.replaceChildren();

    // Header row
    const corner = document.createElement('div');
    corner.className = 'dm-head';
    matrixEl.append(corner);
    for (const f of faceOrder) {
      const hd = document.createElement('div');
      hd.className = 'dm-head';
      hd.textContent = PC.FACE_LABELS[f];
      matrixEl.append(hd);
    }

    // 4 Suit rows
    const unseenByFace = new Array(13).fill(0);
    for (const s of suitOrder) {
      const sc = PC.suitColor(s, prefs.fourColor);
      const sl = document.createElement('div');
      sl.className = 'dm-suit';
      sl.style.color = sc;
      sl.textContent = PC.SUIT_SYMBOLS[s];
      matrixEl.append(sl);

      for (const f of faceOrder) {
        const id = PC.makeCard(s, f);
        const isPlayed = playedSet.has(id);
        const isMine = !isPlayed && mySet.has(id);
        if (!isPlayed && !isMine) unseenByFace[f]++;
        const cell = document.createElement('div');
        cell.className = 'dm-cell ' + (isPlayed ? 'played' : isMine ? 'mine' : 'unseen');
        if (!isPlayed && !isMine && (f === 1 || f === 0)) cell.classList.add('high-card');
        cell.style.color = sc;
        cell.textContent = PC.FACE_LABELS[f];
        cell.title = PC.cardLabel(id);
        matrixEl.append(cell);
      }
    }

    // Remaining unseen count row
    const remCorner = document.createElement('div');
    remCorner.className = 'dm-rem';
    remCorner.textContent = '#';
    matrixEl.append(remCorner);
    for (const f of faceOrder) {
      const cnt = unseenByFace[f];
      const rc = document.createElement('div');
      rc.className = 'dm-rem' + (cnt === 0 ? ' zero' : cnt === 4 ? ' hot' : '');
      rc.textContent = String(cnt);
      matrixEl.append(rc);
    }

    // 2. Played cards grouped by each of the 4 players
    const perSeatPlays = [[], [], [], []];
    for (const h of (gameState.history || [])) {
      if (h.action === 'play' && Array.isArray(h.cards) && h.cards.length) {
        perSeatPlays[h.seat].push(h.cards.slice());
      }
    }

    const trSortBtn = $('trackerSortBtn');
    if (trSortBtn) trSortBtn.textContent = prefs.trackerSort === 'rank' ? t('trackerSortRank') : t('trackerSortOrder');

    listEl.replaceChildren();
    for (let rel = 0; rel < 4; rel++) {
      const seat = isSpectator ? rel : (viewingSeat + rel) % 4;
      const plays = perSeatPlays[seat];
      const flatCards = plays.flat();
      const cardBox = document.createElement('div');
      cardBox.className = 'played-seat-card';

      const head = document.createElement('div');
      head.className = 'played-seat-head';
      const nm = document.createElement('strong');
      nm.textContent = gameState.seatNames[seat];
      const meta = document.createElement('span');
      meta.className = 'played-seat-meta';
      meta.textContent = t('trackerPlayedCount', { p: flatCards.length, l: gameState.hands[seat].length });
      head.append(nm, meta);
      cardBox.append(head);

      const body = document.createElement('div');
      body.className = 'played-groups';
      if (!flatCards.length) {
        const em = document.createElement('span');
        em.className = 'played-empty';
        em.textContent = t('trackerNoneYet');
        body.append(em);
      } else if (prefs.trackerSort === 'rank') {
        const sorted = Core.sortCards(flatCards, gameState.rules, 'rank').reverse();
        for (const id of sorted) {
          const sp = document.createElement('span');
          sp.className = 'played-card-tok';
          sp.style.color = PC.suitColor(PC.suitOf(id), prefs.fourColor);
          sp.textContent = formatPlainCard(id);
          body.append(sp);
        }
      } else {
        for (const grp of plays) {
          const chip = document.createElement('span');
          chip.className = 'played-group-chip';
          for (const id of grp) {
            const sp = document.createElement('span');
            sp.style.color = PC.suitColor(PC.suitOf(id), prefs.fourColor);
            sp.textContent = formatPlainCard(id);
            chip.append(sp);
          }
          body.append(chip);
        }
      }
      cardBox.append(body);
      listEl.append(cardBox);
    }
  }

  function renderLog() {
    const log = $('moveLog');
    log.replaceChildren();
    for (const h of gameState.history) {
      const li = document.createElement('li');
      const seat = document.createElement('span');
      seat.className = 'log-seat';
      seat.textContent = gameState.seatNames[h.seat] + ':';
      li.append(seat);
      if (h.action === 'pass') {
        const sp = document.createElement('span');
        sp.className = 'log-pass';
        sp.textContent = ' ' + t('passed');
        li.append(sp);
      } else {
        li.append(document.createTextNode(' ' + comboLabel(h.type) + ' · ' + h.cards.map(formatPlainCard).join(' ')));
      }
      log.append(li);
    }
    log.scrollTop = log.scrollHeight;
  }

  function renderEval() {
    const tag = $('evalStatusTag');
    const body = $('evalBody');
    const btn = $('evalToggleBtn');
    const mBtn = $('mEvalBtn');
    const allowed = isEvalAllowed();
    const pressed = String(Boolean(prefs.evalOn && allowed));
    if (btn) {
      btn.setAttribute('aria-pressed', pressed);
      btn.disabled = !allowed;
    }
    if (mBtn) {
      mBtn.setAttribute('aria-pressed', pressed);
      mBtn.disabled = !allowed;
    }

    if (!allowed) {
      tag.textContent = t('evalLocked');
      tag.className = 'status-pill';
      body.replaceChildren();
      const p = document.createElement('p');
      p.className = 'eval-empty';
      p.textContent = t('evalLocked');
      body.append(p);
      return;
    }

    if (!prefs.evalOn) {
      tag.textContent = t('evalOff');
      tag.className = 'status-pill';
      body.replaceChildren();
      const p = document.createElement('p');
      p.className = 'eval-empty';
      p.textContent = t('evalPrompt');
      body.append(p);
      return;
    }

    tag.textContent = t('evalOn');
    tag.className = 'status-pill on';
    body.replaceChildren();
    if (!lastEval) {
      const p = document.createElement('p');
      p.className = 'eval-empty';
      p.textContent = gameState.phase === 'ended' ? t('roundComplete') : t('evalPrompt');
      body.append(p);
      return;
    }

    const sum = document.createElement('div');
    sum.className = 'eval-summary';
    const lbl = document.createElement('span');
    lbl.textContent = t('evalWinRate', { n: lastEval.opponentLevel });
    const rate = document.createElement('span');
    rate.className = 'eval-rate';
    rate.dir = 'ltr';
    rate.textContent = Math.round(lastEval.winRate * 100) + '%';
    sum.append(lbl, rate);
    body.append(sum);

    if (lastEval.threats.oppDanger) {
      const warn = document.createElement('div');
      warn.className = 'eval-warn';
      warn.textContent = t('evalDanger', { n: Math.min(...[0, 1, 2, 3].filter(s => s !== viewingSeat).map(s => gameState.hands[s].length)) });
      body.append(warn);
    }

    if (lastEval.threats.possibleQuads > 0) {
      const q = document.createElement('div');
      q.className = 'hint-note';
      q.textContent = t('evalQuadsRisk') + ' · ' + t('evalTwosLeft', { n: lastEval.threats.unseenTwos });
      body.append(q);
    } else {
      const q = document.createElement('div');
      q.className = 'hint-note';
      q.textContent = t('evalTwosLeft', { n: lastEval.threats.unseenTwos });
      body.append(q);
    }

    const list = document.createElement('ul');
    list.className = 'eval-move-list';
    for (const mv of lastEval.topMoves) {
      const li = document.createElement('li');
      const btnItem = document.createElement('button');
      btnItem.type = 'button';
      btnItem.className = 'eval-move-item';
      btnItem.style.width = '100%';
      const ctxt = document.createElement('span');
      ctxt.className = 'eval-cards-txt';
      ctxt.textContent = mv.cards.length ? mv.cards.map(formatPlainCard).join(' ') : t('passed');
      const meta = document.createElement('span');
      meta.className = 'eval-meta';
      meta.textContent = Math.round(mv.winRate * 100) + '% · ' + (t('reason_' + mv.reason) || mv.reason);
      btnItem.append(ctxt, meta);
      btnItem.onclick = () => {
        selectedCards = new Set(mv.cards);
        hintedCards = new Set(mv.cards);
        setActiveTab('table');
        renderHand();
      };
      li.append(btnItem);
      list.append(li);
    }
    body.append(list);
  }

  function renderResultOverlay() {
    const ov = $('roundResult');
    const retBar = $('reviewReturnBar');
    if (gameState.phase !== 'ended') {
      ov.hidden = true;
      if (retBar) retBar.hidden = true;
      return;
    }
    if (reviewOverlayHidden) {
      ov.hidden = true;
      if (retBar) retBar.hidden = false;
      return;
    }
    if (retBar) retBar.hidden = true;
    ov.hidden = false;
    $('resultHeadline').textContent = t('roundComplete');
    $('resultSub').textContent = t('winnerText', { name: gameState.seatNames[gameState.winner], r: gameState.roundNo });

    const rc = $('resultCrypto');
    if (playMode === 'p2p') {
      rc.hidden = false;
      rc.textContent = gameState.cryptoProofVerified === false ? t('cryptoFailed') : t('cryptoVerified');
    } else {
      rc.hidden = true;
    }

    const rs = $('resultScores');
    rs.replaceChildren();
    for (let s = 0; s < 4; s++) {
      const row = document.createElement('div');
      row.className = 'rs-row';
      const nm = document.createElement('span');
      nm.textContent = gameState.seatNames[s];
      const sc = document.createElement('span');
      sc.dir = 'ltr';
      const v = gameState.roundScores[s];
      sc.textContent = (v > 0 ? '+' : '') + v;
      row.append(nm, sc);
      rs.append(row);
    }

    // Full post-round showdown hands
    const sd = $('showdownHands');
    sd.replaceChildren();
    for (let s = 0; s < 4; s++) {
      const row = document.createElement('div');
      row.className = 'sd-row';
      const nm = document.createElement('strong');
      nm.textContent = gameState.seatNames[s] + ':';
      const cards = document.createElement('span');
      cards.className = 'sd-cards';
      cards.textContent = gameState.hands[s].length
        ? Core.sortCards(gameState.hands[s], gameState.rules, 'rank').map(formatPlainCard).join(' ')
        : '—';
      row.append(nm, cards);
      sd.append(row);
    }
  }

  function renderCurtain() {
    const el = $('passCurtain');
    if (!curtainLocked || playMode !== 'local' || gameState.phase !== 'playing') {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    $('curtainTitle').textContent = t('passCurtainTitle', { name: gameState.seatNames[gameState.turn] });
    $('curtainDesc').textContent = t('passCurtainDesc');
  }

  function renderToolbarState() {
    const undoDisabled = undoStack.length === 0 || isSpectator;
    $('undoBtn').disabled = undoDisabled;
    if ($('mUndoBtn')) $('mUndoBtn').disabled = undoDisabled;
    $('redoBtn').disabled = redoStack.length === 0 || isSpectator;
  }

  function setActiveTab(tab) {
    activeTab = tab;
    document.querySelector('.workspace').dataset.tab = tab;
    for (const btn of document.querySelectorAll('.tab-btn')) {
      btn.classList.toggle('active', btn.dataset.tabTarget === tab);
    }
    if (tab !== 'table') setSideTab(tab);
    // Note: selectedCards is NEVER cleared when switching tabs!
  }

  function setSideTab(tab) {
    activeSideTab = tab;
    const ps = $('paneSide');
    if (ps) ps.dataset.sideTab = tab;
    for (const btn of document.querySelectorAll('.side-tab-btn')) {
      const on = btn.dataset.sideTarget === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    }
  }

  // ---- Mode & Rules Modal Helpers ----
  function syncRuleInputsFromState(r) {
    $('rFirstLead').value = r.firstLead;
    $('rSuitOrder').value = r.suitOrder;
    $('rStraightRule').value = r.straightRule;
    $('rStraightCmp').value = r.straightCompare;
    $('rMonsterBeat').value = r.monsterBeat2;
    $('rScoreMode').value = r.scoreMode;
    $('rFlush').checked = r.flushEnabled;
    $('rTriple').checked = r.tripleEnabled;
    $('rMonsterChain').checked = r.monsterChain;
    $('rTopGuard').checked = r.topSingleGuard;
    $('rDouble2').checked = r.doubleOn2;
    $('rShutout').checked = r.shutoutMultiplier;
    for (const b of document.querySelectorAll('#presetSegRow .seg-btn')) {
      b.classList.toggle('active', b.dataset.preset === r.preset);
    }
  }

  function readRulesFromInputs() {
    return Core.normalizeRules({
      firstLead: $('rFirstLead').value,
      suitOrder: $('rSuitOrder').value,
      straightRule: $('rStraightRule').value,
      straightCompare: $('rStraightCmp').value,
      monsterBeat2: $('rMonsterBeat').value,
      scoreMode: $('rScoreMode').value,
      flushEnabled: $('rFlush').checked,
      tripleEnabled: $('rTriple').checked,
      monsterChain: $('rMonsterChain').checked,
      topSingleGuard: $('rTopGuard').checked,
      doubleOn2: $('rDouble2').checked,
      shutoutMultiplier: $('rShutout').checked
    });
  }

  function renderSeatConfigUI() {
    const box = $('seatConfigBox');
    box.replaceChildren();
    for (let s = 0; s < 4; s++) {
      const row = document.createElement('div');
      row.className = 'seat-cfg-row';
      const lbl = document.createElement('strong');
      lbl.textContent = t('seatLabel', { n: s + 1 });
      const typeSel = document.createElement('select');
      typeSel.className = 'ctrl-select';
      typeSel.innerHTML = `<option value="human">${t('human')}</option><option value="ai">${t('ai')}</option>`;
      typeSel.value = seatTypes[s];
      const lvlSel = document.createElement('select');
      lvlSel.className = 'ctrl-select';
      for (let i = 1; i <= 6; i++) {
        const o = document.createElement('option');
        o.value = String(i);
        o.textContent = 'Lv.' + i;
        lvlSel.append(o);
      }
      lvlSel.value = String(aiLevels[s]);
      lvlSel.disabled = seatTypes[s] !== 'ai';
      typeSel.onchange = () => {
        seatTypes[s] = typeSel.value;
        lvlSel.disabled = seatTypes[s] !== 'ai';
      };
      lvlSel.onchange = () => { aiLevels[s] = Number(lvlSel.value); };
      row.append(lbl, typeSel, lvlSel);
      box.append(row);
    }
  }

  // ---- P2P Room Logic ----
  function broadcastP2PDeal() {
    if (!transport || !p2pIsHost) return;
    // Players receive ONLY their own hand + public game state!
    for (const [pid, peer] of p2pPeers) {
      if (peer.role === 'spectator') {
        transport.sendTo(pid, {
          type: 'state',
          publicState: makePublicBroadcastState(null)
        });
      } else {
        transport.sendTo(pid, {
          type: 'deal',
          seat: peer.seat,
          rules: gameState.rules,
          hand: gameState.hands[peer.seat],
          publicState: makePublicBroadcastState(null)
        });
      }
    }
  }

  function broadcastP2PState() {
    if (!transport || !p2pIsHost) return;
    for (const [pid, peer] of p2pPeers) {
      if (peer.role === 'spectator') {
        transport.sendTo(pid, { type: 'state', publicState: makePublicBroadcastState(null) });
      } else {
        transport.sendTo(pid, {
          type: 'state',
          hand: gameState.hands[peer.seat],
          publicState: makePublicBroadcastState(null)
        });
      }
    }
  }

  function makePublicBroadcastState() {
    return {
      rules: gameState.rules,
      phase: gameState.phase,
      roundNo: gameState.roundNo,
      turn: gameState.turn,
      seq: gameState.seq || 0,
      controllerEpoch: gameState.controllerEpoch || 0,
      handCounts: gameState.hands.map(h => h.length),
      lastPlay: gameState.lastPlay,
      lastPlaySeat: gameState.lastPlaySeat,
      passCount: gameState.passCount,
      mustContainClub3: gameState.mustContainClub3,
      playedCards: gameState.playedCards,
      history: gameState.history,
      winner: gameState.winner,
      roundScores: gameState.roundScores,
      seatTypes: gameState.seatTypes,
      aiLevels: gameState.aiLevels,
      seatNames: gameState.seatNames,
      assistPolicy: gameState.assistPolicy,
      cryptoProofVerified: gameState.cryptoProofVerified,
      // Only expose all hands at round end showdown!
      showdownHands: gameState.phase === 'ended' ? gameState.hands : null
    };
  }

  function applyPublicNetState(pub, myHand, meta) {
    if (!pub || typeof pub !== 'object') return;
    const isNewRoundOrDeal = Boolean(meta && meta.isDeal) || (gameState && pub.roundNo !== gameState.roundNo);
    if (!isNewRoundOrDeal && typeof pub.seq === 'number' && pub.seq < p2pLastSeq) return;
    if (typeof pub.seq === 'number') p2pLastSeq = pub.seq;
    rules = Core.normalizeRules(pub.rules);
    if (!gameState) {
      gameState = Core.createGameState({ rules, roundNo: pub.roundNo });
    }
    gameState.rules = rules;
    gameState.phase = pub.phase;
    gameState.roundNo = pub.roundNo;
    gameState.turn = pub.turn;
    gameState.seq = typeof pub.seq === 'number' ? pub.seq : (gameState.seq || 0);
    gameState.controllerEpoch = typeof pub.controllerEpoch === 'number' ? pub.controllerEpoch : (gameState.controllerEpoch || 0);
    gameState.lastPlay = pub.lastPlay;
    gameState.lastPlaySeat = pub.lastPlaySeat;
    gameState.passCount = pub.passCount;
    gameState.mustContainClub3 = pub.mustContainClub3;
    gameState.playedCards = pub.playedCards;
    gameState.history = pub.history;
    gameState.winner = pub.winner;
    gameState.roundScores = pub.roundScores;
    gameState.seatTypes = pub.seatTypes;
    gameState.aiLevels = pub.aiLevels;
    gameState.seatNames = pub.seatNames;
    gameState.assistPolicy = pub.assistPolicy;
    gameState.cryptoProofVerified = pub.cryptoProofVerified;
    assistPolicy = pub.assistPolicy;
    if (!pub.showdownHands) gameState.initialHands = [[], [], [], []];

    for (let s = 0; s < 4; s++) {
      if (pub.showdownHands) gameState.hands[s] = pub.showdownHands[s].slice();
      else if (s === p2pMySeat && Array.isArray(myHand) && !isSpectator) gameState.hands[s] = myHand.slice();
      else gameState.hands[s] = new Array(pub.handCounts[s]).fill(-1);
    }
    renderAll();
  }

  function startP2PRoom(opts) {
    if (typeof window.BigTwoP2P === 'undefined') {
      showToast(t('roomOfflineMsg'));
      return;
    }
    cleanup({ closeTransport: true });

    const o = opts || {};
    playMode = 'p2p';
    p2pIsHost = Boolean(o.isHost);
    isSpectator = o.role === 'spectator';
    p2pRoomCode = o.roomCode || window.BigTwoP2P.genRoomCode();
    const transportMode = $('p2pTransportSelect')?.value || 'webrtc';

    transport = new window.BigTwoP2P.PeerTransport({
      mode: transportMode,
      roomCode: p2pRoomCode,
      isHost: p2pIsHost,
      role: o.role || 'player',
      onStatus: (status, detail) => {
        if (status === 'ready') {
          updateP2PInfo();
          if (p2pIsHost) {
            p2pMySeat = 0;
            viewingSeat = 0;
            startNewRound({ resetRound: true });
          }
        } else if (status === 'rejected' && detail === 'spectator_full') {
          showToast(t('spectatorFull'));
        } else if (status === 'error') {
          showToast('P2P: ' + detail);
        }
      },
      onPeerJoin: (peerId, role) => {
        if (!p2pIsHost) return;
        if (role === 'spectator') {
          p2pSpectatorCount++;
          p2pPeers.set(peerId, { seat: -1, role: 'spectator' });
          transport.sendTo(peerId, { type: 'state', publicState: makePublicBroadcastState() });
        } else {
          // Check reconnect seat or next open AI seat
          let assignedSeat = -1;
          for (let s = 1; s < 4; s++) {
            const occupied = [...p2pPeers.values()].some(p => p.seat === s && p.role === 'player');
            if (!occupied && seatTypes[s] === 'human') { assignedSeat = s; break; }
          }
          if (assignedSeat < 0) {
            for (let s = 1; s < 4; s++) {
              const occupied = [...p2pPeers.values()].some(p => p.seat === s && p.role === 'player');
              if (!occupied) { assignedSeat = s; break; }
            }
          }
          if (assignedSeat < 0) assignedSeat = -1; // room full -> spectate
          if (assignedSeat >= 0) {
            if (p2pReconnectTimers.has(assignedSeat)) {
              clearTimeout(p2pReconnectTimers.get(assignedSeat));
              p2pReconnectTimers.delete(assignedSeat);
            }
            controllerEpoch++;
            seatTypes[assignedSeat] = 'human';
            if (gameState) {
              gameState.seatTypes[assignedSeat] = 'human';
              gameState.controllerEpoch = (gameState.controllerEpoch || 0) + 1;
            }
            p2pPeers.set(peerId, { seat: assignedSeat, role: 'player' });
            transport.sendTo(peerId, {
              type: 'deal',
              seat: assignedSeat,
              hand: gameState ? gameState.hands[assignedSeat] : [],
              publicState: makePublicBroadcastState()
            });
            showToast(t('peerReconnected', { name: gameState ? gameState.seatNames[assignedSeat] : '' }));
            broadcastP2PState();
          } else {
            p2pPeers.set(peerId, { seat: -1, role: 'spectator' });
            transport.sendTo(peerId, { type: 'state', publicState: makePublicBroadcastState() });
          }
        }
        updateP2PInfo();
      },
      onPeerLeave: (peerId, reason) => {
        const peer = p2pPeers.get(peerId);
        if (!peer) return;
        p2pPeers.delete(peerId);
        if (peer.role === 'spectator') {
          p2pSpectatorCount = Math.max(0, p2pSpectatorCount - 1);
          updateP2PInfo();
          return;
        }
        const seat = peer.seat;
        if (seat < 0) return;
        if (p2pReconnectTimers.has(seat)) {
          clearTimeout(p2pReconnectTimers.get(seat));
          p2pReconnectTimers.delete(seat);
        }
        if (reason === 'voluntary') {
          // Immediate AI handover
          controllerEpoch++;
          seatTypes[seat] = 'ai';
          if (gameState) {
            gameState.seatTypes[seat] = 'ai';
            gameState.controllerEpoch = (gameState.controllerEpoch || 0) + 1;
          }
          showToast(t('peerHandover', { name: gameState ? gameState.seatNames[seat] : '' }));
          renderAll();
          broadcastP2PState();
          scheduleAIIfNeeded();
        } else {
          // 90s reconnect window (within 60-120s spec) before safe round settlement
          const waitSec = Math.round(window.BigTwoP2P.RECONNECT_WINDOW_MS / 1000);
          showToast(t('peerDisconnected', { name: gameState ? gameState.seatNames[seat] : '', s: waitSec }));
          const tmr = setTimeout(() => {
            if (p2pReconnectTimers.get(seat) !== tmr) return;
            p2pReconnectTimers.delete(seat);
            if (!gameState || gameState.phase === 'ended') return;
            gameState.phase = 'ended';
            gameState.winner = p2pMySeat;
            gameState.roundScores = [0, 0, 0, 0];
            showToast(t('peerTimeout', { name: gameState.seatNames[seat] }));
            renderAll();
            broadcastP2PState();
          }, window.BigTwoP2P.RECONNECT_WINDOW_MS);
          p2pReconnectTimers.set(seat, tmr);
        }
        updateP2PInfo();
      },
      onMessage: (msg, fromPeer) => {
        handleP2PMessage(msg, fromPeer);
      }
    });
    transport.start();
    updateP2PInfo();
  }

  function handleP2PMessage(msg, fromPeer) {
    if (msg.type === 'deal' && !p2pIsHost) {
      p2pMySeat = msg.seat;
      viewingSeat = msg.seat;
      isSpectator = false;
      applyPublicNetState(msg.publicState, msg.hand, { isDeal: true });
      return;
    }
    if (msg.type === 'state' && !p2pIsHost) {
      applyPublicNetState(msg.publicState, msg.hand);
      return;
    }
    if (msg.type === 'move' && p2pIsHost) {
      const peer = p2pPeers.get(fromPeer);
      if (!peer || peer.seat !== msg.seat) return;
      commitMove(msg.seat, msg.cards, {
        fromNet: true,
        reqId: msg.reqId,
        seq: msg.seq,
        controllerEpoch: msg.controllerEpoch
      });
      return;
    }
    if (msg.type === 'undo_req') {
      if (p2pIsHost) {
        const peer = p2pPeers.get(fromPeer);
        if (!peer || peer.role !== 'player') return;
      }
      pendingUndoFrom = fromPeer;
      pendingUndoActive = true;
      $('undoReqDesc').textContent = t('undoRequestDesc', { name: msg.name || 'Player' });
      $('undoReqDialog').showModal();
      return;
    }
    if (msg.type === 'undo_reply') {
      if (p2pIsHost) {
        const peer = p2pPeers.get(fromPeer);
        if (!peer || peer.role !== 'player' || !pendingUndoActive) return;
        pendingUndoActive = false;
      }
      if (msg.accepted) {
        showToast(t('undoAccepted'));
        if (p2pIsHost) { applyUndoStep(); broadcastP2PState(); }
      } else {
        showToast(t('undoDenied'));
      }
      return;
    }
    if (msg.type === 'proof' && !p2pIsHost && MP) {
      const ver = MP.verifyProofBundle(msg.proof);
      if (gameState) gameState.cryptoProofVerified = ver.ok;
      renderAll();
    }
  }

  function updateP2PInfo() {
    const info = $('p2pRoomInfo');
    const leave = $('p2pLeaveRow');
    if (!transport || playMode !== 'p2p') {
      info.hidden = true;
      leave.hidden = true;
      return;
    }
    const playerCount = 1 + [...p2pPeers.values()].filter(p => p.role === 'player').length;
    info.hidden = false;
    leave.hidden = false;
    info.textContent = t('roomWaiting', { code: p2pRoomCode, p: playerCount, s: p2pSpectatorCount });
  }

  // ---- Share + QR Code (R053) ----
  function buildShareUrl() {
    const base = location.origin === 'null' || location.protocol === 'file:'
      ? 'https://peterkuo.github.io/big-two/'
      : (location.origin + location.pathname);
    const params = new URLSearchParams();
    if (currentLang !== 'en') params.set('lang', currentLang);
    if (playMode === 'p2p' && p2pRoomCode) params.set('room', p2pRoomCode);
    const qs = params.toString();
    let hash = '#r=' + Core.encodeRules(rules);
    if (gameState && gameState.puzzleId) hash = '#puzzle=' + encodeURIComponent(gameState.puzzleId);
    return base + (qs ? '?' + qs : '') + hash;
  }

  function buildBattleReport(url) {
    if (!gameState || gameState.phase !== 'ended') return '';
    const winnerIdx = gameState.winner ?? 0;
    const winnerName = gameState.seatNames[winnerIdx] || t('you');
    const rawScore = gameState.roundScores?.[winnerIdx] || 0;
    const scoreStr = (rawScore > 0 ? '+' : '') + rawScore;
    return t('battleReport', {
      rule: ruleSummaryLabel(),
      r: gameState.roundNo || 1,
      winner: winnerName,
      score: scoreStr,
      url
    });
  }

  function openShareDialog(overrideHash, overrideDesc, opts) {
    const baseUrl = buildShareUrl();
    const url = overrideHash ? (baseUrl.split('#')[0] + '#' + overrideHash) : baseUrl;
    $('shareUrlInput').value = url;
    $('shareDesc').textContent = overrideDesc || (playMode === 'p2p' && p2pRoomCode
      ? t('shareDescRoom', { code: p2pRoomCode })
      : (gameState?.puzzleId ? t('shareDescPuzzle') : t('shareDescDefault')));

    const reportBox = $('shareReportBox');
    const copyReportBtn = $('shareCopyReportBtn');
    const copyLinkBtn = $('shareCopyLinkBtn');
    lastShareReport = (opts && opts.includeReport) ? buildBattleReport(url) : '';
    if (reportBox && copyReportBtn) {
      if (lastShareReport) {
        reportBox.textContent = lastShareReport;
        reportBox.hidden = false;
        copyReportBtn.hidden = false;
        copyLinkBtn?.classList.remove('primary');
      } else {
        reportBox.hidden = true;
        copyReportBtn.hidden = true;
        copyLinkBtn?.classList.add('primary');
      }
    }

    const qrBox = $('shareQrBox');
    qrBox.replaceChildren();
    if (typeof window.QrEncode === 'function') {
      try {
        const qr = window.QrEncode(url, 'M');
        qrBox.innerHTML = qr.toSvg({ pixelSize: 184, margin: 2, fg: '#2c2a26', bg: '#ffffff' });
      } catch {
        qrBox.textContent = url;
      }
    }
    $('shareNativeBtn').hidden = !navigator.share;
    $('shareDialog').showModal();
  }

  // ---- Puzzle List Modal ----
  function renderPuzzleList() {
    const list = $('puzzleList');
    list.replaceChildren();
    for (const pz of Core.PUZZLES) {
      const card = document.createElement('div');
      card.className = 'puzzle-item';
      const h = document.createElement('h3');
      h.textContent = t(pz.titleKey);
      const p = document.createElement('p');
      p.textContent = t(pz.goalKey);
      const acts = document.createElement('div');
      acts.className = 'puzzle-item-actions';
      const playB = document.createElement('button');
      playB.type = 'button';
      playB.className = 'act-btn primary';
      playB.textContent = t('loadPuzzle');
      playB.onclick = () => {
        $('puzzleDialog').close();
        startNewRound({ puzzleId: pz.id, resetRound: true });
      };
      const shareB = document.createElement('button');
      shareB.type = 'button';
      shareB.className = 'act-btn';
      shareB.textContent = t('sharePuzzle');
      shareB.onclick = () => openShareDialog('puzzle=' + encodeURIComponent(pz.id), t('shareDescPuzzle'));
      acts.append(playB, shareB);
      card.append(h, p, acts);
      list.append(card);
    }
  }

  // ---- Copy helper ----
  async function copyText(str) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(str);
        showToast(t('copied'));
        return;
      }
    } catch { /* fallback */ }
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    try { document.execCommand('copy'); showToast(t('copied')); } catch { showToast(str.slice(0, 24)); }
    ta.remove();
  }

  // ---- Wire Events ----
  function bindEvents() {
    $('language').onchange = e => {
      const val = e.target.value;
      prefs.lang = val || null;
      savePrefs();
      applyLanguage(val || detectLanguage(navigator.languages, navigator.language));
    };

    $('levelSelect').onchange = e => {
      const lvl = Number(e.target.value) || 3;
      prefs.aiLevel = lvl;
      savePrefs();
      aiLevels = [lvl, lvl, lvl, lvl];
      if (gameState) gameState.aiLevels = aiLevels.slice();
      if (prefs.evalOn && isEvalAllowed()) refreshEval();
      renderSeats();
    };

    $('shareBtn').onclick = () => openShareDialog();
    $('resultShareBtn').onclick = () => openShareDialog(null, null, { includeReport: true });
    $('help').onclick = () => $('helpDialog').showModal();
    $('close').onclick = () => $('helpDialog').close();

    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.onclick = () => $(btn.dataset.close)?.close();
    });

    $('playBtn').onclick = () => {
      if (!isMyActiveTurn()) return;
      commitMove(viewingSeat, Array.from(selectedCards));
    };
    $('passBtn').onclick = () => {
      if (!isMyActiveTurn()) return;
      commitMove(viewingSeat, []);
    };
    $('hintBtn').onclick = handleHint;
    $('sortBtn').onclick = () => {
      prefs.sortMode = prefs.sortMode === 'rank' ? 'suit' : 'rank';
      savePrefs();
      $('sortBtn').textContent = prefs.sortMode === 'suit' ? t('sortSuit') : t('sortRank');
      renderHand();
    };
    $('clearSelBtn').onclick = () => { selectedCards.clear(); renderHand(); };

    const toggleEval = () => {
      if (!isEvalAllowed()) return;
      prefs.evalOn = !prefs.evalOn;
      savePrefs();
      if (prefs.evalOn) refreshEval();
      else { lastEval = null; hintedCards.clear(); }
      renderEval();
      renderHand();
      renderCenter();
    };
    const handleNewRoundClick = () => {
      const inProgress = gameState && gameState.phase === 'playing' && gameState.history.length > 0;
      if (inProgress) {
        requestTwoStepConfirm('newRound', ['newRoundBtn', 'mNewBtn'], 'confirmNewRound', () => startNewRound());
      } else {
        clearConfirm('newRound', ['newRoundBtn', 'mNewBtn']);
        startNewRound();
      }
    };
    const openModeDialog = () => {
      syncRuleInputsFromState(rules);
      renderSeatConfigUI();
      $('assistPolicySelect').value = assistPolicy;
      if ($('assistPolicyRow')) $('assistPolicyRow').hidden = playMode === 'solo';
      $('p2pLobbyBox').hidden = playMode !== 'p2p';
      document.querySelectorAll('#modeSegRow .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === playMode));
      $('modeDialog').showModal();
    };

    $('undoBtn').onclick = handleUndo;
    $('redoBtn').onclick = handleRedo;
    $('evalToggleBtn').onclick = toggleEval;
    $('newRoundBtn').onclick = handleNewRoundClick;
    if ($('mUndoBtn')) $('mUndoBtn').onclick = handleUndo;
    if ($('mEvalBtn')) $('mEvalBtn').onclick = toggleEval;
    if ($('mNewBtn')) $('mNewBtn').onclick = handleNewRoundClick;
    if ($('mModeBtn')) $('mModeBtn').onclick = openModeDialog;

    $('resultNextBtn').onclick = () => startNewRound();
    $('resultReplayBtn').onclick = () => { reviewOverlayHidden = true; renderResultOverlay(); };
    if ($('reviewShowResultBtn')) $('reviewShowResultBtn').onclick = () => { reviewOverlayHidden = false; renderResultOverlay(); };
    if ($('reviewNextBtn')) $('reviewNextBtn').onclick = () => startNewRound();

    $('resetScoreBtn').onclick = () => {
      const totals = currentTotals();
      const hasScores = totals.some(v => v !== 0);
      const doReset = () => {
        if (isMultiScoreMode()) { prefs.multiScores = [0, 0, 0, 0]; prefs.multiRounds = 0; }
        else { prefs.soloScores = [0, 0, 0, 0]; prefs.soloRounds = 0; }
        savePrefs();
        renderScoreboard();
        renderSeats();
        showToast(t('scoreResetDone'));
      };
      if (hasScores) {
        requestTwoStepConfirm('resetScores', ['resetScoreBtn'], 'confirmResetScores', doReset);
      } else {
        doReset();
      }
    };

    $('puzzleHintBtn').onclick = () => {
      const pz = Core.PUZZLES.find(p => p.id === gameState.puzzleId);
      if (pz) showToast(t(pz.hintKey));
    };

    // Mobile tabs & Desktop side tabs
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.onclick = () => setActiveTab(btn.dataset.tabTarget);
    });
    document.querySelectorAll('.side-tab-btn').forEach(btn => {
      btn.onclick = () => setSideTab(btn.dataset.sideTarget);
    });
    $('trackerSortBtn').onclick = () => {
      prefs.trackerSort = prefs.trackerSort === 'rank' ? 'order' : 'rank';
      savePrefs();
      renderTracker();
    };

    // Pass-and-Play Curtain
    $('curtainRevealBtn').onclick = () => {
      curtainLocked = false;
      renderAll();
      if (prefs.evalOn && isEvalAllowed() && isMyActiveTurn()) refreshEval();
    };

    // Undo consent modal
    $('undoAcceptBtn').onclick = () => {
      $('undoReqDialog').close();
      if (pendingUndoFrom === 'local') {
        applyUndoStep();
        showToast(t('undoAccepted'));
      } else if (pendingUndoFrom && transport) {
        if (p2pIsHost) {
          applyUndoStep();
          broadcastP2PState();
          transport.sendTo(pendingUndoFrom, { type: 'undo_reply', accepted: true });
        } else {
          transport.sendTo(transport.hostPeerId, { type: 'undo_reply', accepted: true });
        }
      }
      pendingUndoFrom = null;
      pendingUndoActive = false;
    };
    $('undoDeclineBtn').onclick = () => {
      $('undoReqDialog').close();
      if (pendingUndoFrom && pendingUndoFrom !== 'local' && transport) {
        transport.sendTo(p2pIsHost ? pendingUndoFrom : transport.hostPeerId, { type: 'undo_reply', accepted: false });
      }
      showToast(t('undoDenied'));
      pendingUndoFrom = null;
      pendingUndoActive = false;
    };

    // Mode dialog
    $('modeBtn').onclick = openModeDialog;
    document.querySelectorAll('#modeSegRow .seg-btn').forEach(b => {
      b.onclick = () => {
        const m = b.dataset.mode;
        document.querySelectorAll('#modeSegRow .seg-btn').forEach(x => x.classList.toggle('active', x === b));
        $('p2pLobbyBox').hidden = m !== 'p2p';
        if ($('assistPolicyRow')) $('assistPolicyRow').hidden = m === 'solo';
        if (m === 'local') {
          seatTypes = ['human', 'human', 'ai', 'ai'];
          renderSeatConfigUI();
        } else if (m === 'solo') {
          seatTypes = ['human', 'ai', 'ai', 'ai'];
          renderSeatConfigUI();
        }
      };
    });
    document.querySelectorAll('#presetSegRow .seg-btn').forEach(b => {
      b.onclick = () => {
        const p = Core.RULE_PRESETS[b.dataset.preset];
        if (p) syncRuleInputsFromState(p);
      };
    });
    $('applyModeBtn').onclick = () => {
      const selectedMode = document.querySelector('#modeSegRow .seg-btn.active')?.dataset.mode || 'solo';
      rules = readRulesFromInputs();
      assistPolicy = $('assistPolicySelect').value;
      playMode = selectedMode;
      if (selectedMode !== 'p2p') { cleanup({ closeTransport: true }); isSpectator = false; }
      $('modeDialog').close();
      startNewRound({ resetRound: true });
    };

    // P2P Lobby Buttons
    $('createRoomBtn').onclick = () => {
      rules = readRulesFromInputs();
      assistPolicy = $('assistPolicySelect').value;
      startP2PRoom({ isHost: true, role: 'player' });
    };
    $('joinRoomBtn').onclick = () => {
      const code = window.BigTwoP2P ? window.BigTwoP2P.normalizeRoomCode($('joinRoomInput').value) : '';
      if (code.length !== 4) { showToast('Enter 4-char room code'); return; }
      startP2PRoom({ isHost: false, roomCode: code, role: 'player' });
    };
    $('spectateBtn').onclick = () => {
      const code = window.BigTwoP2P ? window.BigTwoP2P.normalizeRoomCode($('joinRoomInput').value) : '';
      if (code.length !== 4) { showToast('Enter 4-char room code'); return; }
      startP2PRoom({ isHost: false, roomCode: code, role: 'spectator' });
    };
    if ($('p2pInviteBtn')) {
      $('p2pInviteBtn').onclick = () => {
        $('modeDialog').close();
        openShareDialog();
      };
    }
    $('leaveToAiBtn').onclick = () => {
      if (transport) { transport.leaveVoluntarily(); transport = null; }
      cleanup({ closeTransport: true });
      playMode = 'solo';
      isSpectator = false;
      updateP2PInfo();
      showToast(t('peerHandover', { name: t('you') }));
      startNewRound({ resetRound: true });
    };
    $('disconnectBtn').onclick = () => {
      cleanup({ closeTransport: true });
      playMode = 'solo';
      isSpectator = false;
      updateP2PInfo();
      renderAll();
    };

    // Appearance controls (in Help dialog)
    if ($('helpFeltSelect')) {
      $('helpFeltSelect').onchange = e => {
        prefs.felt = e.target.value;
        savePrefs();
        applyAppearance();
      };
    }
    if ($('helpFourColor')) {
      $('helpFourColor').onchange = e => {
        prefs.fourColor = e.target.checked;
        savePrefs();
        applyAppearance();
        renderHand();
        renderCenter();
        renderTracker();
      };
    }

    // Record I/O (#ioDialog)
    $('ioBtn').onclick = () => {
      $('ioTextarea').value = gameState ? Core.exportRecord(gameState, { includeHands: true }) : '';
      $('ioStatus').textContent = '';
      $('ioDialog').showModal();
    };
    $('ioCopyBtn').onclick = () => copyText($('ioTextarea').value);
    $('ioDownloadBtn').onclick = () => {
      const blob = new Blob([$('ioTextarea').value], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.setAttribute('href', url);
      a.setAttribute('download', 'big-two-record.txt');
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    $('ioImportBtn').onclick = () => {
      const res = Core.importRecord($('ioTextarea').value);
      if (!res.ok) {
        $('ioStatus').textContent = t('recordError', { err: res.error });
        return;
      }
      cleanup({ closeTransport: true });
      rules = res.state.rules;
      gameState = res.state;
      undoStack = res.snapshots.slice(0, -1);
      redoStack = [];
      viewingSeat = gameState.phase === 'playing' ? gameState.turn : 0;
      playMode = 'solo';
      isSpectator = false;
      selectedCards.clear();
      hintedCards.clear();
      lastEval = null;
      $('ioStatus').textContent = t('recordLoaded');
      $('ioDialog').close();
      showToast(t('recordLoaded'));
      renderAll();
    };

    // Puzzles
    $('puzzleBtn').onclick = () => {
      renderPuzzleList();
      $('puzzleDialog').showModal();
    };

    // Share actions
    if ($('shareCopyReportBtn')) $('shareCopyReportBtn').onclick = () => copyText(lastShareReport || $('shareUrlInput').value);
    $('shareCopyLinkBtn').onclick = () => copyText($('shareUrlInput').value);
    $('shareCopyRecordBtn').onclick = () => copyText(gameState ? Core.exportRecord(gameState, { includeHands: true }) : '');
    $('shareNativeBtn').onclick = () => {
      if (navigator.share) {
        const shareData = lastShareReport
          ? { title: t('appTitle'), text: lastShareReport, url: $('shareUrlInput').value }
          : { title: t('appTitle'), url: $('shareUrlInput').value };
        navigator.share(shareData).catch(() => {});
      }
    };

    // Fatal escape buttons
    $('fatalResetBtn').onclick = () => {
      try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
      prefs = loadPrefs();
      $('fatalOverlay').hidden = true;
      startNewRound({ resetRound: true });
    };
    $('fatalReloadBtn').onclick = () => {
      $('fatalOverlay').hidden = true;
      renderAll();
    };

    // Keyboard shortcuts: ? Help, Enter Play, P Pass, H Hint, S Sort, Ctrl/Cmd+Z Undo, Ctrl+Y/Shift+Z Forward (never override Ctrl+S)
    document.addEventListener('keydown', e => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || '')) return;
      const anyModalOpen = !!document.querySelector('dialog[open]');
      if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const hd = $('helpDialog');
        if (!hd.open) hd.showModal();
        return;
      }
      if (anyModalOpen || curtainLocked) return;

      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault();
          if (!$('undoBtn').disabled) handleUndo();
        } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
          e.preventDefault();
          if (!$('redoBtn').disabled) handleRedo();
        }
        return;
      }
      if (e.altKey) return;

      if (e.key === 'Enter' && !$('playBtn').disabled) {
        e.preventDefault();
        $('playBtn').click();
      } else if (key === 'p' && !$('passBtn').disabled) {
        e.preventDefault();
        $('passBtn').click();
      } else if (key === 'h' && !$('hintBtn').disabled) {
        e.preventDefault();
        $('hintBtn').click();
      } else if (key === 's') {
        e.preventDefault();
        $('sortBtn').click();
      }
    });
  }

  // ---- Handle URL Deep Links (#r=..., #puzzle=..., #p=..., ?room=XXXX) ----
  function handleInitialLinks() {
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    const qs = new URLSearchParams(location.search);
    if (hash.get('r')) rules = Core.decodeRules(hash.get('r'));
    const room = qs.get('room');
    if (room && typeof window.BigTwoP2P !== 'undefined') {
      const code = window.BigTwoP2P.normalizeRoomCode(room);
      if (code.length === 4) {
        startP2PRoom({ isHost: false, roomCode: code, role: qs.get('spectate') === '1' ? 'spectator' : 'player' });
        return true;
      }
    }
    const pzId = hash.get('puzzle');
    if (pzId) {
      startNewRound({ puzzleId: pzId, resetRound: true });
      return true;
    }
    const customP = hash.get('p');
    if (customP) {
      const st = Core.decodeCustomPuzzle(customP);
      if (st) {
        rules = st.rules;
        startNewRound({ customState: st, resetRound: true });
        return true;
      }
    }
    return false;
  }

  function init() {
    aiLevels = [prefs.aiLevel, prefs.aiLevel, prefs.aiLevel, prefs.aiLevel];
    populateLangSelect();
    applyAppearance();
    bindEvents();
    const handled = handleInitialLinks();
    if (!handled) startNewRound({ resetRound: true });
    applyLanguage(resolveInitialLang());
  }

  // Expose minimal safe hook for automated E2E inspection (read-only + puzzle trigger)
  window.BigTwoApp = {
    getState: () => ({
      phase: gameState?.phase,
      turn: gameState?.turn,
      selected: Array.from(selectedCards),
      tab: activeTab,
      mode: playMode,
      room: p2pRoomCode,
      undoCount: undoStack.length,
      redoCount: redoStack.length,
      handCount: gameState?.hands?.[viewingSeat]?.length || 0,
      rulesEncoded: Core.encodeRules(rules)
    }),
    loadPuzzle: id => startNewRound({ puzzleId: id, resetRound: true }),
    startLocalP2P: (opts) => {
      $('p2pTransportSelect').value = 'local';
      startP2PRoom(opts);
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
