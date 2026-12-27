# 0.9.0-alpha.8 · 统一可视化编排

- 从影集点「编排」直接打开精选照片。再次进入恢复原稿，精选增减由作者确认，不自动删去已排版照片。
- 可以预览当前页面、保存历史版本、导出离线 HTML。保存或导出时检查未纳入的草稿。复制到网站后，两处独立编辑。
- 使用独立 098 QA 身份。请先备份，旧工作稿不会自动完整迁移。查看[试用说明与限制](docs/alpha8.md)和[中文手册](docs/User-Guide-ZH.md)。

# 0.9.0-alpha.7 · 摄影网站创作

- 支持在专题和博客中复用照片、从历史版本导出独立网页。参阅[上一版试用说明](docs/alpha7.md)。

# 0.8.4 Preview

- Desktop 使用 SQLite 3.55.0，保留原应用标识与工作稿格式，加入 Windows 组件声明。无 AI 界面或模型替换。
- Server 与主题工具使用 Pillow 13.0.0。上传仅打开 JPEG。Server 候选包含 019 取消意图迁移，018 环境不包含此迁移。
- Gallery 提供浏览器依赖声明。在预装 WebView2 的 Windows 11 x64 虚拟机上，离线验证了首次安装、从 0.8.3 保留资料升级、卸载重装和工作稿恢复。自托管仅提供源码构建说明。

# 0.8.3 Personal Preview

[更新说明](https://github.com/papers-plane/frayo-public/blob/v0.8.4-preview/docs/release-preview/RELEASE-NOTES.md) · [操作手册](https://github.com/papers-plane/frayo-public/blob/v0.8.4-preview/docs/release-preview/USER-MANUAL-ZH.md)

支持本地选片、影集、Story 与工作稿备份，增加 AI 检查与上传重试。

## 已知限制

其他系统、缺少 WebView2 的环境和安装版 GPU 尚待验证。安装包未签名。支持 JPEG、PNG、WebP 和 MPO 首张 JPEG。跳过 RAW、TIFF、HEIF 和链接。超大图可能不能预览。AI 需另备运行时和模型，结果需复核。上传取消后先检查任务状态，勿直接重复发布。
