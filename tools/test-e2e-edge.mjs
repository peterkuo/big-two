// Gate 6: Real Headless Microsoft Edge CDP Dual-Viewport & Dual-Tab P2P E2E Verification
// Uses built-in Node WebSocket + local Edge binary (zero Playwright/CDN install needed).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAllowedPreviewFile } from './preview.mjs';

const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const BROWSER = EDGE_PATHS.find(p => existsSync(p));
if (!BROWSER) throw new Error('No Chromium/Edge binary found for E2E.');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml'
};

function startStaticServer(rootDir) {
  const server = createServer(async (req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    const file = p === '/' ? 'index.html' : p.slice(1);
    if (isAllowedPreviewFile(file)) {
      try {
        const data = await readFile(join(rootDir, file));
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(data);
        return;
      } catch { /* fallthrough */ }
    }
    res.writeHead(404).end();
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${server.address().port}/` })));
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('Eval error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

const wait = ms => new Promise(r => setTimeout(r, ms));

const rootDir = resolve('.');
const { server, url } = await startStaticServer(rootDir);
const userData = mkdtempSync(join(tmpdir(), 'bt2-edge-'));
const debugPort = 9222 + Math.floor(Math.random() * 500);
const proc = spawn(BROWSER, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${userData}`,
  'about:blank'
], { stdio: 'ignore' });

async function getJSON(u) {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(u); if (r.ok) return r.json(); } catch { /* retry */ }
    await wait(150);
  }
  throw new Error('CDP endpoint timeout: ' + u);
}

async function openTab(targetUrl) {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' });
  const info = await res.json();
  const c = new CDPClient(info.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  await c.send('Network.enable');
  return { client: c, id: info.id };
}

try {
  await getJSON(`http://127.0.0.1:${debugPort}/json/version`);
  const errors = [];

  function watchErrors(client, label) {
    client.ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      if (m.method === 'Runtime.exceptionThrown') {
        errors.push(`[${label}] exception: ${m.params?.exceptionDetails?.text}`);
      }
      if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
        errors.push(`[${label}] console.error: ${JSON.stringify(m.params.args)}`);
      }
    });
  }

  // ---- 1. Desktop 1280x800 single-page dual-pane test ----
  const desk = await openTab(url + '?lang=zh-TW');
  watchErrors(desk.client, 'desktop');
  await desk.client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(800);

  const dInfo = await desk.client.eval(`({
    title: document.title,
    lang: document.documentElement.lang,
    version: document.getElementById('version')?.textContent,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    hasSide: getComputedStyle(document.querySelector('.pane-side')).display !== 'none',
    mobileTabsHidden: getComputedStyle(document.querySelector('.mobile-tabs')).display === 'none',
    handSvgCount: document.querySelectorAll('#playerHand svg.pcard-svg').length,
    undoText: document.getElementById('undoBtn')?.textContent,
    fwdText: document.getElementById('redoBtn')?.textContent,
    moreAppsHref: document.getElementById('moreAppsLink')?.href,
    state: window.BigTwoApp?.getState()
  })`);
  assert.equal(dInfo.lang, 'zh-TW');
  assert.match(dInfo.version, /^v\d{3,} by TaiOne$/);
  assert.equal(dInfo.overflow, false, 'Desktop horizontal overflow!');
  assert.equal(dInfo.hasSide, true, 'Desktop dual-pane side column missing!');
  assert.equal(dInfo.mobileTabsHidden, true, 'Mobile tabs should be hidden on desktop!');
  assert.ok(dInfo.handSvgCount >= 1, 'Cards must render pure SVGs');
  assert.match(dInfo.undoText, /悔棋/);
  assert.match(dInfo.fwdText, /前進/);
  assert.doesNotMatch(dInfo.fwdText, /重做/);
  assert.equal(dInfo.moreAppsHref, 'https://peterkuo.github.io/webApps/');

  // Toggle Evaluation panel ("◎ 評估") & check Card Tracker 52-card matrix + 4-player history
  await desk.client.eval(`document.getElementById('sideTabTracker').click()`);
  await wait(150);
  const trackerDesk = await desk.client.eval(`({
    cells: document.querySelectorAll('#deckMatrix .dm-cell').length,
    seats: document.querySelectorAll('#playerPlayedList .played-seat-card').length,
    summary: document.getElementById('trackerSummary')?.textContent || ''
  })`);
  assert.equal(trackerDesk.cells, 52, 'Deck tracker matrix must render all 52 cards');
  assert.equal(trackerDesk.seats, 4, 'Player played list must render all 4 players');
  assert.ok(trackerDesk.summary.length > 0, 'Tracker summary must be populated');

  await desk.client.eval(`document.getElementById('sideTabEval').click(); document.getElementById('evalToggleBtn').click()`);
  await wait(300);
  const evalHtml = await desk.client.eval(`document.getElementById('evalBody').textContent`);
  assert.ok(evalHtml.length > 10, 'Eval panel should populate');

  // Open Share Dialog from Round Result and verify QR <svg> + Battle Report render visibly!
  await desk.client.eval(`document.getElementById('shareBtn').click()`);
  await wait(250);
  const qrCheck = await desk.client.eval(`(() => {
    const svg = document.querySelector('#shareQrBox svg');
    if (!svg) return { ok: false };
    const r = svg.getBoundingClientRect();
    return { ok: r.width >= 100 && r.height >= 100 && !!svg.querySelector('path'), w: r.width, h: r.height };
  })()`);
  assert.equal(qrCheck.ok, true, 'QR <svg> must render visibly in Share dialog');
  await desk.client.eval(`document.getElementById('shareDialog').close()`);

  // Load puzzle, play instant full-house win (p7-fullhouse-finish), check showdown + battle report + review return bar
  await desk.client.eval(`window.BigTwoApp.loadPuzzle('p7-fullhouse-finish')`);
  await wait(250);
  await desk.client.eval(`document.querySelectorAll('#playerHand .card-btn').forEach(b => b.click())`);
  await wait(150);
  await desk.client.eval(`document.getElementById('playBtn').click()`);
  await wait(250);
  const endedState = await desk.client.eval(`({
    phase: window.BigTwoApp.getState().phase,
    resVisible: !document.getElementById('roundResult').hidden,
    fatal: !document.getElementById('fatalOverlay').hidden,
    fatalMsg: document.getElementById('fatalMsg').textContent
  })`);
  assert.equal(endedState.fatal, false, 'Fatal overlay triggered: ' + endedState.fatalMsg);
  assert.equal(endedState.phase, 'ended');
  assert.equal(endedState.resVisible, true);

  // Verify Battle Report share from #resultShareBtn
  await desk.client.eval(`document.getElementById('resultShareBtn').click()`);
  await wait(150);
  const reportText = await desk.client.eval(`document.getElementById('shareReportBox')?.hidden ? '' : document.getElementById('shareReportBox').textContent`);
  assert.ok(reportText.includes('大老二') && reportText.includes('→'), 'Battle report should be populated from resultShareBtn');
  await desk.client.eval(`document.getElementById('shareDialog').close()`);

  // Verify Review button reveals #reviewReturnBar
  await desk.client.eval(`document.getElementById('resultReplayBtn').click()`);
  await wait(120);
  assert.equal(await desk.client.eval(`document.getElementById('reviewReturnBar').hidden`), false, 'Review return bar should be visible');
  await desk.client.eval(`document.getElementById('reviewShowResultBtn').click()`);
  await wait(120);
  assert.equal(await desk.client.eval(`document.getElementById('roundResult').hidden`), false, 'Show Result button should restore overlay');

  // Test Undo -> Forward symmetry via toolbar
  await desk.client.eval(`document.getElementById('undoBtn').click()`);
  await wait(150);
  assert.equal(await desk.client.eval(`window.BigTwoApp.getState().phase`), 'playing');
  await desk.client.eval(`document.getElementById('redoBtn').click()`);
  await wait(150);
  assert.equal(await desk.client.eval(`window.BigTwoApp.getState().phase`), 'ended');

  // Test Record Export -> Paste Import roundtrip via #ioDialog
  await desk.client.eval(`document.getElementById('ioBtn').click()`);
  await wait(150);
  const recTxt = await desk.client.eval(`document.getElementById('ioTextarea').value`);
  assert.match(recTxt, /^BIG-TWO-RECORD v1/);
  await desk.client.eval(`document.getElementById('ioImportBtn').click()`);
  await wait(200);
  assert.equal(await desk.client.eval(`window.BigTwoApp.getState().phase`), 'ended');

  // ---- 2. Mobile 390x844 full-viewport + 3 tabs preserve card selection + 0px overflow ----
  const mob = await openTab(url + '?lang=zh-TW');
  watchErrors(mob.client, 'mobile');
  await mob.client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(700);
  await mob.client.eval(`window.BigTwoApp.loadPuzzle('p1-four-beat-two')`);
  await wait(250);

  const mOverflow0 = await mob.client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
  assert.ok(mOverflow0 <= 0, `Mobile table horizontal overflow: ${mOverflow0}px`);

  // Verify mobile quick toolbar (Undo / Eval / New / Mode) is visible on Table tab with >= 44px tap height
  const mBarCheck = await mob.client.eval(`(['mUndoBtn', 'mEvalBtn', 'mNewBtn', 'mModeBtn'].map(id => {
    const el = document.getElementById(id);
    const r = el?.getBoundingClientRect();
    return { id, vis: !!r && r.width > 40 && r.height >= 44, h: r?.height || 0 };
  }))`);
  for (const item of mBarCheck) {
    assert.equal(item.vis, true, `Mobile toolbar button ${item.id} must be visible and >=44px tall (got ${item.h}px)`);
  }

  // Select 2 cards, switch Tracker -> Record -> Eval -> Table, verify selection preserved & 0px overflow!
  await mob.client.eval(`const bs = document.querySelectorAll('#playerHand .card-btn'); bs[0].click(); bs[1].click();`);
  await wait(120);
  const selBefore = await mob.client.eval(`window.BigTwoApp.getState().selected`);
  assert.equal(selBefore.length, 2);

  await mob.client.eval(`document.getElementById('tabTracker').click()`);
  await wait(150);
  assert.ok((await mob.client.eval(`document.documentElement.scrollWidth - window.innerWidth`)) <= 0, 'Mobile tracker tab overflow');
  assert.equal(await mob.client.eval(`document.querySelectorAll('#deckMatrix .dm-cell').length`), 52);
  await mob.client.eval(`document.getElementById('trackerSortBtn').click()`);
  await wait(80);
  await mob.client.eval(`document.getElementById('tabRecord').click()`);
  await wait(150);
  assert.ok((await mob.client.eval(`document.documentElement.scrollWidth - window.innerWidth`)) <= 0, 'Mobile record tab overflow');
  await mob.client.eval(`document.getElementById('tabEval').click()`);
  await wait(150);
  assert.ok((await mob.client.eval(`document.documentElement.scrollWidth - window.innerWidth`)) <= 0, 'Mobile eval tab overflow');
  await mob.client.eval(`document.getElementById('tabTable').click()`);
  await wait(150);
  const selAfter = await mob.client.eval(`window.BigTwoApp.getState().selected`);
  assert.deepEqual(selAfter, selBefore, 'Switching mobile tabs must preserve selected cards!');

  // ---- 3. Dual-window same-browser P2P (Host + Guest + Spectator) ----
  const host = await openTab(url + '?lang=en');
  const guest = await openTab(url + '?lang=en');
  watchErrors(host.client, 'p2p-host');
  watchErrors(guest.client, 'p2p-guest');
  await wait(500);
  await host.client.eval(`window.BigTwoApp.startLocalP2P({ isHost: true, roomCode: 'BT99', role: 'player' })`);
  await wait(450);
  await guest.client.eval(`window.BigTwoApp.startLocalP2P({ isHost: false, roomCode: 'BT99', role: 'player' })`);
  await wait(500);
  const p2pHostState = await host.client.eval(`window.BigTwoApp.getState()`);
  const p2pGuestState = await guest.client.eval(`window.BigTwoApp.getState()`);
  assert.equal(p2pHostState.room, 'BT99');
  assert.equal(p2pGuestState.room, 'BT99');
  assert.equal(p2pGuestState.handCount, 13, 'P2P guest must receive 13 private cards');

  // ---- 4. Standalone offline.html (file://) smoke ----
  const offlineFileUrl = 'file:///' + join(rootDir, 'offline.html').replaceAll('\\', '/');
  const off = await openTab(offlineFileUrl);
  watchErrors(off.client, 'offline');
  await wait(500);
  const offCards = await off.client.eval(`document.querySelectorAll('#playerHand svg.pcard-svg').length`);
  assert.ok(offCards >= 1, 'offline.html must render playable cards via file://');

  assert.equal(errors.length, 0, 'Browser errors detected:\n' + errors.join('\n'));
  console.log(`PASS e2e-edge: desktop(1280x800)=0px, mobile(390x844)=${mOverflow0}px, 3-tabs-keep-sel=OK, qr-svg=${qrCheck.w}x${qrCheck.h}, undo/redo/io=OK, p2p-dual-tab=OK, offline-file=OK, errors=0`);
  desk.client.close(); mob.client.close(); host.client.close(); guest.client.close(); off.client.close();
} finally {
  try { proc.kill('SIGKILL'); } catch { /* ignore */ }
  server.close();
  await wait(250);
  try { rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(process.exitCode || 0);
}
