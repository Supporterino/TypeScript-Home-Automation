# Web UI

## Purpose

A React + Tailwind CSS web dashboard served by the engine's HTTP server. Provides a browser-based UI for monitoring automations, devices, state, logs, and HomeKit status. Compiles to static JS/CSS strings embedded in the package.

## Requirements

### Requirement: Enabling

The web UI MUST be enabled via `WEB_UI_ENABLED=true`. When disabled, no UI routes
are mounted and the web UI source is never imported.

Enabling MUST be the responsibility of the `@ts-ha/web-ui` package, not of the
core engine. The web UI registers its routes by presenting itself as a
`ServicePlugin` to the engine; the core engine MUST NOT import, reference, or
gate on the web UI. When the web UI is disabled, the package's plugin is not
registered at all, so its source is never loaded.

The `WEB_UI_ENABLED` and `WEB_UI_PATH` environment variables MUST be parsed by
`@ts-ha/web-ui`, and the resulting options passed to the plugin by whoever
registers it (the `run` command, or a custom consumer entry point). A registering
entry point MAY read `WEB_UI_ENABLED` as a raw string import gate to avoid loading
the package when disabled, but MUST NOT parse it into options itself — the
package remains the single option parser.

The auth token MUST be supplied to the plugin by the registering entry point from
the core engine's resolved `httpServer.token`; `@ts-ha/web-ui` MUST NOT parse
`HTTP_TOKEN` itself. This keeps the shell, asset, and login routes using the same
secret as the core `/api/*` authentication, with a single definition.

`@ts-ha/web-ui` MUST implement the plugin contract structurally and MUST import
no type from `@ts-ha/core`.

The plugin mounts its routes on the shared Hono app and reads core state through
the app's registered middleware/routes and the shared contracts; it MUST NOT
reach into engine internals. Its `onStart` context exposes only `logger`, so any
data the routes need MUST be available through the mounted app rather than a
direct engine reference.

#### Scenario: Disabled means not loaded

- **WHEN** the web UI is disabled
- **THEN** its plugin is not registered and no web UI module is imported

#### Scenario: Core is not involved

- **WHEN** the web UI is enabled
- **THEN** it is mounted through a `ServicePlugin` registration and the core
  engine contains no web-UI-specific code path

#### Scenario: Headless engine has no web UI source

- **WHEN** an engine is created without registering the web UI plugin
- **THEN** no web UI module is present in the running process

#### Scenario: Token matches the core API

- **WHEN** the web UI is registered with the core engine's resolved token and the
  login route issues a session cookie
- **THEN** requests carrying that cookie are authorized by the core `/api/*`
  middleware

#### Scenario: No token parsing in the UI package

- **WHEN** `@ts-ha/web-ui`'s configuration parsing is exercised with `HTTP_TOKEN`
  set
- **THEN** the value has no effect on its options

#### Scenario: The gate is not a second parser

- **WHEN** a registering entry point decides whether to import `@ts-ha/web-ui`
- **THEN** it reads `WEB_UI_ENABLED` only as a raw string and the package remains
  the sole parser of its own options

### Requirement: URL Path

The web UI MUST be served at its configured path (default: `/status`). The path
MUST start with `/`. The path MUST be supplied to the web UI plugin as an option,
sourced from `WEB_UI_PATH` by the package that constructs the plugin.

#### Scenario: Path is configurable

- **WHEN** the web UI is registered with a configured base path
- **THEN** its shell, assets, and auth routes are served beneath that path

#### Scenario: Invalid path is rejected

- **WHEN** `WEB_UI_PATH` is set to a value not starting with `/`
- **THEN** option parsing fails rather than registering routes at an invalid
  prefix

### Requirement: Authentication

The system MUST handle authentication for the web UI:

- **No token configured** (`HTTP_TOKEN=""`): Direct access to the dashboard without login
- **Token configured**: Redirect to login page; verify via session cookie (`session=<token>`) or `Authorization: Bearer <token>` header
- The auth check MUST be inline in the route handler (not via `app.use()`) to avoid matching health probes and other routes

#### Scenario: No token means direct access

- **WHEN** `HTTP_TOKEN` is empty
- **THEN** the dashboard is reachable without a login

#### Scenario: A token gates the dashboard

- **WHEN** a token is configured and a request is unauthenticated
- **THEN** the request redirects to the login page, while a valid session
  cookie or bearer header is verified inline in the route handler

### Requirement: Routes

The system MUST serve these web UI routes:

| Route | Description |
|-------|-------------|
| `GET {path}` | Dashboard HTML shell (auth-protected when token is set) |
| `GET {path}/<ui-segment>` and `GET {path}/<ui-segment>/*` | Dashboard HTML shell for each registered application view segment |
| `GET {path}/login` | Login page (redirects to dashboard if already authenticated) |
| `POST {path}/login` | Login form submission — validates token, sets session cookie |
| `GET {path}/logout` | Clears session cookie, redirects to login |
| `GET {path}/assets/*` | Compiled JS and CSS bundles, addressed by content hash |
| `GET {path}/icon.svg` | PWA icon (SVG, served with `image/svg+xml`) |
| `GET {path}/apple-touch-icon.svg` | Apple touch icon |
| `GET {path}/manifest.json` | PWA manifest (`application/manifest+json`) |

Application view segments MUST be registered explicitly, one route per known
top-level view. The system MUST NOT register a catch-all route beneath the UI
path. This constraint exists because the UI path is configurable and may be set
to `/`, where a catch-all would shadow health probes, webhooks, and the API.

A request beneath the UI path that matches no registered route MUST NOT be
served the dashboard shell.

#### Scenario: Deep link serves the shell

- **WHEN** a request arrives for a registered view segment such as a device
  detail path
- **THEN** the dashboard shell is served and the client renders that view

#### Scenario: Root mount does not shadow health probes

- **WHEN** the web UI is mounted at `/` and a request arrives for `/healthz`
- **THEN** the health probe responds normally and the dashboard shell is not
  served

#### Scenario: Root mount does not shadow webhooks

- **WHEN** the web UI is mounted at `/` and a request arrives for a registered
  webhook path
- **THEN** the webhook handler responds and the dashboard shell is not served

#### Scenario: Unknown sub-path is not the shell

- **WHEN** a request arrives beneath the UI path for a segment that is not a
  registered view
- **THEN** the response is a not-found, not the dashboard shell

### Requirement: Dashboard Shell

The `htmlShell()` function MUST render a complete HTML page that:
- References the compiled JS bundle by its content-addressed URL
- References the compiled CSS by its content-addressed URL
- Configures the app with `basePath`, `hasAuth`, and `token`

The shell MUST NOT inline the compiled bundles into the document. Bundle content
MUST be delivered from the asset routes so that it is cacheable across requests
and across views.

#### Scenario: Shell references rather than inlines the bundle

- **WHEN** the dashboard shell is requested
- **THEN** the response references the JS and CSS by URL and does not contain the
  bundle contents

#### Scenario: Shell is small

- **WHEN** the dashboard shell is requested
- **THEN** its size is independent of the size of the compiled application

### Requirement: Login Shell

The `loginShell()` function MUST render a login page with:
- A password/token input field
- An error message display (when login fails with invalid token)
- Submits via POST to `{path}/login`

#### Scenario: The login page collects a token

- **WHEN** the login page is rendered
- **THEN** it shows a password or token input and an error area for an invalid
  token, and submits via POST to the configured login path

### Requirement: PWA Support

The web UI MUST function as a Progressive Web App:
- `manifest.json` with app name, icons, theme colors, display mode
- SVG icon (512x512) served as both `icon.svg` and `apple-touch-icon.svg`
- Standalone display mode
- Theme colors matching the design system: the manifest and document
  `theme-color` MUST use the dark scheme's background/theme colour so the
  installed app's chrome matches the authoritative scheme

#### Scenario: Theme colours match the design system

- **WHEN** the manifest and the document `theme-color` are read
- **THEN** both equal the dark scheme's background colour (`#0B0F17`), so the
  installed app's chrome matches the authoritative scheme

### Requirement: Build Process

The web UI source is a separate React project within the `@ts-ha/web-ui`
package:

- Built via the package's own build script
- Compiles the Tailwind stylesheet as part of the same bundle step, without a
  separate PostCSS pipeline whose output would bypass the asset manifest
- Produces content-hashed JS and CSS assets embedded in the package as generated
  modules, so the package ships without a separate static asset directory
- Produces more than one JS asset where the application is split, so that
  features not required for first paint are not loaded on first paint
- Produces a compressed representation of each asset alongside the uncompressed
  one, so that compression is a build product rather than a per-request cost
- Fails when the assets required for a first paint exceed the transferred-size
  budget
- Resolves its workspace imports (notably `@ts-ha/shared`, whose runtime
  capability helpers the app uses) to source by passing the `development` exports
  condition to `Bun.build`, so the asset build does not require a prior build of
  the shared package
- These generated files are git-ignored
- The build runs automatically as a `prepublishOnly`/`prebuild` hook of the
  `@ts-ha/web-ui` package, not as a hook of the core package
- A development workflow MUST exist that applies frontend source changes without
  requiring a full rebuild and engine restart. That workflow MUST resolve
  workspace imports to source by passing the `development` exports condition
  explicitly, since the condition is not selected by `NODE_ENV` or configuration
- The shipped build MUST compile only the application entrypoint's transitive
  closure. A development-only module — such as a render harness that renders
  components against fixture data in isolation — MUST NOT be an entrypoint of
  that build and MUST NOT be reachable from the application entrypoint, so
  neither the module nor the data or stylesheets it imports contributes an asset
  to the manifest or a dependency to first paint.

#### Scenario: Assets are content-addressed

- **WHEN** the frontend is built
- **THEN** each emitted asset's URL incorporates a hash of its contents, so a
  changed build produces a different URL

#### Scenario: Package needs no static directory

- **WHEN** the built `@ts-ha/web-ui` package is installed as a dependency
- **THEN** the web UI serves its assets without requiring any file outside the
  installed module

#### Scenario: Core build does not build the UI

- **WHEN** `@ts-ha/core` is built or type-checked
- **THEN** the web UI asset build is not invoked

#### Scenario: Asset build does not depend on a shared build

- **WHEN** the web UI asset build runs before `@ts-ha/shared` has been compiled
- **THEN** it succeeds, resolving `@ts-ha/shared` to source through the
  `development` condition

#### Scenario: Frontend iteration does not require a restart

- **WHEN** a developer edits frontend source in the development workflow
- **THEN** the change is observable in the browser without rebuilding and
  restarting the engine

#### Scenario: The stylesheet goes through the asset manifest

- **WHEN** the frontend is built
- **THEN** the compiled design-system stylesheet is emitted as a content-hashed,
  pre-compressed asset served by the asset routes, rather than through a build
  step whose output the manifest does not know about

#### Scenario: A development-only module does not reach the shipped build

- **WHEN** the frontend is built
- **THEN** no emitted asset contains the development render harness or its
  fixture data, and the harness is not reachable from the application entrypoint

#### Scenario: A development-only module adds no first-paint dependency

- **WHEN** the dashboard is loaded without opening the development render harness
- **THEN** no asset fetched for first paint originates from that harness, and the
  first-paint transferred-size budget is unchanged by its existence

### Requirement: Technology Stack

The web UI MUST be built on the following stack:

- **Framework**: React
- **Styling**: Tailwind CSS, whose theme declares the design-system tokens as
  utilities, so a view composes the design system rather than the component
  library's defaults
- **UI primitives**: Radix UI (headless, accessible primitives for interactive
  components such as dialog, dropdown menu, collapsible, select, slider, switch,
  toggle group, tooltip, and scroll area)
- **Icons**: a tree-shakeable vector icon set (lucide-react); no icon fonts and
  no emoji as structural icons
- **Router**: Client-side routing over real URL paths, matched against the
  server's registered view segments
- **Build**: Bun.build, emitting content-hashed, code-split, pre-compressed
  assets as generated modules
- **Transport**: A server-sent event stream for incremental updates, with
  periodic refresh as a fallback

The UI library MUST NOT impose its own visual defaults on the interface; the
design system MUST own colour, spacing, radius, elevation, motion, and component
geometry.

#### Scenario: Client routing matches server-registered segments

- **WHEN** the client navigates to a view
- **THEN** the resulting URL corresponds to a view segment the server serves the
  shell for, so the link survives a page reload

#### Scenario: The design system owns component geometry

- **WHEN** a component is rendered
- **THEN** its colour, spacing, radius, elevation, and motion come from the
  design system's tokens rather than from a component library's defaults

### Requirement: Data Sources

The dashboard is a pure client of the engine's API. It MUST obtain its initial
snapshot from the JSON API endpoints (`/api/*`) and thereafter maintain it from
the event stream, refetching only on reconnection or explicit user request.

When the event stream delivers a device snapshot on connect, the dashboard MUST
reconcile it into its device map keyed by qualified identifier rather than
replacing the map wholesale, so a value that arrived from the read endpoints or
a stream event before or after the snapshot is not lost. When a device event
arrives for an identifier the dashboard does not currently hold, it MUST recover
by refetching that device rather than discarding the event; an incremental delta
for an unknown device carries no full descriptor and would otherwise be dropped
silently.

Descriptors ingested from either path MUST carry the complete declared
capability contract through to the components that consume them. A device
snapshot is not a display payload that may be narrowed: every field a control
reads from a capability — including the values a boolean property declares for on
and off — MUST survive ingestion, so a device the dashboard learns about only
from the stream is exactly as controllable as one it read from the read
endpoints. A normaliser that reconstructs a capability from a fixed field list
MUST NOT omit a field the declared contract requires, and MUST be extended rather
than left behind whenever that contract grows; a declared field silently dropped
at ingestion is indistinguishable to the user from a device that does not support
it.

The dashboard MUST NOT poll all endpoints on a fixed interval while the event
stream is healthy.

The data layer MUST additionally accept a fixture set — devices, state, rooms, and
the ambient readings (weather, energy) that the wall's widgets would otherwise
source themselves — supplied explicitly by the calling code, so that components
can be rendered against known data with no engine present. Fixture use MUST be
explicit at the call site and MUST NOT be selectable at runtime: no environment
variable, configuration key, request parameter, or other deployment-time
condition may cause a dashboard to read fixture data in place of the API, and a
dashboard run without caller-supplied fixtures MUST source its data exactly as it
does today.

A wall widget that sources a reading outside the data layer — the wall's weather
and energy widgets — MUST render a caller-supplied fixture for that reading when
one is present, and MUST source it exactly as it does today when none is supplied,
so a fixture-backed render issues no request for it.

#### Scenario: Snapshot then stream

- **WHEN** the dashboard loads
- **THEN** it reads its initial data from the API endpoints and then holds the
  event stream open for updates

#### Scenario: Degraded transport is visible

- **WHEN** the event stream is unavailable and the dashboard falls back to
  periodic refresh
- **THEN** the interface reports the degraded connection state to the user

#### Scenario: The stream's device snapshot is reconciled by identifier

- **WHEN** the stream sends a device snapshot while the dashboard already holds
  device state
- **THEN** each device is merged by its qualified identifier rather than
  replacing the whole map

#### Scenario: A delta for an unknown device recovers it

- **WHEN** a device event arrives for an identifier the dashboard does not hold
- **THEN** the dashboard refetches that device instead of discarding the event

#### Scenario: A device known only from the stream keeps its declared encoding

- **WHEN** the dashboard learns a device from the event stream's snapshot, or
  from a recovery refetch, whose boolean capability declares string on and off
  values
- **THEN** the capability the controls receive still declares those values, and a
  control for that device reads and composes through them

#### Scenario: Ingestion does not narrow a declared capability

- **WHEN** a descriptor is ingested from the read endpoints or from the event
  stream
- **THEN** every field the declared capability contract requires survives
  ingestion, so the same device is controllable whichever path it arrived on

#### Scenario: Components render from an explicitly supplied fixture set

- **WHEN** a caller supplies a fixture set of devices, state, and rooms to the
  data layer
- **THEN** the components render that data without any request to the engine

#### Scenario: A deployment cannot select fixture data

- **WHEN** a dashboard runs without caller-supplied fixtures
- **THEN** it reads its data exclusively from the API endpoints and the event
  stream, and no environment variable, configuration key, or request parameter
  can cause it to read fixture data instead

#### Scenario: Supplying fixtures does not change the API path

- **WHEN** no fixture set is supplied
- **THEN** snapshot-then-stream sourcing, reconciliation, and degraded-transport
  behaviour are unchanged

#### Scenario: A widget that sources its own reading prefers the fixture

- **WHEN** a caller supplies a fixture set carrying the reading a widget would
  otherwise fetch for itself
- **THEN** the widget renders the supplied reading and issues no request for it

### Requirement: Asset Delivery and Caching

Compiled assets MUST be served from routes beneath the UI path, addressed by a
hash of their contents, with cache directives permitting indefinite client
caching.

Because an asset's URL changes whenever its contents change, a client MUST never
be served a stale asset for a new build.

Asset routes MUST be readable without authentication so that the shell can load
before a session exists; assets MUST NOT contain instance data, credentials, or
device information.

Assets MUST be compressed. The compressed representation MUST be produced when
the assets are built, not per request, and MUST be served with the corresponding
content encoding to clients that accept it, with the uncompressed representation
served to clients that do not.

The encoding MUST be one that browsers offer over an insecure origin. The
dashboard is normally reached over plain HTTP on a local network, and browsers
restrict some encodings to secure origins, so an encoding that is only offered
over HTTPS would go permanently unused on a typical installation while appearing
to work in tests. Exactly one compressed representation per asset is required; a
second encoding is optional and MUST NOT be the only one stored.

The bytes transferred for a first paint — scripts and stylesheets required before
the interface is usable, excluding anything loaded on demand — MUST stay within a
stated budget, and that budget MUST be enforced at build time rather than
observed after the fact.

The budget MUST be measured against the representation a client on an insecure
origin actually receives. Measuring it against a smaller representation that such
a client never negotiates would assert a first paint the deployment does not
have.

#### Scenario: Assets are served compressed

- **WHEN** a client that accepts a compressed encoding requests an asset
- **THEN** the compressed representation is served with its content encoding
  declared, and is smaller than the uncompressed one

#### Scenario: A client that cannot decompress is still served

- **WHEN** a client that accepts no compressed encoding requests an asset
- **THEN** the uncompressed representation is served and is usable

#### Scenario: Compression applies over an insecure origin

- **WHEN** a browser loads the dashboard over plain HTTP on a local network
- **THEN** it negotiates the stored compressed representation, rather than
  falling back to the uncompressed one because the stored encoding is offered
  only on secure origins

#### Scenario: First paint stays within budget

- **WHEN** the frontend is built
- **THEN** the combined transferred size of the assets required for a first paint
  is within the stated budget, and a build exceeding it fails

#### Scenario: On-demand code does not count against first paint

- **WHEN** a feature is loaded on demand rather than at first paint
- **THEN** its size is excluded from the first-paint budget and it is not
  fetched until the feature is opened

#### Scenario: Repeat visit does not refetch the bundle

- **WHEN** a client that has already loaded the dashboard navigates to it again
- **THEN** the bundles are served from the client cache rather than refetched

#### Scenario: New build invalidates the cache

- **WHEN** the frontend is rebuilt with changed source and the dashboard is
  reloaded
- **THEN** the client requests the new asset URLs and does not use the previous
  cached bundles

### Requirement: On-Demand Feature Stylesheets

A feature that is loaded on demand MAY ship its own stylesheet. When it does,
that stylesheet MUST be emitted as its own content-hashed asset, referenced by
the feature's on-demand chunk, and excluded from the first-paint transferred-size
budget. The entry document MUST NOT reference it, so a visitor who never opens
the feature never fetches it. Because the asset is content-addressed, a changed
stylesheet MUST be served under a new URL.

#### Scenario: A feature stylesheet is excluded from first paint

- **WHEN** the frontend is built with a feature that ships its own stylesheet
- **THEN** that stylesheet is emitted as a separate content-hashed asset and is
  not counted against the first-paint budget

#### Scenario: The entry does not fetch it

- **WHEN** the dashboard loads and the feature is never opened
- **THEN** the feature's stylesheet is not fetched

#### Scenario: A changed stylesheet invalidates the cache

- **WHEN** the feature's stylesheet changes and the feature is opened again
- **THEN** the client requests the new content-addressed URL rather than a cached
  one

### Requirement: Visual Design System

The dashboard MUST present a single designed visual system rather than
component-library defaults. The system MUST define, centrally and without
per-view hard-coded values, a color palette, typography scale, spacing rhythm,
elevation, corner radii, and motion durations.

The system MUST provide a dark scheme and a light scheme. The dark scheme is
authoritative and the light scheme MUST be designed for contrast in its own
right, not produced by mechanically inverting the dark one. Every scheme-specific
value MUST be defined per scheme rather than derived by inverting the other.

State MUST NOT be conveyed by color alone: an on/off or reachable/unreachable
condition MUST be distinguishable by at least one non-color channel such as an
icon, label, or shape, so the interface remains usable to a user who cannot
distinguish the hues.

Elevation and translucency MUST be applied sparingly enough that text contrast
and rendering performance are preserved with many device tiles on screen; text on
any surface MUST maintain at least the WCAG AA contrast ratio for its size in
both schemes.

Motion MUST be limited to non-essential transitions, MUST NOT shift layout
bounds of surrounding content, and MUST be suppressed when the user requests
reduced motion.

#### Scenario: Both schemes are usable

- **WHEN** the dashboard is rendered in either the dark or the light scheme
- **THEN** text meets the applicable contrast ratio and every state is
  distinguishable without relying on color alone

#### Scenario: The light scheme is designed, not inverted

- **WHEN** the light scheme's tokens are read
- **THEN** each value is declared for the light scheme explicitly, rather than
  computed by inverting the dark scheme

#### Scenario: Reduced motion is respected

- **WHEN** the user's system requests reduced motion
- **THEN** non-essential transitions are not played and content appears in its
  final state

#### Scenario: Tokens are the single source

- **WHEN** a view needs a color, spacing, or radius
- **THEN** it consumes a design-system token rather than a literal value

### Requirement: Overview Landing

The dashboard's landing view MUST be a control surface that summarizes the
home before listing it. It MUST present, at minimum:

- counts or indicators for devices that are on, unreachable, and stale
- the user's favorites, when any are set
- the rooms as navigable zones, each with its devices or a route into them

The summary MUST be derived from live device state so that it updates without a
manual refresh as the event stream delivers changes.

An empty home MUST be explained rather than shown as a set of empty zones.

#### Scenario: The overview reflects live state

- **WHEN** a device is turned on while the overview is open
- **THEN** the summary's on-count changes without a manual refresh

#### Scenario: Favorites are prominent when set

- **WHEN** the user has favorited devices
- **THEN** those devices are presented on the overview for direct control

#### Scenario: An empty home is explained

- **WHEN** no devices are known
- **THEN** the overview explains that devices appear once a source reports them,
  rather than presenting empty zones

### Requirement: Room-Level Command

A room view MUST offer an action that commands every member capable of it to a
requested state, in particular to turn all actuatable members on or off.

A room command MUST be issued as a single request to the engine rather than one
request per member, and MUST report which members were actuated and which were
skipped because they do not support the command.

Because the underlying transports do not guarantee atomic execution, the
interface MUST reflect the requested change optimistically and reconcile each
member against its reported state, reverting any member whose command fails and
surfacing the failure.

#### Scenario: All-off turns off the room's actuators

- **WHEN** a user requests all-off for a room containing several lights
- **THEN** a single request is sent, every actuatable member is commanded off,
  and members that only report are skipped

#### Scenario: A member failure is surfaced and reverted

- **WHEN** one member of a room command fails
- **THEN** that member reverts to its reported state and the failure is
  surfaced, while the other members remain commanded

#### Scenario: Non-actuatable members are identified as skipped

- **WHEN** a room contains sensors that cannot be turned off
- **THEN** the room command reports them as skipped rather than failing the
  whole command

### Requirement: Favorites

The dashboard MUST let a user mark a device as a favorite and remove that mark,
from the device's own presentation, without knowing its identifier.

Favorites MUST be persisted so they survive a reload and are reflected in every
connected dashboard, and MUST be stored as ordinary state rather than as a
device change.

#### Scenario: A favorite persists

- **WHEN** a user favorites a device and reloads the dashboard
- **THEN** the device is still a favorite

#### Scenario: Favorites are reflected across clients

- **WHEN** a device is favorited from one browser
- **THEN** another open dashboard reflects the change without a manual refresh

### Requirement: Device Tile Presentation

Where devices are presented as a tile, the tile MUST convey the device's state
and its available action unambiguously:

- the primary action or readout MUST be visually dominant
- the device's state MUST be encoded by more than color alone
- on the dashboard, an explicit affordance MUST indicate that the tile opens the
  device's detail view, so that opening the detail is not a hidden behavior of
  clicking the tile's empty area
- a control embedded in the tile MUST NOT be mistaken for the tile's
  open-detail action

A read-only tile on the dashboard MUST remain fully activatable to open the
detail view. A tile MUST distinguish a push-backed observation, a polled
observation with the age of its last observation, and an unreachable device, as
required of device presentation elsewhere.

The read-only wall surface MAY present a device tile without the open-detail
affordance and without device-management affordances, as specified by the
wall-display capability's "Wall Device Presentation" requirement; the tile's
state encoding and actuation behaviour MUST remain as specified here.

#### Scenario: The open-detail affordance is explicit

- **WHEN** a user looks at a device tile on the dashboard
- **THEN** an affordance indicates the tile opens the device's detail view, and
  activating the tile's embedded control does not open it

#### Scenario: A read-only tile still opens detail

- **WHEN** a sensor tile with no actuatable property is activated on the
  dashboard
- **THEN** its detail view opens

#### Scenario: State is not color-only

- **WHEN** a device is shown as on or off
- **THEN** the state is conveyed by at least one non-color channel in addition
  to any color

#### Scenario: The wall may omit the detail affordance

- **WHEN** a device is shown on the read-only wall surface
- **THEN** the tile is not required to present the open-detail affordance, while
  the dashboard tile still presents it

### Requirement: Device Name Presentation

Wherever a device's name is presented, the interface MUST present a
human-readable label derived from the device's name rather than a raw
machine-formatted identifier. A name that is a machine identifier — one
containing separator characters such as `_` or `-` — MUST be normalised into
readable words: separators become spaces, words are title-cased, and surrounding
and repeated whitespace is collapsed. A name that already reads as words MUST be
presented unchanged rather than re-cased.

The normalisation MUST be presentation-only: the raw identifier MUST remain the
value used to address, route to, and command the device, and MUST remain
available (for example in the device's detail view) so an operator can still see
the underlying identifier.

The normalised label MUST be used consistently wherever a device name is shown,
including device tiles, the device detail heading, room membership, and device
and room selection controls.

#### Scenario: A machine identifier is humanised

- **WHEN** a device named `livingroom_couch` is shown
- **THEN** it is presented as "Livingroom Couch"

#### Scenario: An already-readable name is left alone

- **WHEN** a device whose name already reads as words is shown
- **THEN** its name is presented unchanged

#### Scenario: The raw identifier still addresses the device

- **WHEN** a device with a humanised display name is actuated, routed to, or
  commanded
- **THEN** the raw identifier is used, and the raw identifier remains available
  in the device's detail view

#### Scenario: Names are humanised consistently

- **WHEN** a device appears in a tile, in its detail view, in a room's
  membership, and in a selection control
- **THEN** the same humanised label is used in each place

### Requirement: Energy View

The dashboard MUST provide an energy view presenting the home's instantaneous
power, cumulative consumption, and per-device breakdown, and a recent trend when
history is enabled.

The view MUST update from the event stream and the energy endpoint without a
manual refresh, and MUST report a degraded transport in the same way as every
other view. It MUST remain useful when history is disabled or when no device
meters energy.

#### Scenario: Instantaneous power is shown live

- **WHEN** a reporting device's power changes while the energy view is open
- **THEN** the displayed total updates without a manual refresh

#### Scenario: History-disabled deployment is still useful

- **WHEN** history is disabled
- **THEN** the view shows current totals and per-device breakdown without a
  trend, and without an error

### Requirement: Weather View

The dashboard MUST provide a weather view reporting current conditions and, when
the registered service provides it, a forecast.

Where no weather service is configured, the view MUST report the feature as
unconfigured rather than presenting an error or an empty forecast.

#### Scenario: Weather is shown when configured

- **WHEN** a weather service is registered and its view is opened
- **THEN** current conditions are shown, and a forecast if the service provides
  one

#### Scenario: Unconfigured weather is explained

- **WHEN** no weather service is registered and its view is opened
- **THEN** the view reports the feature as unconfigured

### Requirement: Self-Hosted Typography

The dashboard's display typeface MUST be served from the application's own
content-addressed assets, not fetched from a third-party origin, so the
dashboard renders correctly on a network without internet access.

The typeface MUST be delivered as part of the same content-addressed, cached,
pre-compressed asset pipeline as the scripts and stylesheets, and the bytes it
contributes to first paint MUST be counted against the first-paint budget.

#### Scenario: No third-party font request

- **WHEN** the dashboard loads on a network with no internet access
- **THEN** its typeface loads and the dashboard is fully styled

#### Scenario: The font counts against the budget

- **WHEN** the frontend is built
- **THEN** the typeface's transferred bytes are included in the first-paint
  budget assertion

### Requirement: Navigation and Information Architecture

The dashboard MUST organise its views into two groups by audience: a control
group covering rooms and devices, and an operator group covering automations,
state, logs, and HomeKit status. Navigation MUST present that grouping.

A user's favorites MUST be presented as a navigable group, distinct from the
rooms, when any favorites are set.

The dashboard MUST support drilling from a collection to an individual item. At
minimum it MUST provide a device list with a device detail view, and an
automation list with an automation detail view.

The landing view MUST be an overview control surface. Engine readiness MUST
remain visible as a status indicator but MUST NOT be the landing view.

Rooms MUST appear as navigable entries within the control group, alongside an
entry for devices belonging to no room and an entry listing all devices.

Every view reachable by navigation MUST have a URL that can be shared and
reloaded, and browser history navigation MUST move between views correctly.
Navigation MUST indicate the active view, including while viewing an item that
belongs to a navigable collection.

#### Scenario: Landing view is a control surface

- **WHEN** a user opens the dashboard at its base path
- **THEN** an overview control surface is shown, not engine status and not a raw
  list of every device

#### Scenario: Rooms are navigable entries

- **WHEN** rooms are defined
- **THEN** each appears as a navigation entry within the control group

#### Scenario: Favorites are a navigable group

- **WHEN** the user has favorited devices
- **THEN** the favorites appear as a navigation group distinct from the rooms

#### Scenario: Device detail is deep-linkable

- **WHEN** a user opens a device's detail view and reloads the page
- **THEN** the same device's detail view is shown

#### Scenario: Active view is indicated within a collection

- **WHEN** a user opens an item within a navigable collection
- **THEN** the collection's navigation entry is indicated as active

#### Scenario: Back navigation returns to the list

- **WHEN** a user navigates from a list into a detail view and presses back
- **THEN** the list view is restored

### Requirement: Responsive Navigation

The dashboard MUST present one information architecture through navigation
appropriate to the viewport.

On wide viewports it MUST present persistent navigation showing both groups,
with each group collapsible.

On narrow viewports it MUST present the control group as primary, immediately
reachable navigation, and MUST NOT place primary device control behind a
disclosure such as a drawer or menu. Operator views MUST NOT be promoted into
narrow-viewport navigation, but MUST remain reachable by URL so that no view is
unreachable on any device.

#### Scenario: Control surface is one tap away on a phone

- **WHEN** the dashboard is opened on a narrow viewport
- **THEN** device control navigation is directly visible without opening a menu

#### Scenario: Operator views remain reachable on a phone

- **WHEN** a user navigates directly to a logs or state URL on a narrow viewport
- **THEN** that view renders correctly

#### Scenario: Wide viewport shows both groups

- **WHEN** the dashboard is opened on a wide viewport
- **THEN** both the control group and the operator group are visible in
  persistent navigation, and each can be collapsed

### Requirement: Room Management Interface

The dashboard MUST allow rooms to be created, renamed, and deleted, and devices
to be assigned to a room or unassigned.

A room view MUST show its member devices, including members that are currently
unavailable, marked distinctly. A device shown as unavailable MUST NOT present
its last known state as current.

A room's member devices MUST be presented in the same layout the dashboard uses
for any other device collection. A room MUST NOT adopt a different presentation
merely because it also offers membership management: a management affordance is
not a reason for a device to look different in one place than another.

An unavailable member MUST be presented using the same device presentation as an
available one, in an unavailable state, rather than a separate presentation of
its own. It MUST remain distinguishable at a glance from an available member.

The affordance for removing a device from a room MUST NOT be permanently present
alongside every member. The room MUST offer a way to enter a mode in which
removal is available for its members, and that mode MUST be reachable without a
pointing device.

Assigning a device to a room MUST move it out of any room it was previously in,
and the change MUST be reflected in every connected dashboard.

Deleting a room MUST make clear that its devices become unassigned rather than
being deleted.

#### Scenario: A device is moved between rooms

- **WHEN** a user assigns a device already in one room to another
- **THEN** the device appears only in the new room, in this and every other
  connected dashboard

#### Scenario: Unavailable member is visible but distinct

- **WHEN** a room contains a device whose source is unconfigured
- **THEN** the device is listed, marked unavailable, and its stale state is not
  shown as current

#### Scenario: Deleting a room is non-destructive

- **WHEN** a user deletes a room containing devices
- **THEN** the devices remain and appear in the unassigned group

#### Scenario: A room's devices look like devices anywhere else

- **WHEN** a user opens a room containing several devices
- **THEN** those devices are presented in the same layout as the dashboard's
  device collections

#### Scenario: Removal is available on request, not always

- **WHEN** a user views a room without having asked to manage its membership
- **THEN** no per-device removal affordance is shown, and one becomes available
  after the user enters the room's management mode

#### Scenario: Removal is reachable without hover

- **WHEN** a user on a touch device enters a room's management mode
- **THEN** the removal affordance for each member is operable without a hover
  interaction

### Requirement: Device Tiles

Where devices are presented as a collection, each device MUST be shown as a tile
carrying at most one primary action and at most one primary readout, selected by
ranking the device's declared capabilities.

A tile's primary action MUST be a property that operates the device, not one that
configures it. Many devices whose purpose is purely to report — motion sensors,
buttons, contact sensors — nonetheless declare writable settings such as
sensitivity or timeout. Presenting such a setting as a tile's primary action
misrepresents a sensor as something the user operates, and buries its actual
reading. A writable property MUST NOT be selected as a tile's primary action
unless it belongs to a capability whose declared category is one that operates
the physical world. A configuration property MUST remain available in the device
detail view.

A device whose capabilities include no actuatable property matching the ranking
MUST render as a read-only tile that opens the device detail view, rather than
failing to render or rendering an inoperative control.

A device collection MUST offer a way to show only devices that can be operated,
hiding those that only report. The selection MUST be derived from the same
declared category that governs primary-action ranking, so that a device hidden by
the filter is exactly one that would not have offered a primary action. The
selection MUST default to showing all devices and MUST NOT persist beyond the
current session.

A tile MUST indicate whether the device is push-backed or polled, the age of the
observation when polled, and whether it is unreachable.

Actuating a tile MUST behave as device actuation does elsewhere: reflected
immediately, reconciled against reported state, reverted with an error surfaced
on failure.

#### Scenario: A light tile toggles inline

- **WHEN** a dimmable light is shown as a tile
- **THEN** the tile presents a single primary action toggling the light, without
  opening the detail view

#### Scenario: A sensor tile is read-only

- **WHEN** a temperature sensor with no actuatable property is shown as a tile
- **THEN** the tile presents its reading and opens the detail view when
  activated

#### Scenario: An unrankable device degrades gracefully

- **WHEN** a device declares only capabilities the ranking does not cover
- **THEN** a read-only tile is rendered that opens the detail view

#### Scenario: A sensor's configuration setting is not its primary action

- **WHEN** a motion sensor declaring a writable sensitivity setting is shown as a
  tile
- **THEN** the tile presents the sensor's reading rather than a control for that
  setting, and the setting remains available in the device detail view

#### Scenario: An actuator controlled only by a discrete setting still works

- **WHEN** a device whose declared category operates the physical world offers
  actuation only through a discrete choice of values
- **THEN** the tile presents that choice as its primary action

#### Scenario: Filtering to operable devices hides reporting-only devices

- **WHEN** a user asks a device collection to show only devices that can be
  operated
- **THEN** lights, switches, outlets, covers, fans, locks and thermostats remain
  visible, and devices that only report are hidden

#### Scenario: The filter does not survive a reload

- **WHEN** a user who has filtered a collection to operable devices reloads the
  dashboard
- **THEN** the collection again shows all devices

### Requirement: Hidden Devices Are Filtered By Default And Revealable

Every view that lists devices — the dashboard, the device views, and a room's
membership — MUST omit hidden devices by default.

Each such view MUST offer a way to reveal hidden devices, alongside the existing
operable-only filter. Reveal is a viewing preference, not a change to the device:
it MUST NOT unhide anything, and it MAY be session-scoped and reset on reload, as
the operable-only filter is.

When hidden devices are revealed, they MUST be visually distinguishable from
visible ones, so a user can tell why a device they thought they had removed is on
screen.

A view emptied only because every device in it is hidden MUST say so, and MUST
distinguish that from having no devices at all. A room reading "no devices" when it
in fact contains three hidden ones is a bug report waiting to happen.

Counts the interface presents — such as a room's member count — MUST count what the
user can see under the current filters, so a count never disagrees with the list
beneath it.

#### Scenario: Hidden devices are absent by default

- **WHEN** a user opens the device list and some devices are hidden
- **THEN** the hidden devices are not shown

#### Scenario: Revealing shows them, marked

- **WHEN** the user turns on reveal
- **THEN** the hidden devices appear, visually distinguished from the visible ones,
  and remain hidden

#### Scenario: An all-hidden room explains itself

- **WHEN** a room's every member is hidden and reveal is off
- **THEN** the room reports that its devices are hidden, not that it has none

#### Scenario: Reveal does not persist as a device change

- **WHEN** the user reveals hidden devices and reloads
- **THEN** the devices are hidden again in the interface, and their hidden status
  was never changed

### Requirement: Hiding And Unhiding From The Interface

A user MUST be able to hide a device and unhide it from the interface, without
leaving the view they are in.

The action MUST be available from a device's own presentation — its tile or its
detail view — and MUST NOT require the user to know the device's qualified
identifier.

The interface MUST reflect the change immediately, and MUST reflect a change made
by another client without a manual refresh.

Hiding MUST be presented as a viewing choice, not a removal. A user must not
believe they have deleted a device, unpaired it, or stopped it working.

#### Scenario: A device is hidden from its tile

- **WHEN** a user hides a device from its tile
- **THEN** the device disappears from the list, and reappears if reveal is turned on

#### Scenario: A hidden device is unhidden

- **WHEN** a user reveals hidden devices and unhides one
- **THEN** it returns to the default listing

#### Scenario: Another client's change is reflected

- **WHEN** a device is hidden from a second browser
- **THEN** the first browser removes it from its listings without a manual refresh

### Requirement: Zigbee Groups Are Presented As Devices With Their Membership

A Zigbee group MUST be presented as a device, using the same tiles, controls, and
detail view as any other device. It MUST NOT require a separate top-level view.

A group MUST be visually identifiable as a group, and its detail view MUST show its
members and let the user reach each member's own detail view. Without that, a user
who has hidden the members has no route back to an individual bulb.

A group MUST offer only the controls its declared capabilities support. Because
those capabilities are the intersection of its members', a control a member has and
the group lacks MUST NOT be shown on the group, and the member's own detail view
remains the place to use it.

A group's membership MUST reflect what Zigbee2MQTT publishes and MUST NOT be
editable from this interface.

#### Scenario: A group appears as a controllable device

- **WHEN** a group of dimmable bulbs is discovered
- **THEN** it appears as a device tile with on/off and brightness controls

#### Scenario: A group is identifiable as a group

- **WHEN** a user views a list containing a group and ordinary devices
- **THEN** the group is visually distinguishable from the others

#### Scenario: Members are reachable from the group

- **WHEN** a user opens a group's detail view
- **THEN** its members are listed and each can be opened, including members that
  are hidden

#### Scenario: A capability only some members have is absent from the group

- **WHEN** a group contains one bulb with colour support and two without
- **THEN** the group offers no colour control, and the colour-capable member still
  offers one on its own detail view

#### Scenario: Membership is read-only

- **WHEN** a user views a group's members
- **THEN** no control is offered to add or remove a member

### Requirement: Device Control Interface

The device detail view MUST render controls derived from the device's declared
capabilities rather than from a fixed per-model list, so that a device family the
dashboard has no specific knowledge of is still controllable.

Each declared actuatable property MUST be presented with a control appropriate
to its declared type and constraints, respecting the declared range or permitted
values so that an out-of-range command cannot be composed in the interface.

A control for a boolean property MUST determine its displayed state, and compose
its commands, from the values that property declares for on and off. The
interface MUST NOT infer a boolean's state by general-purpose truthiness, and MUST
NOT assume a boolean is commanded as a true boolean. Both assumptions hold for
some sources and fail for others; where they fail the device is shown in the
wrong state and the command has no effect, which is the most damaging failure a
control surface can have because nothing appears to be broken.

Actuating a control MUST reflect the requested change immediately and MUST
reconcile against the device's reported state when it arrives. A report
reconciles a control when it carries the value the newest request for that
property asked for; a report carrying any other value is a report for a
superseded or ignored command and MUST NOT move the control, which its deadline
reverts instead. A device report carries no request identity, so the value it
carries is the only thing that can attribute it to a request; reconciling on a
report regardless of its value would let the confirmation for an intermediate
value move a control the user has already moved past. A command that is rejected
or fails MUST revert the displayed value and surface the error.

A command that is neither confirmed nor rejected MUST also revert, after a
deadline derived from the device's own observation mode. A push-backed device
MUST be given a short fixed deadline; a polled device MUST be given at least the
refresh interval its descriptor reports, plus a margin.

A single deadline applied to every device is incorrect at both ends: short enough
to be useful for a device that confirms in milliseconds, it reverts a working
polled device before its next refresh arrives; long enough for the slowest polled
device, it leaves a failed command on a push-backed device appearing successful
for seconds. The deadline MUST be computed from the descriptor, and the interface
MUST NOT encode which configuration setting governs which device family.

A continuous control MUST NOT issue one command per intermediate value. Where a
user adjusts a property continuously — dragging a brightness or position slider —
the interface MUST coalesce the adjustment so that at most one command per device
and property is outstanding at a time, issuing the latest requested value once
the previous command settles.

Only the most recent request for a device and property MUST own the revert
deadline and the reconciliation. Without this, a confirmation for a superseded
intermediate value arrives after the user has moved on and snaps the control back
to a value nobody asked for, and each intermediate command restarts a deadline
that then applies to the wrong value. The visible failure is a control that jumps
backwards during or just after a drag, which reads as the device refusing the
command.

Owning the deadline and the reconciliation MUST NOT depend on the transport
request still being in flight. A command is accepted or rejected long before its
deadline expires and before the device reports back; a request that has been
dispatched successfully, or has been superseded by the coalescer, MUST still
revert at its deadline when nothing confirms it and MUST still yield to a
device report when it carries the value the request asked for. An accepted
response is not a confirmation of
physical device state, and treating it as one leaves the control displaying a
value the device never reached, with no error and no reversion.

Coalescing MUST apply per device and property, so adjusting one device does not
delay a command to another.

The interface MUST distinguish a push-backed device from a polled one, showing
the age of the last observation for polled devices, and MUST indicate when a
device is unreachable.

#### Scenario: A drag issues one command, not one per step

- **WHEN** a user drags a brightness slider across many intermediate values
- **THEN** at most one command for that device and property is outstanding at a
  time and the final value is the one the device is left at

#### Scenario: A superseded confirmation does not move the control

- **WHEN** a confirmation arrives for an intermediate value that a later command
  has already superseded
- **THEN** the control continues to show the latest requested value rather than
  reverting to the superseded one

#### Scenario: Coalescing is per property

- **WHEN** a user adjusts one device while a command to another device is
  outstanding
- **THEN** the second command is issued without waiting for the first

#### Scenario: An unfamiliar device is still controllable

- **WHEN** a device declares a capability the dashboard has no specific handling
  for
- **THEN** a control appropriate to that property's declared type and constraints
  is rendered

#### Scenario: Control respects declared limits

- **WHEN** a numeric property declares a range
- **THEN** the control cannot be used to request a value outside that range

#### Scenario: Actuation feels immediate

- **WHEN** a user toggles a device
- **THEN** the interface reflects the requested state immediately and reconciles
  when the device reports back

#### Scenario: Failed command reverts

- **WHEN** a command is rejected or fails
- **THEN** the displayed value returns to the last known device state and the
  error is surfaced to the user

#### Scenario: Unconfirmed command on a push-backed device reverts promptly

- **WHEN** a command to a push-backed device is neither confirmed nor rejected
- **THEN** the displayed value reverts after a short deadline rather than
  remaining optimistically wrong

#### Scenario: An accepted command that the device ignores still reverts

- **WHEN** a toggle has been dispatched and accepted, the device has not reported
  a matching state, and the deadline for the device's own observation mode
  elapses
- **THEN** the control returns to the device's last reported state, so a command
  the device never carried out cannot remain displayed as applied

#### Scenario: A device report still reconciles a settled command

- **WHEN** a device reports, for a property, the value a settled command for that
  property asked for
- **THEN** the control follows the device's report rather than holding the
  optimistic value

#### Scenario: A report for a superseded value does not move the control

- **WHEN** the device reports a value for a property while a newer request for
  that property is awaiting confirmation, and the reported value is not the value
  the newer request asked for
- **THEN** the control continues to show the newer request's requested value and
  is reverted only by that request's deadline if the device never reports that
  value

#### Scenario: A polled device is given until its next refresh

- **WHEN** a command is issued to a device whose descriptor reports a long
  refresh interval
- **THEN** the optimistic value is retained at least until that interval has
  elapsed, and is not reverted while confirmation is still expected

#### Scenario: Stale data is labelled

- **WHEN** a polled device's last observation is older than its refresh interval
- **THEN** the interface shows the age of that observation rather than presenting
  it as current

#### Scenario: Unreachable device is marked

- **WHEN** a device is reported unreachable
- **THEN** the interface marks it as such and does not present its last known
  state as current

#### Scenario: A device reporting off as a string is shown as off

- **WHEN** a device whose boolean capability declares string on and off values
  reports itself off
- **THEN** its control is displayed in the off state

#### Scenario: Turning off a string-encoded device actually turns it off

- **WHEN** a user switches off a device whose boolean capability declares string
  on and off values
- **THEN** the command carries that capability's declared off value, the device
  turns off, and the control settles in the off state rather than reverting

### Requirement: Automation Management Interface

The automation list MUST show each automation's enabled state and MUST allow it
to be toggled. The automation detail view MUST show the automation's triggers,
its enabled state, a manual trigger control, and its source.

The detail view MUST additionally show:

- recent executions, with time, trigger, duration, and outcome, including the
  error message for a failed run
- log entries filtered to that automation
- declared required services with their current registration status
- related devices derived from its triggers, linked to their detail views
- state keys it watches, derived from its triggers
- state keys it has been observed writing

Declared information MUST be presented distinctly from observed information, so
that an automation which has not run since startup is not misread as one that
writes nothing or never runs.

Source MUST be displayed with syntax highlighting. The highlighting capability
MUST NOT be loaded until a source view is first opened.

A toggle that fails MUST revert the displayed state and surface the reported
error.

#### Scenario: Automation can be disabled from the list

- **WHEN** a user toggles an automation off in the list
- **THEN** the automation is disabled and every connected dashboard reflects the
  new state

#### Scenario: Source is shown highlighted

- **WHEN** a user opens an automation's detail view and requests its source
- **THEN** the current file contents are displayed with syntax highlighting

#### Scenario: Highlighter is not loaded on first paint

- **WHEN** the dashboard first loads
- **THEN** the syntax highlighting capability has not been fetched

#### Scenario: Failed toggle reverts

- **WHEN** enabling an automation fails because a required service is
  unavailable
- **THEN** the displayed state returns to disabled and the reported error is
  surfaced

#### Scenario: A failed run is visible with its error

- **WHEN** an automation raises an error during execution
- **THEN** its detail view shows that run marked failed with the error message

#### Scenario: Executions appear without a refresh

- **WHEN** an automation executes while its detail view is open
- **THEN** the new execution appears without the user refreshing

#### Scenario: Missing required service is explained

- **WHEN** an automation declares a required service that is not registered
- **THEN** the detail view shows that service as unavailable

#### Scenario: Related device links to its detail view

- **WHEN** an automation declares a device trigger
- **THEN** the referenced device is shown and activating it opens that device's
  detail view

#### Scenario: Observed writes are labelled as observations

- **WHEN** an automation that has not run since startup is opened
- **THEN** its observed written state keys are shown as empty and labelled as
  observed since startup, distinct from its declared watched keys

### Requirement: View Failure Isolation

A rendering failure in one part of the dashboard MUST NOT take down the rest of
it. The failing region MUST be replaced with an error indication that allows
recovery, while the surrounding interface remains usable.

The dashboard has no failure isolation today, so a single unhandled error in any
view discards the entire interface, including views unrelated to the failure such
as state, logs, and automations. Isolation MUST be in place before the changes
that alter the shape of device data reach the dashboard, so that a client reading
data it does not recognise degrades to a broken region rather than a blank page.

#### Scenario: A failing view does not take down the dashboard

- **WHEN** one view throws while rendering
- **THEN** that view is replaced with an error indication and the remaining
  navigation and views continue to function

#### Scenario: Recovery without a reload

- **WHEN** a user navigates away from a failed view and returns to it
- **THEN** the view is re-attempted without requiring a full page reload

#### Scenario: Unrecognised data does not blank the page

- **WHEN** a view receives data in a shape it cannot render
- **THEN** the failure is contained to that view

### Requirement: Operator Views

The operator group MUST provide a state view, a log view, and a HomeKit view
alongside the automation views, each rebuilt on the same navigation, routing, and
data layer as the rest of the interface rather than retained from the previous
tabbed dashboard.

Each MUST be deep-linkable, MUST update from the event stream without a manual
refresh, and MUST report a degraded transport in the same way as every other
view.

The state view MUST list stored keys with their values and MUST support
inspecting, writing, and deleting them, subject to the reserved-namespace
restriction below.

The log view MUST support filtering by level and by free text, and MUST append
new entries as they arrive without discarding an active filter.

The HomeKit view MUST report bridge status, pairing information, and the
accessories currently bridged. Where the HomeKit service is not configured, it
MUST report the service as unconfigured rather than presenting an error or an
empty bridge.

#### Scenario: State view reflects an external write

- **WHEN** a key is written by an automation while the state view is open
- **THEN** the new value appears without a manual refresh

#### Scenario: Log filter survives new entries

- **WHEN** a level filter is active and new entries arrive
- **THEN** matching entries append and the filter remains applied

#### Scenario: HomeKit view without the service configured

- **WHEN** the HomeKit service is not configured and its view is opened
- **THEN** the service is reported as unconfigured rather than as a bridge with
  no accessories

#### Scenario: Operator view is deep-linkable

- **WHEN** a log or state URL is opened directly
- **THEN** that view renders, having loaded its own data

#### Scenario: No view from the previous dashboard remains

- **WHEN** the rebuilt interface is served
- **THEN** every view is rendered by the rebuilt implementation and none of the
  previous tab components remains reachable

### Requirement: Internal State Keys Are Not Presented

The state view MUST NOT present keys belonging to the state store's reserved
internal namespace, and MUST NOT offer editing or deletion of them.

Room definitions, room membership, and automation enabled flags are stored as
state. Presented as ordinary editable state, a single deletion would discard
every room assignment, and editing an enabled flag directly would change what the
interface reports about an automation without stopping or starting it — showing
an automation as disabled while its triggers remain wired.

These are managed through the room and automation interfaces, which are the only
surfaces that present them.

#### Scenario: Internal keys are absent from the state view

- **WHEN** rooms are defined and automations have enabled flags stored
- **THEN** none of the underlying keys appear in the state view

#### Scenario: Rooms cannot be destroyed from the state view

- **WHEN** a user works through the state view
- **THEN** no action available there can remove or alter room assignments

#### Scenario: Enabled state is changed only through automation controls

- **WHEN** a user disables an automation
- **THEN** it is done through the automation interface, which stops the
  automation, rather than by editing a stored value

### Requirement: Full-Bleed Wall Rendering

The dashboard MUST serve a wall route addressed by profile, registered as an
application view segment alongside the existing views. Unlike every other view,
the wall view MUST render without the application's persistent chrome — no
header, no navigation rail, and no footer — so its widgets use the full panel.

The wall route MUST be reachable directly by URL and survive a reload, and MUST
NOT be promoted into the control group's narrow-viewport navigation. A wall
display is a distinct surface reached deliberately, not a destination within the
ordinary navigation.

#### Scenario: The wall renders without chrome

- **WHEN** a wall route is opened
- **THEN** the profile's widgets are rendered with no header, navigation, or
  footer

#### Scenario: The wall survives a reload

- **WHEN** a wall route is opened directly and the page is reloaded
- **THEN** the same profile renders full-bleed

#### Scenario: The wall is not a navigation destination

- **WHEN** the dashboard's navigation is displayed
- **THEN** no entry promotes the wall view, and it remains reachable by URL

### Requirement: Wall Editor Admission In Admin Navigation

The admin interface MUST provide a route that lists wall profiles and admits
creating, renaming, deleting, and editing them, and that route MUST be a
reachable application view segment with its own URL.

#### Scenario: The editor is reachable in admin navigation

- **WHEN** a user opens the admin interface
- **THEN** the wall editor is reachable through navigation and has a shareable,
  reloadable URL

### Requirement: Theme Selection

The dashboard MUST let the user choose the active color scheme between light,
dark, and following the system preference, and MUST persist that choice across
reloads.

The choice MUST be stored in browser storage scoped to the dashboard, MUST
default to following the system preference when no choice has been made, and MUST
NOT require a server round trip.

#### Scenario: Following the system by default

- **WHEN** a user who has made no explicit choice opens the dashboard on a device
  set to dark mode
- **THEN** the dashboard renders in the dark scheme

#### Scenario: An explicit choice persists

- **WHEN** a user selects light and reloads the dashboard
- **THEN** the dashboard renders in the light scheme

### Requirement: No-Flash Theme Application

The active scheme MUST be applied to the document before the application's first
paint, so a reload never flashes a scheme other than the one selected.

#### Scenario: No flash of the wrong scheme

- **WHEN** the dashboard is reloaded with an explicit scheme selected
- **THEN** the served document applies that scheme before the application's first
  paint, without first rendering a different scheme
</content>
