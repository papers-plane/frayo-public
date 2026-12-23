import { columnCount, editorialRows, justifiedRows } from "./rows";
import { useEffect, useRef, useState } from "react";
import type { Gallery, Photo } from "./api";
import { photoUrl } from "./routes";
import { Thumbnail } from "./Thumbnail";

export function PublishedTiles({
  page,
  site = "",
  gallery = "",
  photos,
  render,
  open,
  sequence = "sequence",
  offset = 0,
}: {
  page: NonNullable<Gallery["page"]>;
  site?: string;
  gallery?: string;
  render?: (photo: Photo) => React.ReactNode;
  open?: (photo: Photo) => void;
  sequence?: string;
  offset?: number;
  photos: Photo[];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(640);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      resize(entry.contentRect.width),
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const ratios = photos.map(
    ({ renditions: { display: p } }) => p.width / p.height,
  );
  const cards = photos.map((p, i) => {
    const src = p.renditions.display;
    return (
      <a
        key={p.id}
        id={"photo-" + p.id}
        onClick={
          open
            ? (e) => {
                e.preventDefault();
                open(p);
              }
            : undefined
        }
        href={open ? "#photo-" + p.id : photoUrl(site, gallery, p.id)}
        className={p.wide ? "wide" : ""}
        aria-label={p.caption || "照片 " + (i + 1)}
        style={
          {
            "--focus": (p.focus ?? 50) + "%",
            "--ratio": src.width / src.height,
          } as React.CSSProperties
        }
      >
        {render ? (
          render(p)
        ) : (
          <Thumbnail
            key={src.url}
            source={src}
            alt={p.caption}
            priority={i < 2}
          />
        )}
        {p.caption && (
          <span className="print-caption">
            <i>{String(offset + i + 1).padStart(2, "0")}</i>
            {p.caption}
          </span>
        )}
      </a>
    );
  });
  const { gap, columns, templateId } = page;
  return (
    <div
      id={sequence}
      ref={ref}
      className={"version-wall " + templateId}
      style={
        {
          "--spacing": gap + "px",
          "--cols": columnCount(width, columns),
        } as React.CSSProperties
      }
    >
      {templateId === "Editorial"
        ? editorialRows(ratios.map((r) => r < 1)).map(
            ({ start, end, kind }) => (
              <div
                key={start}
                className={"spread " + kind}
                style={
                  {
                    "--proportions": ratios
                      .slice(start, end)
                      .map((n) => "minmax(0," + n + "fr)")
                      .join(" "),
                  } as React.CSSProperties
                }
              >
                {cards.slice(start, end)}
              </div>
            ),
          )
        : templateId === "Justified"
          ? justifiedRows(
              ratios,
              width,
              Math.min(340, width / columns),
              gap,
            ).map(({ start, end, height }) => (
              <div key={start} style={{ display: "flex", gap }}>
                {cards.slice(start, end).map((card, i) => (
                  <div
                    key={card.key}
                    style={{ width: height * ratios[start + i] }}
                  >
                    {card}
                  </div>
                ))}
              </div>
            ))
          : cards}
    </div>
  );
}
