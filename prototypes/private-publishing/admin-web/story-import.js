export function readStoryDraft(raw, releaseId, items) {
  if (raw.length > 100_000) throw Error("章节草稿过大");
  let draft;
  try {
    draft = JSON.parse(raw);
  } catch {
    throw Error("请粘贴从 Desktop 复制的完整章节草稿");
  }
  if (draft?.version !== 1 || draft.releaseId !== releaseId) throw Error("章节草稿与正在查看的发布版本不匹配");
  if (!Array.isArray(draft.itemIds) || draft.itemIds.length !== items.length ||
      items.some((item, index) => draft.itemIds[index] !== item.id)) {
    throw Error("章节草稿中的照片或顺序与此版本不一致");
  }
  if (!Array.isArray(draft.chapters) || !draft.chapters.length || draft.chapters.length > 100) {
    throw Error("章节数量无效");
  }
  let next = 0;
  const chapters = draft.chapters.map(chapter => {
    if (typeof chapter?.title !== "string" || !chapter.title.trim() || Array.from(chapter.title).length > 120 ||
        typeof chapter.text !== "string" || Array.from(chapter.text).length > 500) throw Error("章节标题或介绍无效");
    const { start, end, cover } = chapter;
    if (start !== next || !Number.isInteger(end) || end <= start || end > items.length) {
      throw Error("章节应按顺序完整分配每张照片");
    }
    if (cover !== null && (!Number.isInteger(cover) || cover < start || cover >= end)) {
      throw Error("章节封面须属于当前章节");
    }
    next = end;
    return {
      title: chapter.title.trim(), text: chapter.text, layout: "Story",
      coverId: cover === null ? null : items[cover].id,
      itemIds: items.slice(start, end).map(item => item.id),
    };
  });
  if (next !== items.length) throw Error("章节应按顺序完整分配每张照片");
  return chapters;
}
