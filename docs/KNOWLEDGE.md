# 大老二 (`big-two`) 專案知識庫

> 本專案為撲克牌類家族首款完整功能母版。跨遊戲共通憲法與原則請參閱 [撲克牌類共享知識庫](../../webapp-kit/docs/KNOWLEDGE-POKER.md) 與 [POKER-GAME-SPEC.md](../../webapp-kit/docs/POKER-GAME-SPEC.md)。本檔僅收錄大老二獨有決策與實作細節。
> 最後壓縮日期：2026-12-25

## ⚠️ 待裁決衝突／待確認是否過時

（目前無）

## 🎯 第一層：願景、憲法與真人原話（神聖不可動區）

- **角色定位**：撲克牌類家族首款完整功能母版（方案 A：先跑通大老二母版，驗證共用 SVG 牌面、Mental Poker 協議、手機 3 分頁與 6 道驗收後，再並行開發 `chinese-poker` 與 `pick-red`）。
- **核心原則**：嚴格遵守 `POKER-GAME-SPEC.md` 10 項憲法核對清單，零真錢賭博邊界，純休閒虛擬計分。
- **真人授權原話（2026-12-25）**：「使用者已於撲克領域總控窗口拍板『方案 A（先跑通大老二母版）』並明確授權：直接開工實作 C:\projects\webApp\big-two，完成所有測試與 6 道品質驗收後，直接執行 git & gh（本機提交、推送至 GitHub 公開儲存庫 peterkuo/big-two 並發布 GitHub Pages，同步更新公開清單 webApps）。」

## 💡 第二層：給人看的技術真相與決策依據

1. **零 CDN 依賴實現 WebRTC P2P**：`p2p-net.js` 直接以瀏覽器原生 `WebSocket` 實作相容 `0.peerjs.com` 的輕量信令協定與原生 `RTCPeerConnection`，免載入外部 `peerjs.min.js` CDN，同時透過 `tools/offline.mjs` 排除於 `offline.html` 以守住零網路單檔規範。
2. **Mental Poker 257-bit 安全質數與二次剩餘編碼**：內建已驗證安全質數 $p = 2q+1$，每張牌以 $m_c = (c+2)^2 \bmod p$ 編碼入 $Q_p$ 子群，消除 Legendre 符號 1-bit 奇偶洩漏；同時提供 `dealHands`（一次發手牌）與 `flipNextPublicCard`（逐張翻開公共牌庫）雙介面，讓後續 `pick-red` 直接複用。
3. **CRN（Common Random Numbers）大幅降低牌類 AI 校準與模擬雜訊**：初版 L5/L6 各自獨立抽隨機樣本 6~10 次時，發牌運氣標準差過大導致反輸 L4；改為「同一組 determinization 世界給所有候選動作並列評估」並搭配 L4 級啟發式 rollout 策略後，雜訊大幅收斂且延遲仍遠低於門檻。
4. **R042 離線版外連相容處理**：`offline.html` 保留問號底部 `https://peterkuo.github.io/webApps/` 原生連結（僅在使用者點擊時另開分頁），`verify.mjs` 與 `history.mjs` 僅精確剔除此白名單字串後維持原本零外部 `href`/`src` 嚴格檢查。
5. **純 JS 引擎天花板界線**：純 JS 輕量版實作精準記牌、拆解、殘局必勝與 CRN Lookahead，完全無冷啟動；若未來追求對抗頂尖職業牌手級百萬局 CFR／神經網路藍圖，可另行分出 `big-two-master`。

## ⭐ 第三層：核心決策與踩坑解法

- **標準共用牌 ID 編碼**：`poker-cards.js` 採 `suit = Math.floor(id / 13)`（`0=♣, 1=♦, 2=♥, 3=♠`）、`face = id % 13`（`0=A, 1=2, 2=3, ..., 12=K`），讓大老二、十三支、撿紅點三款無痛共用。
- **變體規則短碼同步**：`encodeRules`/`decodeRules` 將 12 項開關壓成短字串，統一編入 URL `#r=...`、牌譜 `RULES:`、殘局分享連結與 P2P 同步。
- **靜態檢查誤報踩坑**：`history.mjs`/`verify.mjs` 的 `/(?:href|src)\s*=/` 與 `/localStorage/` 會命中 JS 變數名 `src =` 與註解文字 `localStorage`；解法為變數避開 `src`、DOM 設屬性改用 `a.setAttribute('href', ...)`、註解避開裸寫敏感 API 名。
- **台灣主流順子邊界**：明確禁止環狀 `J-Q-K-A-2`、`Q-K-A-2-3`、`K-A-2-3-4`；預設 `2-3-4-5-6` 最大、`A-2-3-4-5` 最小，並提供香港制與禁用 2 順選項。

## 📥 第四層：近期收件區（待壓縮）

- **2026-12-25 (`v002`) 記牌輔助頁**：依使用者回饋（「這樣都記不了牌，搞不清楚誰出過什麼」）新增獨立「記牌」輔助頁，含 (1) 整副 52 張 4 花色 × 13 點數矩陣（分色標示場外未出／自己手牌／已出過，底列顯示各點數場外剩餘張數；觀戰與同機防偷窺時自動隱藏手牌標記）與 (2) 4 家各自出過牌清單（支援「依順序分組」與「依大小排序」切換）。桌機配置於右欄分頁（`記牌 / 紀錄 / 評估`，計分板常駐），手機擴充為底部 4 輕分頁（`牌桌 / 記牌 / 紀錄 / 評估`，切頁保留選牌、0px 溢出）。多人模式預設全程開放（僅整理公開出牌紀錄，等同紙筆記牌）。

