# FRAYO

**[试用 0.9 摄影网站编辑器](https://github.com/papers-plane/frayo-public/releases/tag/v0.9.0-alpha.7)** · Windows x64 独立试用版，可选含四张样片的体验包。无需服务器即可创作、预览和导出 HTML。

> [下载 Windows 0.8.4 Preview](https://github.com/papers-plane/frayo-public/releases/tag/v0.8.4-preview) · 未签名，请先校验。Windows 截图沿用 0.8.3 合成示例。[第三方声明](THIRD-PARTY-NOTICES.md) · [模型](MODEL-LICENSES.md)

[English](README.en.md) · [Windows 下载](docs/release-preview/DOWNLOAD.md) · [中文说明书](docs/release-preview/USER-MANUAL-ZH.md) · [试用反馈](docs/release-preview/FEEDBACK-ZH.md)

FRAYO 是面向摄影爱好者的本地优先 AI 照片管理与自托管画廊发布平台。

![FRAYO 0.8.3 原生 Studio 选片页，三张合成示例已标为精选](docs/release-preview/screenshots/installed-local-picks.jpg)

## 从照片文件夹到自己的作品集

- **本地图库。** 从已有文件夹开始，按星级、日期或设备查找照片。可以批量标记精选或排除。日常选片、影集和工作稿管理可以离线进行，原片仍留在原路径。
- **AI 搜索和整理。** 准备 AI 并建立索引后，可以用中文描述尝试找照片。可查找完全重复文件、比较相似照片，并查看连拍或智能影集建议。可逐组检查结果、纠正选择。搜索和整理建议仍在试用，效果随资料与模型而异。
- **多影集和 Story。** 同一图库可以建立多个独立影集。为每个影集挑选作品、设置封面和顺序，把照片编入手工章节，再预览呈现效果。
- **自托管 Gallery。** Desktop 将选中的作品副本上传到已有授权的 FRAYO Server，经审核后由 Gallery 在桌面和手机展示。Gallery 可用 Darkroom、Editorial Magazine、Modern Portfolio 和 Photography Studio 四套主题。主题作者可试用 [Developer Kit](prototypes/theme-developer-kit)。

## 同一组作品，四套 Gallery 主题

以下是 [Theme Developer Kit](prototypes/theme-developer-kit) 的浏览器实拍。用内置合成组图《山脊以北》比较封面布局、字体和章节导航。运行预览后可切换到手机宽度。

| Darkroom | Editorial Magazine |
| --- | --- |
| ![Darkroom](docs/release-preview/screenshots/darkroom-desktop.jpg) | ![Editorial Magazine](docs/release-preview/screenshots/editorial-magazine-desktop.jpg) |
| **Modern Portfolio** | **Photography Studio** |
| ![Modern Portfolio](docs/release-preview/screenshots/modern-portfolio-desktop.jpg) | ![Photography Studio](docs/release-preview/screenshots/photography-studio-desktop.jpg) |

## 选择谁可以看到作品

| 受众 | 访问方式 |
| --- | --- |
| Public | 已发布的作品公开展示，任何访客可访问。 |
| Friends | 访问由站点授权并在服务端检查。收件人需要使用有效授权。 |
| Private | 公开访客和好友范围均无权访问，保留在具备权限的工作流程中。 |

原片、工作稿和已建立的 AI 索引分别保存。AI 在准备完兼容的本地运行环境和模型后可在本机执行。发布会将选定副本发送到你配置的服务器，变更受众或撤回无法追回访客此前保存的副本。

## 安装并试用

在预装 WebView2 的 Windows 11 x64 虚拟机上，离线验证了首次安装、从 0.8.3 保留资料升级、卸载重装和工作稿恢复。需要 Microsoft Edge WebView2，缺少时安装器可能联网获取。安装程序未签名，其他环境待验证。AI 功能另需兼容的运行环境和本地 SigLIP 模型。CPU 可用，NVIDIA GPU 需要匹配驱动和运行环境。基本选片无需先准备 AI。

1. [查看 Windows x64 下载说明](docs/release-preview/DOWNLOAD.md)，并按 [快速入门](docs/release-preview/USER-QUICK-START.md) 校验。请在独立账号试用。
2. 从开始菜单打开 **FRAYO**，创建本地影集，选择一个有备份的小照片文件夹。
3. 在「选片」挑出几张作品，在「编排」调整封面、顺序或章节。有授权服务器时再尝试发布。

![FRAYO 0.8.3 原生 Studio 新建本地影集页面](docs/release-preview/screenshots/installed-default-ready.jpg)

## 开发状态

本地整理、影集、编排和备份已进入个人预览。AI 整理和主题扩展仍在试用。上传取消时，客户端与服务器状态可能不一致，请先查看任务状态。遇到问题请在 [Issues](COMMUNITY.md) 告诉我们你当时的操作、预期和实际结果，并附上可分享的截图。

## 自托管与贡献

按[构建与自托管指南](BUILD.md)在隔离环境启动服务，先验证访问权限、媒体处理与恢复流程。提交改进前请阅读[贡献指南](CONTRIBUTING.md)和 [0.9.0 路线图](ROADMAP.md)。

## 依赖和许可证

项目使用 Tauri、React 和其他第三方组件，具体版本见模块依赖清单。Windows 安装模板的 [Tauri MIT 许可](prototypes/desktop-ai-worker/src-tauri/nsis/LICENSE-TAURI-MIT) 随源码保留，第三方组件和模型遵循各自许可证。FRAYO 自有软件代码采用 [MIT](LICENSE)，版权署名为 Paper Plane (papers-plane)。复制或再分发时请阅读[分发说明](COPYING.md)。[品牌标识、封面及示例图片](BRAND.md)、个人摄影作品和模型权重不在软件授权范围内。


[Build & self-hosting / 构建与自托管](BUILD.md) · [社区 / Community](COMMUNITY.md) · [Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md) · [Roadmap](ROADMAP.md)

## 源码入口

prototypes 是当前可构建源码目录，名称沿用研发阶段。Desktop、Gallery 和 Kit 都从这里构建。见 [架构与导航](ARCHITECTURE.md)、[构建说明](BUILD.md) 和 [独立版本清单](versions.json)。QA 版本不代表公开发行。

[0.9 试用版构建来源、第三方补充声明和对应源码](docs/alpha7.md)
