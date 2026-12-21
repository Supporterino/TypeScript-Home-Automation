import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import pino from "pino";
import { createEngine } from "../src/engine.js";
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

  it("maps an automation enabled flag to the automation category and coerces non-boolean values with Boolean", () => {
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

  it("maps a wall profile to the wall category and marks a first write created", () => {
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
    expect(source).toContain('from "../automation-manager.js"');
    expect(source).toContain('from "../room-manager.js"');
    expect(source).toContain('from "../wall-manager.js"');
    expect(source).toContain('from "../state/state-manager.js"');
    expect(source).not.toMatch(
      /\b(?:const|let|function)\s+(?:AUTOMATION_ENABLED_PREFIX|ROOM_PREFIX|ROOM_ASSIGNMENT_PREFIX|WALL_PREFIX|isReservedStateKey)\b/,
    );
  });

  it("The engine installs the state event wiring eagerly when created", () => {
    // scenario: The engine installs the state event wiring eagerly when created
    const engine = createEngine({
      automationsDir: new URL("./fixtures/empty", import.meta.url).pathname,
      logger,
      config: {
        httpServer: { port: 0, token: "" },
        state: { persist: false, filePath: "./state.json", flushIntervalMs: 1000 },
        deviceRegistry: { enabled: false, persist: false, filePath: "./device-registry.json" },
        deviceState: { persist: false, filePath: "./device-state.json", flushIntervalMs: 1000 },
      },
    });
    const received: StreamEvent[] = [];
    engine.events.subscribe((event) => received.push(event));

    engine.state.set("night_mode", true);

    expect(received).toEqual([
      { category: "state", key: "night_mode", value: true, previous: undefined },
    ]);
  });

  it("delegates the engine's state event mapping to the helper", () => {
    const wiringSource = readFileSync(new URL("../src/engine-wiring.ts", import.meta.url), "utf8");
    const engineSource = readFileSync(new URL("../src/engine.ts", import.meta.url), "utf8");
    const call = "wireStateEvents(stateManager, eventBus);";
    const mappingSymbols = [
      "AUTOMATION_ENABLED_PREFIX",
      "ROOM_PREFIX",
      "ROOM_ASSIGNMENT_PREFIX",
      "WALL_PREFIX",
      "isReservedStateKey",
      "onAnyChange",
    ];

    expect(wiringSource.split(call)).toHaveLength(2);
    for (const symbol of mappingSymbols) {
      expect(wiringSource).not.toContain(symbol);
    }
    expect(engineSource).not.toContain("wireStateEvents");
    for (const symbol of mappingSymbols) {
      expect(engineSource).not.toContain(symbol);
    }
  });
});
