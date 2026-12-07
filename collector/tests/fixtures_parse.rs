//! 実レスポンス形（匿名化）のフィクスチャがパース・検証・変換できることを確認する。

mod common;

use morning_collector::health::models::{DailyRollUpResponse, ListDataPointsResponse};
use morning_collector::mapping;

const TZ: chrono_tz::Tz = chrono_tz::Asia::Tokyo;

fn load(name: &str) -> ListDataPointsResponse {
    serde_json::from_value(common::fixture(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
}

#[test]
fn sleep_main_sleep_with_stages() {
    let resp = load("sleep_main.json");
    assert_eq!(resp.data_points.len(), 1);
    assert_eq!(resp.next_page_token.as_deref(), Some(""));

    let row = mapping::parse_sleep(&resp.data_points[0], TZ).unwrap();
    assert_eq!(
        row.point_name,
        "users/me/dataTypes/sleep/dataPoints/48291736501"
    );
    assert_eq!(row.date, "2026-11-24");
    assert_eq!(row.start_time, "2026-11-23T14:12:30Z");
    assert_eq!(row.end_time, "2026-11-23T21:41:00Z");
    assert_eq!(row.minutes_asleep, Some(397));
    assert_eq!(row.minutes_in_sleep_period, Some(448));
    assert_eq!(row.minutes_awake, Some(51));
    assert_eq!(row.minutes_light, Some(217));
    assert_eq!(row.minutes_deep, Some(84));
    assert_eq!(row.minutes_rem, Some(96));
    assert!(row.main_sleep);

    let stages: serde_json::Value =
        serde_json::from_str(row.stages_json.as_deref().unwrap()).unwrap();
    assert_eq!(stages.as_array().unwrap().len(), 5);
    assert_eq!(stages[1]["type"], "DEEP");
    assert_eq!(stages[1]["startTime"], "2026-11-23T14:30:00Z");
}

#[test]
fn date_without_civil_time_follows_user_timezone() {
    let mut point = load("sleep_nap.json").data_points.remove(0);
    // 2026-11-23T21:30Z = JST 2026-11-24 06:30。UTC サーバでも JST の起床日に帰属させる
    point["sleep"]["interval"]["startTime"] = "2026-11-23T21:00:00Z".into();
    point["sleep"]["interval"]["endTime"] = "2026-11-23T21:30:00Z".into();
    point["sleep"]["interval"]["endUtcOffset"] = "0s".into();
    assert_eq!(mapping::parse_sleep(&point, TZ).unwrap().date, "2026-11-24");
    assert_eq!(
        mapping::parse_sleep(&point, chrono_tz::UTC).unwrap().date,
        "2026-11-23"
    );
}

#[test]
fn sleep_nap_is_a_separate_point() {
    let resp = load("sleep_nap.json");
    assert_eq!(resp.next_page_token, None);

    // civilEndTime が無いので endTime を利用者タイムゾーン（TZ）で見た日付を起床日にする
    let row = mapping::parse_sleep(&resp.data_points[0], TZ).unwrap();
    assert_eq!(
        row.point_name,
        "users/me/dataTypes/sleep/dataPoints/48291736777"
    );
    assert_eq!(row.date, "2026-11-24");
    assert_eq!(row.minutes_asleep, Some(44));
    assert_eq!(row.minutes_in_sleep_period, Some(47));
    assert_eq!(row.minutes_awake, None);
    assert_eq!(row.minutes_deep, None);
    assert!(!row.main_sleep);
}

#[test]
fn sleep_page_skips_invalid_points_only() {
    let resp = load("sleep_page_mixed.json");
    let results: Vec<_> = resp
        .data_points
        .iter()
        .map(|p| mapping::parse_sleep(p, TZ))
        .collect();
    assert_eq!(results.len(), 5);

    let row = results[0].as_ref().unwrap();
    assert_eq!(row.date, "2026-11-23");
    assert_eq!(row.minutes_asleep, Some(401));
    assert_eq!(row.minutes_awake, Some(41));
    assert_eq!(row.minutes_rem, Some(100));

    let missing_interval = results[1].as_ref().unwrap_err();
    assert_eq!(
        missing_interval.name.as_deref(),
        Some("users/me/dataTypes/sleep/dataPoints/48291735999")
    );
    assert!(
        missing_interval.reason.contains("interval"),
        "{missing_interval}"
    );

    let bad_number = results[2].as_ref().unwrap_err();
    assert!(bad_number.reason.contains("abc"), "{bad_number}");

    let no_name = results[3].as_ref().unwrap_err();
    assert_eq!(no_name.name, None);
    assert!(no_name.reason.contains("name"), "{no_name}");

    let reversed = results[4].as_ref().unwrap_err();
    assert!(reversed.reason.contains("before"), "{reversed}");
}

#[test]
fn daily_heart_rate_variability() {
    let resp = load("daily_hrv.json");
    let row = mapping::parse_daily_metrics(&resp.data_points[0]).unwrap();
    assert_eq!(row.date, "2026-11-24");
    assert_eq!(row.hrv_avg_ms, Some(42.317));
    assert_eq!(row.hrv_deep_ms, Some(48.902));
    assert_eq!(row.nonrem_hr, Some(54));
    assert_eq!(row.spo2_avg, None);

    // すべて文字列で返ったポイント
    let row = mapping::parse_daily_metrics(&resp.data_points[1]).unwrap();
    assert_eq!(row.date, "2026-11-23");
    assert_eq!(row.hrv_avg_ms, Some(39.75));
    assert_eq!(row.hrv_deep_ms, Some(45.1));
    assert_eq!(row.nonrem_hr, Some(56));
}

#[test]
fn daily_oxygen_saturation() {
    let resp = load("daily_spo2.json");
    let row = mapping::parse_daily_metrics(&resp.data_points[0]).unwrap();
    assert_eq!(row.date, "2026-11-24");
    assert_eq!(row.spo2_avg, Some(95.6));
    assert_eq!(row.spo2_low, Some(93.1));
    assert_eq!(row.spo2_high, Some(98.2));
    assert_eq!(row.hrv_avg_ms, None);

    let row = mapping::parse_daily_metrics(&resp.data_points[1]).unwrap();
    assert_eq!(row.date, "2026-11-23");
    assert_eq!(
        (row.spo2_avg, row.spo2_low, row.spo2_high),
        (Some(96.0), Some(94.5), Some(99.0))
    );

    let bad_date = mapping::parse_daily_metrics(&resp.data_points[2]).unwrap_err();
    assert!(bad_date.reason.contains("date"), "{bad_date}");
    let out_of_range = mapping::parse_daily_metrics(&resp.data_points[3]).unwrap_err();
    assert!(out_of_range.reason.contains("140"), "{out_of_range}");
}

#[test]
fn daily_resting_heart_rate() {
    let resp = load("daily_resting_hr.json");
    let row = mapping::parse_daily_metrics(&resp.data_points[0]).unwrap();
    assert_eq!(row.date, "2026-11-24");
    assert_eq!(row.resting_hr, Some(58));
}

#[test]
fn exercise_run() {
    let resp = load("exercise.json");
    let row = mapping::parse_exercise(&resp.data_points[0], TZ).unwrap();
    assert_eq!(
        row.point_name,
        "users/me/dataTypes/exercise/dataPoints/7340012345"
    );
    assert_eq!(row.date, "2026-11-23");
    assert_eq!(row.exercise_type.as_deref(), Some("RUNNING"));
    assert_eq!(row.duration_sec, Some(1984.5));
    assert_eq!(row.distance_mm, Some(5_023_400.0));
    assert_eq!(row.calories_kcal, Some(312.4));
    assert_eq!(row.platform.as_deref(), Some("FITBIT"));
}

#[test]
fn exercise_unfiltered_page() {
    let resp = load("exercise_unfiltered.json");
    let old = mapping::parse_exercise(&resp.data_points[0], TZ).unwrap();
    assert_eq!(old.date, "2026-11-10");
    assert_eq!(old.calories_kcal, Some(180.5));
    assert_eq!(old.distance_mm, Some(3_100_000.0));

    // civilStartTime が無いので startTime を利用者タイムゾーンで見た日付、activeDuration が無いので区間長
    let ride = mapping::parse_exercise(&resp.data_points[1], TZ).unwrap();
    assert_eq!(ride.date, "2026-11-23");
    assert_eq!(ride.duration_sec, Some(1800.0));

    let bad = mapping::parse_exercise(&resp.data_points[2], TZ).unwrap_err();
    assert!(bad.reason.contains("activeDuration"), "{bad}");
}

#[test]
fn daily_steps_rollup() {
    let resp: DailyRollUpResponse =
        serde_json::from_value(common::fixture("daily_steps_rollup.json")).unwrap();
    assert_eq!(resp.rollup_data_points.len(), 3);
    assert_eq!(resp.next_page_token, None);

    let rows: Vec<_> = resp
        .rollup_data_points
        .iter()
        .map(|p| mapping::parse_daily_steps(p).unwrap())
        .collect();
    assert_eq!(rows[0].date, "2026-11-22");
    assert_eq!(rows[0].steps, Some(8421));
    assert_eq!(rows[1].date, "2026-11-23");
    assert_eq!(rows[1].steps, Some(10234));
    // 歩数の無い日は値なしの行（書き込まない）
    assert_eq!(rows[2].date, "2026-11-24");
    assert!(rows[2].has_no_values());
    assert_eq!(rows[0].resting_hr, None);
}

#[test]
fn daily_steps_rollup_invalid_points() {
    for (point, reason) in [
        (
            serde_json::json!({
                "civilStartTime": { "date": { "year": 2026, "month": 11, "day": 22 } },
                "steps": { "countSum": "-5" }
            }),
            "negative",
        ),
        (
            serde_json::json!({
                "civilStartTime": { "date": { "year": 2026, "month": 2, "day": 30 } },
                "steps": { "countSum": "100" }
            }),
            "invalid calendar date",
        ),
        (
            serde_json::json!({ "steps": { "countSum": "100" } }),
            "civilStartTime",
        ),
        (
            serde_json::json!({
                "civilStartTime": { "date": { "year": 2026, "month": 11, "day": 22 } },
                "steps": { "countSum": "12.5" }
            }),
            "integer",
        ),
    ] {
        let err = mapping::parse_daily_steps(&point).unwrap_err();
        assert!(err.reason.contains(reason), "{point}: {err}");
    }
}
