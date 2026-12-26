# FRAYO v5 自托管候选 · 中文快速入门

面向隔离的 Ubuntu Server 24.04 LTS x86_64，Python 3.12、Docker Engine 28 或更新版本、本机 Docker 套接字及 Compose v2。建议 4 核、8 GiB 内存和 20 GiB 以上余量。安装需要访问镜像、Debian 软件包、npm 和 PyPI。使用有本机 Docker 权限的专用账户，该权限接近主机管理员。工具不会安装 Docker、修改 DNS、防火墙、Nginx 或开放公网。首次试用无需域名。

## 从新服务器连接 Windows

1. **服务器管理员准备系统。** 先做系统更新与备份，按 [Docker 官方 Ubuntu 安装说明](https://docs.docker.com/engine/install/ubuntu/) 配置官方软件源和 Compose 插件。使用同一个专用账户检查 `docker version` 和 `docker compose version`，应看到 Server 版本和 Compose 版本。权限不足请联系主机管理员，不要向聊天窗口发送登录信息。
2. **服务器管理员核验安装包。** 把候选包和已核准的同名 .sha256 文件放入专用空目录。运行 `sha256sum -c *.tar.gz.sha256`，确认唯一的安装包显示 OK，再执行 `tar -xzf *.tar.gz && cd frayo-v5`。失败请重新获取可信文件。保留该目录，运行期间需读取探针。
3. **服务器管理员安装。** 执行 `./frayo install`，审阅计划后输入 y。等候首次下载和构建。成功时四个服务都在运行，API、Worker 和数据库健康，另可在本机访问 /api/v1/ready 确认 ready 为 true。端口冲突请在新实例使用 `--port 19083` 等空闲端口。网络中断时在原目录使用同一命令重试，保留已完成的镜像层和数据卷。若 Docker Hub 不可用，由管理员从可信环境准备同平台五个基础镜像，核对独立摘要后 `docker image load -i bases.tar`。所需标签为 postgres:17.12、chrislusf/seaweedfs:4.58、node:24-bookworm-slim、python:3.12-slim 和 python:3.12-slim-bookworm。仍需联网安装应用依赖。
4. **服务器管理员接通本机访问。** 在 Windows 的 SSH 客户端将本机 127.0.0.1:19082 转发至服务器的 127.0.0.1:19082，保持连接。示例 `ssh -N -L 127.0.0.1:19082:127.0.0.1:19082 用户@服务器`。首次连接先核对主机指纹。改端口时请相应调整。浏览器打开 http://127.0.0.1:19082/admin/ 应出现登录页；不通先核查隧道及服务状态，不要直接对外开放端口。
5. **网站所有者首次初始化。** 在服务器原安装目录私密终端运行 `./frayo code`，在上述网页展开“首次初始化”，输入实例码、账号、至少 12 位密码及站点名称，点击“注册并建站”。不要分享初始化码。创建成功后用新账号登录，在“站点与画廊”确认默认 Portfolio 及其 Friends 受众；只在明确要公开时选择 Public 并保存。若实例已初始化，直接使用原账号登录。
6. **Windows 用户连接。** Desktop 选择已有服务器，填 http://127.0.0.1:19082 ，不要附加 /admin/ 或 /gallery/。登录后应看到自己的站点与画廊。若列表为空，请管理员核对角色和授权。仅转发访客路由的 HTTPS 域名不能用于配对。

`./frayo status` 查看状态，`./frayo stop` 停止，`./frayo start` 恢复。同包重复安装保留账号和卷。若另起实例，所有命令都加 `--instance 短英文名` 并在初装时指定独立端口。

## 数据与恢复

配置存于 ~/.local/share/frayo/local，凭据、初始化码与数据库只限管理员。Docker 数据目录内 frayo-v5-local_database、objects、media-derived 三个专用卷分别保存数据库、对象和派生图。不要删除卷或分享 Docker inspect 输出。首次安装失败请保留目录，确认网络和磁盘后用原命令重试；状态异常时不要直接删除。

1. 暂停用户写入，确认没有其他维护任务。预留镜像及三卷的备份空间，选择已有的保密存储父目录和未使用的子目录。例如 `./frayo backup --archive "$HOME/backup-v5-01"`。冷备会停服，出现异常时也可能保持停止。核对 backup.json 和 SHA-256 后用 `./frayo start` 重启源站。
2. 仅恢复自己保管的可信备份。使用同一版安装包执行 `./frayo restore --instance rescue --port 19083 --archive "$HOME/backup-v5-01"`。必须使用新项目、端口和卷。恢复含管理员、登录资料及历史媒体，在隔离环境中检查版本、图像和权限，禁止直接接入公网。备份是未加密的敏感数据，须自行加密保管。
3. 升级前保留旧包和原卷，在独立副本验证新版本。此候选拒绝直接换包重装。失败时停止候选，用原安装目录启动旧实例，核对旧版页面与撤权；如需从备份恢复，请先重放备份后发生的撤权或删除操作。当前无自动迁移或代理切流。

## 现有 Nginx

deploy/nginx.selfhost.conf 仅供管理员审阅。先备份并检查现有虚拟主机冲突，替换独立域名、证书、私钥位置与上游端口。示例仅向访客转发 /gallery/ 和 /api/v1/visitor/。管理后台、Desktop 接口和初始化仍通过隧道访问。数据库、SeaweedFS 与 Worker 没有宿主端口。管理员自行检查 nginx -t，通过后另行批准重载。确认 HTTPS 证书、首页、私有页拒绝和管理页拒绝结果。代理来源未经显式信任时访客登录可能被同源策略拒绝，不可降低检查绕过。多域名、共享服务器和公网发布尚待独立验收。

若需访客通过 HTTPS 登录，确认仅本机管理员能访问环回端口、服务器无其他不受信账户或任意转发功能，且 Nginx 始终覆盖转发头。先冷备并重启源站，再运行 ./frayo proxy-on，审阅并确认信任该项目 ingress 的单个宿主机网关地址，API 会短暂停机重建。以测试账户验证同源登录和退出，未经验证不要开放。./frayo proxy-off 撤回信任。网关变更后重新核对，恢复出的测试实例默认关闭此信任。此选项不会修改 Nginx。未实测的 Docker 网络模式请继续使用隧道。

开发者复建访客资源可进入 reader-source，用 Node 24 运行 npm ci 与 node build-reader.mjs。安装工具直接使用包内经校验的 server-reader。请保存管理员最初核对的包外摘要，包内 SHA256SUMS 仅用于完整性校验，不能证明来源。

若 Docker 地址池耗尽，不要清理已有网络。仅在确认没有冲突后，给新实例的 plan、install 或 restore 增加 --subnets 10.233.71.0/28 10.233.71.16/28，依次为 backend 和 ingress。示例地址需按实际网络调整。工具排除非私有地址、过小网段、相互重叠和 Docker 现有网段，如有 ip 命令还检查主机 IPv4 路由。未连接的 VPN 和其他主机路由需由管理员另行核实。恢复实例另选两个空闲网段。已有实例不允许使用该选项改变子网。
