//! API のデータポイント（生 JSON）→ DB 行への変換と検証。
//!
//! 不正なポイントは `InvalidPoint` として返し、呼び出し側でログに出してスキップする（書き込まない）。

use std::fmt;

use chrono::{DateTime, FixedOffset, NaiveDate};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::Value;

use crate::db::{DailyMetricsRow, ExerciseRow, SleepSessionRow};
use crate::health::models::{DailyRollupDataPoint, DataPoint, SessionTimeInterval, SleepSummary};

/// スキップしたポイントと理由。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidPoint {
    pub name: Option<String>,
    pub reason: String,
}

impl fmt::Display for InvalidPoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}: {}",
            self.name.as_deref().unwrap_or("<unnamed>"),
            self.reason
        )
    }
}

type Parsed<T> = std::result::Result<T, String>;

fn parse_point<T>(
    value: &Value,
    map: impl FnOnce(&DataPoint) -> Parsed<T>,
) -> Result<T, InvalidPoint> {
    let name = value
        .get("name")
        .and_then(Value::as_str)
        .map(str::to_string);
    let invalid = |reason: String| InvalidPoint {
        name: name.clone(),
        reason,
    };
    let dp = DataPoint::deserialize(value).map_err(|e| invalid(e.to_string()))?;
    map(&dp).map_err(invalid)
}

/// 睡眠ポイント（生 JSON）→ `sleep_sessions` 行。`tz` は civil 日付が無いときの日付の基準。
pub fn parse_sleep(value: &Value, tz: Tz) -> Result<SleepSessionRow, InvalidPoint> {
    parse_point(value, |dp| sleep_row(dp, tz))
}

/// 運動ポイント（生 JSON）→ `exercises` 行。`tz` は civil 日付が無いときの日付の基準。
pub fn parse_exercise(value: &Value, tz: Tz) -> Result<ExerciseRow, InvalidPoint> {
    parse_point(value, |dp| exercise_row(dp, tz))
}

/// 日次サマリ系ポイント（生 JSON）→ `daily_metrics` の部分行。
pub fn parse_daily_metrics(value: &Value) -> Result<DailyMetricsRow, InvalidPoint> {
    parse_point(value, daily_metrics_row)
}

/// steps の dailyRollUp ポイント（生 JSON）→ `daily_metrics` の `steps` だけの部分行。
///
/// 日付は集計窓の開始日（`civilStartTime`）。`steps` / `countSum` が無い日は `steps = None` の行を返し、
/// 既存値を上書きしない。
pub fn parse_daily_steps(value: &Value) -> Result<DailyMetricsRow, InvalidPoint> {
    let invalid = |reason: String| InvalidPoint {
        name: value
            .pointer("/civilStartTime/date")
            .map(|d| format!("steps rollup {d}")),
        reason,
    };
    let dp = DailyRollupDataPoint::deserialize(value).map_err(|e| invalid(e.to_string()))?;
    Ok(DailyMetricsRow {
        date: daily_date(dp.civil_start_time.date).map_err(invalid)?,
        steps: non_negative_i64("steps.countSum", dp.steps.and_then(|s| s.count_sum))
            .map_err(invalid)?,
        ..Default::default()
    })
}

/// `"32400s"` / `"1834.5s"` 形式（google.protobuf.Duration）を秒に変換する。
pub fn parse_duration_secs(s: &str) -> Option<f64> {
    s.trim()
        .strip_suffix('s')?
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
}

fn parse_time(field: &str, s: &str) -> Parsed<DateTime<FixedOffset>> {
    DateTime::parse_from_rfc3339(s)
        .map_err(|e| format!("{field}: invalid RFC 3339 time {s:?}: {e}"))
}

/// RFC 3339 の時刻を利用者タイムゾーンで見た日付。
fn local_date(time: &str, tz: Tz) -> Option<NaiveDate> {
    Some(
        DateTime::parse_from_rfc3339(time)
            .ok()?
            .with_timezone(&tz)
            .date_naive(),
    )
}

/// 区間の開始・終了をパースし、終了が開始より前なら不正とする。
fn check_interval(interval: &SessionTimeInterval) -> Parsed<()> {
    let start = parse_time("interval.startTime", &interval.start_time)?;
    let end = parse_time("interval.endTime", &interval.end_time)?;
    if end < start {
        return Err(format!(
            "interval ends before it starts ({} < {})",
            interval.end_time, interval.start_time
        ));
    }
    Ok(())
}

fn civil_or_local(
    civil: Option<&crate::health::models::CivilDateTime>,
    time: &str,
    tz: Tz,
    field: &str,
) -> Parsed<NaiveDate> {
    match civil {
        Some(c) => c
            .date
            .to_naive()
            .ok_or_else(|| format!("{field}: invalid calendar date {:?}", c.date)),
        None => local_date(time, tz).ok_or_else(|| format!("{field}: cannot derive local date")),
    }
}

/// 起床日（civil end date）。`civilEndTime` が無ければ `endTime` を `tz` で見た日付。
fn end_date(interval: &SessionTimeInterval, tz: Tz) -> Parsed<NaiveDate> {
    civil_or_local(
        interval.civil_end_time.as_ref(),
        &interval.end_time,
        tz,
        "interval.civilEndTime",
    )
}

fn start_date(interval: &SessionTimeInterval, tz: Tz) -> Parsed<NaiveDate> {
    civil_or_local(
        interval.civil_start_time.as_ref(),
        &interval.start_time,
        tz,
        "interval.civilStartTime",
    )
}

fn interval_secs(interval: &SessionTimeInterval) -> Option<f64> {
    let start = DateTime::parse_from_rfc3339(&interval.start_time).ok()?;
    let end = DateTime::parse_from_rfc3339(&interval.end_time).ok()?;
    Some((end - start).num_milliseconds() as f64 / 1000.0)
}

fn require_name(dp: &DataPoint) -> Parsed<String> {
    dp.name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .ok_or_else(|| "missing name".to_string())
}

fn non_negative_i64(field: &str, v: Option<i64>) -> Parsed<Option<i64>> {
    match v {
        Some(v) if v < 0 => Err(format!("{field}: negative value {v}")),
        v => Ok(v),
    }
}

fn non_negative_f64(field: &str, v: Option<f64>) -> Parsed<Option<f64>> {
    match v {
        Some(v) if v < 0.0 => Err(format!("{field}: negative value {v}")),
        v => Ok(v),
    }
}

fn percentage(field: &str, v: Option<f64>) -> Parsed<Option<f64>> {
    match v {
        Some(v) if !(0.0..=100.0).contains(&v) => Err(format!("{field}: out of range {v}")),
        v => Ok(v),
    }
}

fn check_summary(summary: &SleepSummary) -> Parsed<()> {
    non_negative_i64("summary.minutesAsleep", summary.minutes_asleep)?;
    non_negative_i64("summary.minutesAwake", summary.minutes_awake)?;
    non_negative_i64(
        "summary.minutesInSleepPeriod",
        summary.minutes_in_sleep_period,
    )?;
    for stage in &summary.stages_summary {
        non_negative_i64(
            &format!("summary.stagesSummary[{}].minutes", stage.stage_type),
            stage.minutes,
        )?;
    }
    Ok(())
}

/// 睡眠ポイント → `sleep_sessions` 行。`date` は起床日（civil end date）。
pub fn sleep_row(dp: &DataPoint, tz: Tz) -> Parsed<SleepSessionRow> {
    let point_name = require_name(dp)?;
    let sleep = dp.sleep.as_ref().ok_or("missing sleep")?;
    check_interval(&sleep.interval)?;
    let date = end_date(&sleep.interval, tz)?;
    let summary = sleep.summary.clone().unwrap_or_default();
    check_summary(&summary)?;
    for (i, stage) in sleep.stages.iter().enumerate() {
        let start = parse_time(&format!("stages[{i}].startTime"), &stage.start_time)?;
        let end = parse_time(&format!("stages[{i}].endTime"), &stage.end_time)?;
        if end < start {
            return Err(format!("stages[{i}] ends before it starts"));
        }
    }
    let stages_json = if sleep.stages.is_empty() {
        None
    } else {
        Some(serde_json::to_string(&sleep.stages).map_err(|e| e.to_string())?)
    };
    Ok(SleepSessionRow {
        point_name,
        date: date.to_string(),
        start_time: sleep.interval.start_time.clone(),
        end_time: sleep.interval.end_time.clone(),
        minutes_asleep: summary.minutes_asleep,
        minutes_in_sleep_period: summary.minutes_in_sleep_period,
        minutes_awake: summary.stage_minutes("AWAKE").or(summary.minutes_awake),
        minutes_light: summary.stage_minutes("LIGHT"),
        minutes_deep: summary.stage_minutes("DEEP"),
        minutes_rem: summary.stage_minutes("REM"),
        stages_json,
        main_sleep: sleep.metadata.main_sleep,
    })
}

/// 運動ポイント → `exercises` 行。`date` は開始日、`duration_sec` は activeDuration 優先、無ければ区間長。
pub fn exercise_row(dp: &DataPoint, tz: Tz) -> Parsed<ExerciseRow> {
    let point_name = require_name(dp)?;
    let ex = dp.exercise.as_ref().ok_or("missing exercise")?;
    check_interval(&ex.interval)?;
    let date = start_date(&ex.interval, tz)?;
    let metrics = ex.metrics_summary.clone().unwrap_or_default();
    let duration_sec = match ex.active_duration.as_deref() {
        Some(s) => Some(
            parse_duration_secs(s)
                .ok_or_else(|| format!("activeDuration: invalid duration {s:?}"))?,
        ),
        None => interval_secs(&ex.interval),
    };
    Ok(ExerciseRow {
        point_name,
        date: date.to_string(),
        start_time: ex.interval.start_time.clone(),
        end_time: ex.interval.end_time.clone(),
        exercise_type: ex.exercise_type.clone(),
        duration_sec: non_negative_f64("activeDuration", duration_sec)?,
        distance_mm: non_negative_f64(
            "metricsSummary.distanceMillimeters",
            metrics.distance_millimeters,
        )?,
        calories_kcal: non_negative_f64("metricsSummary.caloriesKcal", metrics.calories_kcal)?,
        platform: dp.data_source.as_ref().and_then(|s| s.platform.clone()),
    })
}

fn daily_date(date: crate::health::models::Date) -> Parsed<String> {
    date.to_naive()
        .map(|d| d.to_string())
        .ok_or_else(|| format!("date: invalid calendar date {date:?}"))
}

/// 日次サマリ系ポイント（HRV / SpO2 / 安静時心拍）→ `daily_metrics` の部分行。
pub fn daily_metrics_row(dp: &DataPoint) -> Parsed<DailyMetricsRow> {
    let row = if let Some(hrv) = &dp.daily_heart_rate_variability {
        DailyMetricsRow {
            date: daily_date(hrv.date)?,
            hrv_avg_ms: non_negative_f64(
                "averageHeartRateVariabilityMilliseconds",
                hrv.average_heart_rate_variability_milliseconds,
            )?,
            hrv_deep_ms: non_negative_f64(
                "deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds",
                hrv.deep_sleep_root_mean_square_of_successive_differences_milliseconds,
            )?,
            nonrem_hr: non_negative_i64(
                "nonRemHeartRateBeatsPerMinute",
                hrv.non_rem_heart_rate_beats_per_minute,
            )?,
            ..Default::default()
        }
    } else if let Some(spo2) = &dp.daily_oxygen_saturation {
        DailyMetricsRow {
            date: daily_date(spo2.date)?,
            spo2_avg: percentage("averagePercentage", spo2.average_percentage)?,
            spo2_low: percentage("lowerBoundPercentage", spo2.lower_bound_percentage)?,
            spo2_high: percentage("upperBoundPercentage", spo2.upper_bound_percentage)?,
            ..Default::default()
        }
    } else if let Some(rhr) = &dp.daily_resting_heart_rate {
        DailyMetricsRow {
            date: daily_date(rhr.date)?,
            resting_hr: non_negative_i64("beatsPerMinute", rhr.beats_per_minute)?,
            ..Default::default()
        }
    } else {
        return Err("no daily summary payload".into());
    };
    if row.has_no_values() {
        return Err("no metric values".into());
    }
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_durations() {
        assert_eq!(parse_duration_secs("32400s"), Some(32400.0));
        assert_eq!(parse_duration_secs("1834.5s"), Some(1834.5));
        assert_eq!(parse_duration_secs("-3600s"), Some(-3600.0));
        assert_eq!(parse_duration_secs("10m"), None);
        assert_eq!(parse_duration_secs("infs"), None);
    }

    #[test]
    fn local_date_uses_user_timezone() {
        let d = local_date("2026-11-23T16:30:00Z", chrono_tz::Asia::Tokyo).unwrap();
        assert_eq!(d.to_string(), "2026-11-24");
        let d = local_date("2026-11-23T16:30:00Z", chrono_tz::UTC).unwrap();
        assert_eq!(d.to_string(), "2026-11-23");
        let d = local_date("2026-11-24T07:30:00+09:00", chrono_tz::UTC).unwrap();
        assert_eq!(d.to_string(), "2026-11-23");
        assert_eq!(local_date("not a time", chrono_tz::UTC), None);
    }
}
