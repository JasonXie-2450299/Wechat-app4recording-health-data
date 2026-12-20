"""Host-only doctor verification. Check the clinician and code offline first."""
import argparse
import json
import os
from cryptography.fernet import Fernet
from app import connect, now

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["check", "verify", "revoke"])
    parser.add_argument("code")
    args = parser.parse_args()
    db = connect(os.environ["HEALTH_DB"])
    with db:
        db.execute("BEGIN IMMEDIATE")
        user = db.execute("SELECT * FROM users WHERE role='doctor' AND code=?", (args.code,)).fetchone()
        if not user:
            raise SystemExit("医生码不存在")
        data = json.loads(Fernet(os.environ["HEALTH_KEY"].encode()).decrypt(user["profile"]))
        print(data["name"], data["clinic"], "已核验" if user["verified"] else "待核验")
        if args.action != "check":
            active = int(args.action == "verify")
            if not active:
                db.execute("DELETE FROM links WHERE doctor=?", (user["id"],))
                db.execute("UPDATE users SET qa=0 WHERE id=?", (user["id"],))
            db.execute("UPDATE users SET verified=? WHERE id=?", (active, user["id"]))
            db.execute("INSERT INTO audit VALUES(?,?,?,?)", (now(), "admin", args.action, user["id"]))
            print("已核验" if active else "已撤销核验并解除绑定")
    db.close()
