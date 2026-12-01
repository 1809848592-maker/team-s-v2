import importlib.util
from pathlib import Path
import tempfile
import socket
import ssl
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

path = Path(__file__).with_name("lan_https.py")
spec = importlib.util.spec_from_file_location("lan_https", path)
lan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lan)


class LanHttpsTest(unittest.TestCase):
    def test_rejects_nonprivate_addresses_before_binding(self):
        for ip in ("127.0.0.1", "8.8.8.8", "169.254.1.1", "::1"):
            with self.subTest(ip=ip), self.assertRaises(ValueError):
                lan.address(ip)

    def test_source_rejects_wrong_project_or_volume(self):
        source = {"Config": {"Labels": {"com.docker.compose.project": "other"}, "Env": []},
                  "State": {"Running": True}, "NetworkSettings": {"Networks": {lan.NETWORK: {}}},
                  "Mounts": [], "Image": "sha256:test"}
        with patch.object(lan, "docker_json", return_value=[source]):
            with self.assertRaises(ValueError): lan.source_config()
        source["Config"]["Labels"]["com.docker.compose.project"] = "teams-handoff"
        source["Mounts"] = [{"Type": "volume", "Destination": "/app/storage", "Name": "another-volume"}]
        with patch.object(lan, "docker_json", return_value=[source]):
            with self.assertRaises(ValueError): lan.source_config()

    def test_start_uses_nonroot_tls_without_forwarded_headers_or_secret_arguments(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(lan, "STATE", Path(directory)):
            calls = []
            def fake_run(*args, **_kwargs):
                calls.append(args)
                if args[:2] == ("docker", "create"):
                    env = Path(args[args.index("--env-file") + 1]).read_text()
                    self.assertIn("SESSION_COOKIE_SECURE=true\n", env)
                    self.assertIn("MCP_ALLOWED_ORIGINS=https://192.168.1.3:8443\n", env)
                    self.assertIn("DEEPSEEK_API_KEY=example-secret\n", env)
                return ""
            with patch.object(lan, "address", return_value="192.168.1.3"), \
                 patch.object(lan, "source_config", return_value=("sha256:image", "volume", {"DEEPSEEK_API_KEY": "example-secret"})), \
                 patch.object(lan, "certificates"), patch.object(lan, "run", side_effect=fake_run), \
                 patch.object(lan.subprocess, "run", return_value=SimpleNamespace(returncode=1)):
                lan.start("192.168.1.3", 8443)
            create = calls[0]
            self.assertIn("10001:10001", create)
            self.assertIn("--no-proxy-headers", create)
            self.assertNotIn("example-secret", " ".join(create))
            self.assertEqual(list(lan.STATE.glob("env-*")), [])
    def test_certificates_use_same_ca_and_refresh_server_ip(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(lan, "STATE", Path(directory) / "private"):
            lan.certificates("192.168.1.2")
            ca = (lan.STATE / "ca.crt").read_bytes()
            self.assertEqual((lan.STATE.stat().st_mode & 0o777), 0o700)
            self.assertEqual(((lan.STATE / "ca.key").stat().st_mode & 0o777), 0o600)
            self.assertEqual(((lan.STATE / "server.key").stat().st_mode & 0o777), 0o444)
            lan.certificates("192.168.1.3")
            self.assertEqual((lan.STATE / "ca.crt").read_bytes(), ca)
            result = lan.run("openssl", "x509", "-in", str(lan.STATE / "server.crt"), "-noout", "-text", capture=True)
            self.assertIn("IP Address:192.168.1.3", result)
            self.assertNotIn("IP Address:192.168.1.2", result)
            lan.run("openssl", "verify", "-CAfile", str(lan.STATE / "ca.crt"), str(lan.STATE / "server.crt"))
            server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            server.load_cert_chain(lan.STATE / "server.crt", lan.STATE / "server.key")
            client = ssl.create_default_context(cafile=str(lan.STATE / "ca.crt"))
            client.verify_flags |= ssl.VERIFY_X509_STRICT
            left, right = socket.socketpair()
            errors = []
            def serve():
                try:
                    with server.wrap_socket(left, server_side=True) as conn: conn.recv(1)
                except Exception as error: errors.append(error)
            thread = threading.Thread(target=serve)
            thread.start()
            try:
                with client.wrap_socket(right, server_hostname="192.168.1.3") as conn: conn.send(b"x")
            finally:
                thread.join(timeout=5)
            self.assertFalse(errors)


if __name__ == "__main__":
    unittest.main()
