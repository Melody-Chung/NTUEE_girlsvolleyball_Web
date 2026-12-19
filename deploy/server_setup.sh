#!/usr/bin/env bash
# One-time setup on eeinfo (no sudo, no Docker). Safe to run again.
#   scp -r deploy eeinfo:vbt-setup
#   ssh eeinfo bash vbt-setup/server_setup.sh
set -euo pipefail
BASE="$HOME/vbt"
SRC="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$BASE"/{app,data,logs,backups}
chmod 700 "$BASE" "$BASE/data"

echo "==> git 倉庫（git push 的目的地）"
if [ ! -d "$BASE/repo.git" ]; then
    git init -q --bare --initial-branch=main "$BASE/repo.git"
fi
cp "$SRC/post-receive" "$BASE/repo.git/hooks/post-receive"
chmod +x "$BASE/repo.git/hooks/post-receive"

echo "==> Python 虛擬環境"
if [ ! -x "$BASE/venv/bin/pip" ]; then
    # The server has no python3-venv/ensurepip, so create the venv without pip and bootstrap pip.
    python3 -m venv --without-pip "$BASE/venv"
    curl -fsSL https://bootstrap.pypa.io/get-pip.py -o "$BASE/get-pip.py"
    "$BASE/venv/bin/python" "$BASE/get-pip.py" --no-cache-dir -q
    rm -f "$BASE/get-pip.py"
fi
"$BASE/venv/bin/pip" --version

echo "==> 設定檔 ~/vbt/vbt.env"
if [ ! -f "$BASE/vbt.env" ]; then
    cat > "$BASE/vbt.env" <<ENV
# 網站設定（改完執行：systemctl --user restart vbt）
VBT_DATA_DIR=$BASE/data
# gunicorn 聽的位址；反向代理（資訊部）要能連到這裡
VBT_BIND=127.0.0.1:8000
# 只相信這些來源送來的 X-Forwarded-* 標頭（反向代理的 IP）
VBT_PROXY_IPS=127.0.0.1
# 有 HTTPS 網址後維持 1；只用 http 測試時改 0
VBT_COOKIE_SECURE=1
VBT_MAX_UPLOAD_MB=25
TZ=Asia/Taipei
ENV
    chmod 600 "$BASE/vbt.env"
fi

echo "==> 開機自動啟動、登出後繼續跑（systemd user service + linger）"
mkdir -p "$HOME/.config/systemd/user"
cp "$SRC/vbt.service" "$HOME/.config/systemd/user/vbt.service"
loginctl enable-linger "$USER" || echo "!! 無法開啟 linger：請資訊部執行 sudo loginctl enable-linger $USER"
systemctl --user daemon-reload
systemctl --user enable -q vbt

echo
echo "完成。接下來在自己電腦："
echo "  1. 把 data/ 傳上來： scp -r data/* eeinfo:vbt/data/"
echo "  2. 第一次部署：      git push eeinfo main"
df -h "$HOME" | tail -1 | awk '{print "（磁碟剩餘空間：" $4 "）"}'
