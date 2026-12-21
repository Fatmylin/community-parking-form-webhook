# community-parking-form-webhook

媒合成功後，把訪客放行登記送進社區物管的 Google Form，讓保全照常收到
LINE 工作群組通知，不用住戶再手填一次。

## 設計原則

- **預設 dry-run**：不加 `--submit` 就不會真的送出。
- **同意不代勾**：`--submit` 必須同時帶 `--consent-confirmed`，代表住戶
  已在呼叫端 UI 勾選與表單相同的兩項聲明（已取得車位使用同意、資料
  使用告知），script 只是代為傳送。
- **防重複**：payload 的 sha256 記錄在 `.state.json`，同一筆登記不會
  被 retry 送兩次（`--force` 可覆寫）。
- **留 log**：每次送出寫一行 `submissions.jsonl`（車牌遮罩），出問題
  時能說明每一筆是誰、何時送的。
- **表單 ID 不進版控**：用環境變數 `GOOGLE_FORM_URL` 傳入。

## 用法

```bash
export GOOGLE_FORM_URL="https://docs.google.com/forms/d/e/<FORM_ID>/viewform"

# 1. 先確認欄位對應（entry id 與勾選選項原文）
python3 submit_visitor_form.py --inspect

# 2. Dry-run 看 payload
python3 submit_visitor_form.py \
  --unit A1-1 --visit-date 2026-12-29 --plate ABC-1234 \
  --parking-spot 210 --arrival-time 08:00 --note 廠商施工

# 3. 產生預填連結（住戶自己檢查、勾同意、送出）
python3 submit_visitor_form.py --prefill \
  --unit A1-1 --visit-date 2026-12-29 --plate ABC-1234 \
  --parking-spot 210 --arrival-time 08:00

# 4. 真的送出（住戶已在 UI 勾選同意聲明後）
python3 submit_visitor_form.py --submit --consent-confirmed \
  --unit A1-1 --visit-date 2026-12-29 --plate ABC-1234 \
  --parking-spot 210 --arrival-time 08:00 --note 廠商施工
```

## 注意

- POST 的 `/formResponse` 端點不是 Google 官方 API，表單改版或開啟
  登入限制時會失效；呼叫端應保留預填連結當備案。
- Google 對部分被拒的 payload 也回 HTTP 200，第一次真實送出請與
  物管確認有收到。
- 整合到網站時，POST 應放在後端（如 Cloudflare Worker），且只在
  已登入住戶、媒合成立後觸發，並做 rate limit。
- 建議事前知會物管一聲（不是申請許可，是讓保全知道登記來源）。

## 測試

```bash
python3 -m pytest tests/ -q
```
