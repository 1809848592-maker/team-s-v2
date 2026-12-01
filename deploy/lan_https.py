"""Opt-in HTTPS listener for the existing teams-handoff instance.

The separate container has no worker and never runs database migrations.
Its local CA must be explicitly trusted by each client before use.
"""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / ".tools" / "lan-https"
SOURCE = "teams-handoff-web-1"
NAME = "teams-handoff-lan-https"
NETWORK = "teams-handoff_default"
NETWORKS = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
ENV_KEYS = frozenset({
    "DATABASE_URL", "STATIC_DIR", "STORAGE_DIR", "SESSION_TTL_SECONDS", "PLATFORM_ADMIN_USER_IDS",
    "UPLOAD_MAX_BYTES", "WORKER_POLL_SECONDS", "REVIEW_JOB_TIMEOUT_SECONDS",
    "REVIEW_JOB_LEASE_GRACE_SECONDS", "REVIEW_JOB_MAX_ATTEMPTS", "REVIEW_JOB_RETRY_DELAY_SECONDS",
    "REVIEW_RETURN_LIMIT", "BOTTLENECK_RETURN_DAYS", "DEEPSEEK_API_KEY", "LLM_ENABLE_LIVE_CALLS",
    "LLM_PROJECT_DAILY_REVIEWS", "LLM_PLATFORM_DAILY_REVIEWS", "LLM_PLATFORM_DAILY_TOKENS",
    "LLM_MAX_CALLS_PER_REVIEW",
})


def run(*args, capture=False):
    return subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                          stderr=subprocess.PIPE).stdout


def docker_json(*args):
    return json.loads(run("docker", *args, capture=True))


def address(value):
    ip = ipaddress.ip_address(value)
    if not isinstance(ip, ipaddress.IPv4Address) or not any(ip in network for network in NETWORKS):
        raise ValueError("IP 必须是本机 RFC1918 内网 IPv4 地址")
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind((str(ip), 0))
    return str(ip)


def source_config():
    source = docker_json("inspect", SOURCE)[0]
    if (source["Config"].get("Labels") or {}).get("com.docker.compose.project") != "teams-handoff":
        raise ValueError("原网页容器不是预期的 teams-handoff 项目")
    if not source["State"].get("Running") or NETWORK not in source["NetworkSettings"]["Networks"]:
        raise ValueError("原网页服务或项目网络未运行")
    mounts = [m for m in source["Mounts"] if m.get("Type") == "volume" and m.get("Destination") == "/app/storage"]
    if len(mounts) != 1 or mounts[0]["Name"] != "teams-handoff_files_dev_data":
        raise ValueError("原文件卷与预期不一致")
    env = {}
    for entry in source["Config"]["Env"]:
        key, _, value = entry.partition("=")
        if key in ENV_KEYS:
            if "\n" in value or "\r" in value:
                raise ValueError("环境配置包含不支持的换行")
            env[key] = value
    if not env.get("DATABASE_URL") or env.get("STORAGE_DIR") != "/app/storage":
        raise ValueError("原服务缺少必要的数据库或文件配置")
    return source["Image"], mounts[0]["Name"], env


def certificates(ip):
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    STATE.chmod(0o700)
    ca_key, ca_cert = STATE / "ca.key", STATE / "ca.crt"
    if ca_key.exists() != ca_cert.exists():
        raise ValueError("本地 CA 文件不完整，请先检查证书目录")
    old_umask = os.umask(0o077)
    try:
        if not ca_key.exists():
            with tempfile.TemporaryDirectory(dir=STATE) as temp:
                config = Path(temp) / "ca.cnf"
                config.write_text("[req]\ndistinguished_name=dn\nx509_extensions=ca_ext\n[dn]\n"
                                  "[ca_ext]\nbasicConstraints=critical,CA:TRUE,pathlen:0\n"
                                  "keyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n"
                                  "authorityKeyIdentifier=keyid:always\n")
                run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365",
                    "-config", str(config), "-subj", "/CN=Team.s local network CA", "-keyout", str(ca_key), "-out", str(ca_cert))
        ca_key.chmod(0o600)
        with tempfile.TemporaryDirectory(dir=STATE) as temp:
            folder = Path(temp)
            key, csr, cert, ext = (folder / name for name in ("server.key", "server.csr", "server.crt", "extensions"))
            ext.write_text(f"subjectAltName=IP:{ip}\nbasicConstraints=critical,CA:FALSE\n"
                           "keyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n"
                           "subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n")
            run("openssl", "req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=Team.s LAN",
                "-keyout", str(key), "-out", str(csr))
            run("openssl", "x509", "-req", "-in", str(csr), "-CA", str(ca_cert), "-CAkey", str(ca_key),
                "-CAcreateserial", "-out", str(cert), "-days", "90", "-sha256", "-extfile", str(ext))
            # A non-root container can read the individual bind mounts. Other host users
            # cannot traverse the private parent directory.
            key.chmod(0o444); cert.chmod(0o444)
            os.replace(key, STATE / "server.key"); os.replace(cert, STATE / "server.crt")
    finally:
        os.umask(old_umask)


def start(ip, port):
    ip = address(ip)
    if not 1024 <= port <= 65535:
        raise ValueError("端口必须在 1024 至 65535 之间")
    image, volume, env = source_config()
    existing = subprocess.run(["docker", "inspect", NAME], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if existing.returncode == 0:
        raise ValueError("局域网容器已存在，请先 stop")
    certificates(ip)
    env.update({"SESSION_COOKIE_SECURE": "true", "MCP_ALLOWED_HOSTS": f"{ip}:{port}",
                "MCP_ALLOWED_ORIGINS": f"https://{ip}:{port}"})
    fd, env_file = tempfile.mkstemp(prefix="env-", dir=STATE, text=True)
    created = False
    try:
        with os.fdopen(fd, "w") as handle:
            for key, value in env.items():
                handle.write(f"{key}={value}\n")
        run("docker", "create", "--name", NAME, "--label", "teams.lan.owner=teams-handoff",
            "--network", NETWORK, "--user", "10001:10001", "--env-file", env_file,
            "--mount", f"type=volume,src={volume},dst=/app/storage",
            "--mount", f"type=bind,src={STATE / 'server.key'},dst=/run/teams-lan.key,readonly",
            "--mount", f"type=bind,src={STATE / 'server.crt'},dst=/run/teams-lan.crt,readonly",
            "-p", f"{ip}:{port}:8443", "--entrypoint", "python", image,
            "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8443", "--no-proxy-headers",
            "--ssl-keyfile", "/run/teams-lan.key", "--ssl-certfile", "/run/teams-lan.crt")
        created = True
        run("docker", "start", NAME)
    except Exception:
        if created:
            subprocess.run(["docker", "rm", "-f", NAME], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        raise
    finally:
        Path(env_file).unlink(missing_ok=True)
    print(f"已启动 https://{ip}:{port}；各设备必须先自行信任本地 CA：{STATE / 'ca.crt'}")
    print("请验证访问；关闭：python3 deploy/lan_https.py stop")


def stop():
    result = subprocess.run(["docker", "inspect", NAME], capture_output=True, text=True)
    if result.returncode:
        print("局域网服务未运行。")
        return
    item = json.loads(result.stdout)[0]
    if (item["Config"].get("Labels") or {}).get("teams.lan.owner") != "teams-handoff":
        raise ValueError("同名容器不属于本工具，拒绝删除")
    run("docker", "rm", "-f", NAME)
    print("局域网服务已关闭；原本机服务、数据和证书保留。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    launch = commands.add_parser("start")
    launch.add_argument("--ip", required=True)
    launch.add_argument("--port", type=int, default=8443)
    commands.add_parser("stop")
    args = parser.parse_args()
    try:
        start(args.ip, args.port) if args.action == "start" else stop()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        print(f"操作失败：{error if isinstance(error, ValueError) else '请检查 Docker、证书、IP 和端口。'}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
