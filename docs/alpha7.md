# 0.9.0-alpha.7 · 摄影网站创作试用版

[下载与试用](https://github.com/papers-plane/frayo-public/releases/tag/v0.9.0-alpha.7) · [中文快速入门](https://github.com/papers-plane/frayo-public/blob/v0.9.0-alpha.7/docs/Quick-Start-ZH.md) · [示例图片来源](CREATIVE-MEDIA-SOURCES.md)

本标签是分模块导出的公开快照。下列标识用于比对源文件，研发提交不属于公开仓库历史。

|范围|构建来源|公开目录|
|---|---|---|
|Windows x64|035c59c70db19fbcd76d18a12da434d4d02a3fea|prototypes/desktop-ai-worker|
|服务端|af4ac4f63eea1d2736dbbce422941086505a4cb1|prototypes/private-publishing|
|集成核对|83addd919aaf63eb76cded20d06e06ccd32b771a|版本及测试检查工具|

两个产品目录按构建来源保留文件内容及模式。省略桌面端目录顶层 qa-*.mjs、showcase.html、showcase.mjs 和服务端 tests/storage/creative_live.{md,mjs} 等内部验收入口。根目录 versions.json 的 desktopQA 已按实际安装配置更正。未重新构建发布的 EXE。

Windows 构建依赖见 [BUILD.md](../BUILD.md)。使用 Node 24，在 prototypes/desktop-ai-worker 中运行 npm ci，再运行以下命令生成独立的 com.frayo.ai097.qa 安装器。自行编译不保证二进制逐字节可复现。

    npm run tauri build -- --config src-tauri/tauri.ai09.conf.json --bundles nsis

请保留[既有第三方声明](../THIRD-PARTY-NOTICES.md)、安装目录 legal 下的文件、[本版补充声明](../licenses/alpha7/WINDOWS-THIRD-PARTY-SUPPLEMENT.txt)和[本版依赖表](../licenses/alpha7/WINDOWS-SBOM.csv)。[MPL 对应源码包](https://github.com/papers-plane/frayo-public/releases/download/v0.8.4-preview/FRAYO-0.8.4-MPL-SOURCES.zip)与本版五个相关组件版本相同，SHA-256 为 95ee2020e6be3a0436d83fbc135fe5cadc4d44bc2ae2f8b102979a67ce5c645e。
