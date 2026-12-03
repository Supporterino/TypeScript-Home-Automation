import type { Logger } from "pino";
import type { HttpClient } from "./http-client.js";

interface CacheEntry {
  data: unknown;
  fetchedAt: number;
}

/**
 * Per-instance, string-keyed JSON cache with a fixed TTL.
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
  ) {}

  async get<T>(key: string, url: string, logFields?: Record<string, unknown>): Promise<T> {
    const fields: Record<string, unknown> = logFields
      ? { ...logFields, provider: this.providerLabel }
      : { provider: this.providerLabel };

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

    this.cache.set(key, { data: response.data, fetchedAt: Date.now() });
    return response.data;
  }
}
