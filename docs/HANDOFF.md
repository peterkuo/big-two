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

## 狀態（v002 記牌輔助頁 ＋ 七點式 QA 穩定性修復與 1,000 局壓測通過）
- `v002` 新增「記牌輔助頁」（整副 52 張 4×13 矩陣＋4 家各別出牌紀錄／順序與大小切換；桌機右欄分頁、手機底部 4 輕分頁）。
- `2026-12-26` 完成七點式靜態審查、7 項局部 Diff 修復與 `tools/state-test.mjs` 千局無頭壓測：
  - `bigtwo-core.js`：新增 `seq`/`controllerEpoch`/`seenReqIds`（上限 200）與 `applyMove` 冪等／亂序／世代防護（且先判 `reqId` 與舊 `seq` 再判 `game_ended`）；新增單一出口 `sanitizeStateForPlayer(st, seat)`（他家 `hand` 全程遮罩 `-1`、終局另放 `showdownHands`）；`importRecord` 補齊跨手牌與 `TABLE:` 重複牌 ID 及非法 `TABLE:` 檢核。
  - `app.js`：新增集中式 `cleanup()` 與 `controllerEpoch`；修正 `onPeerJoin` 重連／`onPeerLeave` 離席／開新局未清除 `p2pReconnectTimers` 之逾時誤殺 Bug 與 `gameState` 空值防護；補齊 P2P `reqId`/`seq`/`controllerEpoch` 同步與亂序丟棄、`undo_req`/`undo_reply` 角色與 `pendingUndoActive` 防偽、`handleRedo`/solo `handleUndo` AI 續排、同機 `applyUndoStep` 同步 `viewingSeat`、離房與匯入重置 `isSpectator`、客端清除假隨機 `initialHands`。
  - `p2p-net.js`：`_handleSignal` 之 `OFFER`/`ANSWER` 補 `try/catch` 回報 `signal_failed`。
  - 驗證結果：`node tools/offline.mjs`、`node tools/state-test.mjs`（`PASS: [big-two] 1000 games, 0 errors`）、`node --test tools/verify.mjs`（16/16）、`stability-lint.mjs`（0 error / 0 warn）、`test-differential.mjs`、`test-properties.mjs`、`test-crypto-p2p.mjs`、`test-mutation.mjs`（12/12 KILLED）全過。
  - `[KNOWN_BUGS_CANDIDATE]` [終局冪等檢查順序] 致勝最後一步觸發 `phase='ended'` 後遭 Double Submit 或網路重送相同 `reqId` 時，若 `phase !== 'playing'` 檢查排在 `reqId` 冪等與舊 `seq` 丟棄之前，會誤回 `game_ended` 而非冪等回傳 -> 狀態轉移函式必先檢查 `reqId` 冪等與舊 `seq` 丟棄，再檢查 `phase !== 'playing'`。
  - `[KNOWN_BUGS_CANDIDATE]` [重連逾時計時器殘留] 斷線設定逾時終局／代打計時器後，若玩家於 `onPeerJoin` 重連、主動離席或重開新局時未 `clearTimeout` 該席計時器，重連成功仍會於倒數到期後被誤判逾時終局 -> 必以席位 Map 管理並於重連、離席、新局與 `cleanup()` 清除，且回呼內二次比對 timer 參照與 `controllerEpoch`。
- `v001` 已透過 6 道品質驗收並封存進 `history/v001.html`。
- 待實機人工驗證：iPhone/Android 實體機安裝／頂端安全區、公網跨網路 NAT WebRTC 連線。
