"""Validation only. These bounds are input constraints, not medical guidance."""
import io
import math
from datetime import datetime, timedelta, timezone

from PIL import Image, ImageOps, UnidentifiedImageError
from werkzeug.exceptions import BadRequest

FORMAT = "%Y-%m-%d %H:%M"
CST = timezone(timedelta(hours=8))


def now():
    return datetime.now(CST).strftime(FORMAT)


def require(condition, message="提交的内容不正确"):
    if not condition:
        raise BadRequest(message)


def field(body, key, limit=500, required=True):
    value = body.get(key, "")
    require(isinstance(value, str), "请填写文字")
    value = value.strip()
    require(not required or value, "请填写必填项")
    require(len(value) <= limit and all(c in "\n\t\r" or c.isprintable() for c in value),
            f"请使用常规文字，限 {limit} 字")
    return value


def positive_measurement(value, limit, label):
    require(type(value) in (int, float) and 0 < value <= limit and math.isfinite(value),
            f"{label}应大于 0 且不超过 {limit}")
    return value


def patient_basics(data):
    require(isinstance(data, dict) and data.keys() <= {"height", "birthYear", "sex"},
            "基本信息仅支持身高、出生年份和性别")
    if "height" in data:
        positive_measurement(data["height"], 300, "身高（厘米）")
    if "birthYear" in data:
        year = datetime.now(CST).year
        require(type(data["birthYear"]) is int and 1900 <= data["birthYear"] <= year,
                f"出生年份请填写 1900 至 {year} 的整数")
    if "sex" in data:
        require(data["sex"] in ("男", "女"), "性别请选择男或女")
    return data


def record(body, has_photo):
    kind = body.get("type")
    src = body.get("data")
    require(isinstance(src, dict))
    moment = field(body, "recordedAt", 16)
    try:
        parsed = datetime.strptime(moment, FORMAT).replace(tzinfo=CST)
    except ValueError:
        raise BadRequest("日期或时间格式不正确")
    require(parsed.strftime(FORMAT) == moment and parsed <= datetime.now(CST) + timedelta(minutes=2),
            "记录时间不能晚于当前时间")
    require(kind == "medicine" or not has_photo, "仅用药记录可附照片")
    data = {}

    def number(key, lo, hi, integer=False):
        n = src.get(key)
        require(type(n) in (int, float) and lo <= n <= hi and math.isfinite(n)
                and (not integer or int(n) == n), f"请检查数值，应在 {lo} 到 {hi} 之间")
        data[key] = int(n) if integer else n

    def choice(key, options):
        require(src.get(key) in options, "请选择有效的选项")
        data[key] = src[key]

    if kind == "pressure":
        number("sys", 30, 350, True)
        number("dia", 10, 250, True)
        require(data["sys"] > data["dia"], "请核对高压和低压")
        if "pulse" in src:
            number("pulse", 20, 300, True)
    elif kind == "weight":
        require(src.keys() == {"weight"}, "请仅填写体重（千克）")
        data["weight"] = positive_measurement(src["weight"], 1000, "体重（千克）")
    elif kind == "glucose":
        number("value", 0.1, 100)
        choice("period", ("空腹", "餐后", "睡前", "其他"))
    elif kind == "lipid":
        for key in ("tc", "tg", "ldl", "hdl"):
            if key in src:
                number(key, 0, 100)
        require(data, "请至少记录一项血脂")
    elif kind == "renal":
        # 肌酐和尿酸用 μmol/L，eGFR 用 mL/min/1.73m²。只保存化验单上实际填写的值。
        require(src, "血肌酐、eGFR 和尿酸请至少填写一项")
        for key in src:
            require(key in ("creatinine", "egfr", "uricAcid"), "仅可填写血肌酐、eGFR 和尿酸")
            number(key, 0, 99999)
    elif kind == "medicine":
        data["name"] = field(src, "name", 60, False)
        require(data["name"] or has_photo, "请拍照或填写药名")
        if "dose" in src:
            number("dose", 0.01, 9999)
            choice("unit", ("片", "粒", "毫升", "袋", "支", "毫克", "单位", "次"))
        if "category" in src:
            choice("category", ("降压", "降糖", "调脂", "其他"))
    elif kind == "symptom":
        choice("change", ("无不适", "新出现", "改善", "无变化", "加重"))
        data["detail"] = field(src, "detail", required=False)
    else:
        raise BadRequest("请选择记录类型")
    return moment, dict(type=kind, data=data, note=field(body, "note", required=False))


def clean_photo(upload):
    raw = upload.stream.read(5 * 1024 * 1024 + 1)
    require(0 < len(raw) <= 5 * 1024 * 1024, "照片不能超过 5 MB")
    try:
        with Image.open(io.BytesIO(raw), formats=("JPEG", "PNG", "WEBP")) as img:
            require(img.width * img.height <= 20000000, "照片尺寸过大，请先压缩")
            img.thumbnail((1920, 1920))
            clean = ImageOps.exif_transpose(img).convert("RGB")
            clean.info.clear()
            buf = io.BytesIO()
            clean.save(buf, format="JPEG", quality=85)
            return buf.getvalue()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, ValueError, SyntaxError):
        raise BadRequest("无法读取照片，请使用 JPEG、PNG 或 WebP")
