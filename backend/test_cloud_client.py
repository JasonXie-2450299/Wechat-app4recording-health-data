"""Run the production AnyService adapter against Flask on loopback only."""
import os
import secrets
import subprocess
import tempfile
import threading
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from cryptography.fernet import Fernet
from werkzeug.serving import make_server

from app import connect, create_app
from test_photos import large_photo


class CloudClientTest(unittest.TestCase):
    def test_anyservice_roundtrip(self):
        settings = {
            "HEALTH_AUTH": "anyservice",
            "WX_APPID": "wx0123456789abcdef",
            "WX_SECRET": "",
            "TCB_ENV": "test-abc123",
            "TCB_SERVICE": "xinanhealth",
            "TCB_ORIGIN_PASSWORD": secrets.token_urlsafe(32),
        }
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, settings):
            database = str(Path(temp) / "test.sqlite")
            image = Path(temp) / "sample.jpg"
            image.write_bytes(large_photo())
            app = create_app(database, Fernet.generate_key())
            with make_server("127.0.0.1", 0, app) as server:
                def run(*arguments):
                    result = subprocess.run(
                        ["node", "tests/cloud-roundtrip.js", str(server.server_port), *arguments],
                        cwd=Path(__file__).resolve().parents[1], capture_output=True, timeout=30,
                    )
                    self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))

                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    run("enroll-doctor")
                    with closing(connect(database)) as db, db:
                        doctor = db.execute("SELECT code,verified FROM users WHERE role='doctor'").fetchone()
                        self.assertEqual(doctor["verified"], 0)
                        db.execute("UPDATE users SET verified=1 WHERE role='doctor'")
                    run("exercise", doctor["code"], str(image))
                finally:
                    server.shutdown()
                    thread.join(timeout=3)
            with closing(connect(database)) as db:
                self.assertEqual(db.execute("SELECT count(*) FROM photo_parts").fetchone()[0], 0)
                self.assertEqual(db.execute("SELECT count(*) FROM records").fetchone()[0], 0)
                self.assertEqual(db.execute("SELECT count(*) FROM users WHERE role='patient'").fetchone()[0], 0)
