# Theme SDK 1.0 API

入口 [sdk/index.ts](sdk/index.ts)。以下函数由可信宿主调用。主题作者通过声明指定渲染策略，不能提供执行回调。所有校验函数在错误时抛出 Error。输入应为 JSON.parse 的普通数据。校验会冻结原对象及子对象，宿主应先生成独立副本，不把活动编辑对象传入。

## 数据合同

|类型|字段和约束|
|---|---|
|Gallery|title 非空最长 120，description 最长 2000，coverId 指向 photos 中一个 id。photos 含 1 至 10000 张，chapters 可为空数组，display 必填|
|Photo|id 为 1 至 64 位字母数字、下划线或连字符，唯一。order 为从 0 开始的实际数组序号。caption 最长 1000，可为空。width、height 为 1 至 20000 的整数。focus 为 0 至 100 的纵向焦点，wide 为布尔值。url 为已授权的展示路径|
|Chapter|start 为移除封面后从 1 开始的正文序号。首项必须是 1，后续严格递增，不能空章。title 非空最长 120，text 最长 2000|
|display|templateId 为五种标准布局之一。columns 为 2 至 5，gap 为 2 至 36。宿主保留来源参数，示例渲染使用主题 config 的布局、列数和间距覆盖，照片焦点和通栏沿用输入|
|View|width 为独立文档的 innerWidth，mode 在宽度 ≤760 时为 mobile，否则为 desktop|

不允许添加原图、原始存储对象、路径、账号、Token、EXIF、GPS、密码或私有字段。文字统一按纯文本处理。样例 [分章数据](demo-data/Editorial.json) 和 [平铺数据](demo-data/Grid.json) 可供离线阅读。章节属于 SDK 演示合同，正式 v4 无此字段。

## 调用关系

```ts
import { gallery, manifest, parse, sections, viewport, pack, unpack } from "./sdk/index.ts";

const theme = manifest(parse(themeText));
const data = gallery(publicJson, hostAllowedPaths);
const view = viewport(window.innerWidth);
const sequence = sections(data, theme);
const verified = await unpack(await pack(theme));
```

这是宿主集成示意。themeText 来自可信工程内的纯 JSON 输入，publicJson 由宿主生成，hostAllowedPaths 是只读路径集合。运行实例见 [preview/main.tsx](preview/main.tsx)。

- `parse(text)` 检查 UTF-8 长度并解析。`manifest(value)` 检查元数据与配置。`pack(value)` 异步生成 UTF-8 JSON 字符串。`unpack(text)` 异步校验并返回冻结对象。
- `gallery(value, allowed)` 校验全部字段、顺序、封面关系和章节边界。`sections(g, theme)` 保留正文原始顺序，每章返回 start、title、text、layout、photos。单张作品只有封面，无章节时提供一个默认正文分组。
- `viewport(width)` 计算 View。宿主更新宽度和列数，PublishedTiles 用 ResizeObserver 读取实际墙宽，rows.ts 计算排布。画布通过 iframe 创建独立视口，没有缩放桌面截图。
- `Canvas` 取封面并渲染标题、描述、导航、章节与页脚。`tile` 把 Photo 映射为 Gallery 的 display rendition，不生成原图地址。`PublishedTiles` 负责正文，`Thumbnail` 负责可见区加载。`PhotoDetail` 负责图注、相邻照片、键盘和触屏，routes.ts 把导航改为本地 hash。无高清 rendition 时不提供高清切换。

## 生命周期与资源

预览文档发送同源 postMessage，包含 phase、message 和 view。mount 表示已监听输入，ready 表示首个组件树已挂载，不保证图片全部解码。resize 表示真实视口改变，error 表示输入解析或校验失败，dispose 在组件卸载或 pagehide 发出，浏览器关闭时不保证送达。父窗口检查来源与当前 frame，导入数据再次由子框校验。切换主题或摄影集重建画布，切换尺寸复用画布。导入失败保留上次有效预览。

资源仅接受宿主白名单内的 `/plates/<文件名>.webp`，文件名由英文、数字、下划线和连字符组成，无协议、查询参数或片段。浏览器预览固定 36 项，CLI 对照本地文件，合规测试核对哈希和来源。没有任意素材上传接口。Viewer 使用已授权的 display 图。
