# 贡献指南

提交自有代码即表示你有权按本项目的 [MIT 许可](LICENSE)提供该贡献。请先在 Issue 讨论范围，使用独立分支、小型 PR 和合成测试资料。列出复现步骤、验收标准、测试与回退方法。UI 变更附同状态前后截图。保留第三方声明，说明来源和分发依据，只提交有权贡献的内容。参阅[构建说明](BUILD.md)和[安全政策](SECURITY.md)。

请明确列出外部代码的上游版本、来源、改动、许可全文和适用声明。图片、地图、模型或品牌标识须另行记录授权依据。禁止提交凭据、未经允许的训练资料或含隐私的样本。普通问题请使用[社区入口](COMMUNITY.md)。

Submit only code you are authorized to contribute under the [MIT License](LICENSE). Identify third-party material and its separate terms. Please use synthetic fixtures and document the origin and permissions for any third-party material. Report security issues privately.

## 提交前

运行 python tools/check_versions.py --negative-test 和相应平台的 verify.yml 步骤。附版本、范围、失败复现、回退与证据等级。安装和 AI 反馈请使用专用模板。敏感问题走 SECURITY.md，不要把私人数据放进 Issue。
