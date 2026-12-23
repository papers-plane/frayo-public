import { useState } from "react";
import { Picture } from "./catalog.tsx";
import { catalogId, move, type Album, type Photo } from "./model.ts";
import { moveStoryPhoto, removeStoryChapter, storyChapters, type StoryChapter } from "./story.ts";

export function StoryEditor({ a, map, save }: {
  a: Album;
  map: Map<string, Photo>;
  save: (a: Album) => void;
}) {
  const chapters = storyChapters(a, map);
  const [chapterId, chooseChapter] = useState("");
  const [photoId, choosePhoto] = useState("");
  const chapter = chapters.find(entry => entry.id === chapterId) ?? chapters[0];
  const index = chapters.indexOf(chapter);
  const key = chapter?.keys.includes(photoId) ? photoId : chapter?.keys[0];
  const photo = key ? map.get(key) : undefined;
  const photoIndex = key ? chapter.keys.indexOf(key) : -1;
  const others = chapters.filter(entry => entry !== chapter);
  const [destination, setDestination] = useState("");
  const target = others.find(entry => entry.id === destination);
  const update = (storyChapters: StoryChapter[]) => save({ ...a, storyChapters });
  const edit = (patch: Partial<StoryChapter>) => update(chapters.map(entry => entry === chapter ? { ...entry, ...patch } : entry));
  function add() {
    const id = crypto.randomUUID();
    update([...chapters, { id, title: "新章节", text: "", keys: [] }]);
    chooseChapter(id);
  }
  function deleteChapter() {
    if (chapters.length > 1) update(removeStoryChapter(chapters, chapter.id));
  }
  return (
    <>
      <div className="row">
        <strong>故事章节</strong>
        <button disabled={chapters.length >= 100} onClick={add}>添加章节</button>
      </div>
      <small>{a.storyChapters?.length ? "手工编排 · 空章节不进入预览和发布" : "按拍摄月份分组 · 可在此基础上编辑"}</small>
      {chapter && (
        <>
          <label>
            当前章节
            <select value={chapter.id} onChange={ev => chooseChapter(ev.target.value)}>
              {chapters.map((entry, i) => <option key={entry.id} value={entry.id}>{i + 1}. {entry.title}（{entry.keys.length} 张）</option>)}
            </select>
          </label>
          <div className="row">
            <button disabled={index === 0} onClick={() => update(move(chapters, index, index - 1))}>章节前移</button>
            <button disabled={index === chapters.length - 1} onClick={() => update(move(chapters, index, index + 1))}>章节后移</button>
            <button disabled={chapters.length < 2} onClick={deleteChapter}>移除章节并保留照片</button>
          </div>
          <ChapterDetails key={JSON.stringify([chapter.id, chapter.title, chapter.text])} chapter={chapter} save={edit} />
          {chapter.keys.length > 0 && (
            <>
              <label>
                章内照片
                <select value={key} onChange={ev => choosePhoto(ev.target.value)}>
                  {chapter.keys.map((item, i) => (
                    <option value={item} key={item}>
                      {i + 1}. {map.get(item)?.path.split(/[\\/]/).pop() ?? "照片"}{a.edits[item]?.hidden ? " · 已隐藏" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {photo && <div className="strip order-strip">
                <Picture p={photo} library={catalogId(a)} />
              </div>}
              <div className="row">
                <button disabled={photoIndex === 0} onClick={() => edit({ keys: move(chapter.keys, photoIndex, photoIndex - 1) })}>照片前移</button>
                <button disabled={photoIndex === chapter.keys.length - 1} onClick={() => edit({ keys: move(chapter.keys, photoIndex, photoIndex + 1) })}>照片后移</button>
                <button disabled={!!key && a.edits[key]?.hidden} aria-pressed={!!key && chapter.cover === key}
                  onClick={() => edit({ cover: chapter.cover === key ? undefined : key })}>
                  {chapter.cover && chapter.cover === key ? "清除章节封面" : "设为章节封面"}
                </button>
              </div>
              {others.length > 0 && (
                <div className="row">
                  <label>
                    移到章节
                    <select value={target?.id ?? ""} onChange={ev => setDestination(ev.target.value)}>
                      <option value="">选择章节</option>
                      {others.map(entry => <option value={entry.id} key={entry.id}>{entry.title}</option>)}
                    </select>
                  </label>
                  <button disabled={!key || !target} onClick={() => {
                    if (!key || !target) return;
                    update(moveStoryPhoto(chapters, key, target.id));
                    chooseChapter(target.id);
                    choosePhoto(key);
                    setDestination("");
                  }}>移动照片</button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}

function ChapterDetails({ chapter, save }: { chapter: StoryChapter; save: (patch: Partial<StoryChapter>) => void }) {
  const [title, setTitle] = useState(chapter.title);
  const [text, setText] = useState(chapter.text);
  return <form onSubmit={ev => {
    ev.preventDefault();
    if (title.trim()) save({ title: title.trim(), text });
  }}>
    <label>章节标题<input value={title} maxLength={120} onChange={ev => setTitle(ev.target.value)} /></label>
    <label>章节介绍<textarea value={text} maxLength={500} onChange={ev => setText(ev.target.value)} /></label>
    <button disabled={!title.trim() || (title.trim() === chapter.title && text === chapter.text)}>保存章节文字</button>
  </form>;
}
