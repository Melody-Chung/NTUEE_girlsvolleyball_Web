# 系隊管理網站（Team Court Manager）

台大系隊用的球隊網站：場地狀態、投籤機率與策略、比賽記錄、訓練菜單、影片分析、相簿。所有球隊相關的東西都在「系統設定」設定，任何系隊都能用。

## 本機開發

```powershell
py -m pip install -r requirements.txt
py app.py            # http://localhost:5000
```

第一個註冊的帳號會成為隊長。資料存在 `data/`（不進 git）。

## 程式結構

```
app.py                     WSGI 入口
vbt/
  __init__.py              create_app、首頁
  config.py                環境變數、資料夾、金鑰
  db.py                    SQLite schema 與查詢小工具
  security.py              session、CSRF、權限、登入節流、稽核
  team_config.py           球隊設定（預設值、驗證、加密的密碼）
  blueprints/              auth / content / lottery / matches / media / settings
  services/
    lottery_data.py        投籤與中籤資料整理
    lottery_model.py       階層式貝氏中籤模型 + 回測
    lottery_strategy.py    投籤分配最佳化
    lottery_analysis.py    儀表板（本學期 / 長期 / 自訂區間）
    ntu_rent.py            台大場地系統（公開場地表、投籤小幫手）
    facebook.py            每月場地單貼文
    jobs.py, scheduler.py  每月自動工作
templates/                 index.html + partials/ + sections/
static/js/                 api.js（先載入）、core、auth、home、gallery、courts、lottery、menu、videos、match、settings
static/style.css, modules.css
tests/                     node tests/account_assignments.test.cjs、py -m unittest tests/test_smoke.py
```

部署請看 [DEPLOY.md](DEPLOY.md)。
