# THIRD-PARTY-NOTICES · 0.8.4 Preview

各上游组件及其修改部分适用各自的许可。以下索引与 licenses/ 中原文配套，以下为分类索引。实际发行时请一并保留文末所列制品声明。

|组件|原作者或上游及许可|分发动作|
|---|---|---|
|Tauri 2.13.1、tauri-build 2.8.1、dialog 2.9.0、CLI 2.13.1|Tauri Apps Contributors，MIT 或 Apache-2.0。模板 Copyright (c) 2017 - Present Tauri Apps Contributors|模板选 MIT，附 TAURI-MIT.txt。其他 crate 按各自包原文。|
|React / React DOM 19.3.1、scheduler 0.28.0|Meta Platforms, Inc. and affiliates，MIT|附三份 npm 原文。TypeScript 5.9.3 为 Apache-2.0，Vite 8.4.2 为 MIT，工具本身通常不随产物，检查注入辅助代码。|
|Yet Another React Lightbox 3.33.2|Copyright (c) 2022 Igor Danchenko，MIT|附 npm 原文，含浏览器分发。|
|[ThumbHash JS](https://github.com/evanw/thumbhash) 0.1.1 和 [Python](https://pypi.org/project/thumbhash/0.1.2/) 0.1.2|JS Evan Wallace 项目，锁标 MIT，附 ThumbHash-js.txt（上游项目 MIT，2023 Evan Wallace）。Python 源包 MIT，Copyright (c) 2023 Justin|两份分别处理，核对 Python 移植涉及的原始版权。|
|Procrastinate 3.12.0|PeopleDoc、Joachim Jablon、Eric Lemoine、Kai Schlamp，MIT|完整年份和声明见 pypi-procrastinate 原文。|
|Pillow 13.0.0|[Pillow](https://github.com/python-pillow/Pillow/blob/main/LICENSE)，MIT-CMU|保留 PIL、Pillow 全部声明，另核 wheel 中 JPEG、PNG、WebP 等库。|
|pyvips 3.2.0 / [libvips](https://www.libvips.org/) 8.14.1-3+deb12u3|John Cupitt，绑定 MIT，原生库 LGPL-2.1-or-later|绑定有原文，原生库另附 Debian 版权及相应源码。|
|psycopg / binary 3.3.10、pool 3.3.4|Psycopg，LGPL-3.0-only|另核 binary 内 libpq、TLS 等及例外条款。|
|[PostgreSQL](https://www.postgresql.org/about/licence/) 17.12 / [SeaweedFS](https://github.com/seaweedfs/seaweedfs/blob/4.57/LICENSE) 4.57|PostgreSQL License / Apache-2.0|保留 PostgreSQL Global Development Group、加州大学声明及 SeaweedFS 上游许可与适用 NOTICE。镜像另审。|

运行时模型见 MODEL-LICENSES.md。交付前按 SBOM.csv 闭合剩余组件。缺原文、仅有项目名或只有包元数据时不能视为已满足声明要求。


## 各交付面

- Windows 版请保留 prototypes/desktop-ai-worker/src-tauri/legal 下的 THIRD-PARTY-NOTICES.txt 与 COPYRIGHT-library.html。前者涵盖前端、安装器与 Rust 依赖，后者对应 Rust 标准库。SQLite 核心为[公有领域](https://www.sqlite.org/copyright.html)。WebView2 由微软另行提供，Rust 绑定许可不覆盖该运行时。
- Gallery 随站点提供 /gallery/assets/THIRD-PARTY-0.8.4.txt，对应源码 visitor-web/public/assets 下同名文件。发送给浏览器的代码仍保留第三方声明。
- 地图、地名采用 Natural Earth 公有领域数据，说明见 [BRAND](BRAND.md)。Python 包、PostgreSQL 与 SeaweedFS 为外部安装依赖。licenses 目录中的原文仅适用于相应组件，不构成 Docker 镜像的完整许可包。


[Windows 0.9.0-alpha.7 补充声明、依赖清单、示例图片和对应源码](docs/alpha7.md)
