# 大老二 (`big-two`) 專案交接

## 目標與使用情境
- 作為撲克牌類家族首款完整功能母版，提供 4 人大老二（單機／同機傳玩／線上 P2P 混搭、AI Lv.1–Lv.6、Mental Poker SRA 加密洗牌與驗牌、「◎ 評估」、完整變體規則、8 題經典殘局、牌譜匯出與貼上還原、18 語系與 `offline.html`）。

## 使用者已確認的偏好、專案例外及原因
- 採方案 A：先完成 `big-two` 母版並跑通 6 道品質驗收，再並行衝刺十三支與撿紅點。
- 授權範圍：直接實作、完成驗收、`git & gh` 發布至 `peterkuo/big-two` 與 GitHub Pages，並同步更新公開清單 `webApps`。
- 專案例外：`p2p-net.js` 排除於 `offline.html`（離線單檔僅提供單機／同機／殘局／牌譜／AI，線上房提示需使用連網版）；`offline.html` 保留 R042 `moreAppsLink` 單一白名單外連（僅點擊開啟）。

## 檔案分工、資料保存、版本與快取機制
- 共用模組：`qr.js`、`poker-cards.js`、`mental-poker.js`、`p2p-net.js`。
- 遊戲核心與 UI：`bigtwo-core.js`、`bigtwo-ai.js`、`app.js`、`locales.js`、`style.css`、`index.html`。
- 基礎設施：`version.js`（`v001`）、`sw.js`（瀏覽器／主畫面獨立快取＋R037 `from=webApps`）、`site.js`（GoatCounter `/big-two/`）、`download.js`（`Ctrl+S`/`⌘S`）、`versions.js`（按需載入歷史版本）、`offline.html`。
- 資料保存：`localStorage` key `big-two:state:v1`（`schemaVersion: 1`，`try/catch` 安全包裝，單／多人累計戰績分離保存）。

## 單檔離線版產生與驗收、授權和素材來源
- 以 `node tools/offline.mjs` 產生 `offline.html`，包含完整 MIT License 全文、18 語系與純 SVG 牌面，零外部資源。
- 全部素材（SVG 牌面、PNG 圖示 `tools/gen-icons.mjs`、QR 編碼器、加密模組、AI）均為自製零依賴程式碼，採 MIT License（Copyright (c) 2026 TaiOne）。

## 本機預覽、測試、建置及發布指令
```powershell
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

## 狀態（v001 驗收通過，準備發布）
- `verify.mjs`：16/16 PASS。
- 6 道品質驗收：全部 PASS（詳見 [AUDIT_REPORT.md](../AUDIT_REPORT.md)），含 12/12 Mutation KILLED、Duplicate L1–L6 校準零倒掛／零非法／零抖動／P95 ≤ 74.6ms、Edge 無頭雙視窗 E2E 0 Error 與 0px 溢出。
- 已修復實機發現 Bug：`renderEval()` 與 `refreshEval()` 在局末 `phase === 'ended'` 且開啟評估時的互遞迴 `Maximum call stack size exceeded`。
- 待實機人工驗證：iPhone/Android 實體機安裝／頂端安全區、公網跨網路 NAT WebRTC 連線。
