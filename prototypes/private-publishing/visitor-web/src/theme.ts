export type LayoutId = "masonry" | "grid" | "editorial" | "fullscreen" | "filmstrip" | "story";
export type EnabledLayout = Extract<LayoutId, "masonry" | "grid">;
export type Theme = {
  id: string;
  version: string;
  apiMajor: number;
  config?: { palette?: string; defaultLayout?: LayoutId; spacing?: string };
};
export type MemoryKind = "on-this-day" | "weekend" | "place" | "time" | "holiday";
export type MemoryModule = { kind: MemoryKind; href: string; title: string };

const themes = {
  "portfolio@1.0.0": "masonry",
  "contact-sheet@1.0.0": "grid",
} as const;

const defaults = { palette: "paper", layout: "masonry", spacing: "airy", name: "portfolio" } as const;

export function resolveTheme(theme?: Theme) {
  const id = theme?.id + "@" + theme?.version;
  if (!theme || theme.apiMajor !== 1 || !Object.hasOwn(themes, id)) return defaults;
  const configured = theme.config?.defaultLayout;
  return {
    name: theme.id === "contact-sheet" ? "contact-sheet" : "portfolio",
    layout: configured === "masonry" || configured === "grid" ? configured : themes[id as keyof typeof themes],
    spacing: theme.config?.spacing === "compact" ? "compact" : "airy",
    palette: theme.config?.palette === "charcoal" ? "charcoal" : "paper",
  } as const;
}
