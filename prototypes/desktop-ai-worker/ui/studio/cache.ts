// Only compressed bytes are retained. Each mounted consumer owns its URL.
export class ThumbnailCache {
  private entries = new Map<string, Blob>();
  private bytes = 0;
  private limit: number;
  private budget: number;
  constructor(limit = 128, budget = 12 * 1024 * 1024) {
    this.limit = limit;
    this.budget = budget;
  }
  get(key: string) {
    const value = this.entries.get(key);
    if (value) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }
  put(key: string, blob: Blob) {
    const old = this.entries.get(key);
    if (old) {
      this.entries.delete(key);
      this.bytes -= old.size;
    }
    if (blob.size > this.budget) return;
    this.entries.set(key, blob);
    this.bytes += blob.size;
    while (this.entries.size > this.limit || this.bytes > this.budget) {
      const [first, value] = this.entries.entries().next().value!;
      this.entries.delete(first);
      this.bytes -= value.size;
    }
  }
}
