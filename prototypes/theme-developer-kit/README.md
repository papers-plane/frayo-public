# FRAYO Theme Developer Kit · Phase 01

在本目录运行。Node.js 24 用于预览。Python 3.12 与 `demo-data/requirements.txt` 用于离线生成合成 WebP，包含标准与高清两级图片。

```powershell
python -m pip install -r demo-data/requirements.txt
python demo-data/generate.py
npm ci
npm test
npm run build
npm run dev
```

打开本机预览地址，选择 API 1.0 或 API 2.0 下的原有四套主题。桌面和手机按钮改变 iframe 的实际文档宽度。选择「山脊以北」验证三章布局、独立章封面和照片浏览。选择「光与结构」验证无章节 v4 快照及 Grid 回退。v2 详情页可切换至合成高清图。

整页比较使用已构建的本地预览和机器上安装的 Chromium、Chrome 或 Edge，可用 `FRAYO_BROWSER` 传入浏览器路径。

```powershell
npm run compare -- ../theme-screenshots
```

输出八张整页截图、桌面和手机横向比较 HTML，以及视口和首屏的测量记录。

## 声明式合同

API 2.0 Phase 01 的受信宿主调用 `themeV2`，使用 `{apiMajor: 2, base, hero}`。`base` 是原有 API 1.0 清单。`hero.desktop` 必填，`hero.mobile` 可选并继承桌面设定。两者只接受 `composition` 的 `split`、`panorama`、`poster` 与 `screen` 的 `compact`、`balanced`、`immersive`。宿主 CSS 控制视口配额。较长文案会自然扩展首屏。

`publicationV4` 接受已经授权且已完整取数的 v4 Visitor 数据。可选章节数据是与 `versionId` 一致的独立输入，每章可声明原有布局 ID 与本章照片 ID 作为封面。正文原有顺序保持。v4 快照缺少章节时保留无章语义和已发布布局参数。该适配器是预览实现，正式 Gallery 不使用这个入口。

API 1.0 的 `exportTheme` 和 `importTheme` 继续读写 `frayo-theme/1`。这四个官方归档清单逐字节保留。v2 Phase 01 使用受信的内置演示清单。正式 v2 包格式、安装和绑定生命周期留待验收后确认。

主题配置不接受脚本、CSS、HTML 和远端资源。生产资源路径只能由宿主提供，校验器同时要求匹配本地 Visitor 路径形状与调用方的授权白名单。服务端仍执行每个媒体请求的权限判断。参阅 [原版合同](API-CONTRACT.md) 和 [安全规则](SECURITY-RULES.md)。
