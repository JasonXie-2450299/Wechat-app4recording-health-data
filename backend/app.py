"""Private WeChat API. Run with gunicorn 'app:create_app()' from backend/."""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

from cryptography.fernet import Fernet
from flask import Flask, Response, abort, g, request
from werkzeug.exceptions import HTTPException

from validation import clean_photo, field, now, patient_basics, record, require
from photos import add_part, download_part, take_upload

CONSENT = "1"
BASE = "/api/v1"
OK = {"ok": True}


def uid():
    return secrets.token_hex(16)


def exchange_code(code):
    appid, secret = os.getenv("WX_APPID"), os.getenv("WX_SECRET")
    if not appid or not secret:
        abort(503, "服务尚未开通微信登录")
    query = urlencode(dict(appid=appid, secret=secret, js_code=code, grant_type="authorization_code"))
    try:
        with urlopen("https://api.weixin.qq.com/sns/jscode2session?" + query, timeout=7) as res:
            data = json.load(res)
    except (OSError, ValueError):
        abort(502, "暂时无法连接微信，请稍后再试")
    if not data.get("openid"):
        abort(401, "微信登录失败，请重新登录")
    return appid + ":" + data["openid"]


def connect(path):
    db = sqlite3.connect(path, timeout=8)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA secure_delete=ON")
    return db


def body():
    data = request.get_json(silent=True)
    require(isinstance(data, dict), "请提交 JSON 对象")
    return data


def sql(query, *args):
    return g.db.execute(query, args)


def one(query, *args):
    return sql(query, *args).fetchone()


def audit(event, target=None):
    sql("INSERT INTO audit VALUES (?,?,?,?)", now(), g.user["id"], event, target)


def role(expected):
    if g.user["role"] != expected:
        abort(403, "当前身份无法操作")


def rate_limit(bucket, maximum, seconds=60):
    t = int(time.time())
    sql("DELETE FROM rate WHERE until<=?", t)
    sql("""INSERT INTO rate VALUES(?,?,1) ON CONFLICT(bucket)
           DO UPDATE SET count=count+1""", bucket, t + seconds)
    over = one("SELECT count FROM rate WHERE bucket=?", bucket)["count"] > maximum
    g.db.commit()
    if over:
        abort(429, "操作频繁，请稍后再试")


def create_app(database=None, key=None, exchange=exchange_code):
    app = Flask(__name__)
    app.config.update(MAX_CONTENT_LENGTH=6 * 1024 * 1024, MAX_FORM_PARTS=3)
    database = database or os.environ["HEALTH_DB"]
    key = key or os.environ["HEALTH_KEY"].encode()
    mode = os.getenv("HEALTH_AUTH", "wechat")
    if mode not in ("wechat", "anyservice"):
        raise RuntimeError("Unknown HEALTH_AUTH mode")
    via_cloud = mode == "anyservice"
    if via_cloud:
        appid = os.environ["WX_APPID"]
        env_id = os.environ["TCB_ENV"]
        service = os.environ["TCB_SERVICE"]
        password = os.environ["TCB_ORIGIN_PASSWORD"]
        if (not re.fullmatch(r"wx[0-9a-f]{16}", appid) or not env_id or not service
                or len(password) < 32 or not password.isascii()):
            raise RuntimeError("Incomplete AnyService configuration")
        origin = b"Basic " + base64.b64encode(("xinan:" + password).encode())

    def gateway_user():
        # A forwarded OpenID is authoritative only on a verified AnyService request.
        headers = request.headers
        credential = headers.get("X-AnyService-Authorization", "").encode()
        # The console may add its own Basic prefix to the configured full header.
        # Accept exactly one extra prefix, never a bare token or a partial match.
        if credential.startswith(b"Basic Basic "):
            credential = credential[len(b"Basic "):]
        if not hmac.compare_digest(origin, credential):
            abort(403, "无法验证云服务来源")
        openid = headers.get("X-WX-OPENID", "")
        if (headers.get("X-WX-APPID") != appid or headers.get("X-WX-ENV") != env_id
                or headers.get("X-AnyService-Name") != service
                or headers.get("X-WX-FROM-APPID", appid) != appid
                or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", openid)):
            abort(403, "请使用已关联的微信小程序和云环境登录")
        return hmac.digest(key, (appid + ":" + openid).encode(), "sha256").hex()
    cipher = Fernet(key)
    db = connect(database)
    db.executescript(Path(__file__).with_name("schema.sql").read_text(encoding="utf-8"))
    db.close()

    def seal(data):
        return cipher.encrypt(json.dumps(data, ensure_ascii=False).encode())

    def unseal(data):
        return json.loads(cipher.decrypt(data))

    def public(user):
        # Only display fields belong in login, care, and question responses.
        profile = unseal(user["profile"])
        return dict(id=user["id"], role=user["role"], code=user["code"],
                    verified=bool(user["verified"]), qaEnabled=bool(user["qa"]),
                    name=profile["name"], clinic=profile.get("clinic", ""))

    @app.errorhandler(HTTPException)
    def http_error(error):
        msg = error.description if any(ord(c) > 127 for c in error.description) else {
            413: "上传内容太大", 404: "内容不存在", 405: "请求方式错误"
        }.get(error.code, "服务请求失败")
        return {"error": msg}, error.code

    @app.before_request
    def authorize():
        if request.endpoint in (None, "health"):
            return
        if via_cloud:
            g.cloud_subject = gateway_user()
        g.db = connect(database)
        if request.endpoint == "login":
            rate_limit("login:" + (g.cloud_subject if via_cloud else request.remote_addr), 150)
            return
        if via_cloud:
            token = request.headers.get("X-Health-Session")
        else:
            authorization = request.headers.get("Authorization", "")
            token = authorization[7:] if authorization.startswith("Bearer ") else None
        if not token:
            abort(401, "请先登录")
        g.digest = hashlib.sha256(token.encode()).hexdigest()

        def session_owner():
            row = one("SELECT subject FROM sessions WHERE digest=? AND expires>?", g.digest, int(time.time()))
            if not row or (via_cloud and row["subject"] != g.cloud_subject):
                abort(401, "登录已过期，请重新登录")
            return row["subject"]

        if request.endpoint in ("find_doctor", "apply"):
            rate_limit("lookup:" + session_owner(), 20)
        elif request.endpoint == "upload_photo_part":
            rate_limit("upload:" + session_owner(), 60)
        writes = request.method == "POST" or request.endpoint in ("basics", "records", "photo")
        sql("BEGIN IMMEDIATE" if writes else "BEGIN")
        g.subject = session_owner()
        g.user = one("SELECT * FROM users WHERE subject=?", g.subject)
        if request.endpoint in ("register", "logout"):
            return
        if not g.user:
            abort(403, "请先注册")
        if g.user["role"] == "doctor" and not g.user["verified"] and request.endpoint not in ("care", "delete_account"):
            abort(403, "请先完成医生身份核验")

    @app.after_request
    def finish(response):
        if "db" in g:
            if response.status_code < 400:
                g.db.commit()
            else:
                g.db.rollback()
        response.headers.update({"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})
        return response

    @app.teardown_request
    def close(_):
        if "db" in g:
            g.db.close()

    @app.get(BASE + "/health")
    def health():
        return {"ok": True, "auth": mode,
                "wechatConfigured": via_cloud or bool(os.getenv("WX_APPID") and os.getenv("WX_SECRET"))}

    @app.post(BASE + "/login")
    def login():
        if via_cloud:
            subject = g.cloud_subject
        else:
            code = field(body(), "code", 256)
            subject = hmac.digest(key, exchange(code).encode(), "sha256").hex()
        token = secrets.token_urlsafe(32)
        t = int(time.time())
        sql("DELETE FROM sessions WHERE expires<=? OR subject=?", t, subject)
        sql("INSERT INTO sessions VALUES (?,?,?)", hashlib.sha256(token.encode()).hexdigest(), subject, t + 12 * 3600)
        user = one("SELECT * FROM users WHERE subject=?", subject)
        return dict(token=token, user=public(user) if user else None)

    @app.post(BASE + "/register")
    def register():
        if g.user:
            abort(409, "该微信已注册")
        data = body()
        require(data.get("consent") is True, "请先确认隐私授权")
        kind = data.get("role")
        require(kind in ("doctor", "patient"))
        profile = dict(name=field(data, "name", 30),
                       clinic=field(data, "clinic", 80) if kind == "doctor" else "")
        code = None
        if kind == "doctor":
            for _ in range(30):
                code = str(100000 + secrets.randbelow(900000))
                if not one("SELECT id FROM users WHERE code=?", code):
                    break
            else:
                abort(503, "医生码分配失败")
        sql("""INSERT INTO users(id,subject,role,profile,code,consent_version,created)
               VALUES(?,?,?,?,?,?,?)""", uid(), g.subject, kind, seal(profile), code, CONSENT, now())
        g.user = one("SELECT * FROM users WHERE subject=?", g.subject)
        audit("register")
        return public(g.user)

    @app.post(BASE + "/logout")
    def logout():
        sql("DELETE FROM sessions WHERE digest=?", g.digest)
        return OK

    @app.post(BASE + "/account/delete")
    def delete_account():
        sql("DELETE FROM sessions WHERE subject=?", g.subject)
        sql("DELETE FROM users WHERE subject=?", g.subject)
        audit("delete_account")
        return OK

    def doctor_by_code(code):
        role("patient")
        doctor = one("SELECT * FROM users WHERE role='doctor' AND code=? AND verified=1", code)
        if not doctor:
            abort(404, "未找到已核验的医生，请检查医生码")
        return doctor

    @app.get(BASE + "/doctors/<code>")
    def find_doctor(code):
        return public(doctor_by_code(code))

    def get_link(link_id, status="active"):
        who = g.user["id"]
        link = one("""SELECT * FROM links WHERE id=? AND (patient=? OR doctor=?) AND status=?""",
                   link_id, who, who, status)
        if not link:
            abort(403, "绑定不存在或已失效")
        return link

    def link_view(link):
        counts = one("""SELECT count(*) AS total, count(*)-count(answer) AS pending
                        FROM questions WHERE link=?""", link["id"])
        return dict(id=link["id"], status=link["status"], createdAt=link["created"],
                    doctor=public(one("SELECT * FROM users WHERE id=?", link["doctor"])),
                    patient=public(one("SELECT * FROM users WHERE id=?", link["patient"])),
                    unanswered=counts["pending"], questionCount=counts["total"])

    @app.get(BASE + "/care")
    def care():
        who = g.user["id"]
        if g.user["role"] == "doctor" and not g.user["verified"]:
            return dict(user=public(g.user), links=[])
        links = sql("SELECT * FROM links WHERE patient=? OR doctor=? ORDER BY rowid DESC", who, who)
        return dict(user=public(g.user), links=[link_view(link) for link in links])

    @app.post(BASE + "/links")
    def apply():
        data = body()
        require(data.get("consent") is True, "请确认共享范围")
        doctor = doctor_by_code(field(data, "code", 6))
        if data.get("doctorId") != doctor["id"]:
            abort(409, "医生信息已变化，请重新查找并核对")
        if one("SELECT id FROM links WHERE patient=? AND doctor=?", g.user["id"], doctor["id"]):
            abort(409, "已申请或已绑定该医生")
        sql("INSERT INTO links VALUES(?,?,?,'pending',?,?)", uid(), g.user["id"], doctor["id"], now(), CONSENT)
        audit("request_link", doctor["id"])
        return OK

    @app.post(BASE + "/links/<link_id>/<action>")
    def change(link_id, action):
        require(action in ("approve", "reject", "cancel", "unbind"))
        link = get_link(link_id, "active" if action == "unbind" else "pending")
        if action != "unbind":
            role("patient" if action == "cancel" else "doctor")
        if action == "approve":
            sql("UPDATE links SET status='active' WHERE id=?", link_id)
        else:
            sql("DELETE FROM links WHERE id=?", link_id)
        audit(action, link["doctor"] if g.user["role"] == "patient" else link["patient"])
        return OK

    @app.post(BASE + "/qa")
    def toggle():
        role("doctor")
        enabled = body().get("enabled")
        require(isinstance(enabled, bool))
        sql("UPDATE users SET qa=? WHERE id=?", enabled, g.user["id"])
        return OK

    @app.route(BASE + "/links/<link_id>/questions", methods=["GET", "POST"])
    def questions(link_id):
        link = get_link(link_id)
        if request.method == "POST":
            role("patient")
            if not one("SELECT id FROM users WHERE id=? AND verified=1 AND qa=1", link["doctor"]):
                abort(403, "医生暂未开放在线提问")
            sql("INSERT INTO questions(id,link,question,created) VALUES(?,?,?,?)",
                uid(), link_id, seal(field(body(), "text")), now())
            return OK
        rows = sql("SELECT * FROM questions WHERE link=? ORDER BY rowid DESC", link_id)
        return dict(link=link_view(link), questions=[
            dict(id=r["id"], createdAt=r["created"], text=unseal(r["question"]),
                 answeredAt=r["answered"], answer=unseal(r["answer"]) if r["answer"] else None)
            for r in rows])

    @app.post(BASE + "/questions/<qid>/answer")
    def answer(qid):
        role("doctor")
        row = one("SELECT * FROM questions WHERE id=?", qid)
        if not row:
            abort(403, "问题不存在或绑定已失效")
        get_link(row["link"])
        if row["answer"]:
            abort(409, "已回复此问题")
        sql("UPDATE questions SET answer=?, answered=? WHERE id=?", seal(field(body(), "text")), now(), qid)
        return OK

    def read_access(patient):
        who = g.user["id"]
        if g.user["role"] == "patient" and who == patient:
            return
        if not one("SELECT id FROM links WHERE patient=? AND doctor=? AND status='active'", patient, who):
            abort(403, "没有权限查看该患者记录")

    @app.route(BASE + "/basics", methods=["GET", "POST"])
    def basics():
        patient = request.args.get("patientId", g.user["id"])
        if request.method == "POST":
            role("patient")
            if patient != g.user["id"]:
                abort(403, "只能修改自己的基本信息")
            values = patient_basics(body())
            profile = unseal(g.user["profile"])
            if values:
                profile["basics"] = values
            else:
                profile.pop("basics", None)
            sql("UPDATE users SET profile=? WHERE id=?", seal(profile), patient)
            audit("update_basics", patient)
            return values
        read_access(patient)
        profile = unseal(one("SELECT profile FROM users WHERE id=?", patient)["profile"])
        audit("read_basics", patient)
        return patient_basics(profile.get("basics", {}))

    @app.get(BASE + "/records")
    def records():
        patient = request.args.get("patientId", g.user["id"])
        read_access(patient)
        limit = request.args.get("limit", "100")
        offset = request.args.get("offset", "0")
        require(limit.isdecimal() and offset.isdecimal() and len(limit) <= 3 and len(offset) <= 9
                and 1 <= int(limit) <= 100, "分页参数无效")
        rows = sql("""SELECT id, recorded, payload, photo IS NOT NULL AS has_photo FROM records
                      WHERE patient=? ORDER BY recorded DESC, rowid DESC LIMIT ? OFFSET ?""",
                   patient, int(limit), int(offset))
        audit("read_records", patient)
        return [dict(id=r["id"], recordedAt=r["recorded"], hasPhoto=bool(r["has_photo"]),
                     **unseal(r["payload"])) for r in rows]

    @app.post(BASE + "/photo-parts")
    def upload_photo_part():
        role("patient")
        add_part(g.db, cipher, g.user["id"], body())
        return OK

    @app.post(BASE + "/records")
    def create_record():
        role("patient")
        upload = request.files.get("photo")
        if upload is not None:
            try:
                data = json.loads(request.form.get("record", ""))
                require(isinstance(data, dict))
            except ValueError:
                abort(400, "请检查记录内容")
        else:
            data = body()
        staged = "uploadId" in data
        require(not (staged and upload is not None), "请只选择一种照片上传方式")
        moment, payload = record(data, upload is not None or staged)
        if staged:
            upload = take_upload(g.db, cipher, g.user["id"], data["uploadId"])
        image = cipher.encrypt(clean_photo(upload)) if upload is not None else None
        rid = uid()
        sql("INSERT INTO records VALUES(?,?,?,?,?)", rid, g.user["id"], moment, seal(payload), image)
        audit("new_record", rid)
        return dict(id=rid, recordedAt=moment, hasPhoto=image is not None, **payload)

    @app.get(BASE + "/records/<rid>/photo")
    @app.get(BASE + "/records/<rid>/photo-parts/<int:index>")
    def photo(rid, index=None):
        row = one("SELECT patient FROM records WHERE id=? AND photo IS NOT NULL", rid)
        if not row:
            abort(404, "照片不存在")
        read_access(row["patient"])
        audit("read_photo", row["patient"])
        image = cipher.decrypt(one("SELECT photo FROM records WHERE id=?", rid)["photo"])
        if index is not None:
            return download_part(image, index)
        return Response(image, mimetype="image/jpeg")

    @app.post(BASE + "/records/<rid>/delete")
    def delete_record(rid):
        role("patient")
        if not sql("DELETE FROM records WHERE id=? AND patient=?", rid, g.user["id"]).rowcount:
            abort(404, "记录不存在")
        audit("delete_record", rid)
        return OK

    return app
