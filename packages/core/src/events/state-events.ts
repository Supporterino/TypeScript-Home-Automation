import { AUTOMATION_ENABLED_PREFIX } from "../automation-manager.js";
import { ROOM_ASSIGNMENT_PREFIX, ROOM_PREFIX, type Room } from "../room-manager.js";
import {
  isReservedStateKey,
  type StateChangeHandler,
  type StateManager,
} from "../state/state-manager.js";
import { WALL_PREFIX } from "../wall-manager.js";
import type { EventBus } from "./event-bus.js";

/**
 * Routes every state mutation to exactly one typed event category: reserved keys
 * are mapped by namespace, and every other reserved key is excluded from the
 * stream. Returns an unsubscribe function that removes only this subscription.
 */
export function wireStateEvents(state: StateManager, events: EventBus): () => void {
  // Route every state mutation to exactly one typed category; reserved keys are
  // mapped by namespace, and every other reserved key is excluded from the stream.
  const handler: StateChangeHandler = (key, newValue, oldValue) => {
    if (key.startsWith(AUTOMATION_ENABLED_PREFIX)) {
      const name = key.slice(AUTOMATION_ENABLED_PREFIX.length);
      events.emit({ category: "automation", name, enabled: Boolean(newValue) });
      return;
    }
    if (key.startsWith(ROOM_PREFIX)) {
      const id = key.slice(ROOM_PREFIX.length);
      events.emit({ category: "room", id, room: (newValue as Room | undefined) ?? null });
      return;
    }
    if (key.startsWith(ROOM_ASSIGNMENT_PREFIX)) {
      const qualifiedId = key.slice(ROOM_ASSIGNMENT_PREFIX.length);
      events.emit({
        category: "room_membership",
        qualifiedId,
        roomId: (newValue as string | undefined) ?? null,
      });
      return;
    }
    if (key.startsWith(WALL_PREFIX)) {
      const name = key.slice(WALL_PREFIX.length);
      const kind =
        oldValue === undefined ? "created" : newValue === undefined ? "deleted" : "updated";
      events.emit({ category: "wall", name, kind });
      return;
    }
    if (isReservedStateKey(key)) {
      return;
    }
    events.emit({ category: "state", key, value: newValue, previous: oldValue });
  };

  state.onAnyChange(handler);
  return () => state.offAnyChange(handler);
}
