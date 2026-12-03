# Weather

The engine supports an optional weather service for fetching current conditions and multi-day forecasts. The `WeatherService` interface is abstract — two built-in implementations are provided, and you can implement your own.

---

## Built-in: Open-Meteo

Free, no API key required. Uses the [Open-Meteo](https://open-meteo.com/) API.

```ts
import { createEngine, OpenMeteoService } from "@ts-ha/core";

const engine = createEngine({
  automationsDir: "./automations",
  services: {
    weather: (http, logger) =>
      new OpenMeteoService(
        { location: { latitude: 49.4, longitude: 8.7 } },
        http,
        logger,
      ),
  },
});
```

---

## Built-in: OpenWeatherMap

Free tier requires an API key from [openweathermap.org](https://openweathermap.org/).

```ts
import { createEngine, OpenWeatherMapService } from "@ts-ha/core";

const engine = createEngine({
  automationsDir: "./automations",
  services: {
    weather: (http, logger) =>
      new OpenWeatherMapService(
        {
          apiKey: process.env.OWM_API_KEY!,
          location: { latitude: 49.4, longitude: 8.7 },
        },
        http,
        logger,
      ),
  },
});
```

---

## Using in automations

```ts
import type { WeatherService } from "@ts-ha/core";

// Current conditions
const weather = this.services.get<WeatherService>("weather");
if (!weather) return;

const current = await weather.getCurrent();
this.logger.info(
  { temp: current.temperature, condition: current.condition },
  "Current weather",
);

// 3-day forecast
const forecast = await weather.getForecast(3);
if (forecast[0].precipitationChance > 0.5) {
  await this.notify({ title: "Rain tomorrow", message: "Bring an umbrella" });
}
```

Both methods accept an optional trailing `location` that overrides the
service's configured default for that call only — useful when an automation
cares about a second location (a holiday home, say):

```ts
const elsewhere = await weather.getCurrent({ latitude: 43.7, longitude: 7.3 });
const alpine = await weather.getForecast(2, { latitude: 47.4, longitude: 10.3 });
```

Providers that bake a location into their constructor still use it when the
argument is omitted, so existing `getCurrent()` / `getForecast(n)` calls are
unaffected.

---

## Data types

### Current weather (`CurrentWeather`)

| Field | Type | Description |
|---|---|---|
| `temperature` | `number` | Temperature in °C |
| `feelsLike` | `number` | Feels-like temperature in °C |
| `humidity` | `number` | Relative humidity % |
| `condition` | `string` | Category: `clear`, `clouds`, `rain`, `snow`, `thunderstorm`, `fog`, etc. |
| `description` | `string` | Human-readable description (e.g. `"light rain"`) |
| `wind.speed` | `number` | Wind speed in m/s |
| `wind.direction` | `number` | Wind direction in degrees |
| `cloudCover` | `number` | Cloud cover % |
| `visibility` | `number \| undefined` | Visibility in metres (if available) |
| `uvIndex` | `number \| undefined` | UV index (if available) |
| `timestamp` | `Date` | Observation time |

### Forecast day (`DailyForecast`)

| Field | Type | Description |
|---|---|---|
| `date` | `Date` | The forecast date |
| `tempHigh` | `number` | Maximum temperature in °C |
| `tempLow` | `number` | Minimum temperature in °C |
| `precipitationChance` | `number` | Probability of precipitation 0–1 |
| `condition` | `string` | Day condition category |
| `precipitationAmount` | `number \| undefined` | Expected precipitation in mm |
| `description` | `string` | Human-readable description |
| `wind` | `WindData` | Wind speed (m/s), direction (degrees), gust |
| `sunrise` | `Date \| undefined` | Sunrise time |
| `sunset` | `Date \| undefined` | Sunset time |

> **Caching:** Both built-in services delegate response caching to the shared internal
> `CachedJsonClient` in `@ts-ha/core`, which keeps entries for 5 minutes. Open-Meteo
> entries are keyed by the resolved coordinates and the forecast horizon
> (`forecastDays`), so current conditions and a multi-day forecast are cached
> separately; OpenWeatherMap entries are keyed by the resolved coordinates, since one
> One Call response serves both. A per-call `location` override is never served another
> location's cached response, repeated calls inside the window return the cached result,
> and a provider error is thrown rather than cached.

---

## Custom implementation

Implement the `WeatherService` interface to integrate any other weather provider:

```ts
import type {
  WeatherService,
  CurrentWeather,
  DailyForecast,
  WeatherLocation,
} from "@ts-ha/core";

class MyWeatherService implements WeatherService {
  async getCurrent(location?: WeatherLocation): Promise<CurrentWeather> {
    // fetch from your API; `location` overrides the configured default
  }

  async getForecast(days = 5, location?: WeatherLocation): Promise<DailyForecast[]> {
    // fetch from your API; `location` overrides the configured default
  }
}

const engine = createEngine({
  automationsDir: "...",
  services: {
    weather: new MyWeatherService(),
  },
});
```
