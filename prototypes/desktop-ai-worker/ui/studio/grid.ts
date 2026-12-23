// Match .tiles padding/gap, 2px tile borders, .frame ratio and .caption height.
export function gridWindow(count: number, size: number, width: number, height: number, top: number) {
  const gap = 12, inner = Math.max(1, width - 40);
  const columns = Math.max(1, Math.floor((inner + gap) / (size + gap)));
  const cell = (inner + gap) / columns - gap;
  const row = (cell - 4) / 1.35 + 32;
  const step = row + gap, rows = Math.ceil(count / columns);
  const offset = Math.max(0, Math.min(top, rows * step + 22 - height) - 10);
  const first = Math.max(0, Math.floor(offset / step) - 2);
  const end = Math.min(rows, Math.ceil((offset + height) / step) + 2);
  return {
    start: first * columns,
    end: Math.min(count, end * columns),
    style: {
      gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
      gridAutoRows: row,
      paddingTop: 10 + first * step,
      paddingBottom: 24 + (rows - end) * step,
    },
  };
}
