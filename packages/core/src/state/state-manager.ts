import { INTERNAL_STATE_PREFIX } from "@ts-ha/shared";
import type { Logger } from "pino";
import { type JsonFileSnapshot, JsonFileStore } from "./json-persistence.js";

/** Callback for state change listeners. */
export type StateChangeHandler<T = unknown> = (
  key: string,
  newValue: T | undefined,
  oldValue: T | undefined,
) => void;

export { INTERNAL_STATE_PREFIX };

/** Returns true when `key` falls inside the reserved internal namespace. */
export function isReservedStateKey(key: string): boolean {
  return key.startsWith(INTERNAL_STATE_PREFIX);
}

/** Options for the `StateManager`. */
export interface StateManagerOptions {
  /** Whether to persist state to a JSON file on shutdown and restore on startup. @default true */
  persist?: boolean;

  /** Path to the JSON file for state persistence; used when `persist` is true. @default "./state.json" */
  filePath?: string;

  /**
   * Milliseconds to wait after a mutation before flushing a coalesced save; `0` saves on every
   * mutation. An abrupt process kill loses mutations from the current window. @default 1000
   */
  flushIntervalMs?: number;
}

/** Typed get/set/delete over an in-memory store with change listeners and optional persistence. */
export class StateManager {
  private readonly store: Map<string, unknown> = new Map();
  private readonly listeners: Map<string, Set<StateChangeHandler>> = new Map();
  private readonly globalListeners: Set<StateChangeHandler> = new Set();
  private readonly persist: boolean;
  private readonly filePath: string;
  private readonly flushIntervalMs: number;
  private readonly persistence: JsonFileStore;

  constructor(
    private readonly logger: Logger,
    options: StateManagerOptions = {},
  ) {
    this.persist = options.persist ?? true;
    this.filePath = options.filePath ?? "./state.json";
    this.flushIntervalMs = options.flushIntervalMs ?? 1000;

    this.persistence = new JsonFileStore({
      logger,
      filePath: this.filePath,
      label: "state",
      persist: this.persist,
      flushIntervalMs: this.flushIntervalMs,
      serialize: () => this.serialize(),
      restore: (parsed, file) => this.restore(parsed, file),
      onPersisted: (count) => {
        this.logger.info({ keys: count, file: this.filePath }, "State persisted to disk");
      },
      onPersistFailed: (err) => {
        this.logger.error({ err, file: this.filePath }, "Failed to persist state");
      },
      flushTarget: () => this.save(),
    });
  }

  /** Get a value from the state store, or `defaultValue` when the key is absent. */
  get<T = unknown>(key: string, defaultValue?: T): T | undefined {
    if (this.store.has(key)) {
      return this.store.get(key) as T;
    }
    return defaultValue;
  }

  /**
   * Set a value, notify listeners on change and schedule a coalesced save when persisting.
   * @throws {Error} if `key` is in the reserved internal namespace; use {@link setInternal}.
   */
  set<T = unknown>(key: string, value: T): void {
    if (isReservedStateKey(key)) {
      throw new Error(`Cannot write reserved internal state key "${key}" through the public API`);
    }
    this.writeValue(key, value);
  }

  /**
   * Write a reserved internal key, bypassing {@link set}'s rejection; otherwise unchanged.
   * @throws {Error} if `key` is not in the reserved namespace.
   */
  setInternal<T = unknown>(key: string, value: T): void {
    if (!isReservedStateKey(key)) {
      throw new Error(
        `setInternal() may only write reserved internal keys (prefix "${INTERNAL_STATE_PREFIX}"); got "${key}"`,
      );
    }
    this.writeValue(key, value);
  }

  private writeValue<T>(key: string, value: T): void {
    const oldValue = this.store.get(key);
    this.store.set(key, value);

    if (!this.isEqual(oldValue, value)) {
      this.logger.debug({ key, oldValue, newValue: value }, "State changed");
      this.notifyListeners(key, value, oldValue);
    }

    this.persistence.scheduleSave();
  }

  /**
   * Delete a key, notifying listeners if it existed; returns whether it existed.
   * @throws {Error} if `key` falls inside the reserved internal namespace.
   */
  delete(key: string): boolean {
    if (isReservedStateKey(key)) {
      throw new Error(`Cannot delete reserved internal state key "${key}" through the public API`);
    }
    return this.deleteValue(key);
  }

  /**
   * Delete a reserved internal key, bypassing {@link delete}'s rejection.
   * @throws {Error} if `key` is not in the reserved namespace.
   */
  deleteInternal(key: string): boolean {
    if (!isReservedStateKey(key)) {
      throw new Error(
        `deleteInternal() may only delete reserved internal keys (prefix "${INTERNAL_STATE_PREFIX}"); got "${key}"`,
      );
    }
    return this.deleteValue(key);
  }

  private deleteValue(key: string): boolean {
    if (!this.store.has(key)) {
      return false;
    }

    const oldValue = this.store.get(key);
    this.store.delete(key);
    this.logger.debug({ key, oldValue }, "State deleted");
    this.notifyListeners(key, undefined, oldValue);
    this.persistence.scheduleSave();
    return true;
  }

  /** Check if a key exists in the state store. */
  has(key: string): boolean {
    return this.store.has(key);
  }

  /** Get all keys in the state store, excluding reserved internal keys. */
  keys(): string[] {
    return [...this.store.keys()].filter((key) => !isReservedStateKey(key));
  }

  /**
   * Return reserved internal keys starting with `prefix`; the namespace is otherwise unenumerable.
   * @throws {Error} if `prefix` does not fall inside the reserved namespace.
   */
  keysInternal(prefix: string): string[] {
    if (!isReservedStateKey(prefix)) {
      throw new Error(
        `keysInternal() may only enumerate reserved internal keys (prefix "${INTERNAL_STATE_PREFIX}"); got "${prefix}"`,
      );
    }
    return [...this.store.keys()].filter((key) => key.startsWith(prefix));
  }

  private static readonly LISTENER_WARN_THRESHOLD = 10;

  /** Register a listener for changes to a specific key, fired with (key, newValue, oldValue). */
  onChange<T = unknown>(key: string, handler: StateChangeHandler<T>): void {
    let handlers = this.listeners.get(key);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(key, handlers);
    }
    handlers.add(handler as StateChangeHandler);

    if (handlers.size > StateManager.LISTENER_WARN_THRESHOLD) {
      this.logger.warn(
        { key, count: handlers.size, threshold: StateManager.LISTENER_WARN_THRESHOLD },
        "High number of state change listeners for a single key — possible listener leak",
      );
    }
  }

  /** Remove a listener for a specific key. */
  offChange<T = unknown>(key: string, handler: StateChangeHandler<T>): void {
    const handlers = this.listeners.get(key);
    if (handlers) {
      handlers.delete(handler as StateChangeHandler);
      if (handlers.size === 0) {
        this.listeners.delete(key);
      }
    }
  }

  /** Register a listener for changes to any key, fired with (key, newValue, oldValue). */
  onAnyChange(handler: StateChangeHandler): void {
    this.globalListeners.add(handler);
  }

  /** Remove a global change listener. */
  offAnyChange(handler: StateChangeHandler): void {
    this.globalListeners.delete(handler);
  }

  /** Load persisted state from disk (if persistence is enabled); called by the engine on startup. */
  async load(): Promise<void> {
    await this.persistence.load();
  }

  /** Load parsed key-value pairs into the store and log success. */
  private restore(parsed: Record<string, unknown>, file: string): void {
    for (const [key, value] of Object.entries(parsed)) {
      this.store.set(key, value);
    }
    this.logger.info({ keys: Object.keys(parsed).length, file }, "State restored from disk");
  }

  /** Serialize each entry individually so one unserializable value is skipped and logged. */
  private serialize(): JsonFileSnapshot {
    const data: Record<string, unknown> = {};
    for (const [key, value] of this.store) {
      try {
        JSON.stringify(value);
        data[key] = value;
      } catch (err) {
        this.logger.warn({ err, key }, "Skipping unserializable state value while persisting");
      }
    }

    return { contents: JSON.stringify(data, null, 2), count: Object.keys(data).length };
  }

  /**
   * Save current state to disk; concurrent calls are serialized so they never open the same
   * temp file at once, and a failed save is logged.
   */
  async save(): Promise<void> {
    await this.persistence.save();
  }

  /**
   * Cancel any pending coalesced save and perform one immediately, called on graceful shutdown
   * so mutations inside the current window are not lost.
   */
  async flush(): Promise<void> {
    await this.persistence.flush();
  }

  private notifyListeners(key: string, newValue: unknown, oldValue: unknown): void {
    const handlers = this.listeners.get(key);
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(key, newValue, oldValue);
        } catch (err) {
          this.logger.error({ err, key }, "Error in state change handler");
        }
      }
    }

    for (const handler of this.globalListeners) {
      try {
        handler(key, newValue, oldValue);
      } catch (err) {
        this.logger.error({ err, key }, "Error in global state change handler");
      }
    }
  }

  /** Uses JSON.stringify for objects/arrays and strict equality for primitives. */
  private isEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || b === null) return false;
    if (typeof a !== typeof b) return false;
    if (typeof a === "object") {
      try {
        return JSON.stringify(a) === JSON.stringify(b);
      } catch {
        this.logger.debug("Failed to compare state values via JSON.stringify");
        return false;
      }
    }
    return false;
  }
}
