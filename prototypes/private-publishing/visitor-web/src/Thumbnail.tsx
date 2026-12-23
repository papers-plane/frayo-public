import { useEffect, useRef, useState } from "react";
import type { Rendition } from "./api";
import { ThumbHashCanvas } from "./ThumbHashCanvas";

const MAX_REQUESTS = 3;
const PREFETCH_MARGIN = 160;
const queue = new Map<HTMLElement, { start: () => void; priority: boolean }>();
let active = 0;
let scheduled = false;

function drain() {
  if (scheduled || active >= MAX_REQUESTS || !queue.size) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    const candidates = [...queue].flatMap(([element, task]) => {
      const box = element.getBoundingClientRect();
      const distance = Math.max(0, -box.bottom, box.top - innerHeight);
      if (distance > PREFETCH_MARGIN) return [];
      const center = Math.abs((box.top + box.bottom) / 2 - innerHeight / 2);
      return [{ element, task, score: distance * 10_000 + center - (task.priority && distance === 0 ? innerHeight : 0) }];
    });
    candidates.sort((a, b) => a.score - b.score);
    for (const { element, task } of candidates.slice(0, MAX_REQUESTS - active)) {
      queue.delete(element);
      task.start();
    }
  });
}

export function Thumbnail({ source, alt, thumbHash, priority = false, onReady }: {
  source: Rendition;
  alt: string;
  thumbHash?: string;
  priority?: boolean;
  onReady?: () => void;
}) {
  const frame = useRef<HTMLSpanElement>(null);
  const finish = useRef<() => void>(() => {});
  const [state, setState] = useState<"waiting" | "loading" | "ready" | "failed">("waiting");

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let settled = false;
    function release() {
      if (!running) return;
      running = false;
      clearTimeout(timer);
      active--;
      drain();
    }
    function start() {
      running = true;
      active++;
      finish.current = () => {
        settled = true;
        release();
      };
      setState("loading");
      timer = setTimeout(() => {
        setState("failed");
        finish.current();
      }, 20_000);
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) queue.delete(element);
      else if (!running && !settled) {
        queue.set(element, { start, priority });
        drain();
      }
    }, { rootMargin: `${PREFETCH_MARGIN}px 0px` });
    observer.observe(element);
    return () => {
      observer.disconnect();
      queue.delete(element);
      release();
    };
  }, [priority]);

  return <span className="thumbnail-frame" ref={frame}>
    {(state === "loading" || state === "ready") &&
      <ThumbHashCanvas className="thumbnail-placeholder" thumbHash={thumbHash} />}
    {state === "failed" && <span className="thumbnail-unavailable" role="img" aria-label={alt || "图片暂不可用"}>图片暂不可用</span>}
    {(state === "loading" || state === "ready") && <img src={source.url} alt={alt}
      width={source.width} height={source.height} decoding="async" fetchPriority={priority ? "high" : "auto"}
      className={state === "ready" ? "thumbnail-ready" : undefined}
      onLoad={() => { setState("ready"); finish.current(); onReady?.(); }}
      onError={() => { setState("failed"); finish.current(); }} />}
  </span>;
}
