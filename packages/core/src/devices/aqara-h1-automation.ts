import type { AqaraRemoteSwitchH1Action } from "@ts-ha/shared/types";
import { Automation, type Trigger, type TriggerContext } from "../automation.js";

/**
 * Abstract base for Aqara H1 remote automations (WXKG15LM / WRS-R02). Subclasses set
 * `remoteName` and override only the action handlers they need; unhandled actions are a no-op.
 */
export abstract class AqaraH1Automation extends Automation {
  /** Zigbee2MQTT friendly name of the Aqara H1 remote; override in your subclass. */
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

    const action = context.payload.action as AqaraRemoteSwitchH1Action;

    switch (action) {
      case "single_left":
        return this.onSingleLeft();
      case "double_left":
        return this.onDoubleLeft();
      case "triple_left":
        return this.onTripleLeft();
      case "hold_left":
        return this.onHoldLeft();
      case "single_right":
        return this.onSingleRight();
      case "double_right":
        return this.onDoubleRight();
      case "triple_right":
        return this.onTripleRight();
      case "hold_right":
        return this.onHoldRight();
      case "single_both":
        return this.onSingleBoth();
      case "double_both":
        return this.onDoubleBoth();
      case "triple_both":
        return this.onTripleBoth();
      case "hold_both":
        return this.onHoldBoth();
      default:
        this.logger.debug({ action }, "Unknown action");
    }
  }

  // Left/right/both buttons: single, double, triple tap and hold handlers; override as needed.
  protected async onSingleLeft(): Promise<void> {}
  protected async onDoubleLeft(): Promise<void> {}
  protected async onTripleLeft(): Promise<void> {}
  protected async onHoldLeft(): Promise<void> {}
  protected async onSingleRight(): Promise<void> {}
  protected async onDoubleRight(): Promise<void> {}
  protected async onTripleRight(): Promise<void> {}
  protected async onHoldRight(): Promise<void> {}
  protected async onSingleBoth(): Promise<void> {}
  protected async onDoubleBoth(): Promise<void> {}
  protected async onTripleBoth(): Promise<void> {}
  protected async onHoldBoth(): Promise<void> {}
}
