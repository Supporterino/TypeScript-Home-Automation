import type { IkeaStyrbarAction } from "@ts-ha/shared/types";
import { Automation, type Trigger, type TriggerContext } from "../automation.js";

/**
 * Abstract base for IKEA STYRBAR remote automations (E2001 / E2002 / E2313). Subclasses set
 * `remoteName` and override only the action handlers they need; unhandled actions are a no-op.
 */
export abstract class IkeaStyrbarAutomation extends Automation {
  /** Zigbee2MQTT friendly name of the STYRBAR remote; override in your subclass. */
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

    const action = context.payload.action as IkeaStyrbarAction;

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
      case "arrow_left_click":
        return this.onArrowLeftClick();
      case "arrow_left_hold":
        return this.onArrowLeftHold();
      case "arrow_left_release":
        return this.onArrowLeftRelease();
      case "arrow_right_click":
        return this.onArrowRightClick();
      case "arrow_right_hold":
        return this.onArrowRightHold();
      case "arrow_right_release":
        return this.onArrowRightRelease();
      default:
        this.logger.debug({ action }, "Unknown action");
    }
  }

  // Top/bottom: on, off, brightness move up/down, stop. Left/right arrows: click, hold, release.
  protected async onOn(): Promise<void> {}
  protected async onOff(): Promise<void> {}
  protected async onBrightnessMoveUp(): Promise<void> {}
  protected async onBrightnessMoveDown(): Promise<void> {}
  protected async onBrightnessStop(): Promise<void> {}
  protected async onArrowLeftClick(): Promise<void> {}
  protected async onArrowLeftHold(): Promise<void> {}
  protected async onArrowLeftRelease(): Promise<void> {}
  protected async onArrowRightClick(): Promise<void> {}
  protected async onArrowRightHold(): Promise<void> {}
  protected async onArrowRightRelease(): Promise<void> {}
}
