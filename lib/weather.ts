import type { ClockTime } from "./config";

export type WeatherKind = "sunny" | "cloudy" | "rain" | "snow" | "thunder";

/** WMO weather interpretation codes, as returned by Open-Meteo. */
export function weatherKind(code: number): WeatherKind {
  if (code >= 95) return "thunder";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return "rain";
  if (code <= 1) return "sunny";
  return "cloudy";
}

export const WEATHER_LABEL: Record<WeatherKind, string> = {
  sunny: "晴れ",
  cloudy: "くもり",
  rain: "雨",
  snow: "雪",
  thunder: "雷雨",
};

export function isWinterMonth(month: number): boolean {
  return month === 12 || month <= 2;
}

export function backgroundPath(kind: WeatherKind, month: number): string {
  if (kind === "snow" || kind === "thunder") return `/assets/backgrounds/bg-${kind}.png`;
  const season = isWinterMonth(month) ? "winter" : "green";
  return `/assets/backgrounds/bg-${kind}-${season}.png`;
}

const TEMPERATURE_BANDS = [
  { below: 5, band: "band1-under5" },
  { below: 10, band: "band2-5to10" },
  { below: 15, band: "band3-10to15" },
  { below: 20, band: "band4-15to20" },
  { below: 25, band: "band5-20to25" },
  { below: Infinity, band: "band6-over25" },
] as const;

export type TemperatureBand = (typeof TEMPERATURE_BANDS)[number]["band"];

/** Whole degrees, as shown on screen. */
export function displayTemperature(celsius: number): number {
  return Math.round(celsius);
}

/** Judged on the displayed (rounded) value so the band matches what the screen shows. */
export function temperatureBand(celsius: number): TemperatureBand {
  const shown = displayTemperature(celsius);
  const match = TEMPERATURE_BANDS.find((b) => shown < b.below);
  return match ? match.band : "band6-over25";
}

export function characterPath(band: TemperatureBand, umbrella: boolean): string {
  return umbrella
    ? `/assets/characters-rain/rain-${band}.png`
    : `/assets/characters/char-${band}-a.png`;
}

export function needsUmbrella(kind: WeatherKind): boolean {
  return kind === "rain" || kind === "thunder";
}

export type Forecast = {
  readonly currentTime: string;
  readonly currentTemperature: number;
  readonly currentCode: number;
  readonly hourly: readonly {
    readonly time: string;
    readonly temperature: number | null;
    readonly code: number | null;
  }[];
  readonly todayMax: number | null;
  readonly todayMin: number | null;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function numberArray(value: unknown): (number | null)[] | null {
  if (!Array.isArray(value)) return null;
  return value.map((v) => (typeof v === "number" ? v : null));
}

/** Validates the Open-Meteo `/v1/forecast` response we request. */
export function parseForecast(body: unknown): Forecast | null {
  if (!isRecord(body) || !isRecord(body.current) || !isRecord(body.hourly)) return null;
  const { current, hourly } = body;
  if (
    typeof current.time !== "string" ||
    typeof current.temperature_2m !== "number" ||
    typeof current.weather_code !== "number" ||
    !Array.isArray(hourly.time)
  ) {
    return null;
  }
  const temps = numberArray(hourly.temperature_2m) ?? [];
  const codes = numberArray(hourly.weather_code) ?? [];
  const points = hourly.time.flatMap((time: unknown, i) =>
    typeof time === "string"
      ? [{ time, temperature: temps[i] ?? null, code: codes[i] ?? null }]
      : [],
  );
  const daily = isRecord(body.daily) ? body.daily : {};
  return {
    currentTime: current.time,
    currentTemperature: current.temperature_2m,
    currentCode: current.weather_code,
    hourly: points,
    todayMax: numberArray(daily.temperature_2m_max)?.[0] ?? null,
    todayMin: numberArray(daily.temperature_2m_min)?.[0] ?? null,
  };
}

/**
 * Forecast temperature at a local clock time on `date` (`YYYY-MM-DD`),
 * linearly interpolated between the surrounding hourly points.
 */
function hourlyPoint(forecast: Forecast, date: string, hour: number) {
  const time = `${date}T${String(hour).padStart(2, "0")}:00`;
  return forecast.hourly.find((p) => p.time === time);
}

export function temperatureAt(
  forecast: Forecast,
  date: string,
  { hour, minute }: ClockTime,
): number | null {
  const before = hourlyPoint(forecast, date, hour)?.temperature ?? null;
  if (before === null || minute === 0) return before;
  const after = hourlyPoint(forecast, date, hour + 1)?.temperature ?? null;
  return after === null ? null : before + ((after - before) * minute) / 60;
}

/** Forecast WMO code for the hour containing a local clock time on `date`. */
export function weatherCodeAt(forecast: Forecast, date: string, { hour }: ClockTime): number | null {
  return hourlyPoint(forecast, date, hour)?.code ?? null;
}

export function forecastUrl(latitude: number, longitude: number): string {
  const params = new URLSearchParams({
    latitude: latitude.toFixed(4),
    longitude: longitude.toFixed(4),
    current: "temperature_2m,weather_code",
    hourly: "temperature_2m,weather_code",
    daily: "temperature_2m_max,temperature_2m_min",
    timezone: "auto",
    forecast_days: "1",
  });
  return `https://api.open-meteo.com/v1/forecast?${params}`;
}
