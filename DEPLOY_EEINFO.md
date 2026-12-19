# 部署到 eeinfo（git push 一鍵上線）

eeinfo 沒有 Docker、也沒有 sudo，所以網站直接用 Python 跑，交給「使用者層級的 systemd」管理（開機自動啟動、當掉自動重開、登出也繼續跑）。
更新方式就是 `git push eeinfo main`：server 收到後自動換新版、重啟、檢查，新版起不來會**自動還原上一版**。

```
你的電腦                                   eeinfo（~/vbt/）
─────────                                  ────────────────────────────────
改程式 → 本機測試 → git commit
git push eeinfo main  ───────────────▶     repo.git   收到推送，執行 hooks/post-receive：
                                             1. 把新版程式放到 app/
                                             2. requirements.txt 有變才裝套件（venv/）
                                             3. 檢查語法、備份資料庫（backups/）
                                             4. 重啟網站，確認 /healthz 正常
                                             5. 失敗 → 自動退回上一版
                                           data/      資料庫、照片、金鑰（部署永遠不會動到）
                                           vbt.env    server 專用設定
                                           logs/app.log
```

> 不要直接在 server 上改 `~/vbt/app/` 的程式：下次 push 會被蓋掉。永遠在自己電腦改、commit、push。

---

## 一、一次性設定（大約 15 分鐘）

以下指令都在專案資料夾 `Volleyball_Web` 的 PowerShell 執行。

### 1. 讓 git 用 Windows 的 ssh（才認得 `eeinfo` 這個名字）

```powershell
git config core.sshCommand "C:/Windows/System32/OpenSSH/ssh.exe"
```

### 2. 加一個叫 eeinfo 的遠端

```powershell
git remote add eeinfo eeinfo:vbt/repo.git
```

原本的 GitHub（`origin`）不受影響。

### 3. 在 server 上建立環境

```powershell
scp -r deploy eeinfo:vbt-setup
```

```powershell
ssh eeinfo bash vbt-setup/server_setup.sh
```

（重跑時先 `ssh eeinfo rm -rf vbt-setup`，不然 scp 會放進子資料夾。）

它會建立 `~/vbt/`、Python 虛擬環境、git 倉庫與自動部署腳本、systemd 服務，並開啟「登出後繼續跑」。可以重複執行，不會壞掉。

### 4. 把現在的資料搬上去（只做一次）

先停掉本機的網站（關掉執行 `py app.py` 的視窗），然後把資料庫整理成單一檔案：

```powershell
py -c "import sqlite3; c=sqlite3.connect('data/vbt.db'); c.execute('PRAGMA wal_checkpoint(TRUNCATE)'); c.close()"
```

上傳資料庫、照片和加密金鑰（**不要**傳 `local_test_credentials.txt`）：

```powershell
scp -r data/vbt.db data/encryption.key data/uploads eeinfo:vbt/data/
```

> `encryption.key` 一定要跟資料庫一起：台大場租密碼、Google 授權都是用它加密的。
> 登入用的金鑰 server 會自己產生，所以搬過去後大家要重新登入一次。

### 5. 第一次部署

```powershell
git push eeinfo main
```

第一次會裝套件，大約 1～2 分鐘。看到 `==> 上線完成 ✔` 就好了。

### 6. 先自己連進去看看（還沒有網址也可以）

開一個 ssh 通道（這個視窗開著就能用）：

```powershell
ssh -L 8000:127.0.0.1:8000 eeinfo
```

瀏覽器打開 <http://localhost:8000>，用隊長帳號登入檢查。
登入後到「帳號」把 `local-test-captain` 刪掉，本機的 `data/local_test_credentials.txt` 也可以刪了。

### 7. 請資訊部幫你開網址

eeinfo 的 80/443 是資訊部的反向代理（Nginx Proxy Manager，跑在 Docker 裡）管的，沒有 sudo 不能自己設定。可以這樣問：

> 您好，我是女排的網站管理員（帳號 girlsvolleyball）。網站已經在 eeinfo 上用 gunicorn 跑在 port 8000，想麻煩幫忙：
> 1. 在反向代理新增一個網址（例如 `volleyball.ee.ntu.edu.tw` 或 `eeinfo.../volleyball`，看你們方便），轉到這個 port，並開 HTTPS。
> 2. 上傳上限請設 30 MB（nginx 的 `client_max_body_size 30m;`）。
> 3. 反向代理在 Docker 裡的話，請告訴我它從哪個 IP 連過來、要我聽哪個位址（例如 `172.17.0.1:8000`），我這邊會改設定。
> 4. 主機根目錄只剩約 1.5 GB，網站會存隊伍照片，想確認空間是否足夠或有沒有其他磁碟可以用。
>
> 謝謝！

拿到回覆後，改 server 上的設定檔：

```powershell
ssh -t eeinfo nano vbt/vbt.env
```

- `VBT_BIND=`：改成資訊部說的位址（例如 `172.17.0.1:8000`）。
- `VBT_PROXY_IPS=`：改成反向代理的 IP。

存檔後重啟：

```powershell
ssh eeinfo systemctl --user restart vbt
```

有網址後，Google 雲端硬碟 / YouTube 的設定照 `DEPLOY.md` 第 10 節做（重新導向網址要用正式網址）。
eeinfo 磁碟只剩約 1.5 GB，連結 Google 後建議把「照片存放位置」改成「只存在 Google 雲端硬碟」，再按搬移，伺服器就不會存照片。

---

## 二、日常修改流程

1. 在自己電腦改程式。
2. 本機看效果：`py app.py`，打開 <http://localhost:5000>。
3. 跑測試（建議）：

   ```powershell
   py -m unittest tests/test_smoke.py
   ```

4. commit：

   ```powershell
   git add -A
   ```

   ```powershell
   git commit -m "改了什麼"
   ```

5. 上線：

   ```powershell
   git push eeinfo main
   ```

推送的視窗會直接顯示 server 的部署過程，大約 10 秒。只改 CSS / 文字也是同樣流程。

想同時備份到 GitHub 再另外 `git push origin main`（兩個遠端互不影響）。

---

## 三、出問題怎麼辦

| 想做什麼 | 指令 |
|---|---|
| 網站有沒有在跑 | `ssh eeinfo systemctl --user status vbt` |
| 看錯誤紀錄 | `ssh eeinfo tail -n 80 vbt/logs/app.log` |
| 重新啟動 | `ssh eeinfo systemctl --user restart vbt` |
| 退回上一個版本 | `git revert HEAD` 然後 `git push eeinfo main` |
| 退回某個指定版本 | `git push -f eeinfo <commit>:main`（之後要繼續改請先回到最新版） |
| 現在跑的是哪一版 | `ssh eeinfo cat vbt/deployed_rev` |

- **新版起不來**：部署腳本會自動退回上一版，網站不會掛掉；推送視窗會印出錯誤紀錄的最後幾行。
- **資料庫壞了**：每次部署前都會備份到 `~/vbt/backups/`（保留最近 5 份）。還原：

  ```powershell
  ssh eeinfo "systemctl --user stop vbt && cp vbt/backups/<檔名>.db vbt/data/vbt.db && rm -f vbt/data/vbt.db-wal vbt/data/vbt.db-shm && systemctl --user start vbt"
  ```

## 四、備份

server 的磁碟幾乎滿了，備份不要只放在 server 上：

- 照片和貼文：開啟「設定 → Google 與 YouTube → 自動複製到雲端硬碟」。
- 整個 `data/`：偶爾抓一份回自己電腦。

  ```powershell
  scp -r eeinfo:vbt/data "server-backup-$(Get-Date -Format yyyyMMdd)"
  ```
