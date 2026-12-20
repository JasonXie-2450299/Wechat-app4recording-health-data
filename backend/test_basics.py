"""Patient-only profile changes, private read access and time-stamped weight records."""
import json
from datetime import datetime

from cryptography.fernet import Fernet

from test_api import ApiCase, example_photo, record
from validation import CST


class PatientBasicsTest(ApiCase):
    def test_encrypted_basics_replace_and_clear_preserve_profile(self):
        patient, user = self.register("示例患者")
        cipher = Fernet(self.key)

        def encrypted_profile():
            return self.execute("SELECT profile FROM users WHERE id=?", user["id"])[0][0]

        original = json.loads(cipher.decrypt(encrypted_profile()))
        original["privateExtension"] = "保留其他已有字段"
        self.execute("UPDATE users SET profile=? WHERE id=?",
                     cipher.encrypt(json.dumps(original).encode()), user["id"])
        self.assertEqual(self.get(patient, "/basics"), {})
        values = dict(height=164.75, birthYear=1962, sex="女")
        self.assertEqual(self.post(patient, "/basics", values), values)
        self.assertEqual(self.get(patient, "/basics"), values)
        raw = encrypted_profile()
        self.assertNotIn(b"birthYear", raw)
        self.assertEqual(json.loads(cipher.decrypt(raw)), dict(original, basics=values))
        self.assertEqual(self.get(patient, "/care")["user"], user)
        login = self.post(None, "/login", {"code": "fake-id-示例患者"})
        self.assertEqual(login["user"], user)
        patient = login["token"]
        self.assertEqual(self.get(patient, "/basics"), values)
        for replacement in ({"height": 300}, {"birthYear": 1900}, {"birthYear": datetime.now(CST).year},
                            {"sex": "男"}, {}):
            self.assertEqual(self.post(patient, "/basics", replacement), replacement)
            self.assertEqual(self.get(patient, "/basics"), replacement)
        self.assertEqual(json.loads(cipher.decrypt(encrypted_profile())), original)
        self.assertEqual(self.get(patient, "/care")["user"], user)

    def test_profile_access_only_for_self_or_authorized_doctor(self):
        patient, user = self.register("甲患者")
        other, _ = self.register("乙患者")
        doctor, clinician = self.register("甲医生", doctor=True)
        unrelated, _ = self.register("乙医生", doctor=True)
        path = "/basics?patientId=" + user["id"]
        private = dict(height=180.5, birthYear=1982, sex="男")
        self.get(None, path, 401)
        self.post(None, "/basics", private, 401)
        self.post(patient, "/basics", private)
        self.get(other, path, 403)
        self.post(other, path, {}, 403)
        self.assertEqual(self.get(other, "/basics"), {})
        self.get(doctor, "/basics", 403)
        self.get(doctor, path, 403)
        link = self.apply(patient, clinician["code"])
        self.get(doctor, path, 403)
        self.assertEqual(self.get(doctor, "/care")["links"][0]["patient"], user)
        self.post(doctor, link + "/approve")
        self.assertEqual(self.get(doctor, path), private)
        self.get(unrelated, path, 403)
        self.post(doctor, path, {}, 403)
        self.post(doctor, "/basics", private, 403)
        self.assertEqual(self.get(doctor, link + "/questions")["link"]["patient"], user)
        self.assertEqual(self.get(doctor, "/care")["links"][0]["patient"], user)
        self.assertEqual(self.get(patient, path), private)
        self.post(patient, link + "/unbind")
        self.get(doctor, path, 403)
        self.assertEqual(self.get(patient, "/basics"), private)
        self.post(patient, "/account/delete")
        self.assertFalse(self.execute("SELECT profile FROM users WHERE id=?", user["id"]))

    def test_invalid_replacement_leaves_stored_information_unchanged(self):
        patient, _ = self.register("测试患者")
        original = {"height": 0.1, "sex": "女"}
        self.post(patient, "/basics", original)
        for bad in (
            [], "text", {"height": 0}, {"height": -1}, {"height": 300.1}, {"height": True},
            {"height": float("nan")}, {"height": float("inf")}, {"height": "160"},
            {"birthYear": 1899}, {"birthYear": datetime.now(CST).year + 1}, {"birthYear": 2000.0},
            {"birthYear": "2000"}, {"birthYear": False}, {"sex": None}, {"sex": "其他"},
            {"name": "改名", "height": 174}, {"weight": 60}, {"role": "doctor"},
        ):
            with self.subTest(data=bad):
                self.post(patient, "/basics", bad, 400)
        self.assertEqual(self.get(patient, "/basics"), original)

    def test_weight_history_is_separate_from_profile_and_follows_binding_access(self):
        patient, doctor, link, pid = self.paired()
        self.post(patient, "/basics", {"height": 169.2})
        data = record("weight", {"weight": 64.125}, note="晨起")
        saved = self.post(patient, "/records", data)
        self.assertEqual(saved, dict(data, id=saved["id"], hasPhoto=False))
        self.post(doctor, "/records", data, 403)
        path = "/records?patientId=" + pid
        self.assertEqual(self.get(doctor, path), [saved])
        self.assertEqual(self.get(patient, "/basics"), {"height": 169.2})
        self.post(patient, "/basics", {})
        self.assertEqual(self.get(doctor, "/basics?patientId=" + pid), {})
        self.assertEqual(self.get(doctor, path), [saved])
        self.post(doctor, link + "/unbind")
        self.get(doctor, path, 403)
        self.get(doctor, "/basics?patientId=" + pid, 403)
        self.assertEqual(self.get(patient, "/records"), [saved])

    def test_weight_bounds_and_shape(self):
        patient, _ = self.register("测试患者")
        for weight in (0.001, 1000):
            row = self.post(patient, "/records", record("weight", {"weight": weight}))
            self.assertEqual(row["data"], {"weight": weight})
        for bad in ({}, {"weight": 65, "unit": "kg"}, {"value": 65}, {"weight": 0}, {"weight": -1},
                    {"weight": 1000.01}, {"weight": True}, {"weight": "65"}, {"weight": None},
                    {"weight": float("inf")}, {"weight": float("nan")}):
            with self.subTest(data=bad):
                self.post(patient, "/records", record("weight", bad), 400)
        self.upload(patient, record("weight", {"weight": 62}), example_photo(), 400)
        self.assertEqual(len(self.get(patient, "/records")), 2)
