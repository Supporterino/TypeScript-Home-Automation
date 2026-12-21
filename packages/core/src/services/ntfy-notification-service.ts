import type { NotificationOptions, NotificationService } from "@ts-ha/shared/types/notification";
import type { Logger } from "pino";
import type { HttpClient } from "../http/http-client.js";

/** Configuration for the ntfy.sh notification service. */
export interface NtfyConfig {
  /** ntfy.sh server URL (default: "https://ntfy.sh"). */
  url?: string;
  /** Default topic to publish notifications to when no channel is specified. */
  topic: string;
  /** Named channel map — logical channel name → ntfy topic string. */
  channels?: Record<string, string>;
  /** Optional bearer token; sent only as an Authorization header and never logged. */
  token?: string;
  /** HTTP client instance (injected by the engine). */
  http: HttpClient;
  /** Logger instance (injected by the engine). */
  logger: Logger;
}

/**
 * Notification service using ntfy.sh over HTTP POST with title, priority, and tag headers.
 * @see https://docs.ntfy.sh/publish/
 */
export class NtfyNotificationService implements NotificationService {
  private readonly url: string;
  private readonly topic: string;
  private readonly channels: Record<string, string>;
  private readonly token?: string;
  private readonly http: HttpClient;
  private readonly logger: Logger;

  constructor(config: NtfyConfig) {
    this.url = config.url ?? "https://ntfy.sh";
    this.topic = config.topic;
    this.channels = config.channels ?? {};
    this.token = config.token;
    this.http = config.http;
    this.logger = config.logger;
  }

  async send(options: NotificationOptions): Promise<void> {
    const { title, message, priority = "default", tags = [], channel } = options;

    let topic = this.topic;
    if (channel !== undefined) {
      const mapped = this.channels[channel];
      if (mapped !== undefined) {
        topic = mapped;
      } else {
        this.logger.warn(
          { channel, defaultTopic: this.topic },
          "Notification channel not found in channels map, falling back to default topic",
        );
      }
    }

    const headers: Record<string, string> = {
      "Content-Type": "text/plain",
      Title: title,
      Priority: priority,
    };

    if (tags.length > 0) {
      headers.Tags = tags.join(",");
    }

    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const endpoint = `${this.url}/${topic}`;

    this.logger.debug({ title, priority, tags, channel, endpoint }, "Sending ntfy.sh notification");

    try {
      const response = await this.http.request(endpoint, {
        method: "POST",
        headers,
        body: message,
      });

      if (response.ok) {
        this.logger.info({ title, priority }, "Notification sent via ntfy.sh");
      } else {
        this.logger.error({ status: response.status, title }, "ntfy.sh returned non-OK status");
      }
    } catch (err) {
      this.logger.error({ err, title }, "Failed to send ntfy.sh notification");
    }
  }
}
