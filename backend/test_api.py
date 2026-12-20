"""Local end-to-end tests. No WeChat credentials, remote API or persistent data."""
import io
import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from cryptography.fernet import Fernet
from PIL import Image

from app import BASE, connect, create_app


def record(kind, values, stamp="2023-02-01 09:15", note=""):
    return dict(type=kind, recordedAt=stamp, data=values, note=note)


def example_photo():
    buffer = io.BytesIO()
    exif = Image.Exif()
    exif[270] = "synthetic-private-caption"
    Image.new("RGB", (120, 80), color="green").save(buffer, format="JPEG", exif=exif)
    return buffer.getvalue()


class ApiCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = str(Path(temp.name) / "test.sqlite3")
        self.key = Fernet.generate_key()
        app = create_app(self.path, self.key, exchange=lambda code: code)
        app.testing = True
        self.client = app.test_client()

    def request(self, method, route, token=None, status=200, **kwargs):
        headers = {"Authorization": "Bearer " + token} if token else {}
        response = self.client.open(BASE + route, method=method, headers=headers, **kwargs)
        self.assertEqual(response.status_code, status, (method, route, response.get_json(silent=True)))
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
        if status >= 400:
            self.assertEqual(set(response.json), {"error"})
            self.assertTrue(response.json["error"])
        return response.json if response.is_json else response

    def get(self, token, route, status=200):
        return self.request("GET", route, token, status)

    def post(self, token, route, body=None, status=200):
        return self.request("POST", route, token, status, json=body if body is not None else {})

    def upload(self, token, payload, image, status=200):
        return self.request("POST", "/records", token, status, data={
            "record": json.dumps(payload, ensure_ascii=False),
            "photo": (io.BytesIO(image), "sample.jpg")
        })

    def execute(self, statement, *params):
        with closing(connect(self.path)) as db, db:
            return db.execute(statement, params).fetchall()

    def register(self, name, doctor=False, verified=True):
        login = self.post(None, "/login", {"code": "fake-id-" + name})
        self.assertIsNone(login["user"])
        token = login["token"]
        user = self.post(token, "/register", dict(role="doctor" if doctor else "patient",
                                                 name=name, clinic="测试医院", consent=True))
        if doctor and verified:
            self.execute("UPDATE users SET verified=1 WHERE id=?", user["id"])
            user = self.get(token, "/care")["user"]
        return token, user

    def apply(self, patient, code):
        doctor = self.get(patient, "/doctors/" + code)
        self.post(patient, "/links", dict(code=code, doctorId=doctor["id"], consent=True))
        link = self.get(patient, "/care")["links"][0]
        self.assertEqual(link["status"], "pending")
        return "/links/" + link["id"]

    def paired(self):
        patient, p = self.register("示例患者")
        doctor, d = self.register("示例医生", doctor=True)
        link = self.apply(patient, d["code"])
        self.post(doctor, link + "/approve")
        return patient, doctor, link, p["id"]


class ApiTest(ApiCase):
    def test_login_registration_consent_and_session_revocation(self):
        self.assertTrue(self.get(None, "/health")["ok"])
        self.get(None, "/care", 401)
        self.post(None, "/login", {"code": " "}, 400)
        body = {"code": "example-patient"}
        token = self.post(None, "/login", body)["token"]
        self.get(token, "/records", 403)
        profile = dict(role="patient", name="测试姓名")
        self.post(token, "/register", profile, 400)
        self.post(token, "/register", dict(profile, consent=1), 400)
        self.post(token, "/register", dict(profile, role="doctor", consent=True), 400)
        self.post(token, "/register", dict(profile, role="invalid", consent=True), 400)
        user = self.post(token, "/register", dict(profile, consent=True))
        self.assertIsNone(user["code"])
        self.post(token, "/register", dict(profile, consent=True), 409)
        second = self.post(None, "/login", body)
        self.assertEqual(second["user"], user)
        self.get(token, "/care", 401)
        self.post(second["token"], "/logout")
        self.get(second["token"], "/care", 401)
        expired = self.post(None, "/login", body)["token"]
        self.execute("UPDATE sessions SET expires=0")
        self.get(expired, "/care", 401)

    def test_unverified_doctor_cannot_receive_requests_or_access_records(self):
        doctor, d = self.register("待核验", doctor=True, verified=False)
        patient, p = self.register("患者")
        self.assertFalse(self.get(doctor, "/care")["user"]["verified"])
        self.assertRegex(d["code"], r"^[0-9]{6}$")
        self.get(patient, "/doctors/" + d["code"], 404)
        self.post(patient, "/links", dict(code=d["code"], consent=True), 404)
        self.post(doctor, "/qa", {"enabled": True}, 403)
        self.get(doctor, "/records?patientId=" + p["id"], 403)
        self.assertFalse(self.get(patient, "/care")["links"])

    def test_doctor_verification_revoked_during_existing_session(self):
        patient, doctor, link, pid = self.paired()
        doctor_id = self.get(doctor, "/care")["user"]["id"]
        self.post(doctor, "/qa", {"enabled": True})
        self.execute("UPDATE users SET verified=0 WHERE id=?", doctor_id)
        self.assertEqual(self.get(doctor, "/care")["links"], [])
        self.get(doctor, "/records?patientId=" + pid, 403)
        self.get(doctor, "/basics?patientId=" + pid, 403)
        self.get(doctor, link + "/questions", 403)
        self.post(patient, link + "/questions", {"text": "测试问题"}, 403)
        self.post(patient, link + "/unbind")

    def test_multiple_doctors_share_records_but_not_answers(self):
        patient, doctor, link, pid = self.paired()
        second, d = self.register("乙医生", doctor=True)
        new_link = self.apply(patient, d["code"])
        self.post(second, new_link + "/approve")
        self.post(doctor, "/qa", {"enabled": True})
        self.post(patient, link + "/questions", {"text": "仅对甲医生的提问"})
        self.get(second, link + "/questions", 403)
        self.assertEqual(self.get(second, new_link + "/questions")["questions"], [])
        row = self.upload(patient, record("medicine", {}), example_photo())
        photo = "/records/" + row["id"] + "/photo"
        self.assertEqual(self.get(doctor, photo).data, self.get(second, photo).data)
        self.post(patient, link + "/unbind")
        self.get(doctor, photo, 403)
        self.assertEqual(self.get(second, "/records?patientId=" + pid), [row])
        self.post(patient, "/account/delete")
        self.assertEqual(self.get(second, "/care")["links"], [])
        self.get(second, photo, 404)
        self.get(second, "/records?patientId=" + pid, 403)

    def test_pending_cancel_reject_and_reapply(self):
        doctor, d = self.register("甲医生", doctor=True)
        unrelated, _ = self.register("乙医生", doctor=True)
        patient, p = self.register("甲患者")
        other, _ = self.register("乙患者")
        self.assertEqual(self.get(patient, "/doctors/" + d["code"]), d)
        self.get(doctor, "/doctors/" + d["code"], 403)
        self.post(patient, "/links", dict(code=d["code"]), 400)
        link = self.apply(patient, d["code"])
        self.post(patient, "/links", dict(code=d["code"], doctorId=d["id"], consent=True), 409)
        self.post(patient, link + "/approve", status=403)
        self.post(unrelated, link + "/approve", status=403)
        self.post(other, link + "/cancel", status=403)
        self.post(doctor, link + "/cancel", status=403)
        self.get(doctor, "/records?patientId=" + p["id"], 403)
        self.get(doctor, link + "/questions", 403)
        self.post(patient, link + "/cancel")
        self.post(doctor, link + "/approve", status=403)
        second = self.apply(patient, d["code"])
        self.post(doctor, second + "/reject")
        self.assertEqual(self.get(patient, "/care")["links"], [])
        third = self.apply(patient, d["code"])
        self.post(doctor, third + "/approve")
        self.post(doctor, third + "/reject", status=403)
        self.assertEqual(self.get(patient, "/care")["links"][0]["status"], "active")
        self.post(patient, third + "/unbind")
        self.assertFalse(self.get(doctor, "/care")["links"])

    def test_questions_disabled_default_and_single_reply(self):
        patient, doctor, link, _ = self.paired()
        outsider, _ = self.register("其他医生", doctor=True)
        questions = link + "/questions"
        question = {"text": "测试提问"}
        self.post(patient, questions, question, 403)
        self.post(patient, "/qa", {"enabled": True}, 403)
        self.post(doctor, "/qa", {"enabled": 1}, 400)
        self.post(doctor, "/qa", {"enabled": True})
        self.post(doctor, questions, question, 403)
        self.post(patient, questions, {"text": " "}, 400)
        self.post(patient, questions, {"text": "字" * 501}, 400)
        self.post(patient, questions, question)
        self.get(outsider, questions, 403)
        self.assertEqual(self.get(doctor, "/care")["links"][0]["unanswered"], 1)
        self.post(doctor, "/qa", {"enabled": False})
        self.post(patient, questions, question, 403)
        row = self.get(doctor, questions)["questions"][0]
        self.assertEqual(row["text"], question["text"])
        self.assertIsNone(row["answer"])
        reply = "/questions/" + row["id"] + "/answer"
        answer = {"text": "测试回复"}
        self.post(patient, reply, answer, 403)
        self.post(outsider, reply, answer, 403)
        self.post(doctor, reply, answer)
        self.post(doctor, reply, answer, 409)
        result = self.get(patient, questions)
        self.assertEqual(result["link"]["questionCount"], 1)
        self.assertEqual(result["link"]["unanswered"], 0)
        self.assertEqual(result["questions"][0]["answer"], answer["text"])
        self.assertTrue(result["questions"][0]["answeredAt"])
        self.post(doctor, link + "/unbind")
        self.get(patient, questions, 403)
        self.get(doctor, questions, 403)
        self.post(doctor, reply, answer, 403)
        new_link = self.apply(patient, self.get(doctor, "/care")["user"]["code"])
        self.post(doctor, new_link + "/approve")
        self.assertNotEqual(link, new_link)
        self.assertEqual(self.get(patient, new_link + "/questions")["questions"], [])

    def test_records_round_trip_and_pagination(self):
        patient, doctor, _, pid = self.paired()
        other, _ = self.register("其他患者")
        rows = [
            record("pressure", dict(sys=118, dia=73, pulse=75)),
            record("glucose", dict(period="空腹", value=5.8)),
            record("glucose", dict(period="餐后", value=6.2)),
            record("glucose", dict(period="睡前", value=5.5)),
            record("lipid", dict(tc=4, tg=1.1, hdl=1.2, ldl=2.5)),
            record("lipid", dict(ldl=2.5)),
            record("medicine", dict(name="示例药名", category="调脂", dose=0.5, unit="片")),
            record("symptom", dict(change="改善", detail="模拟感受"), "2023-01-30 22:30", "示例备注"),
        ]
        created = [self.post(patient, "/records", row) for row in rows]
        for actual, expected in zip(created, rows):
            self.assertEqual({k: actual[k] for k in expected}, expected)
            self.assertFalse(actual["hasPhoto"])
        expected = list(reversed(created[:-1])) + created[-1:]
        path = "/records?patientId=" + pid
        self.assertEqual(self.get(patient, "/records"), expected)
        self.assertEqual(self.get(doctor, path), expected)
        self.assertEqual(self.get(patient, "/records?limit=3&offset=1"), expected[1:4])
        self.get(patient, "/records?limit=101", 400)
        self.get(patient, "/records?offset=-1", 400)
        self.get(other, path, 403)
        self.post(doctor, "/records", rows[0], 403)
        rid = expected[0]["id"]
        self.get(patient, "/records/" + rid + "/photo", 404)
        remove = "/records/" + rid + "/delete"
        self.post(other, remove, status=404)
        self.post(doctor, remove, status=403)
        self.post(patient, remove)
        self.assertEqual(self.get(doctor, path), expected[1:])

    def test_renal_results_keep_only_entered_values_alongside_existing_records(self):
        patient, doctor, link, pid = self.paired()
        existing = self.post(patient, "/records", record("lipid", {"ldl": 2.6}))
        rows = [existing]
        for data in (
            {"creatinine": 0}, {"egfr": 0}, {"uricAcid": 0},
            {"creatinine": 77.125, "uricAcid": 312},
            {"creatinine": 84, "egfr": 88.3, "uricAcid": 295.75},
            {"creatinine": 99999, "egfr": 99999, "uricAcid": 99999},
        ):
            with self.subTest(data=data):
                payload = record("renal", data, note="化验单")
                created = self.post(patient, "/records", payload)
                self.assertEqual({key: created[key] for key in payload}, payload)
                self.assertFalse(created["hasPhoto"])
                rows.insert(0, created)
        self.assertEqual(self.get(patient, "/records"), rows)
        path = "/records?patientId=" + pid
        self.assertEqual(self.get(doctor, path), rows)
        self.post(patient, link + "/unbind")
        self.get(doctor, path, 403)
        self.assertEqual(self.get(patient, "/records"), rows)

    def test_renal_rejects_empty_invalid_or_unknown_fields(self):
        patient, _ = self.register("测试患者")
        for data in (
            {}, None, [], {"eGFR": 85}, {"creatinine": 71, "unit": "mg/dL"},
            {"uricAcid": -0.001}, {"egfr": 99999.01}, {"creatinine": -1, "egfr": 90},
            {"creatinine": True}, {"uricAcid": None}, {"egfr": "0"}, {"egfr": []},
            {"creatinine": float("nan")}, {"uricAcid": float("inf")},
        ):
            with self.subTest(data=data):
                self.post(patient, "/records", record("renal", data), 400)
        self.upload(patient, record("renal", {"creatinine": 82}), example_photo(), 400)
        self.assertEqual(self.get(patient, "/records"), [])

    def test_invalid_fields_leave_no_records(self):
        patient, _ = self.register("患者")
        for payload in [
            record("pressure", dict(sys=110, dia=120)), record("pressure", dict(sys=130, dia=80.5)),
            record("pressure", dict(sys=110, dia=72, pulse=True)),
            record("glucose", dict(period="未知", value=6)), record("glucose", dict(period="餐后", value=0)),
            record("lipid", {}), record("lipid", dict(tc=-1)), record("medicine", {}),
            record("medicine", dict(name="药", dose=1)), record("medicine", dict(name="药", dose=1, unit="未知")),
            record("symptom", dict(change="无记录")), record("symptom", dict(change="改善", detail="字" * 501)),
            record("symptom", dict(change="加重"), "2023-02-29 11:00"),
            record("symptom", dict(change="加重"), "2999-01-01 11:00"),
            record("symptom", dict(change="加重"), note="字" * 501), record("未知", {})
        ]:
            with self.subTest(payload=payload):
                self.post(patient, "/records", payload, 400)
        self.assertEqual(self.get(patient, "/records"), [])

    def test_photo_only_archive_metadata_removal_and_unbind(self):
        patient, doctor, link, pid = self.paired()
        unrelated, _ = self.register("其他医生", doctor=True)
        other, _ = self.register("其他患者")
        raw = example_photo()
        self.upload(patient, record("medicine", {}), b"not an image", 400)
        self.upload(patient, record("symptom", dict(change="无不适")), raw, 400)
        self.assertEqual(self.get(patient, "/records"), [])
        row = self.upload(patient, record("medicine", {}), raw)
        self.assertTrue(row["hasPhoto"])
        dose = self.upload(patient, record("medicine", dict(dose=0.5, unit="片")), raw)
        self.assertEqual(dose["data"]["dose"], 0.5)
        photo = "/records/" + row["id"] + "/photo"
        self.get(None, photo, 401)
        self.get(unrelated, photo, 403)
        self.get(other, photo, 403)
        response = self.get(doctor, photo)
        self.assertEqual(response.mimetype, "image/jpeg")
        with Image.open(io.BytesIO(response.data)) as image:
            self.assertEqual(image.size, (120, 80))
            self.assertFalse(image.getexif())
        self.assertNotIn(b"synthetic-private-caption", response.data)
        self.assertEqual(self.get(patient, photo).data, response.data)
        self.post(doctor, link + "/unbind")
        self.get(doctor, "/records?patientId=" + pid, 403)
        self.get(doctor, photo, 403)
        self.assertEqual(self.get(patient, photo).data, response.data)
        self.post(patient, "/records/" + row["id"] + "/delete")
        self.get(patient, photo, 404)
        events = [r[0] for r in self.execute("SELECT event FROM audit")]
        self.assertIn("read_photo", events)
        self.assertIn("unbind", events)

    def test_storage_does_not_expose_plaintext_and_account_removal_cascades(self):
        patient, doctor, link, _ = self.paired()
        self.post(doctor, "/qa", {"enabled": True})
        self.post(patient, link + "/questions", {"text": "模拟问题文本"})
        self.upload(patient, record("medicine", dict(name="模拟药品名称"), note="模拟备注"), example_photo())
        self.assertNotIn("示例患者".encode(), self.execute("SELECT profile FROM users WHERE role='patient'")[0][0])
        self.assertNotIn("模拟问题文本".encode(), self.execute("SELECT question FROM questions")[0][0])
        payload, photo = self.execute("SELECT payload,photo FROM records")[0]
        self.assertNotIn("模拟药品名称".encode(), payload)
        self.assertNotIn("模拟备注".encode(), payload)
        self.assertFalse(photo.startswith(b"\xff\xd8"))
        self.post(doctor, "/account/delete")
        self.get(doctor, "/care", 401)
        self.assertEqual(len(self.get(patient, "/records")), 1)
        self.assertEqual(self.get(patient, "/care")["links"], [])
        self.assertFalse(self.execute("SELECT * FROM questions"))
        self.post(patient, "/account/delete")
        self.get(patient, "/records", 401)
        for table in ("users", "links", "questions", "records", "sessions"):
            self.assertFalse(self.execute("SELECT * FROM " + table))


if __name__ == "__main__":
    unittest.main()
