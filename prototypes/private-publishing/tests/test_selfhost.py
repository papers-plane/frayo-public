"""Run from private-publishing with python -m unittest discover -s tests -p test_selfhost.py."""
import io
import json
import runpy
import socket
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from deploy import selfhost_recovery as recovery
from deploy import selfhost_runtime as runtime


class SelfHostTest(unittest.TestCase):
    def test_prepare_does_not_rotate_credentials(self):
        with tempfile.TemporaryDirectory() as root:
            state = Path(root) / "demo"
            with patch("pathlib.Path.as_posix", return_value="/tmp/demo"):
                runtime.prepare(state, 19082)
                before = (state / ".env").read_bytes()
                with self.assertRaises(FileExistsError):
                    runtime.prepare(state, 19082)
            self.assertEqual((state / ".env").read_bytes(), before)
            identities = json.loads((state / "s3.json").read_bytes())["identities"]
            self.assertEqual(identities[1]["actions"], [f"Read:{runtime.BUCKET}"])
            self.assertNotEqual(identities[0]["credentials"], identities[1]["credentials"])

    def test_conflict_does_not_create_state(self):
        entry = runpy.run_path(str(runtime.DEPLOY.parent / "frayo"))
        check = entry["preflight"]
        with tempfile.TemporaryDirectory() as root, socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            sock.listen()
            target = Path(root) / "new"
            def lookup(_docker, *args):
                return root if args[0] == "info" else ""
            with patch.dict(check.__globals__, docker_output=lookup, volume_names=lambda _: set()), \
                 patch("platform.freedesktop_os_release",return_value={"PRETTY_NAME":"fixture"}), \
                 redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(ValueError, "冲突"):
                    check("docker", "project", target, sock.getsockname()[1], False)
                self.assertFalse(target.exists())

    def test_corrupt_cold_backup_refused(self):
        with tempfile.TemporaryDirectory() as root:
            archive = Path(root)
            for name in recovery.BACKUP_FILES:
                source = runtime.DEPLOY / name
                (archive / name).write_bytes(source.read_bytes() if name in recovery.DEPLOY_FILES else b"fixture")
            metadata = {"schema":1, "images":{s:"sha256:"+"a"*64 for s in recovery.SERVICES},
                        "sha256":{f:recovery.sha256(archive/f) for f in recovery.BACKUP_FILES}}
            (archive / "backup.json").write_text(json.dumps(metadata))
            self.assertEqual(recovery.read_backup(archive),metadata)
            (archive / "database.tar.gz").write_bytes(b"corrupt")
            with self.assertRaisesRegex(ValueError,"checksum"):
                recovery.read_backup(archive)

    def test_prepare_denies_unsafe_state_path(self):
        with self.assertRaisesRegex(ValueError,"特殊字符"):
            runtime.prepare(Path("/no such folder"),19082)

    def test_private_pair_cannot_overlap(self):
        first, second = "10.233.71.0/28", "10.233.71.16/28"
        overlay = json.loads(runtime.network_override([first, second], ["172.17.0.0/16", "fd00::/64"]))
        self.assertEqual(overlay["networks"]["ingress"]["ipam"]["config"], [{"subnet":second}])
        for bad in (first, "10.233.71.0/24", "127.0.0.0/24", "8.8.8.0/24",
                    "192.168.1.0/24", "10.233.71.16/29", "10.233.71.17/28"):
            with self.assertRaises(ValueError):
                runtime.network_override([first, bad], ["192.168.0.0/16"])

    def test_restore_keeps_override_when_project_has_no_networks(self):
        project = "frayo-v5-rescue"
        images = {s:"sha256:"+"a"*64 for s in recovery.SERVICES}
        overlay = runtime.network_override(["10.233.71.32/28", "10.233.71.48/28"], [])
        with tempfile.TemporaryDirectory() as root:
            archive = Path(root) / "copy"
            state = Path(root) / "rescue"
            with patch("pathlib.Path.as_posix", return_value="/tmp/demo"):
                runtime.prepare(archive, 19082)
            volumes = {f"{project}_{name}" for name in recovery.VOLUMES}
            with (patch.object(recovery, "read_backup", return_value={"images":images,"sourceProject":"source"}),
                  patch.object(recovery, "docker_output", return_value=""),
                  patch.object(recovery, "volume_names", side_effect=[set(), volumes]),
                  patch.object(recovery, "volume_archive"),
                  patch.object(recovery, "inspect_containers", return_value={s:(i,) for s,i in images.items()}),
                  patch("subprocess.run") as run):
                recovery.restore("docker", state, project, archive, "19083", overlay)
            self.assertEqual((state / "networks.json").read_text(), overlay)
            commands = [call.args[0] for call in run.call_args_list if "compose" in call.args[0]]
            self.assertTrue(commands)
            for cmd in commands:
                self.assertIn(str(state / "networks.json"),cmd)
                self.assertIn(str(state / "restore-images.json"),cmd)
            self.assertFalse((state / "restore-in-progress").exists())
