import mqtt, { type IClientOptions, type MqttClient } from "mqtt";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { hasWildcard, splitPattern, topicMatchesParts } from "./mqtt-utils.js";

export type MqttMessageHandler = (
  topic: string,
  payload: Record<string, unknown>,
) => void | Promise<void>;

/** Callback for MQTT broker connection state changes. See `MqttService.onConnectionChange`. */
export type ConnectionChangeHandler = (connected: boolean) => void;

/** A subscription to an exact (non-wildcard) topic. */
interface ExactSubscription {
  topic: string;
  handler: MqttMessageHandler;
}

/** A subscription to a wildcard pattern, pre-split at subscribe time for faster matching. */
interface WildcardSubscription {
  topic: string;
  patternParts: string[];
  handler: MqttMessageHandler;
}

/**
 * MQTT client wrapper with optimized dispatch: exact topics indexed in a Map, pre-split
 * wildcard patterns, and JSON parsing deferred until a handler matches.
 */
export class MqttService {
  private client: MqttClient | null = null;
  private connected = false;
  /** Whether this client instance has fired its first `connect` event. */
  private hasConnectedOnce = false;

  /** Exact topic → handlers. */
  private readonly exactHandlers: Map<string, ExactSubscription[]> = new Map();
  /** Wildcard subscriptions (linear scan, pre-split patterns). */
  private readonly wildcardHandlers: WildcardSubscription[] = [];
  /** All subscription topics and reference counts (resubscribe + broker unsubscribe). */
  private readonly allTopics: Map<string, number> = new Map();
  /** Listeners notified when the broker connection state changes. */
  private readonly connectionChangeListeners: Set<ConnectionChangeHandler> = new Set();

  /** Whether the MQTT client is currently connected to the broker. */
  get isConnected(): boolean {
    return this.connected;
  }

  /**
   * Subscribe to broker connection state changes (notified on transitions); returns an
   * unsubscribe function.
   */
  onConnectionChange(handler: ConnectionChangeHandler): () => void {
    this.connectionChangeListeners.add(handler);
    return () => {
      this.connectionChangeListeners.delete(handler);
    };
  }

  private notifyConnectionChange(connected: boolean): void {
    for (const handler of this.connectionChangeListeners) {
      try {
        handler(connected);
      } catch (err) {
        this.logger.error({ err }, "MQTT connection-change listener threw");
      }
    }
  }

  constructor(
    private readonly config: Config,
    private readonly logger: Logger,
  ) {}

  async connect(): Promise<void> {
    const url = `mqtt://${this.config.mqtt.host}:${this.config.mqtt.port}`;
    this.logger.info({ url }, "Connecting to MQTT broker");

    const options: IClientOptions = {
      clientId: `home-automation-${Date.now()}`,
      clean: true,
      reconnectPeriod: 5000,
      connectTimeout: 10000,
    };

    // Credentials go only into client options and are never logged.
    if (this.config.mqtt.username) {
      options.username = this.config.mqtt.username;
      options.password = this.config.mqtt.password || undefined;
      this.logger.debug("MQTT authentication enabled");
    }

    // Fresh client per connect() resets first-connect tracking.
    this.hasConnectedOnce = false;

    return new Promise((resolve, reject) => {
      this.client = mqtt.connect(url, options);

      // One connect handler resubscribes all topics; initial connect resolves, reconnect logs.
      this.client.on("connect", () => {
        const wasConnected = this.connected;
        this.connected = true;
        this.resubscribeAll();
        if (!this.hasConnectedOnce) {
          this.hasConnectedOnce = true;
          this.logger.info("Connected to MQTT broker");
          resolve();
        } else {
          this.logger.info("Reconnected to MQTT broker");
        }
        if (!wasConnected) this.notifyConnectionChange(true);
      });

      this.client.on("reconnect", () => {
        this.logger.warn("Reconnecting to MQTT broker...");
      });

      this.client.on("error", (err) => {
        this.logger.error({ err }, "MQTT connection error");
        if (!this.connected) {
          // Tear down the zombie client so no background reconnect survives a rejected connect().
          const client = this.client;
          if (client) {
            this.client = null;
            client.end(true);
          }
          reject(err);
        }
      });

      this.client.on("offline", () => {
        const wasConnected = this.connected;
        this.connected = false;
        this.logger.warn("MQTT client offline");
        if (wasConnected) this.notifyConnectionChange(false);
      });

      this.client.on("message", (topic, message) => {
        this.dispatch(topic, message);
      });
    });
  }

  subscribe(topic: string, handler: MqttMessageHandler): void {
    if (hasWildcard(topic)) {
      this.wildcardHandlers.push({
        topic,
        patternParts: splitPattern(topic),
        handler,
      });
    } else {
      const existing = this.exactHandlers.get(topic);
      if (existing) {
        existing.push({ topic, handler });
      } else {
        this.exactHandlers.set(topic, [{ topic, handler }]);
      }
    }

    // Reference count drives broker subscribe/unsubscribe only while connected.
    const count = this.allTopics.get(topic) ?? 0;
    this.allTopics.set(topic, count + 1);

    if (this.client && this.connected) {
      this.client.subscribe(topic, (err) => {
        if (err) {
          this.logger.error({ topic, err }, "Failed to subscribe");
        } else {
          this.logger.debug({ topic }, "Subscribed to MQTT topic");
        }
      });
    }
  }

  unsubscribe(topic: string, handler: MqttMessageHandler): void {
    if (hasWildcard(topic)) {
      const idx = this.wildcardHandlers.findIndex(
        (sub) => sub.topic === topic && sub.handler === handler,
      );
      if (idx !== -1) this.wildcardHandlers.splice(idx, 1);
    } else {
      const handlers = this.exactHandlers.get(topic);
      if (handlers) {
        const idx = handlers.findIndex((sub) => sub.handler === handler);
        if (idx !== -1) handlers.splice(idx, 1);
        if (handlers.length === 0) this.exactHandlers.delete(topic);
      }
    }

    const count = this.allTopics.get(topic) ?? 0;
    if (count <= 1) {
      this.allTopics.delete(topic);
      if (this.client && this.connected) {
        this.client.unsubscribe(topic);
        this.logger.debug({ topic }, "Unsubscribed from MQTT topic");
      }
    } else {
      this.allTopics.set(topic, count - 1);
    }
  }

  publish(topic: string, payload: Record<string, unknown>): void {
    if (!this.client || !this.connected) {
      this.logger.error({ topic }, "Cannot publish - MQTT not connected");
      return;
    }

    const message = JSON.stringify(payload);
    this.client.publish(topic, message, (err) => {
      if (err) {
        this.logger.error({ topic, err }, "Failed to publish MQTT message");
      } else {
        this.logger.debug({ topic, payload }, "Published MQTT message");
      }
    });
  }

  /** Publish a command to `${zigbee2mqttPrefix}/${friendlyName}/set`. */
  publishToDevice(friendlyName: string, payload: Record<string, unknown>): void {
    const topic = `${this.config.zigbee2mqttPrefix}/${friendlyName}/set`;
    this.publish(topic, payload);
  }

  /** Build the Zigbee2MQTT topic `${zigbee2mqttPrefix}/${friendlyName}` for a device. */
  deviceTopic(friendlyName: string): string {
    return `${this.config.zigbee2mqttPrefix}/${friendlyName}`;
  }

  async disconnect(): Promise<void> {
    if (this.client) {
      this.logger.info("Disconnecting from MQTT broker");
      await this.client.endAsync();
      this.client = null;
      this.connected = false;
    }
  }

  /** Dispatch an incoming MQTT message to matching handlers. */
  private dispatch(topic: string, message: Buffer): void {
    // Collect matching exact + wildcard handlers before parsing.
    const exactSubs = this.exactHandlers.get(topic);
    const wildcardMatches: WildcardSubscription[] = [];

    for (const sub of this.wildcardHandlers) {
      if (topicMatchesParts(sub.patternParts, topic)) {
        wildcardMatches.push(sub);
      }
    }

    // No matches — skip JSON parsing entirely.
    const hasExact = exactSubs && exactSubs.length > 0;
    if (!hasExact && wildcardMatches.length === 0) return;

    // Lazy parse once a handler matched; invalid JSON falls back to { raw: message.toString() }.
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(message.toString());
    } catch {
      payload = { raw: message.toString() };
    }

    this.logger.debug({ topic }, "MQTT message dispatched");

    // Async handler rejections are caught and logged.
    if (exactSubs) {
      for (const sub of exactSubs) {
        try {
          const result = sub.handler(topic, payload);
          if (result && typeof result.catch === "function") {
            result.catch((err: unknown) => {
              this.logger.error({ err, topic }, "Error in async MQTT message handler");
            });
          }
        } catch (err) {
          this.logger.error({ err, topic }, "Error in MQTT message handler");
        }
      }
    }

    for (const sub of wildcardMatches) {
      try {
        const result = sub.handler(topic, payload);
        if (result && typeof result.catch === "function") {
          result.catch((err: unknown) => {
            this.logger.error(
              { err, topic, pattern: sub.topic },
              "Error in async MQTT message handler",
            );
          });
        }
      } catch (err) {
        this.logger.error({ err, topic, pattern: sub.topic }, "Error in MQTT message handler");
      }
    }
  }

  /** Re-subscribe all tracked topics after a (re)connection. */
  private resubscribeAll(): void {
    for (const topic of this.allTopics.keys()) {
      this.client?.subscribe(topic, (err) => {
        if (err) {
          this.logger.error({ topic, err }, "Failed to subscribe");
        }
      });
    }
  }
}
