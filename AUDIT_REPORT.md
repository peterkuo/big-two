# 大老二 (`big-two`) 6 道品質驗收報告（v001）

驗收日期：2026-12-25
專案版本：`v001`（`https://peterkuo.github.io/big-two/`）
執行環境：Windows / Node.js `v24.20.0` / Microsoft Edge Headless CDP

## 一、撲克家族憲法 10 項核對清單

| # | 憲法項目 | 狀態 | 證據與說明 |
| --- | --- | --- | --- |
| 1 | 4 人牌桌，1～4 真人＋AI 補滿（Lv.1–6） | PASS | 單機／同機傳玩／線上 P2P 均支援逐座切換真人／AI 與 Lv.1–6 難度。 |
| 2 | 悔棋鐵律＋統一用語（禁用「重做」） | PASS | 單人打電腦隨時無條件退回自己回合；真人之間採請求→同意／拒絕視窗；按鈕為「↶ 悔棋 │ ↷ 前進」，`verify.mjs` 靜態禁用「重做」。 |
| 3 | Mental Poker 可交換加密（SRA）＋雙介面＋斷線處理 | PASS | 純 JS `BigInt`（257-bit 安全質數 $p=2q+1$、$Q_p$ 二次剩餘編碼）；同時實作 `dealHands`（一次發牌）與 `flipNextPublicCard`（逐張翻牌庫供撿紅點複用）；局後驗牌；90s 斷線重連、主動離開交金鑰 AI 接手、失聯安全結算；房主代跑 AI 透明標示。 |
| 4 | 人類天花板 AI＋嚴禁偷窺暗牌＋`calibrate-levels.mjs` | PASS | 僅接收 `visibleState`（Property 測試驗證交換他家暗牌 L3–L6 輸出 100% 不變）；記牌＋拆解＋必勝算殺＋CRN Lookahead；通過 Duplicate 校準閘門。 |
| 5 | 即時輔助評估（「◎ 評估」，禁用「讓子」） | PASS | 推薦排序、`opponentLevel` 換算勝率、頂牌與威脅警示、剩餘記牌表；多人對戰支援關閉／全員／指定座位，靜態禁用「讓子」。 |
| 6 | 變體規則選項化＋全鏈路同步 | PASS | 預設台灣主流，含台北頂大、香港制、休閒同樂一鍵預設與 12 項細項開關，短碼同步進 URL `#r=...`、牌譜、殘局連結、P2P 與 AI。 |
| 7 | 完整牌譜、攤牌復盤與殘局練習題庫 | PASS | 可捲動紀錄、局後 4 家攤牌、`#ioDialog` 匯出／下載 `.txt`／手動貼上還原 `BIG-TWO-RECORD v1`、8 題經典殘局（支援連結與 QR）。 |
| 8 | 桌機單頁雙欄＋手機 3 輕分頁＋同機防偷窺 | PASS | 桌機 `1280×800` 單頁雙欄（0px 溢出）；手機 `390×844` 滿版搭 `牌桌 / 紀錄 / 評估`（切頁保留選牌、0px 溢出）；同機換手全螢幕遮罩。 |
| 9 | 純 SVG 牌面＋四色花色＋護眼桌布＋多局計分板 | PASS | 零外部圖片/CDN、大角標＋幾何 J/Q/K、經典紅黑／四色切換、深松綠／暖麻米／深海軍藍／低對比暗色桌布、`localStorage` 單多人分離累計戰績與歸零。 |
| 10 | 純休閒虛擬計分（零賭博邊界）＋ R042 / R053 / 18 語系 / offline.html | PASS | 零真錢／儲值；右上角獨立彎箭頭分享鍵＋QR `<svg>`；18 語系完整翻譯；`v001 by TaiOne` 純文字；說明底部連公開清單；`offline.html` 支援 `Ctrl+S`/`⌘S`。 |

## 二、6 道品質驗收實測結果

### 第 1 道：獨立 Reference Model 差分測試（`tools/test-differential.mjs`）
- 結果：**PASS**
- `classify=5100, beat=41790, score=2500, rules=5 (100% match)`
- 環狀非法順子（`JQKA2`、`QKA23`、`KA234`）於所有規則集全數攔截。

### 第 2 道：Property-Based 不變量與視野隔離測試（`tools/test-properties.mjs`）
- 結果：**PASS**
- `games=120, moves=6054, puzzles=8, zero-sum=OK, sight-isolation=OK, undo/record-roundtrip=OK`
- 驗證 52 張守恆、零和計分、終局鎖定、首出必含 ♣3、交換他家暗牌 L3–L6 輸出 100% 不變、牌譜匯出匯入與錯誤標頭安全拒絕。

### 第 3 道：AI 強度與 Duplicate 分級校準（`tools/calibrate-levels.mjs --deals 48`）
- 結果：**PASS**（每對 96 場 Duplicate 複式交換座位消除運氣雜訊）
  - `L2 vs L1`: win=`75.0%`, avgEV=`+10.07`
  - `L3 vs L2`: win=`60.4%`, avgEV=`+2.95`
  - `L4 vs L3`: win=`55.2%`, avgEV=`+4.95`
  - `L5 vs L4`: win=`51.0%`, avgEV=`+0.05`
  - `L6 vs L5`: win=`50.0%`, avgEV=`+0.42`
- 延遲 P95：L1=`0.9ms`, L2=`0.9ms`, L3=`0.8ms`, L4=`0.8ms`, L5=`20.0ms`（上限 400ms）, L6=`74.6ms`（上限 1000ms）
- `illegal=0, missedForcedWin=0, jitter=0`

> 誠實備註：L5/L6 在純 JS 2v2 Duplicate 96 場下的平均 EV 優勢為正（`+0.05`、`+0.42`），若日後需要進一步拉開並鎮壓職業級人類玩家，建議於後續版本增加 determinization 樣本或獨立推出 `big-two-master` 藍圖模型版。

### 第 4 道：隔離環境定向 Mutation Testing（`tools/test-mutation.mjs`）
- 結果：**PASS**
- **`12/12 KILLED (100%)`**（涵蓋 M01 梅花 3、M02 環狀順子、M03 怪物壓二、M04 花色順序、M05 零和結算、M06 殘二加倍、M07 終局鎖定、M08 視野外洩、M09 牌譜標頭、M10 二次剩餘洩漏、M11 洗牌竄改、M12 觀戰金鑰外洩）。

### 第 5 道：Mental Poker 加密與 P2P 對抗測試（`tools/test-crypto-p2p.mjs`）
- 結果：**PASS**
- `safe-prime-257=OK, Qp-privacy=OK, modeA=326ms, modeB-stock=28/28, handover=OK, tamper-reject=5/5, spectator-filter=OK`

### 第 6 道：`webapp-kit` 驗證 ＋ Edge 無頭雙視窗 E2E（`tools/verify.mjs` & `tools/test-e2e-edge.mjs`）
- `tools/verify.mjs`：**PASS（16/16，0 fail）**
- `tools/test-e2e-edge.mjs`：**PASS**
  - `desktop(1280x800)=0px` 水平溢出、雙欄顯示、手機分頁列隱藏、純 SVG 牌面渲染
  - `mobile(390x844)=0px` 水平溢出、3 分頁切換（`牌桌 → 紀錄 → 評估 → 牌桌`）完整保留選牌
  - `qr-svg=184x184`（實際渲染可見含 `<path>`）
  - `undo/redo/io=OK`（實戰打完 `p7-fullhouse-finish` 結算攤牌 → 悔棋回遊戲 → 前進回結算 → 牌譜匯出再貼上還原）
  - `p2p-dual-tab=OK`（雙視窗同源 P2P 連線，訪客收到 13 張獨立手牌）
  - `offline-file=OK`（`file://` 獨立開啟 `offline.html` 可正常渲染互動牌面）
  - `errors=0`（過程中捕獲並修復 `renderEval()` 與 `refreshEval()` 在局末狀態的互遞迴 P0 Bug！）

## 三、待實機人工驗證項目（Simulator 不可代替）
- iPhone Safari / 主畫面安裝實機頂部模糊與安全區確認
- 跨裝置公網 WebRTC（PeerJS Cloud）實機 NAT 穿透連線測試（已完成本機 `BroadcastChannel` 雙視窗 E2E；公網 WebRTC 視使用者網路/防火牆環境而定）
- Android Chrome 安裝與四色花色實機色覺檢視
