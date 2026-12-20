"""Exercise AnyService identity checks entirely inside the Flask test client."""
import base64
import os
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch

from cryptography.fernet import Fernet

from app import BASE, connect, create_app
from test_api import example_photo, record


def basic(password):
    return "Basic " + base64.b64encode(("xinan:" + password).encode()).decode()


CLOUD = {
    "HEALTH_AUTH": "anyservice",
    "WX_APPID": "wx0123456789abcdef",
    "TCB_ENV": "test-abc123",
    "TCB_SERVICE": "xinanhealth",
    "TCB_ORIGIN_PASSWORD": "test-only-" + "fictional-" * 4,
}
ALICE = "o" + "a" * 27
BOB = "o" + "b" * 27


def headers(openid=ALICE, token=None):
    result = {
        "X-AnyService-Authorization": basic(CLOUD["TCB_ORIGIN_PASSWORD"]),
        "X-AnyService-Name": CLOUD["TCB_SERVICE"],
        "X-WX-APPID": CLOUD["WX_APPID"],
        "X-WX-OPENID": openid,
        "X-WX-ENV": CLOUD["TCB_ENV"],
    }
    if token:
        result["X-Health-Session"] = token
    return result


class AnyServiceTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = str(Path(temp.name) / "test.sqlite3")
        self.key = Fernet.generate_key()
        env = patch.dict(os.environ, CLOUD)
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("WX_SECRET", None)
        exchange = Mock(side_effect=AssertionError("云登录不应调用微信 code 换取接口"))
        self.addCleanup(exchange.assert_not_called)
        app = create_app(self.path, self.key, exchange=exchange)
        app.testing = True
        self.client = app.test_client()

    def call(self, route, identity, body=None, status=200):
        response = self.client.open(BASE + route, headers=identity, json=body,
                                    method="GET" if body is None else "POST")
        self.assertEqual(response.status_code, status, (route, response.get_json(silent=True)))
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        if status >= 400:
            self.assertEqual(set(response.json), {"error"})
            self.assertTrue(response.json["error"])
        for private in (ALICE, BOB, CLOUD["TCB_ORIGIN_PASSWORD"], basic(CLOUD["TCB_ORIGIN_PASSWORD"])):
            self.assertNotIn(private, response.get_data(as_text=True))
        return response.json

    def login(self, openid=ALICE):
        result = self.call("/login", headers(openid), {})
        self.assertTrue(result["token"])
        return headers(openid, result["token"]), result["user"]

    def patient(self, openid=ALICE):
        identity, profile = self.login(openid)
        self.assertIsNone(profile)
        self.call("/register", identity, {"role": "patient", "name": "示例患者", "consent": True})
        return identity

    def test_startup_rejects_invalid_cloud_settings(self):
        for key, value in (
            ("HEALTH_AUTH", "unknown"), ("WX_APPID", "bad-id"), ("TCB_SERVICE", ""),
            ("TCB_ENV", ""), ("TCB_ORIGIN_PASSWORD", "short"), ("TCB_ORIGIN_PASSWORD", "非" * 32),
        ):
            with self.subTest(key=key), patch.dict(os.environ, {key: value}):
                with self.assertRaises(RuntimeError):
                    create_app(self.path, self.key)

    def test_public_health_and_mandatory_headers_on_login_and_reads(self):
        health = self.call("/health", {})
        self.assertTrue(health["ok"])
        self.assertTrue(health["wechatConfigured"])
        self.assertEqual(health["auth"], "anyservice")
        valid = self.patient()
        for key in headers():
            with self.subTest(missing=key):
                missing = dict(valid)
                del missing[key]
                self.call("/care", missing, status=403)
                del missing["X-Health-Session"]
                self.call("/login", missing, {}, 403)
        for key, wrong in (
            ("X-WX-APPID", "wxfedcba9876543210"),
            ("X-WX-FROM-APPID", "wxfedcba9876543210"),
            ("X-WX-OPENID", "invalid id"),
            ("X-WX-ENV", "test-other123"),
            ("X-AnyService-Name", "differentservice"),
            ("X-AnyService-Authorization", basic("fictional-wrong-password")),
        ):
            with self.subTest(changed=key):
                self.call("/login", {**headers(), key: wrong}, {}, 403)
                self.call("/care", {**valid, key: wrong}, status=403)
        self.assertEqual(self.call("/care", valid)["user"]["role"], "patient")

    def test_origin_prefix_variants_always_require_full_secret_and_identity(self):
        key = "X-AnyService-Authorization"
        normal = headers()[key]
        wrapped = {**headers(), key: "Basic " + normal}
        self.assertTrue(self.call("/login", wrapped, {})["token"])
        for wrong in ("", normal[6:], "Basic Basic " + normal, "Basic " + normal[:-1],
                      "Basic " + basic("fictional-wrong-password"), normal + ", " + normal):
            with self.subTest(invalid=wrong):
                self.call("/login", {**wrapped, key: wrong}, {}, 403)
        for identity in ("X-WX-APPID", "X-WX-ENV", "X-AnyService-Name", "X-WX-OPENID"):
            self.call("/login", {**wrapped, identity: ""}, {}, 403)

    def test_sessions_are_bound_to_the_cloud_user_and_revocable(self):
        alice = self.patient()
        bob = self.patient(BOB)
        self.call("/care", headers(), status=401)
        self.call("/care", {**headers(), "Authorization": "Bearer " + alice["X-Health-Session"]}, status=401)
        self.call("/care", headers(token="invalid"), status=401)
        self.call("/care", headers(BOB, alice["X-Health-Session"]), status=401)
        self.call("/logout", headers(ALICE, bob["X-Health-Session"]), {}, 401)
        first = self.call("/care", alice)["user"]
        second = self.call("/care", bob)["user"]
        self.assertNotEqual(first["id"], second["id"])
        renewed, profile = self.login()
        self.assertEqual(profile, first)
        self.call("/care", alice, status=401)
        self.call("/logout", renewed, {})
        self.call("/care", renewed, status=401)
        self.assertEqual(self.call("/care", bob)["user"], second)
        with closing(connect(self.path)) as db, db:
            db.execute("UPDATE sessions SET expires=0")
        self.call("/care", bob, status=401)

    def test_login_limit_is_per_identity_and_resets_after_expiry(self):
        self.login()
        # Put the synthetic user's rate bucket at its limit without issuing 150 logins.
        with closing(connect(self.path)) as db, db:
            db.execute("UPDATE rate SET count=150 WHERE bucket LIKE 'login:%'")
        self.call("/login", headers(), {}, 429)
        self.login(BOB)
        with closing(connect(self.path)) as db, db:
            db.execute("UPDATE rate SET until=0")
        self.login()

    def test_cloud_basics_and_weight_are_private_after_unbind(self):
        patient = self.patient()
        user = self.call("/care", patient)["user"]
        basics = {"height": 170.5, "birthYear": 1977, "sex": "女"}
        self.assertEqual(self.call("/basics", patient, basics), basics)
        self.call("/basics", headers(BOB, patient["X-Health-Session"]), status=401)
        weight = self.call("/records", patient, record("weight", {"weight": 62.3}))
        patient, logged_in = self.login()
        self.assertEqual(logged_in, user)
        self.assertEqual(self.call("/basics", patient), basics)
        doctor, _ = self.login(BOB)
        profile = self.call("/register", doctor, dict(role="doctor", name="示例医生", clinic="测试医院", consent=True))
        with closing(connect(self.path)) as db, db:
            db.execute("UPDATE users SET verified=1 WHERE id=?", (profile["id"],))
        self.call("/links", patient, dict(code=profile["code"], doctorId=profile["id"], consent=True))
        suffix = "?patientId=" + user["id"]
        self.call("/basics" + suffix, doctor, status=403)
        pending = self.call("/care", doctor)["links"][0]
        self.assertEqual(pending["patient"], user)
        link = "/links/" + pending["id"]
        self.call(link + "/approve", doctor, {})
        self.assertEqual(self.call("/basics" + suffix, doctor), basics)
        self.assertEqual(self.call("/records" + suffix, doctor), [weight])
        self.call(link + "/unbind", doctor, {})
        self.call("/basics" + suffix, doctor, status=403)
        self.call("/records" + suffix, doctor, status=403)
        self.assertEqual(self.call("/basics", patient, {}), {})

    def test_lookup_limit_survives_session_refresh_and_is_per_account(self):
        alice, bob = self.patient(), self.patient(BOB)
        for _ in range(20):
            self.call("/doctors/123456", alice, status=404)
        refreshed, _ = self.login()
        self.call("/doctors/123456", refreshed, status=429)
        self.call("/doctors/123456", bob, status=404)
        self.assertEqual(self.call("/records", refreshed), [])

    def test_photo_limit_is_separate_from_other_operations(self):
        alice, bob = self.patient(), self.patient(BOB)
        part = dict(uploadId="1" * 32, index=0, total=1,
                    chunk=base64.b64encode(example_photo()).decode())
        for _ in range(60):
            self.assertTrue(self.call("/photo-parts", alice, part)["ok"])
        refreshed, _ = self.login()
        self.call("/photo-parts", refreshed, part, 429)
        self.assertTrue(self.call("/photo-parts", bob, part)["ok"])
        self.call("/doctors/123456", refreshed, status=404)
        self.assertEqual(self.call("/records", refreshed), [])


if __name__ == "__main__":
    unittest.main()
