export type MediaProcessing = {
  required: boolean;
  ready: boolean;
  total: number;
  succeeded: number;
  failed: number;
};

export type ReleaseReceipt = {
  id: string;
  state: string;
  mediaProcessing?: MediaProcessing;
  currentlyPublished?: boolean;
  withdrawn?: boolean;
};

export function mediaProgress(media?: MediaProcessing) {
  if (!media?.required) return "";
  const count = `服务器媒体处理 ${media.succeeded} / ${media.total} 项`;
  if (media.failed) return `${count} · ${media.failed} 项失败，修复后可发布`;
  return `${count} · ${media.ready ? "处理完成" : "完成后可发布"}`;
}

export function uploadSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1048576).toFixed(1)} MiB`;
}
