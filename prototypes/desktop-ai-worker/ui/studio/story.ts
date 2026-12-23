import { effectiveMetadata } from "./curation.ts";
import { displayed, type Album, type Photo } from "./model.ts";

export type StoryChapter = {
  id: string;
  title: string;
  text: string;
  keys: string[];
  cover?: string;
};

export type StorySlot = {
  title: string;
  text: string;
  start: number;
  end: number;
  cover: number | null;
};

export function storyChapters(a: Album, photos: ReadonlyMap<string, Photo>): StoryChapter[] {
  if (!a.storyChapters?.length) {
    const chapters: StoryChapter[] = [];
    for (const key of a.order) {
      const photo = photos.get(key);
      const month = photo && effectiveMetadata(photo, a.confirmedMetadata?.[key]).day?.slice(0, 7);
      const title = month || "未注明拍摄日期";
      const last = chapters.at(-1);
      if (last?.title === title) last.keys.push(key);
      else chapters.push({ id: "month-" + chapters.length, title, text: "", keys: [key] });
    }
    return chapters;
  }
  const remaining = new Set(a.order);
  const chapters = a.storyChapters.map(chapter => ({
    ...chapter, keys: chapter.keys.filter(key => remaining.delete(key)),
  }));
  chapters.at(-1)!.keys.push(...remaining);
  return chapters;
}

export function visibleStory(a: Album, photos: ReadonlyMap<string, Photo>): StoryChapter[] {
  const visible = new Set(displayed(a));
  return storyChapters(a, photos).map(chapter => {
    const keys = chapter.keys.filter(key => visible.has(key));
    return { ...chapter, keys, cover: chapter.cover && keys.includes(chapter.cover) ? chapter.cover : undefined };
  }).filter(chapter => chapter.keys.length > 0);
}

export function removeStoryChapter(chapters: StoryChapter[], id: string): StoryChapter[] {
  const index = chapters.findIndex(chapter => chapter.id === id);
  if (index < 0) return chapters;
  const removed = chapters[index];
  return chapters.filter(chapter => chapter.id !== id).map(chapter => {
    if (chapter === chapters[index - 1]) return { ...chapter, keys: [...chapter.keys, ...removed.keys] };
    if (index === 0 && chapter === chapters[1]) return { ...chapter, keys: [...removed.keys, ...chapter.keys] };
    return chapter;
  });
}

export function moveStoryPhoto(chapters: StoryChapter[], key: string, target: string): StoryChapter[] {
  return chapters.map(chapter => ({
    ...chapter,
    keys: chapter.id === target ? [...chapter.keys.filter(item => item !== key), key] : chapter.keys.filter(item => item !== key),
    cover: chapter.id !== target && chapter.cover === key ? undefined : chapter.cover,
  }));
}

export function storySlots(chapters: StoryChapter[]): StorySlot[] {
  let start = 0;
  return chapters.map(chapter => {
    const end = start + chapter.keys.length;
    const index = chapter.cover ? chapter.keys.indexOf(chapter.cover) : -1;
    const result = { title: chapter.title, text: chapter.text, start, end, cover: index < 0 ? null : start + index };
    start = end;
    return result;
  });
}
