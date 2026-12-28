/** Bounded least-recently-used client state. Expired and then least recently used entries are evicted. */
export class ClientBuckets<T> {
  private entries = new Map<string, { value: T; touched: number }>();
  constructor(private readonly create: () => T, private readonly ttl: number,
    private readonly now: () => number = () => performance.now(), private readonly capacity = 1000) {}
  get(key: string): T {
    const time = this.now();
    for (const [id, entry] of this.entries) if (time - entry.touched >= this.ttl) this.entries.delete(id);
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.capacity) this.entries.delete(this.entries.keys().next().value!);
      entry = { value: this.create(), touched: time }; this.entries.set(key, entry);
    }
    this.entries.delete(key); this.entries.set(key, entry);
    entry.touched = time;
    return entry.value;
  }
}
