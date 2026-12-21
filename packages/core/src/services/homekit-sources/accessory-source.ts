import type { CreatedAccessory } from "../homekit-descriptor-factory.js";

/** Source-agnostic supplier of HomeKit accessories, bridged only through an {@link AccessorySink}. */
export interface AccessorySource {
  /** Short identifier used for logging and to namespace accessory IDs. */
  readonly name: string;

  /** Replay known devices, subscribe to changes, and add/remove accessories via the sink. */
  start(sink: AccessorySink): Promise<void> | void;

  /** Stop producing accessories and detach every resource created in `start`. */
  stop(): Promise<void> | void;
}

/**
 * Bridge-side add/remove surface an {@link AccessorySource} uses; ids are unique across
 * sources. Implemented by `HomekitService`.
 */
export interface AccessorySink {
  /** Bridge an accessory under a globally-unique id. */
  add(id: string, accessory: CreatedAccessory): void;
  /** Remove a previously-added accessory by id. */
  remove(id: string): void;
}
