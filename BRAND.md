# FRAYO 品牌与媒体 / Brand and media

软件许可不授予以 FRAYO 名义运营服务、声称官方认可或将标识用于衍生产品品牌的权利。保留适用法律允许的说明性使用。以下两个标识、合成山湖封面及四张 installed- 开头的合成示例截图可随 FRAYO 原版软件、源码及产品说明文档分发。FRAYO 保留品牌权利。

- Desktop Windows 图标 src-tauri/icons/icon.ico 与首版应用的三条倾斜色条一致。Theme Developer Kit 的 public/mark.svg 为独立几何 F 字标。标识不按软件 MIT 整体授权。
- ui/assets/lake-cover.webp 是项目为欢迎区通过 ImageGen 生成的合成山湖场景。该记录不构成独占版权主张。示例截图只用于产品说明。
- 个人摄影作品、导入及发布的图像、访客或投稿用户的资料、第三方权重和模型均不随软件开源。请使用自己获准展示的照片。参阅 [Privacy](PRIVACY.md) 和 [Models](MODEL-LICENSES.md)。

The software license does not grant trademark rights or authorize claims of endorsement. The two bundled marks, synthetic lake cover and four installed-* screenshots may be distributed with original FRAYO software, source and product documentation. FRAYO reserves its brand rights. User photography and model weights are outside the software grant.

四张 *-desktop.jpg 为 [Theme Developer Kit](prototypes/theme-developer-kit) 实际浏览器预览截图，使用[本地生成的合成样片](prototypes/theme-developer-kit/demo-data/SOURCES.md)，仅作产品说明。

## 地图和地名

Made with Natural Earth. [公有领域条款](https://www.naturalearthdata.com/about/terms-of-use/)。Desktop 离线地图采用等距圆柱投影；地名选取中文名、原名、国家和点坐标，仅作检索提示。无在线地图请求。下列脚本用于复现发行资料，无需在构建时运行。

1. 在独立临时目录下载 [Land 110m 4.1.0](https://naturalearth.s3.amazonaws.com/110m_physical/ne_110m_land.zip) 和 [Populated Places 110m 5.1.2](https://naturalearth.s3.amazonaws.com/110m_cultural/ne_110m_populated_places.zip)，解压出前者 SHP 和后者 SHP、DBF。上游地址可能滚动更新，脚本校验输入版本摘要，若不同应停止并查明版本。
2. 从该目录以 Node 24 运行以下命令。将 REPO 替换成解压的 FRAYO 源码目录。使用 Bash 或 PowerShell 7.4+ 以保留字节流。

~~~sh
node REPO/tools/world-land.mjs ne_110m_land.shp > world-land.svg
node REPO/tools/places.mjs > places.json
~~~

3. 结果与 prototypes/desktop-ai-worker/ui/assets/ 中同名文件逐字节相符。土地轮廓 SHA-256 为 668b1846e22eacdad644c6b3d1a741b43fcc0045052041380ac768e899cff280，243 条地名为 3cbe8e4d2a13b66dac5469b4307c24279f2c4b27ea8d00827437dca61996dbb0。

## 0.9.0-alpha.8

docs/alpha8/screenshots 下的实际试用界面可随 FRAYO 产品说明和原版软件分发。摄影师试用包可整体转发，机甲渲染样片可用于本轮体验、制作练习专题与示例网站。第三方摄影图片另见[逐图来源及使用条件](docs/CREATIVE-MEDIA-SOURCES.md)。不要把样片或软件标识当作自己的原创摄影作品署名。

The trial screenshots can accompany FRAYO documentation. The original mecha renders are included for trial projects. [Photo credits and terms](docs/CREATIVE-MEDIA-SOURCES.md) apply separately.
