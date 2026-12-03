# MQTT Service

## Purpose

Wraps the `mqtt` npm package to provide a single persistent connection to an MQTT broker with optimized message dispatch. Supports wildcard topic subscriptions (`+` single-level, `#` multi-level), automatic reconnection, and a convenience API for Zigbee2MQTT device communication.

## Requirements

### Requirement: Connection Management

The system MUST connect to the MQTT broker using the configured `host` and `port`.

The system MUST support:
- **Authentication**: `MQTT_USERNAME` and `MQTT_PASSWORD` (optional, no auth when empty)
- **Client ID**: Auto-generated as `home-automation-<timestamp>`
- **Clean session**: `clean: true`
- **Reconnection**: Auto-retry every 5 seconds
- **Connection timeout**: 10 seconds

The `connect()` method MUST return a `Promise<void>` that resolves on initial connection or rejects on connection error before the first connect.

#### Scenario: Connect uses the configured broker settings

- **WHEN** `connect()` runs
- **THEN** it connects with the configured host and port, optional
  credentials, a generated client id, `clean: true`, a 5-second reconnect
  delay, and a 10-second timeout, resolving on the first connect

#### Scenario: A pre-connect error rejects

- **WHEN** the client errors before the first successful connection
- **THEN** the `connect()` promise rejects

### Requirement: Connection State

The system MUST expose `isConnected: boolean` reflecting current connection state.

The system MUST fire these lifecycle events:
- `connect` → set `connected = true`, resubscribe all topics
- `reconnect` → log warning
- `error` → log error; reject connect promise if not yet connected
- `offline` → set `connected = false`, log warning

The `connect` event handling MUST resubscribe all topics exactly once per connection event and MUST distinguish the initial connection from a subsequent reconnection so that the initial connection is not also logged/handled as a reconnection. In particular, registering the connect handling MUST NOT cause `resubscribeAll()` to run twice on the first connection.

When the `error` event fires before the first successful connection (rejecting the `connect()` promise), the system MUST tear down the underlying client (end the connection) so no background auto-reconnect loop survives a rejected `connect()`.

#### Scenario: Initial connect resubscribes exactly once

- **WHEN** the broker connection is established for the first time
- **THEN** `resubscribeAll()` is invoked exactly once and no "Reconnected" message is logged for the initial connection

#### Scenario: Reconnection resubscribes and logs as reconnect

- **WHEN** the connection is re-established after having been connected previously
- **THEN** `resubscribeAll()` runs and the event is handled/logged as a reconnection

#### Scenario: Failed initial connect leaves no zombie client

- **WHEN** the `error` event fires before the first connect and the `connect()` promise rejects
- **THEN** the underlying MQTT client is ended so it does not continue attempting to reconnect in the background

### Requirement: Message Dispatch

The system MUST use an optimized two-tier dispatch strategy:

1. **Exact topics** — Indexed in a `Map<string, handler[]>` for O(1) lookup per message
2. **Wildcard patterns** — Pre-split patterns stored in a linear array, iterated per message

JSON parsing MUST be deferred until at least one handler matches the topic. Messages with no matching handlers are silently dropped without parsing.

#### Scenario: Parsing is deferred until a handler matches

- **WHEN** a message arrives
- **THEN** exact topics are looked up in the handler map, wildcard patterns
  are scanned next, and the payload is JSON-parsed only if at least one
  handler matches; otherwise it is dropped unparsed

### Requirement: Subscribe / Unsubscribe

`subscribe(topic, handler)` MUST:
- Classify as exact or wildcard based on presence of `+` or `#`
- Store handler in the appropriate index
- Track a reference count for the topic
- Forward the subscription to the MQTT broker if connected
- Auto-subscribe on reconnect

`unsubscribe(topic, handler)` MUST:
- Remove the specific handler from the index
- Decrement the reference count
- Unsubscribe from the broker only when the reference count reaches zero

#### Scenario: Subscribe indexes the handler and forwards the topic

- **WHEN** `subscribe(topic, handler)` is called
- **THEN** the handler is indexed as exact or wildcard, the reference count
  increments, and the broker subscription is forwarded when connected and on
  reconnect

#### Scenario: The broker subscription is removed at the last handler

- **WHEN** `unsubscribe(topic, handler)` removes the final handler
- **THEN** the broker subscription is removed only then

### Requirement: Publish

`publish(topic, payload)` MUST:
- JSON-stringify the payload
- Log an error and no-op if not connected
- Log publish success/failure

`publishToDevice(friendlyName, payload)` MUST:
- Prepend `{zigbee2mqttPrefix}/` and append `/set`
- Call `publish()` with the constructed topic

`deviceTopic(friendlyName)` MUST:
- Return `{zigbee2mqttPrefix}/{friendlyName}` without `/set`

#### Scenario: Publish serializes and respects connection state

- **WHEN** `publish(topic, payload)` is called while connected
- **THEN** the payload is JSON-stringified and published with success or
  failure logged; when disconnected it logs an error and does nothing

#### Scenario: Device helpers build the Zigbee topic

- **WHEN** `publishToDevice(name, payload)` or `deviceTopic(name)` is called
- **THEN** they use `{prefix}/{name}/set` and `{prefix}/{name}` respectively

### Requirement: Disconnect

`disconnect()` MUST:
- Call `client.endAsync()`
- Set `client = null` and `connected = false`
- No-op if already disconnected

#### Scenario: Disconnect tears the client down once

- **WHEN** `disconnect()` is called
- **THEN** `client.endAsync()` runs and the client is cleared and marked
  disconnected; calling it again is a no-op

### Requirement: Wildcard Matching

The system MUST use a custom wildcard matching implementation (not the mqtt library's built-in matcher). The internal `mqtt-utils.ts` provides:
- `hasWildcard(topic)` — returns `true` if topic contains `+` or `#`
- `splitPattern(topic)` — splits topic into segments for efficient matching
- `topicMatchesParts(patternParts, topic)` — pre-split comparison

Pattern matching MUST follow MQTT wildcard rules:
- `+` matches exactly one topic level
- `#` matches any number of remaining levels (must be the last character)

#### Scenario: Wildcards follow MQTT rules

- **WHEN** a topic is matched against a pattern
- **THEN** `+` matches exactly one level and `#` matches the remaining levels
  and must be last, using the custom matcher rather than the library's

### Requirement: Error Handling

The system MUST catch errors from message handlers and log them without affecting other handlers or the MQTT connection.

#### Scenario: A throwing handler is contained

- **WHEN** a message handler throws
- **THEN** the error is logged and other handlers and the connection are
  unaffected
