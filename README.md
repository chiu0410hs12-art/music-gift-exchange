# 音樂交換禮物

給朋友用的小型交換禮物網頁。主持人開房間、把邀請連結傳到 LINE，大家各自把一首歌包起來，抽籤後再拆開聽。

## 本機執行

```bash
npm install
npm start
```

打開 http://localhost:3000

沒有設定 `DATABASE_URL` 時，房間資料存在 `data/gifts.db`（SQLite）。若要換位置，設定 `DATA_DIR`。

## 正式環境：Postgres 永久保存（kad.dev）

只要設定環境變數 `DATABASE_URL`，伺服器就會改用 Postgres，重新啟動或重新部署都不會清空房間與歌單。

1. 在 kad.dev 專案的儲存設定（Settings → Storage）啟用 Postgres，平台會提供 `DATABASE_URL`。
2. 確認專案的環境變數裡有 `DATABASE_URL`（連線字串含密碼，請只放在平台的環境變數設定，不要寫進程式碼或貼到聊天裡）。
3. 重新部署。伺服器啟動時會自動建立資料表、索引，並自動補上新欄位（`is_public_archive`、`revealed_at`），不需要手動跑 migration。
4. 打開 `/api/health`，看到 `{"ok":true,"storage":"postgres"}` 就代表已經接上 Postgres。

- 需要 Node.js 22 以上（`package.json` 的 `engines`）。
- SSL：本機位址或 `sslmode=disable` 不使用 SSL；其他託管資料庫預設啟用 SSL 但不強制驗證憑證鏈（相容自簽憑證）。若網址帶 `sslmode=verify-full`／`verify-ca`，則會驗證憑證。也可用 `PGSSLMODE` 覆寫。
- 如果 `DATABASE_URL` 連不上，伺服器會在記錄中寫出「資料庫初始化失敗」並結束，不會默默改回 SQLite。
- `PORT` 由平台指定，預設 3000。

## 功能

- 開房間、複製邀請連結與主持人連結
- 一鍵體驗範例房間
- 貼上 YouTube / Spotify 連結並嵌入播放
- 真正的錯位抽籤（不會抽到自己的歌）
- 拆禮物、回信、揭曉與本場歌單
- 暱稱與回房連結存在瀏覽器，也可複製到其他裝置
- **交換紀念牆**（`/archive`）：首頁的「交換紀念牆」可以看到所有已揭曉、且開房間時勾選「結束後記進交換紀念牆」的交換，點進去能重新聽歌、看小紙條和回信。開房間時預設會勾選。
- **一鍵複製本場歌單**：揭曉頁的「一鍵複製本場歌單」會把房間名稱、揭曉日期、房間連結，以及每份禮物的送禮人 → 收禮人、歌名、連結、小紙條和回信整理成文字，方便貼到 LINE 保存。

## API

- `GET /api/health`：回傳 `{ ok: true, storage: "postgres" | "sqlite" }`；資料庫連不上時回 503 與 `{ ok: false, storage }`。
- `GET /api/archive`：回傳 `{ items: [...] }`，只包含已揭曉且公開在紀念牆的房間，最新揭曉的在前，最多 50 筆。每筆只有 `code`、`title`、`description`、`revealedAt`、`giftCount`、`preview`（最多 3 首的歌名與歌手）和 `url`（`/r/<code>`），不會包含主持人連結、個人回房連結或任何 token。

## 測試

```bash
npm test
```

預設用 SQLite 測試。若要一起測 Postgres，準備一個可清空的測試資料庫並設定：

```bash
TEST_DATABASE_URL=postgres://user@127.0.0.1:5432/musicgift_test npm test
```
