"use client";

import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { COMMUTE, FALLBACK_LOCATION, type ClockTime } from "@/lib/config";
import { formatClock } from "@/lib/time";
import {
  WEATHER_LABEL,
  backgroundPath,
  characterPath,
  displayTemperature,
  forecastUrl,
  isRecord,
  needsUmbrella,
  parseForecast,
  temperatureAt,
  temperatureBand,
  weatherCodeAt,
  weatherKind,
  type Forecast,
} from "@/lib/weather";
import styles from "./WeatherScene.module.css";

type Place = {
  readonly latitude: number;
  readonly longitude: number;
  readonly source: "device" | "fallback";
};

type SceneState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | {
      readonly kind: "ready";
      readonly place: Place;
      readonly placeName: string;
      readonly forecast: Forecast;
    };

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

function locate(): Promise<Place> {
  const fallback: Place = { ...FALLBACK_LOCATION, source: "fallback" };
  if (!("geolocation" in navigator)) return Promise.resolve(fallback);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({ latitude: coords.latitude, longitude: coords.longitude, source: "device" }),
      () => resolve(fallback),
      { timeout: 8000, maximumAge: 30 * 60 * 1000 },
    );
  });
}

function shortPlaceName(name: string): string {
  return name.replace(/(都|府|県|市)$/, "");
}

async function lookupPlaceName({ latitude, longitude }: Place): Promise<string | null> {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    localityLanguage: "ja",
  });
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?${params}`,
    );
    if (!res.ok) return null;
    const body: unknown = await res.json();
    if (!isRecord(body)) return null;
    for (const key of ["city", "locality", "principalSubdivision"]) {
      const value = body[key];
      if (typeof value === "string" && value.trim()) return shortPlaceName(value.trim());
    }
    return null;
  } catch {
    return null;
  }
}

async function loadScene(): Promise<SceneState> {
  const place = await locate();
  const [forecast, name] = await Promise.all([
    fetch(forecastUrl(place.latitude, place.longitude))
      .then((res) => (res.ok ? res.json() : null))
      .then(parseForecast)
      .catch(() => null),
    place.source === "device" ? lookupPlaceName(place) : Promise.resolve(FALLBACK_LOCATION.name),
  ]);
  if (!forecast) return { kind: "error" };
  return { kind: "ready", place, placeName: name ?? "現在地", forecast };
}

function round(value: number | null): string {
  return value === null ? "—" : `${displayTemperature(value)}°`;
}

function CommuteRow({ label, time, temperature }: {
  label: string;
  time: ClockTime;
  temperature: number | null;
}) {
  return (
    <div className={styles.commuteRow}>
      <span className={styles.commuteLabel}>{label}</span>
      <span className={styles.commuteTime}>{formatClock(time)}</span>
      <span className={styles.commuteRule} aria-hidden />
      <span className={styles.commuteTemp}>{round(temperature)}</span>
    </div>
  );
}

export default function WeatherScene() {
  const [state, setState] = useState<SceneState>({ kind: "loading" });

  const refresh = useCallback(() => {
    setState({ kind: "loading" });
    loadScene().then(setState);
  }, []);

  useEffect(() => {
    let active = true;
    loadScene().then((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
    };
  }, []);

  if (state.kind !== "ready") {
    return (
      <section className={`${styles.scene} ${styles.placeholder}`} aria-busy={state.kind === "loading"}>
        <p className={styles.status}>
          {state.kind === "loading" ? "現在地の天気を取得しています…" : "天気を取得できませんでした"}
        </p>
        {state.kind === "error" && (
          <button type="button" className={styles.retry} onClick={refresh}>
            再読み込み
          </button>
        )}
      </section>
    );
  }

  const { forecast, place, placeName } = state;
  const localDate = forecast.currentTime.slice(0, 10);
  const [year, month, day] = localDate.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const kind = weatherKind(
    weatherCodeAt(forecast, localDate, COMMUTE.depart) ?? forecast.currentCode,
  );
  const departTemp = temperatureAt(forecast, localDate, COMMUTE.depart);
  const returnTemp = temperatureAt(forecast, localDate, COMMUTE.return);
  const band = temperatureBand(departTemp ?? forecast.currentTemperature);

  return (
    <section className={styles.scene} aria-label="今日の天気">
      <Image
        src={backgroundPath(kind, departTemp ?? forecast.currentTemperature)}
        alt=""
        fill
        priority
        sizes="(max-width: 430px) 100vw, (max-width: 1023px) 720px, 100vw"
        className={styles.background}
      />
      <div className={styles.character}>
        <Image
          src={characterPath(band, needsUmbrella(kind))}
          alt="今日の服装のキャラクター"
          fill
          priority
          sizes="(max-width: 430px) 240px, (max-width: 1023px) 400px, 50vw"
          className={styles.characterImage}
        />
      </div>
      <div className={styles.shade} aria-hidden />

      <header className={styles.top}>
        <p className={styles.date}>
          {month}月{day}日<span className={styles.weekday}>（{weekday}）</span>
        </p>
        <div className={styles.place}>
          <p>
            {placeName}・{WEATHER_LABEL[kind]}
          </p>
          {place.source === "fallback" && (
            <p className={styles.fallbackNote}>位置情報なし・前橋市を表示</p>
          )}
        </div>
      </header>

      <div className={styles.reading}>
        <p className={styles.temperature}>
          {displayTemperature(forecast.currentTemperature)}
          <span className={styles.degree}>°</span>
        </p>
        <p className={styles.range}>
          最高 {round(forecast.todayMax)} / 最低 {round(forecast.todayMin)}
        </p>
        <div className={styles.commute}>
          <CommuteRow label="出発" time={COMMUTE.depart} temperature={departTemp} />
          <CommuteRow label="帰宅" time={COMMUTE.return} temperature={returnTemp} />
        </div>
      </div>
    </section>
  );
}
