type IndexCounts = {
  total: number;
  processed: number;
  pending: number;
  failed: number;
};

export type LibraryAiStatus = IndexCounts & {
  state: string;
  workerBusy?: boolean;
  resumable?: boolean;
  task?: IndexCounts | null;
};

export const indexActive = (status?: LibraryAiStatus) =>
  ["running", "pausing", "cancelling"].includes(status?.state ?? "");

const labels: Record<string, string> = {
  idle: "空闲",
  running: "分析中",
  pausing: "正在暂停",
  paused: "已暂停",
  cancelling: "正在取消",
  cancelled: "已取消",
  complete: "已完成",
  changes_pending: "其余照片待分析",
  partial: "部分照片处理失败",
  model_missing: "请准备本地 SigLIP 模型文件。",
  model_hash_mismatch: "SigLIP 模型校验失败，请重新准备模型文件。",
  model_revision_mismatch: "SigLIP 模型版本不匹配。",
  cuda_unavailable: "CUDA 不可用，请检查驱动或手动选择 CPU。",
  worker_runtime_not_configured: "没有配置本地 AI 运行环境。",
  runtime_missing: "本地 AI 运行环境缺少依赖，请联系维护者检查。",
  backend_init_failed: "所选设备的 AI 环境无法初始化。可改用 CPU 重试。",
  semantic_dependencies_missing: "本地 AI 运行环境缺少语义推理依赖。",
  worker_not_ready: "请启动 CUDA 或 CPU Worker。",
  worker_busy: "本地 AI 正在处理其他任务，请稍后重试。",
  worker_verification_failed: "无法完成本地推理检查，请重试。",
  invalid_embedding: "推理返回的数据校验失败，请检查本地 AI 环境。",
  worker_timeout: "Worker 请求超时，可继续已保存的分析任务。",
  out_of_memory: "显存不足，可停止 Worker 后手动选择 CPU。",
  index_busy: "另一个图库正在分析。",
  no_pending_index_task: "没有可继续的任务。",
  seed_not_indexed: "这张照片尚未建立语义索引。",
  enable_local_map_first: "请先在地图中为此图库启用地点。",
};

export const aiMessage = (value: string) => labels[value] ?? value;
