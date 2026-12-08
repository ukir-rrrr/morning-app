export type ClockTime = { readonly hour: number; readonly minute: number };

export const COMMUTE = {
  depart: { hour: 8, minute: 0 },
  return: { hour: 18, minute: 30 },
} as const satisfies Record<string, ClockTime>;

export const FALLBACK_LOCATION = {
  name: "前橋",
  latitude: 36.3898,
  longitude: 139.0634,
} as const;

export const USER_TIME_ZONE = "Asia/Tokyo";

export const WALK_WINDOWS = {
  lunch: { label: "昼", fromHour: 10, toHour: 15 },
  evening: { label: "夕", fromHour: 15, toHour: 20 },
} as const;

export const HRV_BASELINE_DAYS = 14;
export const HRV_BASELINE_MIN_SAMPLES = 3;
export const SPO2_WARNING_BELOW = 94;
export const STEP_GOAL = 10000;
