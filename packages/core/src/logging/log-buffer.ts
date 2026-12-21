import type { LogEntry } from "@ts-ha/shared";

export type { LogEntry } from "@ts-ha/shared";

/**
 * Callback for newly-stored log entries. See {@link LogBuffer.subscribe}.
 * @internal
 */
export type LogBufferListener = (entry: LogEntry) => void;

/**
 * Query options for filtering log entries.
 * @internal
 */
export interface LogQuery {
  /** Filter by automation name. */
  automation?: string;
  /** Minimum pino level (10=trace, 20=debug, 30=info, 40=warn, 50=error, 60=fatal). */
  level?: number;
  /** Maximum entries to return (default: 50). */
  limit?: number;
}

/**
 * In-memory ring buffer of recent log entries with filtered queries.
 * @internal
 */
export class LogBuffer {
  private readonly buffer: LogEntry[];
  private writeIndex = 0;
  private count = 0;
  private readonly capacity: number;
  private readonly listeners: Set<LogBufferListener> = new Set();

  constructor(capacity = 1000) {
    this.capacity = capacity;
    this.buffer = new Array(capacity);
  }

  /**
   * Store each newline-delimited JSON line of a pino chunk independently; notify
   * subscribers asynchronously via `setImmediate` after `write()` returns.
   */
  write(chunk: string): boolean {
    const newEntries: LogEntry[] = [];
    for (const line of chunk.split("\n")) {
      if (line.length === 0) continue;
      try {
        const entry = JSON.parse(line) as LogEntry;
        this.buffer[this.writeIndex] = entry;
        this.writeIndex = (this.writeIndex + 1) % this.capacity;
        if (this.count < this.capacity) this.count++;
        newEntries.push(entry);
      } catch {
        // Ignore unparseable lines; other valid lines in the chunk still store.
      }
    }

    if (newEntries.length > 0 && this.listeners.size > 0) {
      setImmediate(() => {
        for (const entry of newEntries) {
          this.notify(entry);
        }
      });
    }

    return true;
  }

  /** Subscribe to newly-stored entries; returns an unsubscribe function. */
  subscribe(listener: LogBufferListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Notify every subscriber of one entry, isolating a throwing listener. */
  private notify(entry: LogEntry): void {
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // A throwing listener must not stop storage or delivery to the others.
        // Deliberately not logged: LogBuffer has no logger, and adding one risks
        // reopening the log-feeds-itself cycle this delivery path exists to cut.
      }
    }
  }

  /** Query entries oldest first, returning the last `limit`. */
  query(options: LogQuery = {}): LogEntry[] {
    const { automation, level, limit = 50 } = options;

    const entries: LogEntry[] = [];
    const start = this.count < this.capacity ? 0 : this.writeIndex;

    for (let i = 0; i < this.count; i++) {
      const idx = (start + i) % this.capacity;
      const entry = this.buffer[idx];
      if (!entry) continue;

      if (automation && entry.automation !== automation) continue;
      if (level !== undefined && entry.level < level) continue;

      entries.push(entry);
    }

    return entries.slice(-limit);
  }
}
