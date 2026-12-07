//! Health API クライアントのページング・エラー処理をモックサーバで確認する。

mod common;

use chrono::NaiveDate;
use morning_collector::error::AuthError;
use morning_collector::health::{data_types, HealthClient};
use morning_collector::Error;
use serde_json::json;
use wiremock::matchers::{
    body_json, body_partial_json, header, method, path, query_param, query_param_is_missing,
};
use wiremock::{Mock, MockServer, ResponseTemplate};

const DP_PATH: &str = "/v4/users/me/dataTypes/daily-oxygen-saturation/dataPoints";

fn spo2_point(day: u32) -> serde_json::Value {
    json!({
        "dailyOxygenSaturation": {
            "date": { "year": 2026, "month": 11, "day": day },
            "averagePercentage": 95.0,
            "lowerBoundPercentage": 93.0,
            "upperBoundPercentage": 98.0
        }
    })
}

fn client(server: &MockServer) -> HealthClient {
    HealthClient::new(format!("{}/v4", server.uri()), None).unwrap()
}

#[tokio::test]
async fn follows_next_page_token() {
    let server = MockServer::start().await;
    common::mount_token(&server, "test-token").await;
    let filter = "daily_oxygen_saturation.date >= \"2026-11-22\"";

    Mock::given(method("GET"))
        .and(path(DP_PATH))
        .and(header("authorization", "Bearer test-token"))
        .and(query_param("filter", filter))
        .and(query_param("pageSize", "2"))
        .and(query_param_is_missing("pageToken"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "dataPoints": [spo2_point(24), spo2_point(23)],
            "nextPageToken": "page-2"
        })))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(DP_PATH))
        .and(query_param("pageToken", "page-2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "dataPoints": [spo2_point(22)]
        })))
        .expect(1)
        .mount(&server)
        .await;

    let points = client(&server)
        .list_all_data_points(
            &common::authenticator(&server),
            data_types::DAILY_OXYGEN_SATURATION,
            Some(filter),
            Some(2),
        )
        .await
        .unwrap();
    let days: Vec<i64> = points
        .iter()
        .map(|p| p["dailyOxygenSaturation"]["date"]["day"].as_i64().unwrap())
        .collect();
    assert_eq!(days, vec![24, 23, 22]);
}

#[tokio::test]
async fn persistent_401_after_refresh_is_exit_code_1() {
    let server = MockServer::start().await;
    common::mount_token(&server, "rejected").await;
    Mock::given(method("GET"))
        .and(path(DP_PATH))
        .respond_with(ResponseTemplate::new(401))
        .expect(2)
        .mount(&server)
        .await;

    let err = client(&server)
        .list_all_data_points(
            &common::authenticator(&server),
            data_types::DAILY_OXYGEN_SATURATION,
            None,
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(err, Error::Auth(AuthError::Unauthorized)));
    assert_eq!(err.exit_code(), 1);
}

#[tokio::test]
async fn server_error_maps_to_exit_code_1() {
    let server = MockServer::start().await;
    common::mount_token(&server, "t").await;
    Mock::given(method("GET"))
        .and(path(DP_PATH))
        .respond_with(ResponseTemplate::new(503).set_body_string("unavailable"))
        .mount(&server)
        .await;

    let err = client(&server)
        .list_all_data_points(
            &common::authenticator(&server),
            data_types::DAILY_OXYGEN_SATURATION,
            None,
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(err, Error::Api { status: 503, .. }));
    assert_eq!(err.exit_code(), 1);
}

#[tokio::test]
async fn stuck_page_token_is_an_error() {
    let server = MockServer::start().await;
    common::mount_token(&server, "t").await;
    Mock::given(method("GET"))
        .and(path(DP_PATH))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "dataPoints": [],
            "nextPageToken": "same"
        })))
        .mount(&server)
        .await;

    let err = client(&server)
        .list_all_data_points(
            &common::authenticator(&server),
            data_types::DAILY_OXYGEN_SATURATION,
            None,
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(err, Error::Pagination(_)));
}

const ROLLUP_PATH: &str = "/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp";

fn civil(y: i32, m: u32, d: u32) -> serde_json::Value {
    json!({ "date": { "year": y, "month": m, "day": d } })
}

fn steps_point(day: u32, count: &str) -> serde_json::Value {
    json!({ "civilStartTime": civil(2026, 11, day), "steps": { "countSum": count } })
}

fn date(y: i32, m: u32, d: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, d).unwrap()
}

#[tokio::test]
async fn daily_roll_up_posts_civil_range_and_follows_page_token() {
    let server = MockServer::start().await;
    common::mount_token(&server, "test-token").await;
    let range = json!({ "start": civil(2026, 11, 22), "end": civil(2026, 11, 25) });

    Mock::given(method("POST"))
        .and(path(ROLLUP_PATH))
        .and(header("authorization", "Bearer test-token"))
        .and(body_json(
            json!({ "range": range, "windowSizeDays": 1, "pageSize": 90 }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "rollupDataPoints": [steps_point(22, "100"), steps_point(23, "200")],
            "nextPageToken": "page-2"
        })))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(ROLLUP_PATH))
        .and(body_partial_json(
            json!({ "range": range, "pageToken": "page-2" }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "rollupDataPoints": [steps_point(24, "300")]
        })))
        .expect(1)
        .mount(&server)
        .await;

    let points = client(&server)
        .daily_roll_up_all(
            &common::authenticator(&server),
            data_types::STEPS,
            date(2026, 11, 22),
            date(2026, 11, 24),
        )
        .await
        .unwrap();
    assert_eq!(points.len(), 3);
}

#[tokio::test]
async fn daily_roll_up_splits_range_at_90_days() {
    let server = MockServer::start().await;
    common::mount_token(&server, "t").await;
    // 2026-01-01..=2026-05-01（121 日）→ 1/1〜3/31（90 日）と 4/1〜5/1
    for (start, end) in [
        (civil(2026, 1, 1), civil(2026, 4, 1)),
        (civil(2026, 4, 1), civil(2026, 5, 2)),
    ] {
        Mock::given(method("POST"))
            .and(path(ROLLUP_PATH))
            .and(body_partial_json(
                json!({ "range": { "start": start, "end": end } }),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "rollupDataPoints": [steps_point(1, "1")]
            })))
            .expect(1)
            .mount(&server)
            .await;
    }

    let points = client(&server)
        .daily_roll_up_all(
            &common::authenticator(&server),
            data_types::STEPS,
            date(2026, 1, 1),
            date(2026, 5, 1),
        )
        .await
        .unwrap();
    assert_eq!(points.len(), 2);
}

#[tokio::test]
async fn daily_roll_up_refreshes_once_on_401() {
    let server = MockServer::start().await;
    common::mount_token(&server, "t").await;
    Mock::given(method("POST"))
        .and(path(ROLLUP_PATH))
        .respond_with(ResponseTemplate::new(401))
        .up_to_n_times(1)
        .with_priority(1)
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(ROLLUP_PATH))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "rollupDataPoints": [steps_point(22, "100")]
        })))
        .expect(1)
        .mount(&server)
        .await;

    let points = client(&server)
        .daily_roll_up_all(
            &common::authenticator(&server),
            data_types::STEPS,
            date(2026, 11, 22),
            date(2026, 11, 22),
        )
        .await
        .unwrap();
    assert_eq!(points.len(), 1);
}

#[tokio::test]
async fn daily_roll_up_api_error_is_exit_code_1() {
    let server = MockServer::start().await;
    common::mount_token(&server, "t").await;
    Mock::given(method("POST"))
        .and(path(ROLLUP_PATH))
        .respond_with(ResponseTemplate::new(403).set_body_string("PERMISSION_DENIED"))
        .mount(&server)
        .await;

    let err = client(&server)
        .daily_roll_up_all(
            &common::authenticator(&server),
            data_types::STEPS,
            date(2026, 11, 22),
            date(2026, 11, 22),
        )
        .await
        .unwrap_err();
    assert!(matches!(err, Error::Api { status: 403, .. }), "{err}");
    assert_eq!(err.exit_code(), 1);
}
