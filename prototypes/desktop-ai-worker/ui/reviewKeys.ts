export function reviewKey(key: string, modifiers: boolean, editing: boolean, repeat: boolean) {
  if (editing || modifiers || repeat) return;
  const flag = ({ p: "keep", x: "reject", u: "unmarked" } as Record<string, string>)[key.toLowerCase()];
  if (flag) return { action: "flag", value: flag };
  if (/^[1-5]$/.test(key)) return { action: "stars", value: key };
}
