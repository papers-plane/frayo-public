# FRAYO · 从一组精选到一个摄影网站

[English](README.en.md) · **Windows x64 试用版 [0.9.0-alpha.8](https://github.com/papers-plane/frayo-public/releases/tag/v0.9.0-alpha.8)** · [反馈问题](https://github.com/papers-plane/frayo-public/issues/new/choose)

FRAYO 帮摄影师和视觉创作者在本地整理照片、智能选片和可视化排版。选好照片点「编排」，就能做摄影专题、图文故事或博客。用浏览器看效果，再导出一个朋友可以离线打开的网页。

**[下载 Windows 安装器](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/FRAYO-0.9.0-alpha.8-Windows-x64-Setup.exe)　｜　[下载摄影师完整试用包（含安装器和 12 张样片）](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/FRAYO-098-Photographer.zip)**

二选一即可。无需 Git 或 Source code，本机创作不用服务器，也可以跳过 AI。安装器未签名，请先[核对下载摘要](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/SHA256SUMS.txt)。

[第一次使用 FRAYO](docs/Quick-Start-ZH.md)　·　[中文使用手册](docs/User-Guide-ZH.md)　·　[查看示例网站（下载 HTML 后打开）](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/FRAYO-098-Paper-Plane.html)　·　[0.8.4 Personal Preview](https://github.com/papers-plane/frayo-public/releases/tag/v0.8.4-preview)

![用已精选的机甲作品试排深色摄影模板，确认前可在画布查看效果](docs/alpha8/screenshots/template.jpg)

## 先完成一个作品

1. **选片。** 解压试用包，安装并打开 **FRAYO AI 098 QA**。创建本地影集，选择 Photos 文件夹。点照片后按 P 精选。
2. **编排。** 直接带入精选照片。试一套模板，在两张图之间写几句话。做博客时点「复用本站照片」，同一张图可以有不同的裁切和图注。
3. **分享。** 点「浏览器预览」检查效果。点「导出 HTML」，核对未纳入的草稿再确认。文件含图片副本，收到的人都能看。想继续改，从「最近项目」回来。

| 图库与智能筛选 | 博客与分色表 |
| --- | --- |
| ![用包含或排除条件筛选照片，尚未启用 AI](docs/alpha8/screenshots/filter.jpg) | ![机械虎的两套配色](docs/alpha8/screenshots/blog.jpg) |

[下载可编辑示例](https://github.com/papers-plane/frayo-public/releases/download/v0.9.0-alpha.8/FRAYO-098-Paper-Plane.frayo-site)，在编辑器中点「新建网站 / 备份」→「从备份新建」。示例画面采用[项目原创渲染和获准使用的摄影样片](docs/CREATIVE-MEDIA-SOURCES.md)。

## 试用范围

| 你想做什么 | 需要准备什么 |
| --- | --- |
| 管理本地图库、整理重复照片、制作作品集、文章和多页网站 | Windows x64 与 Microsoft Edge WebView2。缺少 WebView2 时安装可能联网。请先用已备份的样片。 |
| 本地 AI 分析、自动分类、智能筛选、语义搜索和相似照片整理 | 运行环境和模型按需下载。普通电脑可选 CPU，NVIDIA 加速取决于显卡与驱动。网络受限时下载可能失败，AI 分类和相似结果需要人工复核。 |
| 发布到自有服务器 | 需兼容的 FRAYO 服务和发布账号。Public 公开，Friends 需有效授权，Private 由后台管理。服务器发布需要审核。自托管仍需技术人员配置。 |

098 的安装身份独立于 0.8.4 和 097。alpha.7 资料不会完整自动迁入，请保留旧版、工作稿和原片。实体手机、部分显示缩放及此安装版的完整服务器发布仍待验证。[版本说明与已知限制](https://github.com/papers-plane/frayo-public/releases/tag/v0.9.0-alpha.8) · [历史 alpha.7](https://github.com/papers-plane/frayo-public/releases/tag/v0.9.0-alpha.7)

## 开源项目与使用边界

[反馈入口](https://github.com/papers-plane/frayo-public/issues/new/choose) 公开可见，请勿上传私人照片、账号、密码、密钥、数据库、完整路径或敏感日志。安全问题请按 [安全说明](SECURITY.md) 私下报告。

源码仍位于 `prototypes`，可从[架构导航](ARCHITECTURE.md)、[构建与自托管](BUILD.md)、[主题开发工具](prototypes/theme-developer-kit)和[版本清单](versions.json)开始。[贡献指南](CONTRIBUTING.md) · [社区](COMMUNITY.md) · [路线图](ROADMAP.md) · [隐私](PRIVACY.md) · [变更记录](CHANGELOG.md)

Paper Plane（纸飞机）· FRAYO 自有软件代码采用 [MIT](LICENSE)。[品牌](BRAND.md)、摄影作品与[模型权重](MODEL-LICENSES.md)另有许可。FRAYO 使用 Tauri、React 等组件，再分发前请查看 [COPYING](COPYING.md)、[第三方声明](THIRD-PARTY-NOTICES.md)、[本版构建来源、随附许可及 MPL 对应源码](docs/alpha8.md)。
