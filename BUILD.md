# 独立构建与自托管

> 请在隔离环境测试自行构建的程序。禁止连接生产数据或安装到日用身份。

Windows 构建使用本目录的配置、资源和锁文件。默认开发配置保留原型版本，必须使用下列覆盖配置构建发行候选。安装器资源包括 legal 和 Worker。正式下载需同时提供 MPL 对应源码。

## Desktop · 0.9.0-alpha.8

本版独立安装身份为 com.frayo.ai098.qa。见[构建来源与声明](docs/alpha8.md)。Rust 测试需要 Python 3.12 和 CPU 测试依赖。请在新克隆中运行，勿复用个人环境。仅打包时可跳过从 python -m venv 到 cargo test 的测试准备及执行步骤。

在隔离的 Windows 11 x64 构建环境准备 Node 24、Rust stable MSVC、Visual Studio C++ 工具、Windows SDK 和 WebView2。进入 prototypes/desktop-ai-worker，运行以下 PowerShell 命令。不得在日用资料上执行验证安装。

```powershell
npm ci --maxsockets=3
npm test
npm run build
python ../../tools/check_versions.py --negative-test
python ../../tools/check_suites.py --negative-test
python ../../tools/check_windows_notices.py
python -m venv ../../.venv
../../.venv/Scripts/python.exe -m pip install -r worker/requirements-cpu.txt
$env:FRAYO_WORKER_PYTHON=(Resolve-Path ../../.venv/Scripts/python.exe).Path
cargo test --release --locked --manifest-path src-tauri/Cargo.toml
$env:CARGO_PROFILE_RELEASE_STRIP='symbols'
$prefixes = @((Resolve-Path ../..).Path, $HOME)
$env:CARGO_ENCODED_RUSTFLAGS = @($prefixes | ForEach-Object { "--remap-path-prefix=$_=/source"; "--remap-path-prefix=$($_.Replace('\','/'))=/source" }) -join [char]31
npm run tauri -- build --ci --bundles nsis --config src-tauri/tauri.ai09.conf.json -- --locked
```

NSIS 输出在默认 Cargo target 的 release/bundle/nsis。正式发布前还需构建路径脱敏和二进制复审。Python、模型与 AI 加速运行时独立准备。主题预览按 [Developer Kit](prototypes/theme-developer-kit/README.md) 先生成合成图片。

## Gallery 与服务端检查

进入 prototypes/private-publishing/visitor-web，运行 npm ci、npm run build。另运行 npm test 需要本机 Chrome 或 Edge。部署时保留 /gallery/assets/THIRD-PARTY-0.8.4.txt。进入 prototypes/private-publishing，使用全新 Python 3.12 环境运行 python -m pip install -r requirements.lock 和 python -m pytest tests/storage/test_jpeg_boundary.py。禁止将生产凭据写入源码。

## Server 自托管试验

只在全新隔离 Linux 主机使用 Docker Compose v2。以下是本机 API 和管理端最小验证步骤，未在干净主机验收。请勿对已有数据库执行。进入 prototypes/private-publishing/deploy，确保没有同名 Compose 项目。数据库与存储目录在源码树外，密钥保存在本机密钥管理器中。使用独立随机密码，勿提交环境文件。

```bash
export FRAYO_RELEASE=0.8.4-preview FRAYO_MODE=self-hosted
export FRAYO_STATE_DIR="$HOME/frayo-test-state"
export FRAYO_PG_ADMIN_PASSWORD="$(openssl rand -hex 32)"
export FRAYO_DB_PASSWORD="$(openssl rand -hex 32)"
mkdir -m 700 "$FRAYO_STATE_DIR" || exit 1
docker compose -f compose.yaml config --quiet
docker compose -f compose.yaml build api
docker compose -f compose.yaml up -d --wait postgres
docker compose -f compose.yaml run --rm api migrate
docker compose -f compose.yaml run --rm api check-schema
docker compose -f compose.yaml run --rm api owner --login curator --gallery portfolio
docker compose -f compose.yaml up -d --wait api
curl -f http://127.0.0.1:18081/api/v1/capabilities
```

每一步成功后再继续。owner 交互设置密码，只允许首次创建。维护时使用 docker compose -f compose.yaml stop，保留状态目录和凭据。迁移前先备份并验证数据库和对象存储可一致恢复。

上传另需 compose.storage.yaml 对接独立 SeaweedFS，配置 FRAYO_STORAGE_DIR 下的 s3.json 和最小权限密钥，使用 compose.upload.yaml 覆盖层设置 FRAYO_PROTO_S3_ACCESS_KEY 与 FRAYO_PROTO_S3_SECRET_KEY，再以合并配置执行 api storage-init。缺少媒体处理、TLS 和受众隔离验收时禁止对公网开放。数据库、对象存储和管理端仅限内部访问。当前不提供一键部署包。

AI 是可选功能。requirements-windows-cu128.lock 仅记录历史验证环境，禁止据此降级 pip、setuptools。使用独立环境和受信任的软件源，审查可选依赖公告后再安装。
