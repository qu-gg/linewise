/**
 * Retains at most `limit` bytes of appended UTF-8 text.
 *
 * Appending only enqueues the incoming chunk and trims from the head, so a
 * long-running stream never re-encodes the whole retained transcript per
 * chunk. Snapshots allocate only when a caller actually needs one.
 */
export class BoundedOutput {
  private chunks: Buffer[] = [];
  private head = 0;
  private size = 0;
  private truncated = false;

  constructor(private readonly limit: number) {}

  get wasTruncated(): boolean {
    return this.truncated;
  }

  append(text: string): void {
    if (!text) return;
    const chunk = Buffer.from(text);
    if (!chunk.length) return;
    if (this.limit === 0) {
      this.truncated = true;
      this.clear();
      return;
    }
    if (chunk.length >= this.limit) {
      this.truncated = true;
      this.chunks = [chunk.subarray(chunk.length - this.limit)];
      this.head = 0;
      this.size = this.limit;
      return;
    }
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (this.size <= this.limit) return;
    this.truncated = true;
    let excess = this.size - this.limit;
    while (excess > 0) {
      const first = this.chunks[0]!;
      const available = first.length - this.head;
      if (available <= excess) {
        this.chunks.shift();
        this.head = 0;
        this.size -= available;
        excess -= available;
      } else {
        this.head += excess;
        this.size -= excess;
        excess = 0;
      }
    }
  }

  clear(): void {
    this.chunks = [];
    this.head = 0;
    this.size = 0;
  }

  snapshot(): string {
    if (!this.size) return '';
    let bytes: Buffer;
    if (this.chunks.length === 1) {
      bytes = this.chunks[0]!.subarray(this.head);
    } else {
      bytes = Buffer.allocUnsafe(this.size);
      let offset = 0;
      for (let index = 0; index < this.chunks.length; index++) {
        const chunk = this.chunks[index]!;
        const start = index === 0 ? this.head : 0;
        offset += chunk.copy(bytes, offset, start);
      }
    }
    let start = 0;
    while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
    return bytes.toString('utf8', start);
  }
}
