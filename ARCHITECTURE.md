# 源码与数据边界

从 prototypes 进入各模块。FRAYO 可以离线选片，发布时才连接服务端。

|入口|职责与数据|
|---|---|
|desktop-ai-worker/ui/studio|工作稿、精选和搜索，按图库与影集区分作用域|
|desktop-ai-worker/src-tauri/src|catalog 与 studio 持有 SQLite，semantic 以内容身份与空间读向量，publish 冻结清单|
|desktop-ai-worker/worker|本地管道接收受控图像数据，固定模型和预处理。ai_setup 清单按 SHA-256 核验，版本槽通过测试后切换|
|private-publishing/api、migrations|配对、授权、上传、审核、发布与撤销。019 是源码版本，部署另行审批|
|private-publishing/media_worker、deploy|受控派生和隔离 Compose 环境，禁止连接现网做测试|
|private-publishing/visitor-web/src|从访客合同获取已授权展示数据。主题与内容分别处理|
|theme-developer-kit/sdk|主题声明与预览校验。不得从主题执行第三方脚本|

独立验证使用 BUILD.md 中 Desktop 的流程，将覆盖配置替换为 src-tauri/tauri.ai09.conf.json。仅在隔离 Windows 运行。默认版号与组件版本可不同。
