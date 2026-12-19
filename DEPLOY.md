# 部署指南（資訊部 server）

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

## 常見問題

- **登入後馬上又被登出**：沒有 HTTPS 卻設了 `VBT_COOKIE_SECURE=1`。
- **上傳照片失敗 413**：反向代理的 body 上限太小（調到 30MB）。
- **自動拉取沒執行**：確認「系統設定 → 自動化」已開啟、容器時區是 Asia/Taipei（`docker compose exec web date`），並看「最近執行紀錄」。排程只在設定的那一天執行，錯過不會補跑，可以手動按「立即拉取」。
- **換電腦 / 換 server 後台大場租密碼顯示錯誤**：`encryption.key` 沒有一起搬，重新在設定頁輸入密碼即可。
