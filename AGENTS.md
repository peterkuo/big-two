# Big Two (`big-two`) 專案規範

本專案為**撲克牌類家族首款完整功能母版**，遵循：
- [webapp-kit 共用規範](../webapp-kit/AGENTS.md)
- [撲克牌類遊戲共通規範](../webapp-kit/docs/POKER-GAME-SPEC.md)
- [撲克牌類共享知識庫](../webapp-kit/docs/KNOWLEDGE-POKER.md)

## 專案定位與專屬設定
- 專案路徑：`C:\projects\webApp\big-two`（獨立 Git 儲存庫，預設分支 `main`）
- 公開網址：`https://peterkuo.github.io/big-two/`
- 定位：純休閒免費娛樂（零真錢、零儲值、零賭博導流），純虛擬計分。
- 視覺與裝置：桌機 `1280×800` 單頁雙欄；手機 `390×844` 滿版牌桌搭底部 4 輕分頁（`牌桌 / 記牌 / 紀錄 / 評估`），切頁保留選牌、0px 水平溢出；純 SVG 零外部圖片/CDN。
- 共享模組（供後續 `chinese-poker` 與 `pick-red` 複用）：
  - `qr.js`（純 JS ISO/IEC 18004 QR 編碼器）
  - `poker-cards.js`（52 張標準牌模型＋純 SVG 現代極簡牌面／四色花色）
  - `mental-poker.js`（純 JS `BigInt` SRA 可交換加密，支援 `dealHands` 與 `flipNextPublicCard` 雙介面）
  - `p2p-net.js`（零 CDN 原生 WebRTC / PeerJS Cloud WebSocket 信令 ＋ 同瀏覽器 `BroadcastChannel` 通道；排除於 `offline.html`）
- 專案例外：`offline.html` 保留 R042 `moreAppsLink`（`https://peterkuo.github.io/webApps/`），僅於使用者主動點擊另開分頁時連線；`p2p-net.js` 僅於連網版載入，離線單檔停用線上房並提示需使用連網版。

## 常用指令
```powershell
# 建置離線單檔與預覽
node tools/prepare-preview.mjs
node tools/preview.mjs

# 全部 6 道品質驗收與靜態檢查
node --test tools/verify.mjs
node tools/test-differential.mjs
node tools/test-properties.mjs
node tools/test-crypto-p2p.mjs
node tools/test-mutation.mjs
node tools/calibrate-levels.mjs --deals 48
node tools/test-e2e-edge.mjs

# 發布（由共用入口執行，須先確認授權）
node ../webapp-kit/tools/publish-app.mjs big-two --publish
```
