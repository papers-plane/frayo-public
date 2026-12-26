"""Provision and verify a local single-user FRAYO Compose project based on Round 02."""
import json
from ipaddress import IPv4Network
import os
import secrets
import re
import shutil
import subprocess
from pathlib import Path


DEPLOY = Path(__file__).resolve().parent
STATE = Path.home() / ".local/share/frayo"
BUCKET = "frayo-proto-round02"
REQUIRED_VARS = ("QA_PG_PASSWORD", "QA_APP_PASSWORD", "QA_WORKER_PASSWORD",
                 "QA_API_ACCESS", "QA_API_SECRET", "QA_WORKER_ACCESS", "QA_WORKER_SECRET")


def prepare(state, port):
    if not re.fullmatch(r"/[\w./-]+", state.as_posix()):
        raise ValueError("请使用路径不含空格或特殊字符的专用安装账户。")
    credentials = {name: secrets.token_hex(24) for name in REQUIRED_VARS}
    credentials.update(
        QA_PORT=str(port),
        QA_SETUP_CODE=secrets.token_hex(24),
        QA_IDENTITIES_FILE=str((state / "s3.json").resolve()).replace("\\", "/"),
        QA_WORKER_DSN=("postgresql://frayo_media_worker:" + credentials["QA_WORKER_PASSWORD"]
                       + "@postgres/frayo_proto_staging"),
    )
    state.mkdir(mode=0o700, parents=True, exist_ok=False)
    identities = [
        {"name": identity.lower(), "credentials": [
            {"accessKey": credentials[f"QA_{identity}_ACCESS"],
             "secretKey": credentials[f"QA_{identity}_SECRET"]}],
         "actions": [f"{action}:{BUCKET}" for action in actions]}
        for identity, actions in (
            ("API", ("Read", "Write", "List")),
            ("WORKER", ("Read",)),
        )
    ]
    write_identities(state, json.dumps({"identities": identities}))
    write_private(state / ".env", "".join(f"{name}={value}\n" for name, value in credentials.items()))


def write_private(path, content):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as file:
        file.write(content)


def write_identities(state, content):
    path = state / "s3.json"
    write_private(path, content)
    # The parent directory is private. The capability-restricted SeaweedFS container
    # mounts just this file and needs its own UID to be able to read it.
    path.chmod(0o644)


def local_docker():
    docker = shutil.which("docker")
    if not docker:
        raise SystemExit("Docker CLI unavailable. Use prepare or run this on a local Docker QA host.")
    if os.environ.get("DOCKER_HOST"):
        raise SystemExit("Use a local Docker context without DOCKER_HOST overrides.")
    context = subprocess.check_output([docker, "context", "show"], text=True).strip()
    result = subprocess.run([docker, "context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"],
                            check=True, capture_output=True, text=True)
    if not result.stdout.strip().startswith(("npipe://", "unix://")):
        raise SystemExit("This QA command requires a local Docker socket.")
    server = subprocess.run([docker, "info", "--format", "{{.ServerVersion}}"], check=True,
                            capture_output=True, text=True)
    print(f"Docker Engine {server.stdout.strip()}")
    if int(server.stdout.strip().split(".")[0]) < 28:
        print("注意：Docker < 28 的本机映射在同一二层网络存在暴露风险。请在隔离环境验证，生产需升级。")
    return docker


def network_override(subnets, occupied):
    """Return a Compose overlay for a private, disjoint pair of bridge networks."""
    allowed = tuple(map(IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
    result = {}
    blocked = [IPv4Network(n) for n in occupied if n and ":" not in n]
    for name, raw in zip(("backend", "ingress"), subnets, strict=True):
        network = IPv4Network(raw)
        if network.prefixlen > 28 or not any(network.subnet_of(scope) for scope in allowed):
            raise ValueError("子网必须是私用 IPv4 网段，至少包含 16 个地址。")
        if any(network.overlaps(other) for other in blocked):
            raise ValueError("子网与已有网络或另一指定网段重叠。")
        blocked.append(network)
        result[name] = {"ipam": {"config": [{"subnet": str(network)}]}}
    return json.dumps({"networks": result})


def compose_runner(state, project, docker=None):
    docker = docker or local_docker()
    environment = {key: value for key, value in os.environ.items()
                   if not key.startswith(("QA_", "COMPOSE_", "FRAYO_"))}
    command = [docker, "compose", "--project-name", project, "--env-file", str(state / ".env"),
               "-f", str(DEPLOY / "compose.selfhost.yaml")]
    if (state / "networks.json").is_file():
        command.extend(("-f", str(state / "networks.json")))
    override = state / "restore-images.json"
    if override.is_file():
        command.extend(("-f", str(override)))

    def compose(*args, extra_env=None, check=True, **kwargs):
        return subprocess.run([*command, *args], check=check, env={**environment, **(extra_env or {})},
                              text=True, **kwargs)

    return compose


def provision(compose, values):
    compose("config", "--quiet")
    compose("build", "api", "media-worker")
    compose("up", "-d", "--wait", "postgres", "seaweed")
    sql = f"""
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'frayo_app') THEN
        CREATE ROLE frayo_app LOGIN PASSWORD '{values['QA_APP_PASSWORD']}';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'frayo_media_worker') THEN
        CREATE ROLE frayo_media_worker LOGIN PASSWORD '{values['QA_WORKER_PASSWORD']}';
    END IF;
END
$$;
ALTER DATABASE frayo_proto_staging OWNER TO frayo_app;
REVOKE ALL ON DATABASE frayo_proto_staging FROM PUBLIC;
"""
    psql = ("exec", "-T", "postgres", "psql", "-U", "postgres", "-d", "frayo_proto_staging",
            "-v", "ON_ERROR_STOP=1")
    compose(*psql, input=sql)
    compose("run", "--rm", "--no-deps", "api", "migrate")
    owner_dsn = ("postgresql://frayo_app:" + values["QA_APP_PASSWORD"] + "@postgres/frayo_proto_staging")
    # Docker forwards the one-off owner DSN from this process environment.
    compose("run", "--rm", "--no-deps", "-e", "FRAYO_PROTO_DSN", "media-worker", "install-queue-schema",
            extra_env={"FRAYO_PROTO_DSN": owner_dsn})
    compose(*psql, input=(DEPLOY / "media-worker-grants.sql").read_text(encoding="utf-8"))
    compose("up", "-d", "--wait", "api", "media-worker")


def start_existing(compose):
    compose("start")
    # Compose v2 has --wait on up, with these options an existing container
    # keeps its image and configuration when the readiness checks run.
    compose("up", "-d", "--wait", "--no-recreate", "--no-build", "--pull", "never")
