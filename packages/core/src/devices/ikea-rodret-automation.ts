import type { IkeaRodretAction } from "@ts-ha/shared/types";
import { Automation, type Trigger, type TriggerContext } from "../automation.js";

/**
 * Abstract base for IKEA RODRET dimmer automations (E2201). Subclasses set `remoteName` and
 * override only the action handlers they need; unhandled actions are a no-op.
 */
export abstract class IkeaRodretAutomation extends Automation {
  /** Zigbee2MQTT friendly name of the RODRET dimmer; override in your subclass. */
  protected abstract readonly remoteName: string;

  // Getter so the subclass's `remoteName` is available (abstract properties aren't set in super).
  get triggers(): Trigger[] {
    return [
      {
        type: "mqtt",
        topic: `zigbee2mqtt/${this.remoteName}`,
        filter: (payload: Record<string, unknown>) => payload.action !== undefined,
      },
    ];
  }

  async execute(context: TriggerContext): Promise<void> {
    if (context.type !== "mqtt") return;

    const action = context.payload.action as IkeaRodretAction;

    switch (action) {
      case "on":
        return this.onOn();
      case "off":
        return this.onOff();
      case "brightness_move_up":
        return this.onBrightnessMoveUp();
      case "brightness_move_down":
        return this.onBrightnessMoveDown();
      case "brightness_stop":
        return this.onBrightnessStop();
      default:
        this.logger.debug({ action }, "Unknown action");
    }
  }

  // Top/bottom: on, off, brightness move up/down, stop.
  protected async onOn(): Promise<void> {}
  protected async onOff(): Promise<void> {}
  protected async onBrightnessMoveUp(): Promise<void> {}
  protected async onBrightnessMoveDown(): Promise<void> {}
  protected async onBrightnessStop(): Promise<void> {}
}
