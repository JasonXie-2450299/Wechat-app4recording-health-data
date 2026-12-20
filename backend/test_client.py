"""Exercise the production JS adapter against a temporary loopback HTTP server."""
import contextlib
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from cryptography.fernet import Fernet
from werkzeug.serving import make_server

from app import BASE, connect, create_app


class MiniProgramClientTest(unittest.TestCase):
    def test_js_http_roundtrip(self):
        with tempfile.TemporaryDirectory() as temp:
            path = str(Path(temp) / "local.sqlite")
            app = create_app(path, Fernet.generate_key(), exchange=lambda code: code)
            client = app.test_client()
            token = client.post(BASE + "/login", json={"code": "doctor"}).json["token"]
            doc = client.post(BASE + "/register", headers={"Authorization": "Bearer " + token},
                              json=dict(name="演示医生", role="doctor", clinic="虚构医院", consent=True)).json
            with contextlib.closing(connect(path)) as db, db:
                db.execute("UPDATE users SET verified=1 WHERE id=?", (doc["id"],))
            with make_server("127.0.0.1", 0, app) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    root = Path(__file__).resolve().parents[1]
                    run = subprocess.run(["node", "tests/http-roundtrip.js", str(server.server_port), doc["code"]],
                                         cwd=root, capture_output=True, timeout=25)
                    self.assertEqual(run.returncode, 0, run.stderr.decode(errors="replace"))
                finally:
                    server.shutdown()
                    thread.join(timeout=3)
