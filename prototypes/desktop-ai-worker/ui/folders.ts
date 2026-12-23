export type FolderSelection = string | string[] | null;

export function mergeFolders(current: readonly string[], selection: FolderSelection): string[] {
  const added = selection === null ? [] : [selection].flat();
  return [...new Set([...current, ...added])];
}

export function folderName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).at(-1) || path;
}
