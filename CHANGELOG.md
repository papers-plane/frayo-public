# 0.8.4 Preview

- Desktop 使用 SQLite 3.55.0，保留原应用标识与工作稿格式，加入 Windows 组件声明。无 AI 界面或模型替换。
- Server 与主题工具使用 Pillow 13.0.0。上传仅打开 JPEG。Server 候选包含 019 取消意图迁移，018 环境不包含此迁移。
- Gallery 提供浏览器依赖声明。Windows 安装及升级仍在验证。自托管仅提供源码构建说明。

# 0.8.3 Personal Preview

[更新说明](docs/release-preview/RELEASE-NOTES.md) · [操作手册](docs/release-preview/USER-MANUAL-ZH.md)

支持本地选片、影集、Story 与工作稿备份，增加 AI 检查与上传重试。

## 已知限制

仅 0.8.3 在 Windows 11 x64 有实装记录，干净机及其他系统未确认。安装包未签名。支持 JPEG、PNG、WebP 和 MPO 首张 JPEG。跳过 RAW、TIFF、HEIF 和链接。超大图可能不能预览。AI 需另备运行时和模型，结果需复核。上传取消后先检查任务状态，勿直接重复发布。
