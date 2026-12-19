# 部署指南（資訊部 server）

> **eeinfo（沒有 Docker / sudo）請看 [DEPLOY_EEINFO.md](DEPLOY_EEINFO.md)**：用 `git push eeinfo main` 一鍵上線。本文件是有 Docker 的主機用的。

這個網站是單一 Docker 容器：Flask + gunicorn + SQLite。所有會變動的東西都在 `/data`（資料庫、上傳的照片、自動產生的金鑰），只要備份這個資料夾就能完整搬家。

```
data/
├── vbt.db            # 資料庫（帳號、場地、投籤、比賽記錄、設定…）
├── uploads/          # 相簿與輪播照片
├── secret_key        # 登入 Cookie 的簽章金鑰（沒設 FLASK_SECRET_KEY 時自動產生）
└── encryption.key    # 加密台大場租密碼 / FB 權杖的金鑰（遺失就解不開，務必備份）
```

## 1. 準備 server

需要 Docker（含 compose plugin）與一個網域或子網域，例如 `vb.ee.ntu.edu.tw`。

```bash
docker --version
docker compose version
```

## 2. 放上程式與資料

```bash
git clone <你的 repo> team-court && cd team-court
# 把本機的 data/ 整個複製過去（含 vbt.db、uploads/、encryption.key）
scp -r ./data  user@server:~/team-court/data
```

容器以 uid 10001 執行，要讓它能寫入 data/：

```bash
mkdir -p data && sudo chown -R 10001:10001 data
```

> 本機的 `.env` 裡有 `FLASK_SECRET_KEY`。若想讓大家搬家後不用重新登入，在 docker-compose.yml 的 `environment` 設同一個值；不設也沒關係，只是所有人要重新登入一次。

如果是全新的球隊，不用複製 data/，第一個註冊的帳號會自動成為隊長，再到「系統設定」設定即可。

## 3. 啟動

```bash
docker compose up -d --build
docker compose logs -f web      # 看到 "Booting worker" 就好了
curl http://127.0.0.1:8000/healthz   # {"status":"ok"}
```

容器只開在 `127.0.0.1:8000`，要透過反向代理提供 HTTPS。

## 4. HTTPS 反向代理

### 用 Caddy（最簡單，自動申請憑證）

`/etc/caddy/Caddyfile`：

```
vb.example.ntu.edu.tw {
    encode gzip
    request_body {
        max_size 30MB
    }
    reverse_proxy 127.0.0.1:8000
}
```

### 用 Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name vb.example.ntu.edu.tw;
    # ssl_certificate / ssl_certificate_key 由資訊部或 certbot 提供

    client_max_body_size 30m;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

HTTPS 上線後保持 `VBT_COOKIE_SECURE=1`（docker-compose.yml 預設就是 1）。如果暫時只有 http（例如內網測試），要改成 `0`，不然登入 Cookie 不會被瀏覽器送出。

## 5. 上線後檢查

1. 用隊長帳號登入 →「系統設定」。
2. 「場地與投籤」：按「從場地系統讀取場地清單」確認抓得到排球場。
3. 「自動化」：按「立即拉取」測一次，下方「最近執行紀錄」應該出現 success。
4. 「台大場租帳號」：填各帳號的帳號 / 密碼（加密保存）。
5. 刪掉本機測試用的帳號 `local-test-captain`（「帳號審核」→ 目前名單）。

## 6. 備份

SQLite 正在寫入時直接複製檔案可能不完整，用內建的 backup：

```bash
# 每天凌晨 4 點備份（crontab -e）
0 4 * * * cd ~/team-court && docker compose exec -T web python -c "import sqlite3; s=sqlite3.connect('/data/vbt.db'); d=sqlite3.connect('/data/backup-$(date +\%a).db'); s.backup(d)" && tar czf ~/backups/team-court-$(date +\%F).tgz data/
```

一定要連同 `encryption.key` 一起備份；放在不同機器上更好。

## 7. 更新程式

```bash
git pull
docker compose up -d --build
```

資料表的新欄位會在啟動時自動 migrate，不需要手動處理。

## 8. 不用 Docker 的跑法（備用）

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
VBT_DATA_DIR=/srv/team-court/data VBT_COOKIE_SECURE=1 \
  gunicorn app:app --bind 127.0.0.1:8000 --workers 1 --threads 8 --timeout 120
```

建議用 systemd 管理（`Restart=always`）。只開 **1 個 worker**：每月排程跑在 web 程序裡，SQLite 也適合單一寫入者（多 worker 也不會重複執行排程，因為有資料庫租約鎖，但沒必要）。

## 9. 從舊的 Supabase 匯入（已做過一次）

```bash
pip install supabase
SUPABASE_URL=... SUPABASE_KEY=... python scripts/migrate_from_supabase.py --files
```

會把帳號、公告、場地狀態、投籤紀錄、影片、菜單、相簿（含照片檔）複製到 `data/`。

## 10. Google 雲端硬碟與 YouTube（選用）

網站上傳的照片和貼文會自動複製一份到 Google 雲端硬碟，YouTube 播放清單的新影片會自動出現在「資料 → 影片」。
照片永遠先存在網站上，雲端硬碟是備份：Google 暫時連不上時會自動重試，不會遺失。

### 一、建立 Google Cloud 專案（一次就好）

1. 用女排的 Google 帳號登入 <https://console.cloud.google.com/>，建立一個專案（名稱隨意，例如「女排網站」）。
2. 「API 和服務 → 程式庫」：啟用 **Google Drive API** 和 **YouTube Data API v3**。
3. 「API 和服務 → OAuth 同意畫面」：
   - 使用者類型選「外部」（如果用的是台大 Google Workspace 帳號，可以選「內部」，就不用做第 5 步）。
   - 應用程式名稱填球隊名稱，支援 email 填女排信箱。
   - 範圍（Scopes）加入 `.../auth/drive.file` 和 `.../auth/youtube.readonly`。
4. 「API 和服務 → 憑證 → 建立憑證 → OAuth 用戶端 ID」：
   - 類型選「網頁應用程式」。
   - 「已授權的重新導向 URI」填 `https://你的網址/google/callback`（網站「設定 → Google 與 YouTube」頁面上有正確網址可以複製）。
   - 建立後會拿到 Client ID 和 Client Secret。
5. 回到 OAuth 同意畫面，按「**發布應用程式**」。
   **不要停在「測試」狀態**：測試狀態的授權 7 天就會失效，網站之後就沒辦法再備份。
   發布後登入時 Google 會顯示「這個應用程式未經驗證」，因為只有隊長自己授權，按「進階 → 前往（不安全）」即可，不需要送審。

### 二、在網站上設定

1. 隊長登入 → 設定 → Google 與 YouTube。
2. 填 Client ID → 儲存設定 → Client Secret 按「設定」貼上（會加密保存）。
3. 按「連結 Google 帳號」，選女排帳號並允許。
4. 打開「上傳的照片和貼文自動複製一份到雲端硬碟」→ 儲存。
   網站會在雲端硬碟建立「（隊名）網站資料」資料夾，裡面分成 `照片/相簿/年-月` 和 `貼文/分類/年份`（每篇貼文一個 Google 文件，照片放在同名資料夾）。
5. 第一次連結後可以按「備份所有舊照片與貼文」，把以前上傳的也補上。
6. **伺服器空間不夠（例如 eeinfo）**：把「照片存放位置」改成「只存在 Google 雲端硬碟」並儲存，再按「把伺服器上的照片搬到雲端硬碟」。
   之後照片只存在雲端硬碟，伺服器不留檔案；網站顯示時從雲端讀取，只限隊員的照片仍要登入才看得到。
   搬移時每張照片確認上傳成功才刪除伺服器上的檔案。照片存在雲端時不要中斷連結或換帳號，「網站縮圖（請勿刪除）」資料夾也不要刪。
7. 想放進女排原本的雲端資料夾：直接把網站建立的資料夾**拖進去**即可，網站之後仍然能寫入。

### 三、YouTube 播放清單同步

- 流程：在 YouTube 上傳影片（公開或不公開都可以）→ 加入播放清單 → 網站每小時自動同步，也可以按「立即同步」。
- 在「YouTube 播放清單同步」貼上播放清單網址，並指定要放到哪個影片分類（例如「大電盃」）。
- 私人播放清單：需要用播放清單擁有者的帳號「連結 Google 帳號」。公開 / 不公開的清單也可以只填 YouTube API key（「憑證 → 建立憑證 → API 金鑰」，建議限制只能用 YouTube Data API v3）。
- 網站不直接上傳影片到 YouTube：未經 Google 審核的應用程式透過 API 上傳的影片會被強制設成私人，所以直接在 YouTube 上傳最穩。

### 安全性

- 網站只要求最小權限：`drive.file` 只能存取網站自己建立的檔案，看不到雲端硬碟裡其他東西；YouTube 是唯讀。
- Client Secret、授權（refresh token）、API key 都用加密金鑰加密存在資料庫；中斷連結時會一併向 Google 撤銷授權。
- 授權流程使用 state + PKCE，只有已登入的隊長能完成連結。
- 想完全撤銷：Google 帳號 → 安全性 → 第三方存取，移除本網站。

## 常見問題

- **登入後馬上又被登出**：沒有 HTTPS 卻設了 `VBT_COOKIE_SECURE=1`。
- **上傳照片失敗 413**：反向代理的 body 上限太小（調到 30MB）。
- **自動拉取沒執行**：確認「系統設定 → 自動化」已開啟、容器時區是 Asia/Taipei（`docker compose exec web date`），並看「最近執行紀錄」。排程只在設定的那一天執行，錯過不會補跑，可以手動按「立即拉取」。
- **換電腦 / 換 server 後台大場租密碼顯示錯誤**：`encryption.key` 沒有一起搬，重新在設定頁輸入密碼即可。
