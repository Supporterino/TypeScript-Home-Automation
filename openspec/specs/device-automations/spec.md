# Device Automations

## Purpose

Abstract base classes that simplify writing automations for specific physical devices. Each base class pre-defines the MQTT trigger(s) and dispatches parsed actions to typed handler methods. Users extend the class and override only the actions they care about.

## Requirements

### Requirement: Aqara H1 Remote

`AqaraH1Automation` MUST extend `Automation` and provide:

**Trigger:** MQTT trigger on `zigbee2mqtt/{device}/action` with a filter for `AqaraRemoteSwitchH1Payload`.

**12 action handlers** — all optional (no-op by default):

| Handler | Triggered on |
|---------|-------------|
| `onSingleLeft()` | `action: "single_left"` |
| `onDoubleLeft()` | `action: "double_left"` |
| `onTripleLeft()` | `action: "triple_left"` |
| `onHoldLeft()` | `action: "hold_left"` |
| `onSingleRight()` | `action: "single_right"` |
| `onDoubleRight()` | `action: "double_right"` |
| `onTripleRight()` | `action: "triple_right"` |
| `onHoldRight()` | `action: "hold_right"` |
| `onSingleBoth()` | `action: "single_both"` |
| `onDoubleBoth()` | `action: "double_both"` |
| `onTripleBoth()` | `action: "triple_both"` |
| `onHoldBoth()` | `action: "hold_both"` |

The `execute()` method MUST parse `AqaraRemoteSwitchH1Payload.action` and dispatch to the corresponding handler. Unknown actions are logged as warnings.

#### Scenario: A known action dispatches to its handler

- **WHEN** the action topic receives a known `AqaraRemoteSwitchH1Payload.action`
  such as `single_left`
- **THEN** `execute()` dispatches to the matching handler, here `onSingleLeft()`

#### Scenario: An unknown action is only warned about

- **WHEN** the payload carries an action the base class does not recognise
- **THEN** a warning is logged and no handler runs or throws

### Requirement: IKEA STYRBAR Remote

`IkeaStyrbarAutomation` MUST extend `Automation` and provide:

**Trigger:** MQTT trigger on `zigbee2mqtt/{device}/action` with a filter for `IkeaStyrbarPayload`.

**11 action handlers** — all optional (no-op by default):

| Handler | Triggered on |
|---------|-------------|
| `onOn()` | `action: "on"` |
| `onOff()` | `action: "off"` |
| `onBrightnessMoveUp()` | `action: "brightness_move_up"` |
| `onBrightnessMoveDown()` | `action: "brightness_move_down"` |
| `onBrightnessStop()` | `action: "brightness_stop"` |
| `onArrowLeftClick()` | `action: "arrow_left_click"` |
| `onArrowLeftHold()` | `action: "arrow_left_hold"` |
| `onArrowLeftRelease()` | `action: "arrow_left_release"` |
| `onArrowRightClick()` | `action: "arrow_right_click"` |
| `onArrowRightHold()` | `action: "arrow_right_hold"` |
| `onArrowRightRelease()` | `action: "arrow_right_release"` |

#### Scenario: STYRBAR actions dispatch to their handlers

- **WHEN** the action topic receives `on`, `brightness_move_up`, or another
  declared `IkeaStyrbarPayload.action`
- **THEN** `execute()` calls the corresponding handler, such as `onOn()` or
  `onBrightnessMoveUp()`

### Requirement: IKEA RODRET Dimmer

`IkeaRodretAutomation` MUST extend `Automation` and provide:

**Trigger:** MQTT trigger on `zigbee2mqtt/{device}/action` with a filter for `IkeaRodretPayload`.

**5 action handlers** — all optional (no-op by default):

| Handler | Triggered on |
|---------|-------------|
| `onOn()` | `action: "on"` |
| `onOff()` | `action: "off"` |
| `onBrightnessMoveUp()` | `action: "brightness_move_up"` |
| `onBrightnessMoveDown()` | `action: "brightness_move_down"` |
| `onBrightnessStop()` | `action: "brightness_stop"` |

#### Scenario: RODRET actions dispatch to their handlers

- **WHEN** the action topic receives `on`, `off`, or a brightness action from
  `IkeaRodretPayload`
- **THEN** `execute()` calls the corresponding handler, such as `onOn()` or
  `onBrightnessStop()`

### Requirement: Common Patterns

All three base classes MUST:
- Use a `get triggers()` getter (not a field) to compute triggers dynamically, because abstract properties aren't available during `super()` construction
- Use a dispatcher pattern in `execute()` routing to typed handler methods
- Handle unknown actions by logging a warning (don't throw)
- Expose all handlers as `protected async` methods (allowing subclasses to await on device operations)

#### Scenario: Triggers are computed on access

- **WHEN** a base class's `triggers` getter is read
- **THEN** the trigger list is computed at access time, handlers default to
  no-ops, and unknown actions are warned about rather than thrown

### Requirement: Usage Pattern

A user MUST be able to extend a device base class by implementing `name` and overriding only the action handlers it needs.

```ts
export default class MyRemote extends AqaraH1Automation {
  name = "living-room-remote";
  // `triggers` is computed by the base class based on device name

  private readonly DEVICE = "living_room_remote";

  protected async onSingleLeft(): Promise<void> {
    const shelly = this.require<ShellyService>("shelly");
    await shelly.toggle("living_room_light");
  }
}
```

#### Scenario: A subclass overrides only the handlers it needs

- **WHEN** a subclass extends a device base class and overrides one action
  handler
- **THEN** the base supplies the device's MQTT trigger and calls the override,
  leaving every other handler as a no-op
