import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

function chunk(type, data) {
  const input = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([u32(data.length), input, u32(crc32(input))]);
}

function roundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function rot(px, py, cx, cy, deg) {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const x = px - cx, y = py - cy;
  return [cx + x * c - y * s, cy + x * s + y * c];
}

// Smooth spade SDF approximation (normalized around 0,0, size ~1)
function inSpade(x, y) {
  // Inverted heart head + stem
  const hx = x;
  const hy = -y + 0.08;
  const left = Math.hypot(hx + 0.23, hy - 0.02) < 0.29;
  const right = Math.hypot(hx - 0.23, hy - 0.02) < 0.29;
  const tip = hy > -0.02 && hy < 0.56 && Math.abs(hx) < (0.56 - hy) * 0.92;
  const stem = y >= 0.08 && y < 0.52 && Math.abs(x) < 0.09 + Math.max(0, y - 0.28) * 0.65;
  return left || right || tip || stem;
}

function renderPNG(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const bg = [0x34, 0x57, 0x47];      // Deep pine felt
  const bgDark = [0x26, 0x42, 0x35];  // Corner vignette
  const cardBack = [0xe8, 0xe2, 0xd4];// Warm linen back card
  const cardFront = [0xfb, 0xf9, 0xf4];// Ivory front card
  const border = [0xc9, 0xc0, 0xae];
  const ink = [0x22, 0x20, 0x1d];
  const gold = [0xb8, 0x32, 0x27];    // Classic red accent bar

  const ss = 2; // 2x2 supersampling
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const rad = Math.hypot(u - 0.5, v - 0.5);
          const t = Math.min(1, rad / 0.72);
          let col = [
            bg[0] + (bgDark[0] - bg[0]) * t * 0.55,
            bg[1] + (bgDark[1] - bg[1]) * t * 0.55,
            bg[2] + (bgDark[2] - bg[2]) * t * 0.55
          ];

          // Back tilted card
          const [bx, by] = rot(u, v, 0.43, 0.52, -13);
          const dBack = roundedRect(bx, by, 0.43, 0.52, 0.21, 0.29, 0.04);
          if (dBack < 0) {
            col = dBack > -0.012 ? border : cardBack;
            if (dBack < -0.032) {
              const inner = roundedRect(bx, by, 0.43, 0.52, 0.165, 0.245, 0.02);
              if (inner > -0.008 && inner < 0) col = gold;
            }
          }

          // Front upright card slightly right
          const [fx, fy] = rot(u, v, 0.56, 0.49, 7);
          const dFrontShadow = roundedRect(fx - 0.015, fy - 0.02, 0.56, 0.49, 0.22, 0.30, 0.042);
          if (dFrontShadow < 0 && roundedRect(fx, fy, 0.56, 0.49, 0.22, 0.30, 0.042) >= 0) {
            col = [col[0] * 0.62, col[1] * 0.62, col[2] * 0.62];
          }
          const dFront = roundedRect(fx, fy, 0.56, 0.49, 0.22, 0.30, 0.042);
          if (dFront < 0) {
            col = dFront > -0.012 ? border : cardFront;
            // Big crisp spade center
            const spx = (fx - 0.56) / 0.23;
            const spy = (fy - 0.51) / 0.23;
            if (inSpade(spx, spy)) {
              col = ink;
            }
            // Top-left red rank pip ("2" minimal geometric bar or red diamond corner)
            const dx = Math.abs(fx - 0.425) + Math.abs(fy - 0.285);
            if (dx < 0.046) col = gold;
            const dx2 = Math.abs(fx - 0.695) + Math.abs(fy - 0.695);
            if (dx2 < 0.046) col = gold;
          }

          rAcc += col[0]; gAcc += col[1]; bAcc += col[2];
        }
      }
      const off = y * (size * 3 + 1) + 1 + x * 3;
      raw[off] = Math.round(rAcc / (ss * ss));
      raw[off + 1] = Math.round(gAcc / (ss * ss));
      raw[off + 2] = Math.round(bAcc / (ss * ss));
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(size), u32(size), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

mkdirSync('icons', { recursive: true });
for (const n of [180, 192, 512]) {
  writeFileSync(`icons/app-${n}.png`, renderPNG(n));
}
console.log('Generated icons: 180, 192, 512');
