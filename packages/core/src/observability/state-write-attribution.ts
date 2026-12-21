import type { StateChangeHandler, StateManager } from "../state/state-manager.js";
import { currentAutomationName } from "./execution-context.js";
import type { ExecutionRecorder } from "./execution-recorder.js";

/**
 * Attribute state writes to the executing automation via an extra `onAnyChange`
 * subscriber (the write path is untouched); returns an unsubscribe function.
 */
export function wireStateWriteAttribution(
  state: StateManager,
  recorder: ExecutionRecorder,
): () => void {
  const handler: StateChangeHandler = (key) => {
    const automationName = currentAutomationName();
    if (automationName) {
      recorder.recordObservedWrite(automationName, key);
    }
  };

  state.onAnyChange(handler);
  return () => state.offAnyChange(handler);
}
