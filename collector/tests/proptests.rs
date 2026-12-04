//! 文字列数値デシリアライザとポイントパースの性質テスト。

use chrono::{Duration, NaiveDate, TimeZone, Utc};
use morning_collector::health::de;
use morning_collector::mapping;

const TZ: chrono_tz::Tz = chrono_tz::Asia::Tokyo;
use proptest::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
struct Num {
    #[serde(default, deserialize_with = "de::opt_i64")]
    i: Option<i64>,
    #[serde(default, deserialize_with = "de::opt_f64")]
    f: Option<f64>,
}

/// 数値をそのまま、または JSON 文字列として埋め込む（API は int64 などを文字列で返す）。
fn num_or_str(v: i64, as_str: bool) -> Value {
    if as_str {
        json!(v.to_string())
    } else {
        json!(v)
    }
}

fn arb_json() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::from),
        any::<i64>().prop_map(Value::from),
        any::<f64>()
            .prop_filter("finite", |f| f.is_finite())
            .prop_map(Value::from),
        ".{0,12}".prop_map(Value::from),
        "[0-9.eE+-]{0,8}".prop_map(Value::from),
    ];
    leaf.prop_recursive(4, 48, 6, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..6).prop_map(Value::from),
            prop::collection::hash_map(
                prop_oneof![
                    Just("name".to_string()),
                    Just("sleep".to_string()),
                    Just("exercise".to_string()),
                    Just("interval".to_string()),
                    Just("summary".to_string()),
                    Just("stages".to_string()),
                    Just("date".to_string()),
                    Just("dailyHeartRateVariability".to_string()),
                    Just("dailyOxygenSaturation".to_string()),
                    "[a-zA-Z]{1,8}",
                ],
                inner,
                0..6
            )
            .prop_map(|m| Value::Object(m.into_iter().collect())),
        ]
    })
}

#[derive(Debug, Clone)]
struct SleepCase {
    id: u64,
    start_secs: i64,
    len_secs: i64,
    offset_secs: i64,
    asleep: i64,
    period: i64,
    stages: [i64; 4],
    as_str: bool,
    main_sleep: bool,
    with_civil: bool,
}

fn arb_sleep_case() -> impl Strategy<Value = SleepCase> {
    (
        any::<u64>(),
        // 2020-01-01 〜 2030-01-01 の範囲
        1_577_836_800i64..1_893_456_000i64,
        0i64..86_400,
        -12i64 * 3600..=14 * 3600,
        0i64..2000,
        0i64..2000,
        prop::array::uniform4(0i64..1000),
        any::<bool>(),
        any::<bool>(),
        any::<bool>(),
    )
        .prop_map(
            |(
                id,
                start_secs,
                len_secs,
                offset_secs,
                asleep,
                period,
                stages,
                as_str,
                main_sleep,
                with_civil,
            )| {
                SleepCase {
                    id,
                    start_secs,
                    len_secs,
                    offset_secs,
                    asleep,
                    period,
                    stages,
                    as_str,
                    main_sleep,
                    with_civil,
                }
            },
        )
}

impl SleepCase {
    fn start(&self) -> chrono::DateTime<Utc> {
        Utc.timestamp_opt(self.start_secs, 0).unwrap()
    }

    fn end(&self) -> chrono::DateTime<Utc> {
        self.start() + Duration::seconds(self.len_secs)
    }

    fn local_end_date(&self) -> NaiveDate {
        (self.end() + Duration::seconds(self.offset_secs)).date_naive()
    }

    /// civilEndTime があればその日付、無ければ endTime を利用者タイムゾーンで見た日付。
    fn expected_date(&self) -> NaiveDate {
        if self.with_civil {
            self.local_end_date()
        } else {
            self.end().with_timezone(&TZ).date_naive()
        }
    }

    fn to_json(&self) -> Value {
        let fmt = |t: chrono::DateTime<Utc>| t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let n = |v: i64| num_or_str(v, self.as_str);
        let mut interval = json!({
            "startTime": fmt(self.start()),
            "endTime": fmt(self.end()),
            "startUtcOffset": format!("{}s", self.offset_secs),
            "endUtcOffset": format!("{}s", self.offset_secs),
        });
        if self.with_civil {
            let d = self.local_end_date();
            use chrono::Datelike;
            interval["civilEndTime"] = json!({
                "date": { "year": n(d.year().into()), "month": n(d.month().into()), "day": n(d.day().into()) }
            });
        }
        let [awake, light, deep, rem] = self.stages;
        json!({
            "name": format!("users/me/dataTypes/sleep/dataPoints/{}", self.id),
            "dataSource": { "platform": "FITBIT" },
            "sleep": {
                "interval": interval,
                "type": "STAGES",
                "stages": [
                    { "startTime": fmt(self.start()), "endTime": fmt(self.end()), "type": "LIGHT" }
                ],
                "metadata": { "mainSleep": self.main_sleep },
                "summary": {
                    "minutesAsleep": n(self.asleep),
                    "minutesInSleepPeriod": n(self.period),
                    "stagesSummary": [
                        { "type": "AWAKE", "minutes": n(awake) },
                        { "type": "LIGHT", "minutes": n(light) },
                        { "type": "DEEP", "minutes": n(deep) },
                        { "type": "REM", "minutes": n(rem) }
                    ]
                }
            }
        })
    }
}

proptest! {
    #[test]
    fn i64_accepts_number_and_string(v in any::<i64>()) {
        let n: Num = serde_json::from_value(json!({ "i": v })).unwrap();
        prop_assert_eq!(n.i, Some(v));
        let n: Num = serde_json::from_value(json!({ "i": v.to_string() })).unwrap();
        prop_assert_eq!(n.i, Some(v));
        let n: Num = serde_json::from_value(json!({ "i": format!("  {v} ") })).unwrap();
        prop_assert_eq!(n.i, Some(v));
    }

    #[test]
    fn f64_accepts_number_and_string(v in any::<f64>().prop_filter("finite", |f| f.is_finite())) {
        let n: Num = serde_json::from_value(json!({ "f": v })).unwrap();
        prop_assert_eq!(n.f, Some(v));
        let n: Num = serde_json::from_value(json!({ "f": v.to_string() })).unwrap();
        prop_assert_eq!(n.f, Some(v));
        let n: Num = serde_json::from_str(&format!(r#"{{"f":"{v:e}"}}"#)).unwrap();
        prop_assert_eq!(n.f, Some(v));
    }

    #[test]
    fn i64_rejects_fractional(v in any::<f64>().prop_filter("fractional", |f| f.is_finite() && f.fract() != 0.0)) {
        let as_number = serde_json::from_value::<Num>(json!({ "i": v }));
        let as_string = serde_json::from_value::<Num>(json!({ "i": v.to_string() }));
        prop_assert!(as_number.is_err());
        prop_assert!(as_string.is_err());
    }

    #[test]
    fn arbitrary_strings_never_panic_and_agree_with_str_parse(s in ".{0,24}") {
        let parsed = serde_json::from_value::<Num>(json!({ "i": s.clone(), "f": s.clone() }));
        let t = s.trim();
        if t.is_empty() {
            let n = parsed.unwrap();
            prop_assert_eq!((n.i, n.f), (None, None));
        } else if let Ok(n) = parsed {
            let f = t.parse::<f64>().unwrap();
            prop_assert!(f.is_finite());
            prop_assert_eq!(n.f, Some(f));
            prop_assert_eq!(n.i.map(|i| i as f64), Some(f.trunc()));
        }
    }

    #[test]
    fn valid_sleep_points_map_to_rows(case in arb_sleep_case()) {
        let row = mapping::parse_sleep(&case.to_json(), TZ).unwrap();
        prop_assert_eq!(row.point_name, format!("users/me/dataTypes/sleep/dataPoints/{}", case.id));
        prop_assert_eq!(row.date, case.expected_date().to_string());
        prop_assert_eq!(row.minutes_asleep, Some(case.asleep));
        prop_assert_eq!(row.minutes_in_sleep_period, Some(case.period));
        let [awake, light, deep, rem] = case.stages;
        prop_assert_eq!(
            (row.minutes_awake, row.minutes_light, row.minutes_deep, row.minutes_rem),
            (Some(awake), Some(light), Some(deep), Some(rem))
        );
        prop_assert_eq!(row.main_sleep, case.main_sleep);
    }

    #[test]
    fn corrupted_sleep_points_are_rejected_not_panicking(
        case in arb_sleep_case(),
        corruption in 0usize..6,
        garbage in arb_json(),
    ) {
        let mut v = case.to_json();
        match corruption {
            0 => { v.as_object_mut().unwrap().remove("name"); }
            1 => { v["sleep"].as_object_mut().unwrap().remove("interval"); }
            2 => { v["sleep"]["interval"]["endTime"] = json!("not a time"); }
            3 => { v["sleep"]["summary"]["minutesAsleep"] = json!(-1); }
            4 => { v["sleep"]["summary"]["stagesSummary"][2]["minutes"] = json!("x"); }
            _ => {
                // interval をまるごと任意の JSON に差し替える
                if garbage.is_object() && garbage.get("startTime").is_some() { return Ok(()); }
                v["sleep"]["interval"] = garbage;
            }
        }
        prop_assert!(mapping::parse_sleep(&v, TZ).is_err());
    }

    #[test]
    fn arbitrary_json_never_panics(v in arb_json()) {
        let _ = mapping::parse_sleep(&v, TZ);
        let _ = mapping::parse_exercise(&v, TZ);
        let _ = mapping::parse_daily_metrics(&v);
    }

    #[test]
    fn arbitrary_payloads_inside_points_never_panic(v in arb_json(), key in prop_oneof![
        Just("sleep"), Just("exercise"), Just("dailyHeartRateVariability"), Just("dailyOxygenSaturation")
    ]) {
        let point = json!({ "name": "users/me/dataTypes/x/dataPoints/1", key: v });
        let _ = mapping::parse_sleep(&point, TZ);
        let _ = mapping::parse_exercise(&point, TZ);
        let _ = mapping::parse_daily_metrics(&point);
    }

    #[test]
    fn daily_points_validate_ranges(
        day in 1u32..=28,
        avg in -50.0f64..150.0,
        as_str in any::<bool>(),
    ) {
        let avg_json = if as_str { json!(avg.to_string()) } else { json!(avg) };
        let v = json!({ "dailyOxygenSaturation": {
            "date": { "year": 2026, "month": 11, "day": day },
            "averagePercentage": avg_json
        }});
        let result = mapping::parse_daily_metrics(&v);
        if (0.0..=100.0).contains(&avg) {
            let row = result.unwrap();
            prop_assert_eq!(row.spo2_avg, Some(avg));
            prop_assert_eq!(row.date, format!("2026-11-{day:02}"));
        } else {
            prop_assert!(result.is_err());
        }
    }
}
