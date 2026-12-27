# 0.9.0-alpha.8 · 统一可视化编排

[下载](https://github.com/papers-plane/frayo-public/releases/tag/v0.9.0-alpha.8) · [编译说明](../BUILD.md) · [样片来源](CREATIVE-MEDIA-SOURCES.md)

Windows x64 安装器沿用已验收的独立构建，应用名 FRAYO AI 098 QA，标识 com.frayo.ai098.qa，未签名。

- 文件名为 FRAYO-0.9.0-alpha.8-Windows-x64-Setup.exe，18,434,637 字节。
- SHA-256 为 AB8DEB9DC6A40EAE818A35CE7583B1DE7201A7DE9CC0B81550099DCED337E672。
- Windows 代码来自研发版本 5bc9247714bfdce604709c1eec6532910e6f2a47 的 prototypes/desktop-ai-worker，保留 225 个公开文件。配置为 src-tauri/tauri.ai09.conf.json。服务端和 Gallery 沿用 [alpha.7](alpha7.md) 的 af4ac4f 公开快照。研发提交号只供追溯，公开检出请使用 v0.9.0-alpha.8 标签。
- 继续省略内部运行脚本和业务数据。文档、检查工具和工作流在打包后完善，不影响软件行为。未承诺自行编译可生成逐字节一致的安装器。

## 随附材料

Windows 依赖锁沿用上一版。安装目录的 legal 中保留早期标题的原始声明，并加入[补充声明](../prototypes/desktop-ai-worker/src-tauri/legal/WINDOWS-THIRD-PARTY-SUPPLEMENT.txt)和 [Windows SBOM](../prototypes/desktop-ai-worker/src-tauri/legal/WINDOWS-SBOM.csv)。这两份文件与 alpha.7 相同，标题标明材料的编制版本。再分发时请一并保留。可选 AI 运行环境及模型需另行取得，参见[许可说明](../MODEL-LICENSES.md)。

[MPL 对应源码归档](https://github.com/papers-plane/frayo-public/releases/download/v0.8.4-preview/FRAYO-0.8.4-MPL-SOURCES.zip)包含本版沿用的五个未修改 Rust 包。归档 SHA-256 为 95EE2020E6BE3A0436D83FBC135FE5CADC4D44BC2AE2F8B102979A67CE5C645E。分包链接、校验值及分发要求见 [COPYING.md](../COPYING.md)。

本次预发布也[直接附上这份 MPL 源包](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/FRAYO-098-MPL-SOURCES.zip)。单独下载 EXE 时，可同时取得 [Windows 补充声明](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/WINDOWS-THIRD-PARTY-SUPPLEMENT.txt)和[依赖清单](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/WINDOWS-SBOM.csv)。

本次另外更新了媒体处理测试，覆盖 Windows 和 Linux 对纯色样片生成的两种缩略图占位编码，逐像素确认画廊解码一致。服务端执行逻辑未变动。
