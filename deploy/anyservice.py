"""Configure this application only. No firewall updates or cloud API credentials."""
import argparse
import base64
import ipaddress
import os
import re
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path

ENV = Path("/etc/xinan-anyservice.env")
UNIT = Path("/etc/systemd/system/xinan-health.service.d")
BIND = UNIT / "anyservice.conf"


def replace_file(path, content, mode):
    # Atomic update, including for sensitive files.
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as out:
        out.write(content)
        os.fchmod(out.fileno(), mode)
    os.replace(out.name, path)


def configure(args):
    if not re.fullmatch("wx[0-9a-f]{16}", args.appid) or not re.fullmatch("[a-zA-Z0-9-]{3,80}", args.env):
        sys.exit("Invalid AppID or environment")
    if not re.fullmatch("[a-z0-9]{1,63}", args.service):
        sys.exit("Invalid service")
    existing = {}
    if ENV.exists():
        existing = dict(line.split("=", 1) for line in ENV.read_text().splitlines() if "=" in line)
    new = dict(HEALTH_AUTH="anyservice", WX_APPID=args.appid, TCB_ENV=args.env, TCB_SERVICE=args.service)
    if existing and not all(existing.get(k) == v for k, v in new.items()):
        sys.exit("Different existing AnyService configuration. Check manually first.")
    new["TCB_ORIGIN_PASSWORD"] = existing.get("TCB_ORIGIN_PASSWORD") or secrets.token_urlsafe(36)
    replace_file(ENV, "".join(k + "=" + v + "\n" for k, v in new.items()), 0o600)


def set_listener(private_ip):
    lines = ["[Service]", "EnvironmentFile=/etc/xinan-anyservice.env"]
    if private_ip:
        ip = ipaddress.IPv4Address(private_ip)
        if not any(ip in ipaddress.ip_network(net) for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
            sys.exit("Expected a private IPv4 address on this instance")
        # Keep the local health check and limit the second listener to internal sources.
        lines += ["IPAddressDeny=any", "IPAddressAllow=localhost 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16",
                  "ExecStart=",
                  f"ExecStart=/opt/xinan-health/venv/bin/gunicorn --bind 127.0.0.1:8921 --bind {ip}:8921 "
                  "--workers 2 --timeout 40 --preload app:create_app()"]
    UNIT.mkdir(exist_ok=True)
    previous = BIND.read_text() if BIND.exists() else None
    replace_file(BIND, "\n".join(lines) + "\n", 0o644)
    try:
        restart()
    except subprocess.CalledProcessError:
        replace_file(BIND, previous or "[Service]\n", 0o644)
        restart()
        raise


def restart():
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "restart", "xinan-health"], check=True)
    subprocess.run(["curl", "--retry", "5", "--retry-delay", "1", "--retry-connrefused",
                    "-fs", "http://127.0.0.1:8921/api/v1/health"], check=True)


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(required=True, dest="action")
    prepare = sub.add_parser("prepare")
    prepare.add_argument("appid")
    prepare.add_argument("env")
    prepare.add_argument("service")
    sub.add_parser("listen").add_argument("private_ip")
    sub.add_parser("local")
    sub.add_parser("credential")
    args = parser.parse_args()
    if os.geteuid() != 0:
        sys.exit("Run as root on the server")
    if args.action == "credential":
        if not sys.stdout.isatty():
            sys.exit("Use a private interactive terminal")
        values = dict(line.split("=", 1) for line in ENV.read_text().splitlines() if "=" in line)
        print("Basic " + base64.b64encode(("xinan:" + values["TCB_ORIGIN_PASSWORD"]).encode()).decode())
    elif args.action == "prepare":
        configure(args)
        if not BIND.exists():
            set_listener(None)
        else:
            restart()
    else:
        if not ENV.exists():
            sys.exit("Run prepare before changing the listener.")
        set_listener(getattr(args, "private_ip", None))


if __name__ == "__main__":
    main()
