# community-parking-form-webhook

媒合成功後，把訪客放行登記送進社區物管的 Google Form，讓保全照常收到
LINE 工作群組通知，不用住戶再手填一次。

純 JavaScript、零依賴，核心邏輯同時跑在 Cloudflare Workers / Pages
Functions 和 Node 18+。

## 結構

- `src/visitor-form.js` — 核心：抓表單欄位對應、組 payload、送出、
  產生預填連結
- `functions/api/visitor-registration.js` — Cloudflare Pages Function
  範例：媒合成功後由 web app 後端呼叫，含 D1 防重複
- `cli.js` — 本機工具：inspect / dry-run / prefill / submit
- `tests/` — `node --test` 單元測試

## 設計原則

- **同意不代勾**：送出必須帶 `consentConfirmed: true`，代表住戶已在
  呼叫端 UI 勾選與表單相同的兩項聲明（已取得車位使用同意、資料使用
  告知），程式只是代為傳送。
- **後端執行**：不要在前端直接 POST（CORS 讀不到結果、表單 ID 會暴露、
  任何人都能繞過媒合亂送）。表單 ID 用環境變數 `GOOGLE_FORM_URL` 存。
- **防重複**：web app 用 D1 以 `match_id` unique 擋重複登記；CLI 用
  本地 `.state.json` 記錄 payload hash。
- **留 log**：每次送出記錄戶別、日期、遮罩車牌、車位與 HTTP 狀態，
  出問題時能說明每一筆是誰、何時送的。

## Web app 整合（Cloudflare Pages）

1. 把 `src/visitor-form.js` 和 `functions/api/visitor-registration.js`
   複製進專案（或以 submodule 引入）。
2. 設定環境變數 `GOOGLE_FORM_URL`。
3. 實作範例裡的 `getResidentMatch()`：驗證 LINE 登入 session、確認
   媒合屬於本人、回傳登記所需欄位。
4. 在 D1 建防重複表（SQL 在範例檔註解裡）。
5. 前端媒合成功頁顯示兩項同意聲明，住戶勾選後才呼叫 API 並帶
   `consentConfirmed: true`。

## CLI 用法

```bash
export GOOGLE_FORM_URL="https://docs.google.com/forms/d/e/<FORM_ID>/viewform"

# 1. 先確認欄位對應（entry id 與勾選選項原文）
node cli.js --inspect

# 2. Dry-run 看 payload（預設，不會真的送）
node cli.js --unit A1-1 --visit-date 2026-12-29 --plate ABC-1234 \
  --parking-spot 210 --arrival-time 08:00 --note 廠商施工

# 3. 產生預填連結（住戶自己檢查、勾同意、送出）
node cli.js --prefill --unit A1-1 --visit-date 2026-12-29 \
  --plate ABC-1234 --parking-spot 210 --arrival-time 08:00

# 4. 真的送出（住戶已勾選同意聲明後）
node cli.js --submit --consent-confirmed --unit A1-1 \
  --visit-date 2026-12-29 --plate ABC-1234 --parking-spot 210 \
  --arrival-time 08:00 --note 廠商施工
```

## 注意

- POST 的 `/formResponse` 端點不是 Google 官方 API，表單改版或開啟
  登入限制時會失效；呼叫端應保留預填連結當備案。
- Google 對部分被拒的 payload 也回 HTTP 200，第一次真實送出請與
  物管確認有收到。
- 建議事前知會物管一聲（不是申請許可，是讓保全知道登記來源）。

## 測試

```bash
npm test
```
