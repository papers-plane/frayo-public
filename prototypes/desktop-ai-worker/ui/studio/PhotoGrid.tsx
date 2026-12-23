import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { gridWindow } from "./grid.ts";
import type { Photo } from "./model.ts";

type Props = {
  list: Photo[];
  size: number;
  loaded: boolean;
  storageKey: string;
  children: (photo: Photo, index: number) => ReactNode;
};

export function PhotoGrid({ list, size, loaded, storageKey, children }: Props) {
  const grid = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, height: 0, top: 0 });
  useLayoutEffect(() => {
    const parent = grid.current!.parentElement!;
    const measure = () => {
      const { clientWidth: width, clientHeight: height, scrollTop: top } = parent;
      if (width && height) setView({ width, height, top });
    };
    const scroll = () => {
      if (loaded && parent.clientHeight) localStorage.setItem(storageKey, String(parent.scrollTop));
      measure();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    parent.addEventListener("scroll", scroll);
    measure();
    return () => {
      observer.disconnect();
      parent.removeEventListener("scroll", scroll);
    };
  }, [loaded, storageKey]);

  // Restore only once both the committed pages and full scroll extent exist.
  const ready = loaded && !!view.width;
  useLayoutEffect(() => {
    if (ready) grid.current!.parentElement!.scrollTop = Number(localStorage.getItem(storageKey));
  }, [ready, storageKey]);
  const { start, end, style } = gridWindow(list.length, size, view.width || size + 40, view.height, view.top);
  return (
    <div ref={grid} className="tiles" style={{ ...style, overflowAnchor: "none" }}>
      {list.slice(start, end).map((photo, i) => children(photo, start + i))}
    </div>
  );
}
