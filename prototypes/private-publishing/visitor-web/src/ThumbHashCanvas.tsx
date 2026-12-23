import { useEffect, useRef } from "react";
import { thumbHashToRGBA } from "thumbhash";

export function ThumbHashCanvas({ thumbHash, className }: {
  thumbHash?: string;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !thumbHash) return;
    canvas.width = 1;
    canvas.height = 1;
    if (thumbHash.length > 44 || !/^[A-Za-z0-9+/]+={0,2}$/.test(thumbHash)) return;
    try {
      const hash = Uint8Array.from(atob(thumbHash), byte => byte.charCodeAt(0));
      if (hash.length < 12 || hash.length > 32) return;
      const { w, h, rgba } = thumbHashToRGBA(hash);
      const context = canvas.getContext("2d");
      if (!context) return;
      canvas.width = w;
      canvas.height = h;
      const pixels = context.createImageData(w, h);
      pixels.data.set(rgba);
      context.putImageData(pixels, 0, 0);
    } catch {
      // Leave the canvas transparent so the existing solid color is visible.
    }
  }, [thumbHash]);

  return thumbHash ? <canvas ref={ref} className={className} aria-hidden="true" /> : null;
}
