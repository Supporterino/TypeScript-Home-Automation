import type { Logger } from "pino";
import type { HttpClient } from "./http-client.js";

interface CacheEntry {
  data: unknown;
  fetchedAt: number;
}

/** The only caller-supplied fields the client may log. */
interface CacheLogCoordinates {
  readonly latitude?: number;
  readonly longitude?: number;
}

const DEFAULT_MAX_ENTRIES = 100;

/**
 * Per-instance, string-keyed JSON cache with a fixed TTL and a bounded entry count.
 *
 * The cache key is opaque to this class and is never logged; callers pass a
 * provider label so failure logs stay identifiable without exposing the URL.
 */
export class CachedJsonClient {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly http: HttpClient,
    private readonly logger: Logger,
    private readonly providerLabel: string,
    private readonly ttlMs = 5 * 60 * 1000,
    private readonly maxEntries = DEFAULT_MAX_ENTRIES,
  ) {}

  async get<T>(key: string, url: string, coordinates?: CacheLogCoordinates): Promise<T> {
    const fields = this.logFields(coordinates);

    const entry = this.cache.get(key);
    if (entry && Date.now() - entry.fetchedAt < this.ttlMs) {
      this.logger.debug(fields, "Cache hit");
      // The cache stores unknown data; the caller owns the key-to-type mapping.
      return entry.data as T;
    }

    if (entry) {
      this.cache.delete(key);
    }
    this.logger.debug(fields, "Cache miss");

    const response = await this.http.get<T>(url);
    if (!response.ok) {
      this.logger.error(
        { provider: this.providerLabel, status: response.status },
        `${this.providerLabel} API error`,
      );
      throw new Error(`${this.providerLabel} API error: HTTP ${response.status}`);
    }

    this.store(key, { data: response.data, fetchedAt: Date.now() });
    return response.data;
  }

  private logFields(coordinates?: CacheLogCoordinates): Record<string, unknown> {
    const fields: Record<string, unknown> = { provider: this.providerLabel };
    if (coordinates?.latitude !== undefined) {
      fields.latitude = coordinates.latitude;
    }
    if (coordinates?.longitude !== undefined) {
      fields.longitude = coordinates.longitude;
    }
    return fields;
  }

  private store(key: string, entry: CacheEntry): void {
    // Map preserves insertion order, so the first key is the oldest.
    while (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, entry);
  }
}
