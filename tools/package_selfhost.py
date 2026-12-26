"""Package the tracked server sources and a prebuilt, exact Creative reader."""
import argparse
import gzip
import hashlib
import io
import re
import subprocess
import tarfile
from pathlib import Path


def package(repo, output):
    server = repo / "prototypes/private-publishing"
    desktop = repo / "prototypes/desktop-ai-worker"
    commit = subprocess.check_output(["git", "-C", repo, "rev-parse", "HEAD"], text=True).strip()
    tracked = set(subprocess.check_output(["git", "-C", repo, "ls-files"], text=True).splitlines())
    files = {"SOURCE": (commit+"\n").encode()}
    def add(root, path, prefix=""):
        name = prefix + path.relative_to(root).as_posix()
        if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
            raise ValueError(name)
        data = path.read_bytes()
        if re.search(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----|(?i:postgres(?:ql)?://[^@\s]+:[a-z0-9]{28,}@)", data):
            raise ValueError("Suspicious credentials: "+name)
        files[name] = data.replace(b"\r\n", b"\n")
    for name in sorted(tracked):
        if name in {"LICENSE","THIRD-PARTY-NOTICES.md","COPYING.md","SBOM.csv"} or name.startswith("licenses/"):
            add(repo, repo/name)
        if not name.startswith("prototypes/private-publishing/"):
            continue
        path = repo/name
        short = path.relative_to(server).as_posix()
        if re.fullmatch(r"api/\w+\.py|media_worker/(?!test_)\w+\.py|media_worker/runtime-requirements\.lock|"
                        r"migrations/[\w-]+\.sql|(?:admin|hosted)-web/[\w.-]+\.(?:html|css|js)|"
                        r"visitor-web/(?:src/[\w/.-]+\.(?:tsx?|css)|package(?:-lock)?\.json|vite\.config\.ts|"
                        r"tsconfig\.json|index\.html|public/assets/THIRD-PARTY-0\.8\.4\.txt)|"
                        r"\.dockerignore|requirements\.lock|deploy/(?:staging\.py|media-worker-grants\.sql|Dockerfile\.media-worker(?:\.dockerignore)?)",short):
            add(server,path)
    for name in sorted(tracked):
        if re.fullmatch(r"prototypes/desktop-ai-worker/(?:package(?:-lock)?\.json|build-reader\.mjs|ui/(?:styles\.css|studio/(?:rows\.ts|studio\.css|tokens\.css)|creative/(?:visitor|Renderer|Layout|Blog|PageManager|types|renderer|blog|layout)\.(?:tsx?|css)))", name):
            add(desktop,repo/name,"reader-source/")
    tools = Path(__file__).resolve().parents[1] / "prototypes/private-publishing"
    for name in ("frayo","SELF-HOSTED-ZH.md","deploy/selfhost_runtime.py","deploy/selfhost_recovery.py",
                 "deploy/selfhost_probe.py","deploy/compose.selfhost.yaml","deploy/Dockerfile.selfhost",
                 "deploy/Dockerfile.selfhost.dockerignore","deploy/nginx.selfhost.conf"):
        add(tools,tools/name)
    reader=desktop/"server-reader"
    add(desktop,reader/"index.html")
    assets=re.findall(rb'\./assets/([\w-]+\.(?:js|css))', files["server-reader/index.html"])
    if len(assets)!=2:
        raise ValueError("Rebuild the server reader")
    for name in assets:
        add(desktop,reader/"assets"/name.decode())
    for expected in ("admin-web/index.html","visitor-web/package-lock.json","api/main.py","media_worker/__main__.py",
                     "migrations/019_desktop_cancel_intent.sql","LICENSE","deploy/media-worker-grants.sql"):
        assert expected in files,expected
    files["SHA256SUMS"]="".join(hashlib.sha256(data).hexdigest()+"  "+name+"\n"
                                for name,data in sorted(files.items())).encode()
    with output.open("xb") as stream, gzip.GzipFile(filename="",fileobj=stream,mode="wb",mtime=0) as gz:
        with tarfile.open(fileobj=gz,mode="w") as tar:
            for name,data in sorted(files.items()):
                info=tarfile.TarInfo("frayo-v5/"+name)
                info.mode=0o755 if name=="frayo" else 0o644
                info.size=len(data)
                tar.addfile(info,io.BytesIO(data))
    print(commit, len(files), hashlib.sha256(output.read_bytes()).hexdigest())


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("repo",type=Path)
    p.add_argument("output",type=Path)
    args=p.parse_args()
    package(args.repo.resolve(),args.output)
