// Gate 4: Isolated Targeted Mutation Testing (12 P0/P1 Mutants)
// Runs inside a temp copy in os.tmpdir() — NEVER touches source files!
// Requirement: 100% KILLED (every mutant must break the test suite).
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = resolve('.');
const mutants = [
  {
    id: 'M01', file: 'bigtwo-core.js', desc: 'Disable Club 3 requirement on first move',
    find: 'if (next.mustContainClub3 && !rawCards.includes(CLUB_3))',
    replace: 'if (false && next.mustContainClub3 && !rawCards.includes(CLUB_3))',
    test: 'tools/test-properties.mjs'
  },
  {
    id: 'M02', file: 'bigtwo-core.js', desc: 'Allow illegal wraparound straight J-Q-K-A-2',
    find: "if (sig === '1,10,11,12,13') {",
    replace: "if (sig === '1,10,11,12,13' || sig === '1,2,11,12,13') {",
    test: 'tools/test-differential.mjs'
  },
  {
    id: 'M03', file: 'bigtwo-core.js', desc: 'Break monster beating single 2',
    find: 'return tablePlay.size === 1;',
    replace: 'return false;',
    test: 'tools/test-differential.mjs'
  },
  {
    id: 'M04', file: 'bigtwo-core.js', desc: 'Break Taiwan suit order (swap C/D)',
    find: 'return suit;',
    replace: 'return suit === 0 ? 1 : suit === 1 ? 0 : suit;',
    test: 'tools/test-differential.mjs'
  },
  {
    id: 'M05', file: 'bigtwo-core.js', desc: 'Break zero-sum winner payout',
    find: 'scores[winnerSeat] = totalWin;',
    replace: 'scores[winnerSeat] = totalWin + 1;',
    test: 'tools/test-properties.mjs'
  },
  {
    id: 'M06', file: 'bigtwo-core.js', desc: 'Disable doubleOn2 multiplier',
    find: 'if (r.doubleOn2) {',
    replace: 'if (false && r.doubleOn2) {',
    test: 'tools/test-differential.mjs'
  },
  {
    id: 'M07', file: 'bigtwo-core.js', desc: 'Disable end-game lock',
    find: "if (st.phase !== 'playing') return { ok: false, error: 'game_ended' };",
    replace: "if (false && st.phase !== 'playing') return { ok: false, error: 'game_ended' };",
    test: 'tools/test-properties.mjs'
  },
  {
    id: 'M08', file: 'bigtwo-core.js', desc: 'Leak opponent hands into visibleState',
    find: 'mySeat,',
    replace: 'hands: st.hands, mySeat,',
    test: 'tools/test-properties.mjs'
  },
  {
    id: 'M09', file: 'bigtwo-core.js', desc: 'Break record import validation',
    find: "if (lines[0] !== 'BIG-TWO-RECORD v1') return { ok: false, error: 'bad_header' };",
    replace: "if (false && lines[0] !== 'BIG-TWO-RECORD v1') return { ok: false, error: 'bad_header' };",
    test: 'tools/test-properties.mjs'
  },
  {
    id: 'M10', file: 'mental-poker.js', desc: 'Leak Legendre parity (skip squaring card encoding)',
    find: 'values.push(hex((base * base) % P));',
    replace: 'values.push(hex(base % P));',
    test: 'tools/test-crypto-p2p.mjs'
  },
  {
    id: 'M11', file: 'mental-poker.js', desc: 'Skip shuffle permutation verification',
    find: "errors.push('Shuffle tampering detected at stage ' + i);",
    replace: "void i;",
    test: 'tools/test-crypto-p2p.mjs'
  },
  {
    id: 'M12', file: 'mental-poker.js', desc: 'Leak private card keys to spectators',
    find: "if (msg.type === 'mp_card_key' && msg.scope !== 'public') return null;",
    replace: "if (false) return null;",
    test: 'tools/test-crypto-p2p.mjs'
  }
];

let killed = 0;
const survived = [];

for (const m of mutants) {
  const dir = mkdtempSync(join(tmpdir(), 'bt2-mut-'));
  try {
    cpSync(root, dir, { recursive: true, filter: p => !p.includes('.git') && !p.includes('node_modules') });
    const fp = join(dir, m.file);
    const src = readFileSync(fp, 'utf8');
    if (!src.includes(m.find)) {
      survived.push(`${m.id} (target snippet missing)`);
      continue;
    }
    writeFileSync(fp, src.replace(m.find, m.replace));
    try {
      execFileSync(process.execPath, [join(dir, m.test)], { cwd: dir, stdio: 'pipe', timeout: 25000 });
      survived.push(`${m.id}: ${m.desc}`);
    } catch {
      killed++;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (survived.length > 0) {
  console.error(`FAIL mutation: ${killed}/${mutants.length} killed, survived:\n  ` + survived.join('\n  '));
  process.exit(1);
}
console.log(`PASS mutation: ${killed}/${mutants.length} KILLED (100%)`);
