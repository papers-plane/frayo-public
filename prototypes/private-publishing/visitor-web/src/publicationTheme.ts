export type PublicationLayout = "Grid" | "Masonry" | "Editorial" | "Story" | "Justified";
type Composition = "split" | "panorama" | "poster";
type Hero = { composition: Composition; screen: "compact" | "balanced" | "immersive" };

export type PublicationTheme = {
  definition: {
    apiMajor: 1 | 2;
    id: string;
    version: string;
    name: string;
    config: {
      paper: string; ink: string; accent: string; font: "serif" | "sans"; hero: Composition;
      align: "left" | "center"; nav: "chapters" | "minimal"; layouts: PublicationLayout[];
      columns: number; mobileColumns: number; gap: number; maxWidth: number;
      titleScale: number; chapterSpace: number; showNumbers: boolean;
    };
    hero?: { desktop: Hero; mobile: Hero };
  };
  digest: string;
  chapters: { title: string; text: string; layout: PublicationLayout; coverId: string | null; itemIds: string[] }[];
};

export const validColor = (color: string, fallback: string) => /^#[0-9a-f]{6}$/i.test(color) ? color : fallback;
