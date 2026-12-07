import { connection } from "next/server";
import type { Row } from "@libsql/client";
import {
  HRV_BASELINE_DAYS,
  HRV_BASELINE_MIN_SAMPLES,
  WALK_WINDOWS,
} from "./config";
import { db, MissingDatabaseConfig, numberOrNull, stringOrNull } from "./db";
import { addDays, parseInstant, userClock, userDate } from "./time";
import { isRecord } from "./weather";

export type SleepStageType = "AWAKE" | "LIGHT" | "DEEP" | "REM";

export type SleepStageSegment = {
  readonly start: Date;
  readonly end: Date;
  readonly type: SleepStageType;
};

export type SleepNight = {
  readonly date: string;
  readonly start: Date | null;
  readonly end: Date | null;
  readonly minutesAsleep: number | null;
  readonly minutesInSleepPeriod: number | null;
  readonly minutesAwake: number | null;
  readonly stages: {
    readonly light: number;
    readonly deep: number;
    readonly rem: number;
  } | null;
  readonly stageSegments: readonly SleepStageSegment[];
};

export type Hrv =
  | { readonly kind: "missing" }
  | { readonly kind: "absolute"; readonly ms: number; readonly samples: number }
  | {
      readonly kind: "relative";
      readonly ms: number;
      readonly baselineMs: number;
      readonly samples: number;
    };

export type MetricBaseline =
  | { readonly kind: "ready"; readonly average: number; readonly samples: number }
  | { readonly kind: "insufficient"; readonly samples: number };

export type MetricHistoryPoint = {
  readonly date: string;
  readonly value: number;
};

export type NightMetrics = {
  readonly hrv: Hrv;
  readonly restingHr: number | null;
  readonly restingHrBaseline: MetricBaseline;
  readonly hrvHistory: readonly MetricHistoryPoint[];
  readonly restingHrHistory: readonly MetricHistoryPoint[];
  readonly efficiencyHistory: readonly MetricHistoryPoint[];
  readonly spo2Avg: number | null;
};

export type WalkWindow = keyof typeof WALK_WINDOWS;
export const WALK_WINDOW_KEYS: readonly WalkWindow[] = ["lunch", "evening"];

export type Walking = {
  readonly date: string;
  readonly steps: number | null;
  /** Minutes per window; null when no WALKING session started in it. */
  readonly minutes: Readonly<Record<WalkWindow, number | null>>;
};

export type MorningData =
  | {
      readonly kind: "ok";
      readonly today: string;
      readonly sleep: SleepNight | null;
      readonly metrics: NightMetrics | null;
      readonly walking: Walking;
    }
  | { readonly kind: "unavailable"; readonly reason: "config" | "query" };

function parseStageSegments(json: string | null): SleepStageSegment[] {
  if (!json) return [];
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): SleepStageSegment[] => {
    if (!isRecord(item)) return [];
    const { startTime, endTime, type } = item;
    if (
      typeof startTime !== "string" ||
      typeof endTime !== "string" ||
      (type !== "AWAKE" && type !== "LIGHT" && type !== "DEEP" && type !== "REM")
    ) {
      return [];
    }
    const start = parseInstant(startTime);
    const end = parseInstant(endTime);
    if (!start || !end || end <= start) return [];
    return [{ start, end, type }];
  }).sort((a, b) => a.start.getTime() - b.start.getTime());
}

async function latestMainSleep(): Promise<SleepNight | null> {
  const { rows } = await db().execute(
    `SELECT date, start_time, end_time, minutes_asleep, minutes_in_sleep_period,
            minutes_awake, minutes_light, minutes_deep, minutes_rem, stages_json
       FROM sleep_sessions
      WHERE main_sleep = 1
        AND date = (SELECT MAX(date) FROM sleep_sessions WHERE main_sleep = 1)`,
  );
  const endMs = (r: Row) => parseInstant(stringOrNull(r, "end_time"))?.getTime() ?? -Infinity;
  const row = rows.reduce<Row | undefined>(
    (latest, r) => (latest === undefined || endMs(r) > endMs(latest) ? r : latest),
    undefined,
  );
  const date = row ? stringOrNull(row, "date") : null;
  if (!row || !date) return null;
  const light = numberOrNull(row, "minutes_light");
  const deep = numberOrNull(row, "minutes_deep");
  const rem = numberOrNull(row, "minutes_rem");
  return {
    date,
    start: parseInstant(stringOrNull(row, "start_time")),
    end: parseInstant(stringOrNull(row, "end_time")),
    minutesAsleep: numberOrNull(row, "minutes_asleep"),
    minutesInSleepPeriod: numberOrNull(row, "minutes_in_sleep_period"),
    minutesAwake: numberOrNull(row, "minutes_awake"),
    stages:
      light !== null && deep !== null && rem !== null && light + deep + rem > 0
        ? { light, deep, rem }
        : null,
    stageSegments: parseStageSegments(stringOrNull(row, "stages_json")),
  };
}

async function nightMetrics(date: string): Promise<NightMetrics> {
  const [day, metricRows, sleepRows] = await Promise.all([
    db().execute({
      sql: "SELECT hrv_avg_ms, resting_hr, spo2_avg FROM daily_metrics WHERE date = ?",
      args: [date],
    }),
    db().execute({
      sql: `SELECT date, hrv_avg_ms, resting_hr FROM daily_metrics
             WHERE date >= ? AND date <= ?
             ORDER BY date`,
      args: [addDays(date, -HRV_BASELINE_DAYS), date],
    }),
    db().execute({
      sql: `SELECT date, minutes_asleep, minutes_in_sleep_period
              FROM sleep_sessions
             WHERE main_sleep = 1 AND date >= ? AND date <= ?
             ORDER BY date, end_time`,
      args: [addDays(date, -HRV_BASELINE_DAYS), date],
    }),
  ]);
  const row = day.rows[0];
  const hrvMs = row ? numberOrNull(row, "hrv_avg_ms") : null;
  const metricHistory = metricRows.rows.flatMap((r) => {
    const pointDate = stringOrNull(r, "date");
    return pointDate ? [{ date: pointDate, row: r }] : [];
  });
  const previousMetrics = metricHistory.filter((point) => point.date !== date);
  const history = previousMetrics.flatMap(({ row: r }) => {
    const v = numberOrNull(r, "hrv_avg_ms");
    return v === null ? [] : [v];
  });
  const restingHistory = previousMetrics.flatMap(({ row: r }) => {
    const v = numberOrNull(r, "resting_hr");
    return v === null ? [] : [v];
  });
  const hrvHistory = metricHistory.flatMap(({ date: pointDate, row: r }) => {
    const value = numberOrNull(r, "hrv_avg_ms");
    return value === null ? [] : [{ date: pointDate, value }];
  });
  const restingHrHistory = metricHistory.flatMap(({ date: pointDate, row: r }) => {
    const value = numberOrNull(r, "resting_hr");
    return value === null ? [] : [{ date: pointDate, value }];
  });
  const sleepByDate = new Map<string, Row>();
  for (const sleepRow of sleepRows.rows) {
    const pointDate = stringOrNull(sleepRow, "date");
    if (pointDate) sleepByDate.set(pointDate, sleepRow);
  }
  const efficiencyHistory = [...sleepByDate.values()].flatMap((sleepRow): MetricHistoryPoint[] => {
    const pointDate = stringOrNull(sleepRow, "date");
    const asleep = numberOrNull(sleepRow, "minutes_asleep");
    const inPeriod = numberOrNull(sleepRow, "minutes_in_sleep_period");
    if (!pointDate || asleep === null || !inPeriod) return [];
    return [{
      date: pointDate,
      value: Math.round((asleep / inPeriod) * 100),
    }];
  }).sort((a, b) => a.date.localeCompare(b.date));
  let hrv: Hrv = { kind: "missing" };
  if (hrvMs !== null) {
    hrv =
      history.length >= HRV_BASELINE_MIN_SAMPLES
        ? {
            kind: "relative",
            ms: hrvMs,
            baselineMs: history.reduce((a, b) => a + b, 0) / history.length,
            samples: history.length,
          }
        : { kind: "absolute", ms: hrvMs, samples: history.length };
  }
  const restingHrBaseline: MetricBaseline =
    restingHistory.length >= HRV_BASELINE_MIN_SAMPLES
      ? {
          kind: "ready",
          average: restingHistory.reduce((a, b) => a + b, 0) / restingHistory.length,
          samples: restingHistory.length,
        }
      : { kind: "insufficient", samples: restingHistory.length };
  return {
    hrv,
    restingHr: row ? numberOrNull(row, "resting_hr") : null,
    restingHrBaseline,
    hrvHistory,
    restingHrHistory,
    efficiencyHistory,
    spo2Avg: row ? numberOrNull(row, "spo2_avg") : null,
  };
}

function walkWindow(start: Date): WalkWindow | null {
  const { hour } = userClock(start);
  return (
    WALK_WINDOW_KEYS.find(
      (key) => hour >= WALK_WINDOWS[key].fromHour && hour < WALK_WINDOWS[key].toHour,
    ) ?? null
  );
}

async function walking(date: string): Promise<Walking> {
  const [steps, sessions] = await Promise.all([
    db().execute({ sql: "SELECT steps FROM daily_metrics WHERE date = ?", args: [date] }),
    db().execute({
      sql: `SELECT start_time, duration_sec FROM exercises
             WHERE date BETWEEN ? AND ? AND exercise_type = 'WALKING'`,
      args: [addDays(date, -1), addDays(date, 1)],
    }),
  ]);
  const minutes: Record<WalkWindow, number | null> = { lunch: null, evening: null };
  for (const row of sessions.rows) {
    const start = parseInstant(stringOrNull(row, "start_time"));
    const seconds = numberOrNull(row, "duration_sec");
    const window = start && userDate(start) === date ? walkWindow(start) : null;
    if (window === null || seconds === null) continue;
    minutes[window] = (minutes[window] ?? 0) + seconds / 60;
  }
  const stepsRow = steps.rows[0];
  return { date, steps: stepsRow ? numberOrNull(stepsRow, "steps") : null, minutes };
}

export async function loadMorningData(): Promise<MorningData> {
  await connection();
  const today = userDate(new Date());
  try {
    const [sleep, walk] = await Promise.all([latestMainSleep(), walking(addDays(today, -1))]);
    const metrics = sleep ? await nightMetrics(sleep.date) : null;
    return { kind: "ok", today, sleep, metrics, walking: walk };
  } catch (error) {
    if (error instanceof MissingDatabaseConfig) {
      console.error("[morning-data] TURSO_DATABASE_URL is not set");
      return { kind: "unavailable", reason: "config" };
    }
    const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
    console.error(`[morning-data] Turso query failed (code: ${code})`);
    return { kind: "unavailable", reason: "query" };
  }
}
