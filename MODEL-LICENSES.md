# 可选模型与运行时代码

0.8.4 Preview 只允许候选包保留适配代码、校验清单与用户自行获取说明。模型、缓存、词表、分词器数据、Python 环境、GPU 运行库均不镜像，不预装。

|对象|代码定位和校验依据|权利判断|
|---|---|---|
|[Google SigLIP](https://huggingface.co/google/siglip-base-patch16-224) | worker/semantic.py，revision 7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed，model.safetensors SHA-256 2c63cb7d1f2e95ba501893cbb8faeb4ea9a3af295498d35097126228659c2af8 | 当前卡标 Apache-2.0。再分发前核对固定快照、处理器和 tokenizer 权利，保留许可证、修改说明、版权及适用 NOTICE。|
|[Helsinki-NLP OPUS-MT zh-en](https://huggingface.co/Helsinki-NLP/opus-mt-zh-en) | worker/translate_query.py，revision cf109095479db38d6df799875e34039d4938aaa6，pytorch_model.bin SHA-256 9d8ceb91d103ef89400c9d9d62328b4858743cf8924878aee3b8afc594242ce0 | 当前卡标 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。保留作者、来源、许可链接及修改标记，核查 source/target.spm、词表和配置覆盖范围，不附加限制。|

哈希来自产品源码，未下载权重，也未确认两个固定修订所有文件的独立授权。运行时代码 Transformers 4.57.6、[SentencePiece 0.2.1](https://github.com/google/sentencepiece/blob/v0.2.1/LICENSE) 为 Apache-2.0；Torch 2.11.0 基础包为 BSD-3-Clause。CPU、cu128、torchvision 0.26.0+cu128 实物和各自捆绑的第三方原生库、CUDA 组件需按 wheel 重新审查。Mock 使用标准库。曾在 RTX 4080 上完成 CUDA 组件测试，安装器 GPU 验收另行记录。
