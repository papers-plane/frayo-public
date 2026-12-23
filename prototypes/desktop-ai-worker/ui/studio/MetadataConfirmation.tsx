import { useState } from "react";
import { calendarDate, confirmMetadata } from "./curation.ts";
import type { Album, Photo } from "./model.ts";

export function MetadataConfirmation({ album, photo, save }: {
  album: Album;
  photo: Photo;
  save: (next: Album) => void;
}) {
  const confirmed = album.confirmedMetadata?.[photo.sha];
  const [date, setDate] = useState(confirmed?.date ?? "");
  const [make, setMake] = useState(confirmed?.make ?? "");
  const [model, setModel] = useState(confirmed?.model ?? "");
  const dirty = date !== (confirmed?.date ?? "") || make.trim() !== (confirmed?.make ?? "")
    || model.trim() !== (confirmed?.model ?? "");
  return (
    <details>
      <summary>拍摄信息补充</summary>
      <p>文件元数据 · {photo.capturedAt || "无拍摄时间"} · {[photo.cameraMake, photo.cameraModel].filter(Boolean).join(" ") || "无相机信息"}</p>
      <p>确认后的信息用于此影集的搜索和整理。留空时沿用文件字段，补充日期不会生成拍摄时刻。</p>
      {confirmed && <p>当前由你确认 · {[confirmed.date, confirmed.make, confirmed.model].filter(Boolean).join(" · ")}</p>}
      <form onSubmit={(event) => {
        event.preventDefault();
        if (dirty && (!date || calendarDate(date))) save(confirmMetadata(album, photo.sha, { date, make, model }));
      }}>
        <label>确认拍摄日期 <input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label>确认相机品牌 <input value={make} maxLength={100} onChange={(event) => setMake(event.target.value)} /></label>
        <label>确认相机型号 <input value={model} maxLength={100} onChange={(event) => setModel(event.target.value)} /></label>
        {date && !calendarDate(date) && <small role="alert">请输入有效拍摄日期。</small>}
        <div className="row">
          <button className="primary" disabled={!dirty || !!(date && !calendarDate(date))}>保存补充信息</button>
          {confirmed && <button type="button" onClick={() => save(confirmMetadata(album, photo.sha, {}))}>恢复文件元数据</button>}
        </div>
      </form>
    </details>
  );
}
