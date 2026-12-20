"""Exercise authenticated JSON photo transfer using a temporary SQLite database."""
import base64
import io
import random
import unittest

from PIL import Image

from photos import MAX_PARTS, MAX_PENDING, MAX_PHOTO, PART_SIZE
from test_api import ApiCase, example_photo, record

UPLOAD = "0ab1" * 8


def part(raw, index=0, total=1, upload_id=UPLOAD):
    return dict(uploadId=upload_id, index=index, total=total, chunk=base64.b64encode(raw).decode())


def medication(upload_id=UPLOAD):
    return dict(record("medicine", dict(dose=0.5, unit="片")), uploadId=upload_id)


def large_photo():
    pixels = random.Random(15).randbytes(1024 * 1024)
    image = Image.frombytes("L", (1024, 1024), pixels)
    buffer = io.BytesIO()
    exif = Image.Exif()
    exif[270] = "private test caption"
    image.save(buffer, format="JPEG", quality=93, exif=exif)
    return buffer.getvalue()


class PhotoPartsTest(ApiCase):
    def test_large_photo_roundtrip_and_access_checked_on_each_part(self):
        patient, doctor, link, _ = self.paired()
        other, _ = self.register("另一患者")
        raw = large_photo()
        blocks = [raw[i:i + PART_SIZE] for i in range(0, len(raw), PART_SIZE)]
        self.assertGreater(len(blocks), 1)
        for i in reversed(range(len(blocks))):
            result = self.post(patient, "/photo-parts", part(blocks[i], i, len(blocks)))
            self.assertEqual(result, {"ok": True})
        saved = self.execute("SELECT payload FROM photo_parts WHERE part_index=0")[0][0]
        self.assertNotIn(raw[:100], saved)
        self.assertNotIn(base64.b64encode(raw[:99]), saved)
        response = self.post(patient, "/records", medication())
        self.assertTrue(response["hasPhoto"])
        self.assertNotIn("uploadId", response)
        self.assertFalse(self.execute("SELECT * FROM photo_parts"))
        self.post(patient, "/records", medication(), 400)
        path = "/records/" + response["id"]
        full = self.get(patient, path + "/photo").data
        with Image.open(io.BytesIO(full)) as image:
            self.assertFalse(image.getexif())
            self.assertEqual(image.size, (1024, 1024))
        get_part = path + "/photo-parts/"
        self.get(None, get_part + "0", 401)
        self.get(other, get_part + "0", 403)
        first = self.get(doctor, get_part + "0")
        self.assertGreater(first["total"], 1)
        self.assertEqual(base64.b64decode(first["chunk"]), full[:PART_SIZE])
        self.post(patient, link + "/unbind")
        self.get(doctor, get_part + "1", 403)
        downloaded = bytearray()
        for index in range(first["total"]):
            result = self.get(patient, get_part + str(index))
            self.assertEqual(result["total"], first["total"])
            chunk = base64.b64decode(result["chunk"], validate=True)
            self.assertLessEqual(len(chunk), PART_SIZE)
            downloaded.extend(chunk)
        self.assertEqual(downloaded, full)
        self.get(patient, get_part + str(first["total"]), 400)
        self.post(patient, path + "/delete")
        self.get(patient, get_part + "0", 404)

    def test_same_upload_id_is_private_to_each_patient(self):
        patient, doctor, _, _ = self.paired()
        other, _ = self.register("另一患者")
        body = part(example_photo())
        self.post(None, "/photo-parts", body, 401)
        self.post(doctor, "/photo-parts", body, 403)
        self.post(patient, "/photo-parts", body)
        self.post(other, "/records", medication(), 400)
        self.post(other, "/photo-parts", part(b"not an image"))
        self.post(other, "/records", medication(), 400)
        self.assertEqual(self.get(other, "/records"), [])
        self.upload(patient, medication(), example_photo(), 400)
        self.post(patient, "/records", dict(record("symptom", {"change": "改善"}), uploadId=UPLOAD), 400)
        self.assertTrue(self.post(patient, "/records", medication())["hasPhoto"])
        self.assertEqual(len(self.execute("SELECT * FROM photo_parts")), 1)
        self.post(other, "/account/delete")
        self.assertFalse(self.execute("SELECT * FROM photo_parts"))

    def test_missing_blocks_and_safe_retries(self):
        patient, _ = self.register("测试患者")
        raw = example_photo()
        first = part(raw[:200], 0, 2)
        self.post(patient, "/photo-parts", first)
        self.post(patient, "/photo-parts", first)
        self.assertEqual(len(self.execute("SELECT * FROM photo_parts")), 1)
        self.post(patient, "/photo-parts", part(b"other", 0, 2), 409)
        self.post(patient, "/photo-parts", part(raw[200:], 1, 3), 409)
        self.post(patient, "/records", medication(), 400)
        self.assertEqual(self.get(patient, "/records"), [])
        self.post(patient, "/photo-parts", part(raw[200:], 1, 2))
        self.post(patient, "/records", medication())
        self.assertEqual(len(self.get(patient, "/records")), 1)

    def test_pending_limit_expiry_and_cleanup(self):
        patient, _ = self.register("测试患者")
        for index in range(MAX_PENDING):
            self.post(patient, "/photo-parts", part(example_photo(), upload_id=f"{index:032x}"))
        self.post(patient, "/photo-parts", part(example_photo()), 429)
        self.execute("UPDATE photo_parts SET expires=0")
        self.post(patient, "/records", medication("0" * 32), 400)
        self.post(patient, "/photo-parts", part(example_photo()))
        self.assertEqual(len(self.execute("SELECT * FROM photo_parts")), 1)
        self.post(patient, "/records", medication())

    def test_reject_invalid_id_encoding_sizes_and_indices(self):
        patient, _ = self.register("测试患者")
        for changes in (
            dict(uploadId=None), dict(uploadId="0"), dict(uploadId="F" * 32), dict(uploadId="g" * 32),
            dict(index=-1), dict(index=1), dict(index=False), dict(total=True), dict(total=0),
            dict(total=15), dict(index="0"), dict(chunk=[]), dict(chunk=""), dict(chunk="%%%="),
            dict(chunk="非编码"), dict(chunk="x" * (PART_SIZE // 3 * 4 + 4))
        ):
            with self.subTest(field=next(iter(changes))):
                self.post(patient, "/photo-parts", dict(part(b"x"), **changes), 400)
        self.assertFalse(self.execute("SELECT * FROM photo_parts"))
        self.post(patient, "/records", medication(None), 400)
        for index in range(MAX_PARTS - 1):
            self.post(patient, "/photo-parts", part(b"x" * PART_SIZE, index, MAX_PARTS))
        last_size = MAX_PHOTO - (MAX_PARTS - 1) * PART_SIZE
        self.post(patient, "/photo-parts", part(b"x" * (last_size + 1), MAX_PARTS - 1, MAX_PARTS), 400)
        self.post(patient, "/photo-parts", part(b"x" * last_size, MAX_PARTS - 1, MAX_PARTS))
        self.assertEqual(self.execute("SELECT sum(size) FROM photo_parts")[0][0], MAX_PHOTO)


if __name__ == "__main__":
    unittest.main()
