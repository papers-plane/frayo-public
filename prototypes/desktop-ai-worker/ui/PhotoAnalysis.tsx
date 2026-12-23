import { invoke } from "@tauri-apps/api/core";
import { useState, type FormEvent } from "react";

type Mode = "exact" | "similar";
interface Photo {
  rootId: number;
  source: string;
  path: string;
  offline: boolean;
}
interface Group {
  anchor: Photo;
  members: { photo: Photo; distance: number | null }[];
  count: number;
}
interface GroupPage {
  groups: Group[];
  nextOffset: number | null;
}
interface Metadata {
  photo: Photo;
  format: string | null;
  bytes: number | null;
  width: number | null;
  height: number | null;
  orientation: number | null;
  captureLocal: string | null;
  captureOffset: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lensModel: string | null;
  focalMm: number | null;
  aperture: number | null;
  exposureS: number | null;
  iso: number | null;
  latitude: number | null;
  longitude: number | null;
  exifState: string | null;
  perceptualState: string | null;
}

function PhotoPath({ photo }: { photo: Photo }) {
  return <span className="analysis-path">
    {photo.path}<small>{photo.source}{photo.offline ? " · 来源离线" : ""}</small>
  </span>;
}

function PhotoDetails({ item }: { item: Metadata }) {
  const dimensions = item.width && item.height ? `${item.width} × ${item.height}` : null;
  const gps = item.latitude !== null && item.longitude !== null
    ? `${item.latitude.toFixed(6)}, ${item.longitude.toFixed(6)}` : null;
  const labels: [string, string | number | null][] = [
    ["格式", item.format?.toUpperCase() ?? null],
    ["文件大小", item.bytes === null ? null : `${item.bytes.toLocaleString()} 字节`],
    ["尺寸", dimensions],
    ["EXIF 方向", item.orientation],
    ["拍摄时间", item.captureLocal ? `${item.captureLocal.replace("T", " ")} ${item.captureOffset ?? "时区未知"}` : null],
    ["相机", [item.cameraMake, item.cameraModel].filter(Boolean).join(" ") || null],
    ["镜头", item.lensModel],
    ["焦距", item.focalMm === null ? null : `${item.focalMm} mm`],
    ["光圈", item.aperture === null ? null : `f/${item.aperture}`],
    ["快门", item.exposureS === null ? null : `${item.exposureS} 秒`],
    ["ISO", item.iso],
    ["GPS（仅本地）", gps],
  ];
  const notice = item.exifState === null ? "请扫描该来源以读取元数据。"
    : item.exifState === "damaged" ? "EXIF 部分或全部不可读。"
    : item.exifState === "missing" ? "无 EXIF。" : "";
  return <li>
    <PhotoPath photo={item.photo} />
    {notice && <p className="notice">{notice}</p>}
    {item.perceptualState === "limited" && <p className="notice">图片超过视觉相似处理的资源限制。</p>}
    {item.perceptualState === "decode_error" && <p className="notice">像素解码失败，无法计算感知哈希。</p>}
    <dl className="analysis-fields">
      {labels.map(([label, value]) => value === null ? null : <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  </li>;
}

export function PhotoAnalysis({ library }: { library: string }) {
  const [mode, setMode] = useState<Mode>();
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<GroupPage>();
  const [groupBusy, setGroupBusy] = useState(false);
  const [metadataBusy, setMetadataBusy] = useState(false);
  const [groupError, setGroupError] = useState("");
  const [metadataError, setMetadataError] = useState("");
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Metadata[]>();

  async function loadGroups(nextMode: Mode, nextOffset: number) {
    setGroupBusy(true);
    setGroupError("");
    setMode(nextMode);
    setOffset(nextOffset);
    setPage(undefined);
    try {
      setPage(await invoke<GroupPage>("duplicate_groups", { library, mode: nextMode, offset: nextOffset }));
    } catch (error) {
      setGroupError(String(error));
    } finally {
      setGroupBusy(false);
    }
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMetadataBusy(true);
    setMetadataError("");
    setFound(undefined);
    try {
      setFound(await invoke<Metadata[]>("photo_metadata", { library, term }));
    } catch (error) {
      setMetadataError(String(error));
    } finally {
      setMetadataBusy(false);
    }
  }

  return <section className="analysis-workspace" aria-label="照片分析">
    <h2>照片分析</h2>
    <form className="library-form" onSubmit={search}>
      <label htmlFor="metadata-search">查询照片元数据</label>
      <input id="metadata-search" value={term} placeholder="文件名或相对路径" maxLength={300}
        onChange={(event) => setTerm(event.target.value)} />
      <button className="secondary-button" disabled={!term.trim() || metadataBusy} type="submit">
        {metadataBusy ? "查询中…" : "查询"}
      </button>
    </form>
    {metadataError && <p className="error" role="alert">{metadataError}</p>}
    {found && (found.length
      ? <ul className="analysis-results">{found.map((item) =>
          <PhotoDetails key={`${item.photo.rootId}:${item.photo.path}`} item={item} />)}</ul>
      : <p role="status">没有找到已扫描的照片。</p>)}

    <div className="analysis-controls">
      <button className="secondary-button" disabled={groupBusy} aria-pressed={mode === "exact"}
        onClick={() => void loadGroups("exact", 0)}>完全重复</button>
      <button className="secondary-button" disabled={groupBusy} aria-pressed={mode === "similar"}
        onClick={() => void loadGroups("similar", 0)}>视觉相似</button>
      {mode && <button className="secondary-button" disabled={groupBusy}
        onClick={() => void loadGroups(mode, offset)}>刷新</button>}
    </div>
    {mode === "similar" && <p className="notice">每组按首张照片匹配。相似候选仅供人工比较。</p>}
    {groupBusy && <p role="status">正在计算分组…</p>}
    {groupError && <p className="error" role="alert">{groupError}</p>}
    {page && <div>
      {page.groups.length ? <ul className="analysis-results">
        {page.groups.map((group) => <li key={`${group.anchor.rootId}:${group.anchor.path}`}>
          <strong>{group.count + 1} 张{mode === "exact" ? "完全相同" : "候选"}</strong>
          <PhotoPath photo={group.anchor} />
          <ul className="analysis-members">
            {group.members.map(({ photo, distance }) => <li key={`${photo.rootId}:${photo.path}`}>
              <PhotoPath photo={photo} />
              {distance !== null && <small>哈希距离 {distance}</small>}
            </li>)}
          </ul>
          {group.count > group.members.length && <small>当前显示前 {group.members.length} 个匹配。</small>}
        </li>)}
      </ul> : <p role="status">本页没有匹配。</p>}
      {mode && page.nextOffset !== null && <button className="secondary-button"
        onClick={() => void loadGroups(mode, page.nextOffset ?? 0)}>检查下一页</button>}
    </div>}
  </section>;
}
