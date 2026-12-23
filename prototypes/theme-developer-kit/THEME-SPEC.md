# Theme Manifest 和包规范 v1

[Starter](starter-template/theme.json) 是完整输入。[sdk/index.ts](sdk/index.ts) 是运行时校验和 TypeScript 合同。Manifest 与摄影作品发布清单相互独立。

|必填字段|类型和限制|
|---|---|
|apiMajor|整数 1，其他版本拒绝|
|id|最长 64，小写字母开头的点分段，至少两段，段内允许数字和连字符。首段禁用 Windows 设备名。例 `studio.tide`|
|version|三段十进制整数，每段最多 9 位，不带前导零、预发布或构建后缀|
|name|非空字符串，最长 64，渲染于页眉和页脚|
|author|非空字符串，最长 80，公开显示，使用公开笔名|
|description|非空字符串，最长 240，作为包元数据，不替换摄影集描述|
|config|所有 [示例中的设计字段](starter-template/theme.json) 必填|

所有层拒绝未知字段。长度按 JavaScript 字符串 length 计算。文本禁止尖括号及 U+0000 至 U+001F，不能用换行插入标记。不允许重复键，生产器使用 JSON.stringify 输出唯一键，接收使用 JSON.parse 的最终值，不提供重复键取证。apiMajor 控制兼容，version 标记作者修订。不要把 apiMajor 当作 Publication schemaVersion 或 rendererVersion。

## 包及构建

- 源 JSON 与导入包分别限 16,384 个 UTF-8 字节。扩展名 `.frayo-theme`，内容为单一 JSON 对象，无文件列表或解压操作。
- 外层只有 `format`、`theme`、`sha256`。format 固定 `frayo-theme/1`，theme 为完整 Manifest，sha256 为小写十六进制 SHA-256，输入为 UTF-8 的 `JSON.stringify(theme)`。对象键序参与计算，导出后不要手工排序。
- 工具重新校验 schema、主版本、枚举、标识符和摘要。摘要只能检查完整性，任何持有内容的人都能重新计算。作者名和命名空间没有身份认证。
- 规范文件名由 id、@、version 与后缀组成。CLI 总是从内部已验证字段生成目标路径。导入结果保存在 imports，主题包位于 packages。重复导入相同内容不改文件。宿主未实现正式安装、签名或自动升级。

