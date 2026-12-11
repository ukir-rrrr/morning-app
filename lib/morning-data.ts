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

export type WeeklySleepExtremum = {
  readonly date: string;
  readonly minutes: number;
};

export type WeeklySleep = {
  readonly startDate: string;
  readonly endDate: string;
  readonly days: number;
  readonly avgAsleepMinutes: number | null;
  readonly avgBedtime: { readonly hour: number; readonly minute: number } | null;
  readonly avgWakeTime: { readonly hour: number; readonly minute: number } | null;
  readonly avgEfficiency: number | null;
  readonly avgDeepMinutes: number | null;
  readonly avgRemMinutes: number | null;
  readonly avgHrvMs: number | null;
  readonly avgRestingHr: number | null;
  readonly longest: WeeklySleepExtremum | null;
  readonly shortest: WeeklySleepExtremum | null;
  readonly analysis: readonly string[];
};

/** 昨日から、先週の同じ曜日までの8日分。 */
const STEP_HISTORY_DAYS = 8;

export type DailySteps = {
  readonly date: string;
  readonly steps: number | null;
};

export type Walking = {
  readonly date: string;
  readonly steps: number | null;
  /** Minutes per window; null when no WALKING session started in it. */
  readonly minutes: Readonly<Record<WalkWindow, number | null>>;
  readonly week: readonly DailySteps[];
};

export type MorningData =
  | {
      readonly kind: "ok";
      readonly today: string;
      readonly sleep: SleepNight | null;
      readonly metrics: NightMetrics | null;
      readonly walking: Walking;
      readonly weeklySleep: WeeklySleep | null;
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

function average(values: readonly number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function clockMinutes(instant: Date): number {
  const { hour, minute } = userClock(instant);
  return hour * 60 + minute;
}

function averageClock(instants: readonly Date[]): { hour: number; minute: number } | null {
  if (!instants.length) return null;
  let x = 0;
  let y = 0;
  for (const instant of instants) {
    const angle = (clockMinutes(instant) / (24 * 60)) * 2 * Math.PI;
    x += Math.cos(angle);
    y += Math.sin(angle);
  }
  x /= instants.length;
  y /= instants.length;
  if (Math.hypot(x, y) < 0.1) return null;
  const angle = Math.atan2(y, x);
  const mean = Math.round((((angle / (2 * Math.PI)) % 1) + 1) % 1 * 24 * 60) % (24 * 60);
  return { hour: Math.floor(mean / 60), minute: mean % 60 };
}

function formatMinutesJA(minutes: number): string {
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  return hours ? `${hours}時間${total % 60}分` : `${total % 60}分`;
}

type WeeklyNight = {
  readonly date: string;
  readonly start: Date | null;
  readonly end: Date | null;
  readonly asleep: number | null;
  readonly inPeriod: number | null;
  readonly deep: number | null;
  readonly rem: number | null;
  readonly hrv: number | null;
  readonly restingHr: number | null;
};

function weeklyAnalysis(nights: readonly WeeklyNight[], avgAsleep: number | null): string[] {
  const sentences: string[] = [];
  if (avgAsleep !== null) {
    const diff = avgAsleep - 7 * 60;
    if (Math.abs(diff) < 30) {
      sentences.push(`平均睡眠時間は${formatMinutesJA(avgAsleep)}で、7時間に近い1週間でした。`);
    } else {
      sentences.push(
        `平均睡眠時間は${formatMinutesJA(avgAsleep)}で、7時間より${formatMinutesJA(Math.abs(diff))}${diff > 0 ? "長め" : "短め"}でした。`,
      );
    }
  }
  const asleepNights = nights.filter((n) => n.asleep !== null);
  const shortNights = asleepNights.filter((n) => (n.asleep ?? 0) < 5.5 * 60);
  const otherNights = asleepNights.filter((n) => (n.asleep ?? 0) >= 5.5 * 60);
  const stageAverage = (rows: readonly WeeklyNight[], key: "deep" | "rem") =>
    average(rows.flatMap((n) => (n[key] === null ? [] : [n[key]])));
  const shortDeep = stageAverage(shortNights, "deep");
  const shortRem = stageAverage(shortNights, "rem");
  const otherDeep = stageAverage(otherNights, "deep");
  const otherRem = stageAverage(otherNights, "rem");
  const remReduction =
    shortRem !== null && otherRem ? (otherRem - shortRem) / otherRem : null;
  const deepReduction =
    shortDeep !== null && otherDeep ? (otherDeep - shortDeep) / otherDeep : null;
  if (
    shortNights.length &&
    remReduction !== null &&
    deepReduction !== null &&
    remReduction >= 0.1 &&
    remReduction - deepReduction >= 0.05
  ) {
    sentences.push(
      `5時間半未満の夜は${shortNights.length}日あり、その夜は深い睡眠よりレム睡眠の削られ方が大きい傾向がありました。`,
    );
  } else if (shortNights.length) {
    sentences.push(`5時間半未満の夜は${shortNights.length}日ありました。`);
  }
  const weekday = asleepNights.filter((n) => {
    const day = new Date(`${n.date}T00:00:00Z`).getUTCDay();
    return day >= 1 && day <= 5;
  });
  const weekend = asleepNights.filter((n) => {
    const day = new Date(`${n.date}T00:00:00Z`).getUTCDay();
    return day === 0 || day === 6;
  });
  const weekdayAvg = average(weekday.flatMap((n) => (n.asleep === null ? [] : [n.asleep])));
  const weekendAvg = average(weekend.flatMap((n) => (n.asleep === null ? [] : [n.asleep])));
  if (weekdayAvg !== null && weekendAvg !== null && Math.abs(weekendAvg - weekdayAvg) >= 20) {
    sentences.push(
      `週末の平均睡眠は平日より${formatMinutesJA(Math.abs(weekendAvg - weekdayAvg))}${weekendAvg > weekdayAvg ? "長い" : "短い"}傾向がありました。`,
    );
  }
  const latestDate = nights[nights.length - 1]?.date;
  if (latestDate) {
    const dayIndex = (date: string) =>
      Math.round(
        (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${latestDate}T00:00:00Z`)) / 86400000,
      ) + 6;
    const firstValues = nights.flatMap((n) =>
      n.hrv !== null && dayIndex(n.date) <= 2 ? [n.hrv] : [],
    );
    const lastValues = nights.flatMap((n) =>
      n.hrv !== null && dayIndex(n.date) >= 4 ? [n.hrv] : [],
    );
    const first = average(firstValues);
    const last = average(lastValues);
    if (
      firstValues.length >= 2 &&
      lastValues.length >= 2 &&
      first !== null &&
      last !== null &&
      Math.abs(last - first) >= 3
    ) {
      sentences.push(
        `HRVは週の後半3日の平均が前半3日より${Math.round(Math.abs(last - first))}ms${last > first ? "高め" : "低め"}でした。`,
      );
    }
  }
  if (sentences.length < 2 && asleepNights.length >= 2) {
    const longest = asleepNights.reduce((a, b) => ((a.asleep ?? 0) > (b.asleep ?? 0) ? a : b));
    const shortest = asleepNights.reduce((a, b) => ((a.asleep ?? 0) < (b.asleep ?? 0) ? a : b));
    sentences.push(
      `最も長い夜は${formatMinutesJA(longest.asleep ?? 0)}、最も短い夜は${formatMinutesJA(shortest.asleep ?? 0)}でした。`,
    );
  }
  return sentences.slice(0, 4);
}

async function weeklySleep(endDate: string): Promise<WeeklySleep | null> {
  const startDate = addDays(endDate, -6);
  const [sleepRows, metricRows] = await Promise.all([
    db().execute({
      sql: `SELECT date, start_time, end_time, minutes_asleep, minutes_in_sleep_period,
                   minutes_deep, minutes_rem
              FROM sleep_sessions
             WHERE main_sleep = 1 AND date >= ? AND date <= ?
             ORDER BY date, end_time`,
      args: [startDate, endDate],
    }),
    db().execute({
      sql: "SELECT date, hrv_avg_ms, resting_hr FROM daily_metrics WHERE date >= ? AND date <= ?",
      args: [startDate, endDate],
    }),
  ]);
  const byDate = new Map<string, Row>();
  for (const row of sleepRows.rows) {
    const date = stringOrNull(row, "date");
    if (date) byDate.set(date, row);
  }
  const metricsByDate = new Map(
    metricRows.rows.flatMap((row) => {
      const date = stringOrNull(row, "date");
      return date ? [[date, row] as const] : [];
    }),
  );
  const nights = [...byDate.values()].flatMap((row): WeeklyNight[] => {
    const date = stringOrNull(row, "date");
    if (!date) return [];
    const metric = metricsByDate.get(date);
    return [{
      date,
      start: parseInstant(stringOrNull(row, "start_time")),
      end: parseInstant(stringOrNull(row, "end_time")),
      asleep: numberOrNull(row, "minutes_asleep"),
      inPeriod: numberOrNull(row, "minutes_in_sleep_period"),
      deep: numberOrNull(row, "minutes_deep"),
      rem: numberOrNull(row, "minutes_rem"),
      hrv: metric ? numberOrNull(metric, "hrv_avg_ms") : null,
      restingHr: metric ? numberOrNull(metric, "resting_hr") : null,
    }];
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (!nights.length) return null;
  const asleepValues = nights.flatMap((n) => (n.asleep === null ? [] : [n.asleep]));
  const efficiencies = nights.flatMap((n) =>
    n.asleep !== null && n.inPeriod ? [n.asleep / n.inPeriod] : [],
  );
  const asleepNights = nights.filter((n) => n.asleep !== null);
  const longest = asleepNights.length
    ? asleepNights.reduce((a, b) => ((a.asleep ?? 0) > (b.asleep ?? 0) ? a : b))
    : null;
  const shortest = asleepNights.length
    ? asleepNights.reduce((a, b) => ((a.asleep ?? 0) < (b.asleep ?? 0) ? a : b))
    : null;
  const avgAsleep = average(asleepValues);
  return {
    startDate,
    endDate,
    days: nights.length,
    avgAsleepMinutes: avgAsleep,
    avgBedtime: averageClock(nights.flatMap((n) => (n.start ? [n.start] : []))),
    avgWakeTime: averageClock(nights.flatMap((n) => (n.end ? [n.end] : []))),
    avgEfficiency: efficiencies.length ? Math.round((average(efficiencies) ?? 0) * 100) : null,
    avgDeepMinutes: average(nights.flatMap((n) => (n.deep === null ? [] : [n.deep]))),
    avgRemMinutes: average(nights.flatMap((n) => (n.rem === null ? [] : [n.rem]))),
    avgHrvMs: average(nights.flatMap((n) => (n.hrv === null ? [] : [n.hrv]))),
    avgRestingHr: average(nights.flatMap((n) => (n.restingHr === null ? [] : [n.restingHr]))),
    longest: longest?.asleep != null ? { date: longest.date, minutes: longest.asleep } : null,
    shortest: shortest?.asleep != null ? { date: shortest.date, minutes: shortest.asleep } : null,
    analysis: weeklyAnalysis(nights, avgAsleep),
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
  const [steps, sessions, weekRows] = await Promise.all([
    db().execute({ sql: "SELECT steps FROM daily_metrics WHERE date = ?", args: [date] }),
    db().execute({
      sql: `SELECT start_time, duration_sec FROM exercises
             WHERE date BETWEEN ? AND ? AND exercise_type = 'WALKING'`,
      args: [addDays(date, -1), addDays(date, 1)],
    }),
    db().execute({
      sql: "SELECT date, steps FROM daily_metrics WHERE date >= ? AND date <= ?",
      args: [addDays(date, -(STEP_HISTORY_DAYS - 1)), date],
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
  const stepsByDate = new Map(
    weekRows.rows.flatMap((row) => {
      const day = stringOrNull(row, "date");
      return day ? [[day, numberOrNull(row, "steps")] as const] : [];
    }),
  );
  const week = Array.from({ length: STEP_HISTORY_DAYS }, (_, index) => {
    const day = addDays(date, index - (STEP_HISTORY_DAYS - 1));
    return { date: day, steps: stepsByDate.get(day) ?? null };
  });
  return { date, steps: stepsRow ? numberOrNull(stepsRow, "steps") : null, minutes, week };
}

export async function loadMorningData(): Promise<MorningData> {
  await connection();
  const today = userDate(new Date());
  try {
    const [sleep, walk] = await Promise.all([latestMainSleep(), walking(addDays(today, -1))]);
    const metrics = sleep ? await nightMetrics(sleep.date) : null;
    const weekly = sleep ? await weeklySleep(sleep.date) : null;
    return { kind: "ok", today, sleep, metrics, walking: walk, weeklySleep: weekly };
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
