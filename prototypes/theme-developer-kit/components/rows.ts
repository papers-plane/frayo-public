// Gallery design-preview d45d6d4
/* Row geometry is independent of browser state and the photo renderer. */
export function justifiedRows(ratios: number[], width: number, target: number, gap: number) {
  if (width <= 0 || !ratios.length) return [];
  const rows: { start: number; end: number; height: number; filled: boolean }[] = [];
  let start = 0;
  let sum = 0;
  const heightFor = (count: number, total: number) => (width - (count - 1) * gap) / total;
  const append = (end: number, total: number, last = false) => {
    const count = end - start;
    const fit = heightFor(count, total);
    const height = last ? Math.min(target, fit) : fit;
    rows.push({ start, end, height, filled: !last || fit <= target });
    start = end;
  };
  for (let index = 0; index < ratios.length; index++) {
    const ratio = ratios[index];
    const count = index - start + 1;
    const withPhoto = heightFor(count, sum + ratio);
    if (count > 1 && withPhoto <= target) {
      const before = heightFor(count - 1, sum);
      // Avoid a very tall row when a panorama follows a narrow photo.
      if ((before <= target * 1.35 && before - target <= target - withPhoto) || withPhoto <= 0) {
        append(index, sum);
        sum = ratio;
        if (heightFor(1, sum) <= target) {
          append(index + 1, sum);
          sum = 0;
        }
      } else {
        append(index + 1, sum + ratio);
        sum = 0;
      }
    } else if (withPhoto <= target) {
      append(index + 1, ratio);
      sum = 0;
    } else {
      sum += ratio;
    }
  }
  if (start < ratios.length) append(ratios.length, sum, true);
  return rows;
}

// Publication renderer v1. Both builds consume this file verbatim.
export function editorialRows(portrait: boolean[]) {
  const rows: {start: number; end: number; kind: string}[] = [];
  for (let start = 0; start < portrait.length;) {
    const trio = portrait.slice(start, start + 3);
    const mixed = trio.length === 3 && trio.filter(Boolean).length === 1;
    const kind = mixed && rows.at(-1)?.kind !== "triptych"
      ? "triptych" : ["essay", "pair", "plate", "offset"][rows.length % 4];
    const end = start + (kind === "triptych" ? 3 : kind === "pair" || kind === "offset" ? 2 : 1);
    rows.push({start, end, kind});
    start = end;
  }
  return rows;
}

export function columnCount(width: number, columns: number) {
  return Math.min(columns, Math.max(1, Math.floor(width / 145)));
}
