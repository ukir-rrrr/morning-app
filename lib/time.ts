import { USER_TIME_ZONE, type ClockTime } from "./config";

const ymdFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: USER_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const hmFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: USER_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
});

/** `YYYY-MM-DD` of the instant in the user's time zone. */
export function userDate(instant: Date): string {
  return ymdFormat.format(instant);
}

/** Shifts a `YYYY-MM-DD` calendar date by whole days. */
export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/** Hour and minute of the instant in the user's time zone. */
export function userClock(instant: Date): ClockTime {
  const parts = hmFormat.formatToParts(instant);
  const pick = (type: "hour" | "minute") =>
    Number(parts.find((p) => p.type === type)?.value ?? NaN);
  return { hour: pick("hour"), minute: pick("minute") };
}

export function formatClock({ hour, minute }: ClockTime): string {
  return `${hour}:${String(minute).padStart(2, "0")}`;
}

/** `M月D日` for a `YYYY-MM-DD` date. */
export function formatMonthDay(ymd: string): string {
  const [, m, d] = ymd.split("-").map(Number);
  return `${m}月${d}日`;
}

export function parseInstant(value: string | null): Date | null {
  if (value === null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
