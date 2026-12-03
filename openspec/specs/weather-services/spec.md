# Weather Services

## Purpose

Retrieve current weather conditions and forecasts from external weather APIs. Two implementations are provided: Open-Meteo (free, no API key) and OpenWeatherMap (paid, requires API key). Both implement the `WeatherService` interface with 5-minute in-memory caching.

## Requirements

### Requirement: Weather Service Interface

Both implementations MUST provide the `WeatherService` interface and return fully
populated typed values:

```ts
interface WeatherService {
  getCurrent(location: WeatherLocation): Promise<CurrentWeather>;
  getForecast(location: WeatherLocation, days?: number): Promise<DailyForecast[]>;
}

interface WeatherLocation {
  latitude: number;
  longitude: number;
}

interface CurrentWeather {
  temperature: number;
  feelsLike: number;
  humidity: number;
  pressure: number;
  condition: WeatherCondition;
  wind: WindData;
  timestamp: number;
}

interface DailyForecast {
  date: string;
  temperatureMin: number;
  temperatureMax: number;
  condition: WeatherCondition;
  precipitationProbability: number;
  wind: WindData;
}

interface WindData {
  speed: number;
  direction: number;  // degrees
  gust?: number;
}
```

#### Scenario: Current conditions are returned in the shared shape

- **WHEN** a consumer calls `getCurrent(location)`
- **THEN** the resolved `CurrentWeather` carries temperature, feels-like, humidity,
  pressure, condition, wind, and timestamp

#### Scenario: A forecast is returned in the shared shape

- **WHEN** a consumer calls `getForecast(location, days)`
- **THEN** the result is a list of `DailyForecast` entries carrying the date, minimum
  and maximum temperature, condition, precipitation probability, and wind

### Requirement: Caching

Both implementations MUST cache responses in-memory through the shared internal
`CachedJsonClient` with a 5-minute TTL. Cache entries MUST be isolated by location and,
for Open-Meteo, by forecast horizon. A non-`ok` response MUST NOT be cached. An `ok`
response is stored before the provider validates its body, so that guarantee covers only
non-`ok` responses and thrown failures.

#### Scenario: Repeated calls for the same key reuse the response

- **WHEN** a service is called twice for the same location and the same forecast
  horizon within five minutes
- **THEN** the second call returns the cached response and no second HTTP request is
  made

#### Scenario: A location override bypasses another location's cache

- **WHEN** `getCurrent()` is called for the configured location and then with a
  different `location` override
- **THEN** the second call issues its own request and neither location is served the
  other's cached response

#### Scenario: Open-Meteo does not serve a shorter forecast

- **WHEN** `getCurrent()` (one forecast day) is followed by `getForecast(5)` for the
  same location within five minutes
- **THEN** the forecast call requests `forecast_days=5` instead of reusing the one-day
  entry

#### Scenario: A stale entry triggers a refetch

- **WHEN** more than five minutes have elapsed since a response was cached
- **THEN** the next call for the same location and horizon issues a new HTTP request

#### Scenario: A non-OK response throws and is not cached

- **WHEN** the provider returns a non-`ok` response
- **THEN** the call throws an error naming the provider and carrying the HTTP status,
  and the failure is not stored as a cache entry

### Requirement: Open-Meteo Implementation

**`OpenMeteoService`** MUST:
- Use the free Open-Meteo API (`https://api.open-meteo.com`)
- Require no API key
- Map WMO weather codes to `WeatherCondition` values
- Support configurable `baseUrl` via `OpenMeteoConfig`

```ts
interface OpenMeteoConfig {
  baseUrl?: string;  // default: "https://api.open-meteo.com"
}
```

#### Scenario: Open-Meteo needs no API key

- **WHEN** `OpenMeteoService` is constructed with only a location
- **THEN** it queries the free Open-Meteo API without credentials

#### Scenario: The Open-Meteo base URL is configurable

- **WHEN** `baseUrl` is supplied in `OpenMeteoConfig`
- **THEN** requests go to that URL instead of the default

#### Scenario: WMO codes become shared conditions

- **WHEN** Open-Meteo returns a WMO weather code
- **THEN** it is mapped to the corresponding `WeatherCondition` value, or the
  catch-all when the code is unrecognised

### Requirement: OpenWeatherMap Implementation

**`OpenWeatherMapService`** MUST:
- Use the One Call API 3.0 (`https://api.openweathermap.org/data/3.0/onecall`)
- Require an `apiKey`
- Map OpenWeatherMap condition IDs to `WeatherCondition` values
- Support configurable `baseUrl` via `OpenWeatherMapConfig`

```ts
interface OpenWeatherMapConfig {
  apiKey: string;
  baseUrl?: string;  // default: "https://api.openweathermap.org/data/3.0/onecall"
}
```

#### Scenario: OpenWeatherMap uses the configured API key

- **WHEN** `OpenWeatherMapService` is constructed
- **THEN** it sends the configured `apiKey` with every One Call 3.0 request

#### Scenario: The OpenWeatherMap base URL is configurable

- **WHEN** `baseUrl` is supplied in `OpenWeatherMapConfig`
- **THEN** requests go to that URL instead of the default

#### Scenario: OpenWeatherMap condition names become shared conditions

- **WHEN** OpenWeatherMap returns a condition name
- **THEN** it is mapped to the corresponding `WeatherCondition` value, or the
  catch-all when the name is unrecognised

### Requirement: Weather Condition Mapping

Both implementations MUST map their API-specific condition codes to a unified `WeatherCondition` union type. The type covers: clear, partly-cloudy, cloudy, overcast, fog, rain (light/moderate/heavy), snow (light/moderate/heavy), thunderstorm, and others.

#### Scenario: API-specific codes map to the shared union

- **WHEN** either implementation maps a provider condition code
- **THEN** it returns one of the shared `WeatherCondition` values rather than a
  provider-specific string

### Requirement: Engine Integration

The engine registers a weather service under the `"weather"` key in the `ServiceRegistry`. Automations access it via `this.services.get<WeatherService>("weather")`.

#### Scenario: The weather service is registered and retrievable

- **WHEN** a weather service is supplied to the engine
- **THEN** it is registered in the `ServiceRegistry` under the `"weather"` key and
  automations retrieve it with `this.services.get<WeatherService>("weather")`

### Requirement: Error Handling

Both implementations MUST:
- Log errors on API failures
- Not cache error responses
- Throw on persistent failures (after logging)
- Validate the shape of the parsed response before dereferencing fields or performing arithmetic. Before accessing `data.current`, `data.daily`, per-day arrays, or index positions, the implementation MUST confirm the expected structure exists. A missing `current`/`daily` section, an error body returned with HTTP `200`, or missing array elements MUST result in a thrown descriptive error rather than producing `undefined` values or `NaN` from arithmetic (e.g. `wind_speed / 3.6`)

#### Scenario: Missing current section is rejected

- **WHEN** a weather API returns a `200` body lacking the expected `current` section (e.g. an error/plan-limit body)
- **THEN** the implementation throws a descriptive error instead of returning `undefined`/`NaN` fields

#### Scenario: Malformed forecast arrays are rejected

- **WHEN** the forecast response lacks the expected daily arrays or has fewer entries than requested
- **THEN** the implementation throws a descriptive error rather than producing `NaN` or `undefined` day entries

### Requirement: HTTP Exposure

When a weather service is registered, the engine MUST expose its current
conditions and forecast through the HTTP API so that a client without access to
the registry can present them.

Because the service's interface takes a location per call, the exposed endpoint
MUST determine the location from configuration: a configured default location
MUST be used when the client supplies none, and a client MAY supply a location
to override it. When neither a configured default nor a supplied location is
available, the endpoint MUST reject the request as a client error rather than
guessing.

The number of forecast days MUST be bounded to a small maximum, and a request
for more MUST be clamped or rejected rather than forwarded unbounded.

#### Scenario: Configured default location is used

- **WHEN** a default location is configured and the endpoint is called without
  one
- **THEN** current conditions and a forecast for the configured location are
  returned

#### Scenario: No location available is a client error

- **WHEN** no default location is configured and the client supplies none
- **THEN** the endpoint rejects the request as a client error rather than
  calling the service with an undefined location

#### Scenario: Forecast horizon is bounded

- **WHEN** a client requests more forecast days than the maximum
- **THEN** the request is bounded to the maximum rather than forwarded
  unbounded
