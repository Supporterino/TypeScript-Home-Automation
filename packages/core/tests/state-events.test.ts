import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import pino from "pino";
import { EventBus, type StreamEvent } from "../src/events/event-bus.js";
import { wireStateEvents } from "../src/events/state-events.js";
import { StateManager } from "../src/state/state-manager.js";

const logger = pino({ level: "silent" });

describe("wireStateEvents", () => {
  let state: StateManager;
  let received: StreamEvent[];
  let unsubscribe: () => void;

  beforeEach(() => {
    state = new StateManager(logger, { persist: false });
    const events = new EventBus();
    received = [];
    events.subscribe((event) => received.push(event));
    unsubscribe = wireStateEvents(state, events);
  });

  it("emits one state event carrying value and previous for an ordinary key", () => {
    state.set("night_mode", true);

    expect(received).toEqual([
      { category: "state", key: "night_mode", value: true, previous: undefined },
    ]);
  });

  it("maps an automation enabled flag to one automation event", () => {
    state.setInternal("$internal:automation-enabled:my-automation", 1);

    expect(received).toEqual([{ category: "automation", name: "my-automation", enabled: true }]);
  });

  it("maps a room definition to one room event carrying the room object", () => {
    state.setInternal("$internal:room:kitchen", { id: "kitchen", name: "Kitchen" });

    expect(received).toEqual([
      { category: "room", id: "kitchen", room: { id: "kitchen", name: "Kitchen" } },
    ]);
  });

  it("emits a null room when a room definition is deleted", () => {
    state.setInternal("$internal:room:kitchen", { id: "kitchen", name: "Kitchen" });
    received.length = 0;

    state.deleteInternal("$internal:room:kitchen");

    expect(received).toEqual([{ category: "room", id: "kitchen", room: null }]);
  });

  it("maps a room assignment to one room membership event carrying the room id", () => {
    state.setInternal("$internal:room-assignment:zigbee:0xaaa", "kitchen");

    expect(received).toEqual([
      { category: "room_membership", qualifiedId: "zigbee:0xaaa", roomId: "kitchen" },
    ]);
  });

  it("emits a null room id when a room assignment is deleted", () => {
    state.setInternal("$internal:room-assignment:zigbee:0xaaa", "kitchen");
    received.length = 0;

    state.deleteInternal("$internal:room-assignment:zigbee:0xaaa");

    expect(received).toEqual([
      { category: "room_membership", qualifiedId: "zigbee:0xaaa", roomId: null },
    ]);
  });

  it("marks a first wall write as created", () => {
    state.setInternal("$internal:wall:living-room", { profile: 1 });

    expect(received).toEqual([{ category: "wall", name: "living-room", kind: "created" }]);
  });

  it("marks a changed wall profile as updated", () => {
    state.setInternal("$internal:wall:living-room", { profile: 1 });
    received.length = 0;

    state.setInternal("$internal:wall:living-room", { profile: 2 });

    expect(received).toEqual([{ category: "wall", name: "living-room", kind: "updated" }]);
  });

  it("marks a deleted wall profile as deleted", () => {
    state.setInternal("$internal:wall:living-room", { profile: 1 });
    received.length = 0;

    state.deleteInternal("$internal:wall:living-room");

    expect(received).toEqual([{ category: "wall", name: "living-room", kind: "deleted" }]);
  });

  it("emits nothing for an unmapped reserved key", () => {
    state.setInternal("$internal:hidden:zigbee:0xaaa", true);

    expect(received).toEqual([]);
  });

  it("stops delivery after the returned unsubscribe is called", () => {
    unsubscribe();

    state.set("night_mode", true);

    expect(received).toEqual([]);
  });

  it("leaves other listeners registered after unsubscribe", () => {
    const seen: string[] = [];
    state.onAnyChange((key) => seen.push(key));
    unsubscribe();

    state.set("night_mode", true);

    expect(received).toEqual([]);
    expect(seen).toEqual(["night_mode"]);
  });

  it("keeps the helper absent from the public surface", () => {
    const indexSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    const inventorySource = readFileSync(
      new URL("../../../scripts/contract-inventory.json", import.meta.url),
      "utf8",
    );

    expect(indexSource).not.toContain("wireStateEvents");
    expect(indexSource).not.toContain("state-events");
    expect(inventorySource).not.toContain("wireStateEvents");
    expect(inventorySource).not.toContain("state-events");
  });

  it("imports the namespace constants from their declaration sites", () => {
    const source = readFileSync(new URL("../src/events/state-events.ts", import.meta.url), "utf8");

    expect(source).toContain("AUTOMATION_ENABLED_PREFIX");
    expect(source).toContain("ROOM_PREFIX");
    expect(source).toContain("ROOM_ASSIGNMENT_PREFIX");
    expect(source).toContain("WALL_PREFIX");
    expect(source).toContain("isReservedStateKey");
    expect(source).not.toContain("export const AUTOMATION_ENABLED_PREFIX");
    expect(source).not.toContain("export const ROOM_PREFIX");
    expect(source).not.toContain("export const ROOM_ASSIGNMENT_PREFIX");
    expect(source).not.toContain("export const WALL_PREFIX");
    expect(source).not.toContain("export function isReservedStateKey");
  });
});
