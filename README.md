# Big Two

Play live: **https://peterkuo.github.io/big-two/**

Source code: **https://github.com/peterkuo/big-two**

Public app directory: **https://peterkuo.github.io/webApps/**

Big Two is a free, zero-dependency, offline-ready 4-player climbing card game (Taiwan default rules plus Hong Kong / Taipei Guard / Casual presets). It serves as the flagship template for the TaiOne poker card-game family.

## Features
- **Flexible seats (1–4 Humans + AI backfill)**: Solo vs AI, Pass & Play (with fullscreen anti-peek curtain), and Online P2P mixed rooms.
- **Undo / Forward rule**: AI opponents always grant undo freely; human-to-human games use a consent prompt (**↶ Undo │ ↷ Forward**).
- **Zero-trust Mental Poker P2P**: Pure JS `BigInt` SRA commutative encryption over a 257-bit safe prime group ($Q_p$) with post-round verification proof, 4-char room code + SVG QR, up to 8 read-only spectators, 90s reconnect window, voluntary leave key handover to AI, and transparent host-delegated AI notice. Zero external CDN scripts.
- **Smart AI (Lv.1–Lv.6) & ◎ Evaluation**: Card tracker, optimal hand decomposition, endgame boss control solver, and CRN determinized lookahead — strictly isolated to `visibleState` (zero peeking at hidden cards). Includes `opponentLevel`-calibrated win rates and multiplayer consent policy.
- **Rule Variants (fully synced)**: Presets & toggles for first lead (♣3 / prev winner), suit order, straight rules (`2-3-4-5-6` vs `A-2-3-4-5` vs no-2), plain flush, standalone triple, monster beating rules, scoring multipliers, and shutout. Encoded into URL hashes, records, puzzles, P2P rooms, and AI.
- **Records & Endgame Puzzles**: Scrollable move log, post-round showdown, text record export/download + paste-to-restore (`BIG-TWO-RECORD v1`), and 8 classic endgame puzzles with shareable links & QR.
- **Pure SVG Cards & Comfort Themes**: Crisp large corner indices, geometric J/Q/K emblems, classic/4-color suits (colorblind-friendly), and 4 eye-care table felts (Pine, Linen, Navy, Dark).
- **Responsive Layout**: Single-page dual-pane desktop (`1280×800`); full-viewport card table with 4 lightweight bottom tabs on mobile (`390×844`) preserving card selection.
- **18 Languages & Offline Ready**: Full 18-language detection (`en`, `zh-TW`, `zh-CN`, `ja`, `ko`, `es`, `pt`, `fr`, `de`, `it`, `ru`, `tr`, `ar`, `hi`, `bn`, `id`, `vi`, `th`), RTL support, Service Worker update isolation, and single-file `offline.html` (`Ctrl+S` / `⌘S`).

## Install & Updates
- **iPhone / iPad (Safari)**: Share → Add to Home Screen → Add.
- **Android (Chrome)**: Menu `⋮` → Install app or Add to Home screen.
- **Browser / Catalog**: Automatically checks for updates on load.
- **Installed Home Screen App**: Updates manually via **? → Check for updates and install**.
- **Offline HTML**: Fixed snapshot saved locally (`Ctrl+S` / `⌘S` or **?** menu). Online P2P requires the connected web version; solo, Pass & Play, puzzles, records, and AI run fully offline.

## Privacy & Entertainment Boundary
- Purely casual free entertainment using virtual scores only (no real money, deposits, or gambling).
- Scores and preferences are saved locally in your browser (`localStorage`, solo and multiplayer separated).
- Online page views on `https://peterkuo.github.io/big-two/` are counted anonymously via GoatCounter (`https://taione.goatcounter.com/count`) without URL parameters, hashes, room codes, or gameplay data. Local, preview, and offline copies send zero analytics.

## Author & License
I write under the pen name **TaiOne**, which sounds like Taiwan. If these little tools make your day a bit easier, I hope they’ll bring Taiwan a little closer to your heart.

Released under the [MIT License](./LICENSE).

## Development & Verification
```sh
node tools/prepare-preview.mjs
node tools/preview.mjs
node --test tools/verify.mjs
node tools/test-differential.mjs
node tools/test-properties.mjs
node tools/test-crypto-p2p.mjs
node tools/test-mutation.mjs
node tools/calibrate-levels.mjs --deals 48
node tools/test-e2e-edge.mjs
```
