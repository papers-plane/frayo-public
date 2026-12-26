"""Cold backup and fresh-volume recovery for isolated Linux FRAYO QA projects."""
import hashlib
import json
import os
import re
import subprocess

from deploy.selfhost_runtime import (
    DEPLOY, REQUIRED_VARS, compose_runner, start_existing, write_identities,
    write_private,
)


SERVICES = ("postgres", "seaweed", "api", "media-worker")
VOLUMES = ("database", "objects", "media-derived")
DEPLOY_FILES = ("compose.selfhost.yaml", "selfhost_probe.py")
BACKUP_FILES = (".env", "s3.json", *DEPLOY_FILES, "images.tar",
                *(name + ".tar.gz" for name in VOLUMES))


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def read_backup(archive):
    for item in (*BACKUP_FILES, "backup.json"):
        if (archive / item).is_symlink() or not (archive / item).is_file():
            raise ValueError(f"Missing or linked backup entry: {item}")
    metadata = json.loads((archive / "backup.json").read_text(encoding="utf-8"))
    if metadata["schema"] != 1 or set(metadata["sha256"]) != set(BACKUP_FILES):
        raise ValueError("Unknown or incomplete QA backup format")
    images = metadata["images"]
    if set(images) != set(SERVICES) or any(not re.fullmatch(r"sha256:[a-f0-9]{64}", image)
                                          for image in images.values()):
        raise ValueError("Backup must record one immutable image ID per QA service")
    for name in BACKUP_FILES:
        if sha256(archive / name) != metadata["sha256"][name]:
            raise ValueError(f"Backup checksum mismatch: {name}")
    for name in DEPLOY_FILES:
        if sha256(DEPLOY / name) != metadata["sha256"][name]:
            raise ValueError(f"Use the matching source checkout to recover the backup: {name}")
    return metadata


def docker_output(docker, *arguments):
    return subprocess.check_output([docker, *arguments], text=True).strip()


def inspect_containers(compose, docker):
    containers = {}
    for service in SERVICES:
        ids = compose("ps", "--all", "--quiet", service, capture_output=True).stdout.split()
        if len(ids) != 1:
            raise ValueError(f"Expected one container for QA service {service}")
        value = docker_output(docker, "container", "inspect", "--format",
                              "{{.Image}} {{.State.Status}} {{.State.ExitCode}}", ids[0])
        image, status, exit_code = value.split()
        containers[service] = image, status, int(exit_code)
    return containers


def volume_names(docker):
    return set(docker_output(docker, "volume", "ls", "--format", "{{.Name}}").splitlines())


def volume_archive(docker, image, volume, path, restore=False):
    mount = f"type=volume,source={volume},target=/data,volume-nocopy"
    command = [docker, "run", "--rm", "--network", "none", "--read-only",
               "--security-opt", "no-new-privileges", "--entrypoint", "tar"]
    if restore:
        with path.open("rb") as file:
            subprocess.run([*command, "-i", "--mount", mount, image,
                            "--keep-old-files", "--numeric-owner", "-C", "/data", "-xzpf", "-"],
                           stdin=file, check=True)
    else:
        with open(path, "xb", opener=lambda filename, flags: os.open(filename, flags, 0o600)) as file:
            subprocess.run([*command, "--mount", mount + ",readonly", image,
                            "--numeric-owner", "-C", "/data", "-czf", "-", "."],
                           stdout=file, check=True)


def backup(docker, state, project, archive, source_commit):
    compose = compose_runner(state, project, docker)
    containers = inspect_containers(compose, docker)
    images = {service: data[0] for service, data in containers.items()}
    if not {f"{project}_{name}" for name in VOLUMES}.issubset(volume_names(docker)):
        raise ValueError("A source QA volume is missing")
    archive.mkdir(mode=0o700)
    # Export the exact running images. Local tags may have changed after deployment.
    with open(archive / "images.tar", "xb",
              opener=lambda filename, flags: os.open(filename, flags, 0o600)) as file:
        subprocess.run([docker, "image", "save", *sorted(set(images.values()))], stdout=file, check=True)
    print(f"Stopping {project} for the cold backup. Use ./frayo start to resume it.")
    compose("stop", "--timeout", "60")
    for service, (image, status, exit_code) in inspect_containers(compose, docker).items():
        if image != images[service] or status != "exited" or exit_code == 137:
            raise ValueError(f"QA service failed to shut down cleanly: {service}")
    for name in VOLUMES:
        volume_archive(docker, images["postgres"], f"{project}_{name}", archive / f"{name}.tar.gz")
    for name in (".env", "s3.json"):
        write_private(archive / name, (state / name).read_text(encoding="utf-8"))
    for name in DEPLOY_FILES:
        target = archive / name
        target.write_bytes((DEPLOY / name).read_bytes())
        target.chmod(0o600)
    metadata = {
        "schema": 1,
        "sourceProject": project,
        "sourceCommit": source_commit,
        "images": images,
        "sha256": {name: sha256(archive / name) for name in BACKUP_FILES},
    }
    write_private(archive / "backup.json.partial", json.dumps(metadata, indent=2) + "\n")
    (archive / "backup.json.partial").rename(archive / "backup.json")


def restore(docker, state, project, archive, port, networks=None):
    metadata = read_backup(archive)
    values = dict(line.split("=", 1) for line in (archive / ".env").read_text(encoding="utf-8").splitlines())
    if port == values["QA_PORT"]:
        raise ValueError("Choose a different port for the recovered QA project")
    if any(not re.fullmatch(r"[0-9a-f]{48}", values.get(name, "")) for name in (*REQUIRED_VARS, "QA_SETUP_CODE")):
        raise ValueError("Backup contains invalid QA credentials")
    dsn = f"postgresql://frayo_media_worker:{values['QA_WORKER_PASSWORD']}@postgres/frayo_proto_staging"
    if values.get("QA_WORKER_DSN") != dsn or set(values) != {
        *REQUIRED_VARS, "QA_SETUP_CODE", "QA_PORT", "QA_WORKER_DSN", "QA_IDENTITIES_FILE"
    }:
        raise ValueError("Unexpected backup configuration")
    volumes = {f"{project}_{name}" for name in VOLUMES}
    containers = docker_output(docker, "container", "ls", "--all", "--quiet", "--filter",
                               f"label=com.docker.compose.project={project}")
    existing_networks = docker_output(docker, "network", "ls", "--quiet", "--filter",
                             f"label=com.docker.compose.project={project}")
    if state.exists() or project == metadata["sourceProject"] or containers or existing_networks or volumes & volume_names(docker):
        raise ValueError("Recovery requires a new QA instance and fresh resources")
    state.mkdir(mode=0o700, parents=True)
    marker = state / "restore-in-progress"
    write_private(marker, "Restore and persisted probes have not completed.\n")
    if networks:
        write_private(state / "networks.json", networks)
    values.update(QA_PORT=port, QA_IDENTITIES_FILE=state / "s3.json")
    write_private(state / ".env", "".join(f"{name}={value}\n" for name, value in values.items()))
    write_identities(state, (archive / "s3.json").read_text(encoding="utf-8"))
    subprocess.run([docker, "image", "load", "--input", str(archive / "images.tar")], check=True)
    services = {}
    for service, image in metadata["images"].items():
        tag = f"{project}-transport-{service}:{image.removeprefix('sha256:')}"
        subprocess.run([docker, "image", "tag", image, tag], check=True)
        services[service] = {"image": tag, "pull_policy": "never"}
    write_private(state / "restore-images.json", json.dumps({"services": services}))
    compose = compose_runner(state, project, docker)
    compose("create", "--no-build", "--pull", "never")
    deployed = {service: data[0] for service, data in inspect_containers(compose, docker).items()}
    if deployed != metadata["images"] or not volumes.issubset(volume_names(docker)):
        raise ValueError("Recovered project does not use the backed-up images and fresh volumes")
    for name in VOLUMES:
        volume_archive(docker, deployed["postgres"], f"{project}_{name}", archive / f"{name}.tar.gz", restore=True)
    try:
        start_existing(compose)
        compose("exec", "-T", "api", "python", "-m", "selfhost_probe", "api-health")
        compose("exec", "-T", "media-worker", "python", "-m", "selfhost_probe", "worker-health")
    except subprocess.CalledProcessError:
        compose("stop", "--timeout", "60", capture_output=True, check=False)
        raise
    marker.unlink()
