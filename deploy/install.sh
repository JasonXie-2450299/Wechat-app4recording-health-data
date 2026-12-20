#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
test "$(id -u)" = 0
dest=/opt/xinan-health
envfile=/etc/xinan-health.env
if ! id -u xinan-health >/dev/null 2>&1; then
    useradd --system --user-group --home-dir /var/lib/xinan-health --shell /usr/sbin/nologin xinan-health
fi
install -d -m 755 "$dest"
install -d -o xinan-health -g xinan-health -m 700 /var/lib/xinan-health
if [ ! -x "$dest/venv/bin/python" ]; then python3 -m venv "$dest/venv"; fi
"$dest/venv/bin/python" -m pip install --disable-pip-version-check --only-binary=:all: -r backend/requirements.txt
if [ ! -e "$envfile" ]; then
    (umask 077
     "$dest/venv/bin/python" - <<'PY' > "$envfile"
from cryptography.fernet import Fernet
print("HEALTH_DB=/var/lib/xinan-health/data.sqlite3")
print("HEALTH_KEY=" + Fernet.generate_key().decode())
print("WX_APPID=")
print("WX_SECRET=")
PY
    )
fi
install -m 644 backend/{app.py,photos.py,validation.py,admin.py,schema.sql,requirements.txt} "$dest/"
install -m 644 deploy/anyservice.py "$dest/"
install -m 644 deploy/xinan-health.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable xinan-health
systemctl restart xinan-health
curl --retry 6 --retry-connrefused --retry-delay 1 --fail --silent --show-error http://127.0.0.1:8921/api/v1/health
