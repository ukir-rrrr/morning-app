//! 収集の一連の流れ（取得 → 検証 → 日付で絞る → upsert）をモックサーバとローカル DB で確認する。

mod common;

use chrono::NaiveDate;
use morning_collector::cli::DateRange;
use morning_collector::collect::{collect, Summary};
use morning_collector::config::DatabaseTarget;
use morning_collector::db::Writer;
use morning_collector::health::HealthClient;
use morning_collector::http::tunnel::TlsRoots;
use serde_json::json;
use wiremock::matchers::{method, path, query_param, query_param_is_missing};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn dp_path(data_type: &str) -> String {
    format!("/v4/users/me/dataTypes/{data_type}/dataPoints")
}

async fn mount_points(server: &MockServer, data_type: &str, body: serde_json::Value) {
    Mock::given(method("GET"))
        .and(path(dp_path(data_type)))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

async fn query_strings(w: &Writer, sql: &str) -> Vec<String> {
    let mut rows = w.connection().query(sql, ()).await.unwrap();
    let mut out = Vec::new();
    while let Some(r) = rows.next().await.unwrap() {
        out.push(r.get::<String>(0).unwrap());
    }
    out
}

#[tokio::test]
async fn collects_validates_filters_and_upserts() {
    let server = MockServer::start().await;
    common::mount_token(&server, "t").await;

    // sleep: civil_end_time の >= フィルタ・pageSize=25 で 2 ページ
    let mut page1 = common::fixture("sleep_page_mixed.json");
    page1["nextPageToken"] = json!("sleep-2");
    Mock::given(method("GET"))
        .and(path(dp_path("sleep")))
        .and(query_param(
            "filter",
            "sleep.interval.civil_end_time >= \"2026-11-22\"",
        ))
        .and(query_param("pageSize", "25"))
        .and(query_param_is_missing("pageToken"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page1))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(dp_path("sleep")))
        .and(query_param("pageToken", "sleep-2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(common::fixture("sleep_main.json")))
        .expect(1)
        .mount(&server)
        .await;

    // exercise: フィルタ無しで取得
    Mock::given(method("GET"))
        .and(path(dp_path("exercise")))
        .and(query_param_is_missing("filter"))
        .and(query_param("pageSize", "25"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(common::fixture("exercise_unfiltered.json")),
        )
        .expect(1)
        .mount(&server)
        .await;

    mount_points(
        &server,
        "daily-heart-rate-variability",
        common::fixture("daily_hrv.json"),
    )
    .await;
    mount_points(
        &server,
        "daily-oxygen-saturation",
        common::fixture("daily_spo2.json"),
    )
    .await;

    // フィルタが 400 になる日次データ型は無フィルタで取り直す
    Mock::given(method("GET"))
        .and(path(dp_path("daily-resting-heart-rate")))
        .and(query_param(
            "filter",
            "daily_resting_heart_rate.date >= \"2026-11-22\"",
        ))
        .respond_with(ResponseTemplate::new(400).set_body_string("invalid filter"))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(dp_path("daily-resting-heart-rate")))
        .and(query_param_is_missing("filter"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(common::fixture("daily_resting_hr.json")),
        )
        .expect(1)
        .mount(&server)
        .await;

    // steps: dailyRollUp（POST）で範囲の日ごとの合計
    Mock::given(method("POST"))
        .and(path(format!("{}:dailyRollUp", dp_path("steps"))))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(common::fixture("daily_steps_rollup.json")),
        )
        .expect(1)
        .mount(&server)
        .await;

    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::connect(
        &DatabaseTarget::Local {
            path: dir.path().join("t.db").to_string_lossy().into_owned(),
        },
        None,
        &TlsRoots::empty(),
    )
    .await
    .unwrap();
    writer.migrate().await.unwrap();

    let client = HealthClient::new(format!("{}/v4", server.uri()), None).unwrap();
    let auth = common::authenticator(&server);
    let range = DateRange {
        start: NaiveDate::from_ymd_opt(2026, 11, 22).unwrap(),
        end: NaiveDate::from_ymd_opt(2026, 11, 24).unwrap(),
    };

    let summary = collect(&client, &auth, &writer, &range, chrono_tz::Asia::Tokyo)
        .await
        .unwrap();
    assert_eq!(
        summary,
        Summary {
            sleep_sessions: 2,
            exercises: 1,
            // HRV 2 + SpO2 2 + 安静時心拍 1 + 歩数 2（歩数の無い日は書かない）
            daily_metrics: 7,
            // sleep 4 + exercise 1 + SpO2 2
            skipped: 7,
        }
    );

    assert_eq!(
        query_strings(&writer, "SELECT date FROM sleep_sessions ORDER BY date").await,
        vec!["2026-11-23", "2026-11-24"]
    );
    // 範囲外（2026-11-10）と不正なポイントは書かない
    assert_eq!(
        query_strings(&writer, "SELECT point_name FROM exercises").await,
        vec!["users/me/dataTypes/exercise/dataPoints/7340012222"]
    );
    assert_eq!(
        query_strings(
            &writer,
            "SELECT date || ':' || hrv_avg_ms || ':' || spo2_avg FROM daily_metrics \
             WHERE hrv_avg_ms IS NOT NULL ORDER BY date"
        )
        .await,
        vec!["2026-11-23:39.75:96.0", "2026-11-24:42.317:95.6"]
    );
    // 歩数は他の列と同じ日の行にまとまり、歩数の無い日（11/24）は NULL のまま
    assert_eq!(
        query_strings(
            &writer,
            "SELECT date || ':' || COALESCE(steps, 'NULL') FROM daily_metrics ORDER BY date"
        )
        .await,
        vec!["2026-11-22:8421", "2026-11-23:10234", "2026-11-24:NULL"]
    );
}
