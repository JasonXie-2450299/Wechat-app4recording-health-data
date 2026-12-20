"""Encrypted temporary uploads for the JSON-only transport. Caller owns the transaction."""
import base64
import io
import re
import time

from werkzeug.datastructures import FileStorage
from werkzeug.exceptions import BadRequest, Conflict, TooManyRequests

from validation import require

PART_SIZE = 384 * 1024
MAX_PHOTO = 5 * 1024 * 1024
MAX_PARTS = (MAX_PHOTO + PART_SIZE - 1) // PART_SIZE
MAX_PENDING = 3
TTL = 15 * 60


def check_id(upload_id):
    require(isinstance(upload_id, str) and re.fullmatch("[0-9a-f]{32}", upload_id), "照片上传编号无效")


def add_part(db, cipher, patient, data):
    upload_id, index, total = data.get("uploadId"), data.get("index"), data.get("total")
    check_id(upload_id)
    require(type(index) is int and type(total) is int and 0 <= index < total <= MAX_PARTS,
            "照片分块序号或数量无效")
    chunk = data.get("chunk")
    require(isinstance(chunk, str) and 0 < len(chunk) <= PART_SIZE // 3 * 4, "照片分块大小无效")
    try:
        raw = base64.b64decode(chunk, validate=True)
    except ValueError:
        raise BadRequest("照片分块编码无效")
    require(0 < len(raw) <= PART_SIZE, "照片分块大小无效")

    # A retry must not extend the original expiry or replace a previously received block.
    now = int(time.time())
    db.execute("DELETE FROM photo_parts WHERE expires<=?", (now,))
    current = db.execute("""SELECT total,expires,sum(size) AS size FROM photo_parts
        WHERE patient=? AND upload_id=? GROUP BY total,expires""", (patient, upload_id)).fetchone()
    if current:
        if current["total"] != total:
            raise Conflict("照片上传已失效，请重新上传")
        previous = db.execute("""SELECT payload FROM photo_parts
            WHERE patient=? AND upload_id=? AND part_index=?""", (patient, upload_id, index)).fetchone()
        if previous:
            if cipher.decrypt(previous["payload"]) != raw:
                raise Conflict("照片分块与之前内容不一致，请重新上传")
            return
        require(current["size"] + len(raw) <= MAX_PHOTO, "照片不能超过 5 MB")
        expires = current["expires"]
    else:
        count = db.execute("SELECT count(DISTINCT upload_id) FROM photo_parts WHERE patient=?",
                           (patient,)).fetchone()[0]
        if count >= MAX_PENDING:
            raise TooManyRequests("未完成的照片上传较多，请稍后重试")
        expires = now + TTL
    db.execute("""INSERT INTO photo_parts(patient,upload_id,part_index,total,size,expires,payload)
        VALUES(?,?,?,?,?,?,?)""", (patient, upload_id, index, total, len(raw), expires, cipher.encrypt(raw)))


def take_upload(db, cipher, patient, upload_id):
    check_id(upload_id)
    buf = io.BytesIO()
    parts = db.execute("""SELECT part_index,total,payload FROM photo_parts
        WHERE patient=? AND upload_id=? AND expires>? ORDER BY part_index""",
                       (patient, upload_id, int(time.time())))
    missing = "照片未上传完整或已过期，请重新上传"
    count, total = 0, None
    for row in parts:
        if total is None:
            total = row["total"]
        require(row["part_index"] == count and row["total"] == total, missing)
        buf.write(cipher.decrypt(row["payload"]))
        require(buf.tell() <= MAX_PHOTO, "照片不能超过 5 MB")
        count += 1
    require(count == total, missing)
    # A failed image check or record insertion rolls this deletion back as well.
    db.execute("DELETE FROM photo_parts WHERE patient=? AND upload_id=?", (patient, upload_id))
    buf.seek(0)
    return FileStorage(stream=buf)


def download_part(image, index):
    total = (len(image) + PART_SIZE - 1) // PART_SIZE
    require(0 <= index < total, "照片分块序号无效")
    start = index * PART_SIZE
    return dict(chunk=base64.b64encode(image[start:start + PART_SIZE]).decode("ascii"), total=total)
