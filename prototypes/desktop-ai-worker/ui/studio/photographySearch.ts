const phrases = new Map([
  ["海边的日落", "sunset by the sea"],
  ["暖色调人像", "warm-toned portrait"],
  ["低饱和暗调", "dark muted colors"],
  ["胶片感", "film photography aesthetic"],
  ["逆光人像", "backlit portrait"],
  ["夜间街拍", "night street photography"],
  ["长曝光车流", "long exposure traffic light trails"],
  ["浅景深人像", "shallow depth of field portrait"],
  ["微距摄影", "macro photography"],
  ["模型摄影", "scale model photography"],
  ["桌面模型摄影", "tabletop scale model photography"],
  ["玩具摄影", "toy photography"],
  ["玩具人偶", "toy action figure"],
  ["高达模型", "Gundam model kit"],
  ["汽车模型", "scale model car"],
]);

export function photographyPhrase(query: string) {
  return phrases.get(query.trim().replace(/[。！？]+$/u, "").trim());
}

export async function searchWithPhotographyPhrase<T>(
  original: string,
  hint: string | undefined,
  search: (text: string) => Promise<T>,
) {
  if (hint) {
    try {
      return { result: await search(hint), mode: "photography" } as const;
    } catch {
      return { result: await search(original), mode: "fallback" } as const;
    }
  }
  return { result: await search(original), mode: "original" } as const;
}
