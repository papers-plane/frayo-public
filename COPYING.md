# 分发说明 / Distribution

FRAYO 的自有软件代码采用 [MIT](LICENSE)。复制软件或其实质部分时，请保留 Copyright (c) 2026 Paper Plane (papers-plane) 及完整许可文本。第三方内容继续适用各自条款。请参阅 [声明](THIRD-PARTY-NOTICES.md)、[素材](BRAND.md)、[可选模型](MODEL-LICENSES.md)。

1. 源码保留 Tauri 模板文件头、原 MIT 文本和修改记录。SBOM.csv 记录依赖声明，含开发与非目标平台包。
2. 传递 Windows 程序时一并保留 legal 目录。受 MPL-2.0 覆盖的 Rust 组件源码由同版 FRAYO-0.8.4-MPL-SOURCES.zip 提供，发布时必须同步提供可公开获取的对应归档，修改受覆盖文件时须提供修改版。参阅 [MPL FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/)。
3. 自托管时保留 Gallery 的浏览器组件声明。此发行范围不含容器镜像、模型权重、CUDA 或 AI 运行时。另行分发镜像须核对各层、原生库与 wheel，保留版权、全部适用许可证、NOTICE、可替换库的机制与必要的对应源码和构建补丁，尤其是 libvips 与 psycopg。
4. 品牌、封面和界面截图按[品牌与媒体说明](BRAND.md)分发。Windows 发行时保留软件许可、第三方声明和对应源码，按[下载说明](docs/release-preview/DOWNLOAD.md)逐件校验。

## MPL 对应源码 / Corresponding source

以下为 0.8.4 Windows 构建依赖树中的五个未改动源包，含编译工具。具体分发范围以同版本安装器声明为准。校验值见 [Cargo.lock](prototypes/desktop-ai-worker/src-tauri/Cargo.lock)。

Exact upstream archives are listed below. When distributing Windows binaries, also provide the corresponding source archive with the release. Retain [MPL 2.0](licenses/MPL-2.0.txt) and applicable notices, and supply any modifications to covered files.

- [cssparser 0.38.0](https://static.crates.io/crates/cssparser/cssparser-0.38.0.crate) · SHA-256  11119743ad110e8c1bdccd930d7f5c30c99e5fc76a7b63ec9807e84eef0c5f59
- [cssparser-macros 0.7.1](https://static.crates.io/crates/cssparser-macros/cssparser-macros-0.7.1.crate) · SHA-256  d045de693cb712d0b22c6a64be5b953f67b3ce00ab5ad3dd5d8b441886ab8e1a
- [dtoa-short 0.3.5](https://static.crates.io/crates/dtoa-short/dtoa-short-0.3.5.crate) · SHA-256  cd1511a7b6a56299bd043a9c167a6d2bfb37bf84a6dfceaba651168adfb43c87
- [option-ext 0.2.0](https://static.crates.io/crates/option-ext/option-ext-0.2.0.crate) · SHA-256  04744f49eae99ab78e0d5c0b603ab218f515ea8cfe5a456d7629ad883a3b6e7d
- [selectors 0.41.0](https://static.crates.io/crates/selectors/selectors-0.41.0.crate) · SHA-256  8322aebea94a6cc288ff884e8a49bdbceef60206c400c6c46d22e62fc4fd91a6
