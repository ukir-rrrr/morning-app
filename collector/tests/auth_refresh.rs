//! OAuth リフレッシュと 401 時の再試行をモックサーバで確認する。

mod common;

use morning_collector::error::AuthError;
use morning_collector::health::{data_types, HealthClient};
use morning_collector::{Error, EXIT_AUTH_EXPIRED, EXIT_FAILURE};
use serde_json::json;
use wiremock::matchers::{body_string_contains, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const DP_PATH: &str = "/v4/users/me/dataTypes/daily-heart-rate-variability/dataPoints";

async fn mount_token_error(server: &MockServer, status: u16, body: serde_json::Value) {
    Mock::given(method("POST"))
        .and(path(common::TOKEN_PATH))
        .respond_with(ResponseTemplate::new(status).set_body_json(body))
        .mount(server)
        .await;
}

#[tokio::test]
async fn refresh_posts_refresh_token_grant_and_caches_token() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(common::TOKEN_PATH))
        .and(header("content-type", "application/x-www-form-urlencoded"))
        .and(body_string_contains("grant_type=refresh_token"))
        .and(body_string_contains("client_id=test-client"))
        .and(body_string_contains("client_secret=test-secret"))
        .and(body_string_contains("refresh_token=test-refresh"))
        .respond_with(common::token_ok("access-1"))
        .expect(1)
        .mount(&server)
        .await;

    let auth = common::authenticator(&server);
    assert_eq!(auth.access_token().await.unwrap().as_str(), "access-1");
    assert_eq!(auth.access_token().await.unwrap().as_str(), "access-1");
    assert!(!format!("{auth:?}").contains("test-secret"));
}

#[tokio::test]
async fn invalid_grant_is_exit_code_2() {
    let server = MockServer::start().await;
    mount_token_error(
        &server,
        400,
        json!({ "error": "invalid_grant", "error_description": "Token has been expired or revoked." }),
    )
    .await;

    let err = common::authenticator(&server)
        .access_token()
        .await
        .unwrap_err();
    assert!(matches!(err, Error::Auth(AuthError::RefreshTokenExpired)));
    assert_eq!(err.exit_code(), EXIT_AUTH_EXPIRED);
}

#[tokio::test]
async fn other_token_errors_are_exit_code_1() {
    for (status, body) in [
        (
            401,
            json!({ "error": "invalid_client", "error_description": "Unauthorized" }),
        ),
        (400, json!({ "error": "invalid_request" })),
        (503, json!({})),
    ] {
        let server = MockServer::start().await;
        mount_token_error(&server, status, body).await;
        let err = common::authenticator(&server)
            .access_token()
            .await
            .unwrap_err();
        assert!(
            matches!(err, Error::Auth(AuthError::TokenEndpoint { status: s, .. }) if s == status),
            "{err}"
        );
        assert_eq!(err.exit_code(), EXIT_FAILURE);
    }

    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(common::TOKEN_PATH))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "token_type": "Bearer" })))
        .mount(&server)
        .await;
    let err = common::authenticator(&server)
        .access_token()
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        Error::Auth(AuthError::InvalidTokenResponse(_))
    ));
    assert_eq!(err.exit_code(), EXIT_FAILURE);
}

#[tokio::test]
async fn api_401_refreshes_once_and_retries() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(common::TOKEN_PATH))
        .respond_with(common::token_ok("stale"))
        .up_to_n_times(1)
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(common::TOKEN_PATH))
        .respond_with(common::token_ok("fresh"))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(DP_PATH))
        .and(header("authorization", "Bearer stale"))
        .respond_with(ResponseTemplate::new(401))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(DP_PATH))
        .and(header("authorization", "Bearer fresh"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "dataPoints": [{ "dailyHeartRateVariability": {
                "date": { "year": 2026, "month": 11, "day": 24 },
                "averageHeartRateVariabilityMilliseconds": 40.0
            }}]
        })))
        .expect(1)
        .mount(&server)
        .await;

    let client = HealthClient::new(format!("{}/v4", server.uri()), None).unwrap();
    let auth = common::authenticator(&server);
    let points = client
        .list_all_data_points(&auth, data_types::DAILY_HEART_RATE_VARIABILITY, None, None)
        .await
        .unwrap();
    assert_eq!(points.len(), 1);
    // 取り直したトークンがメモリ内に保持される
    assert_eq!(auth.access_token().await.unwrap().as_str(), "fresh");
}

#[tokio::test]
async fn api_401_then_invalid_grant_is_exit_code_2() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(common::TOKEN_PATH))
        .respond_with(common::token_ok("stale"))
        .up_to_n_times(1)
        .mount(&server)
        .await;
    mount_token_error(&server, 400, json!({ "error": "invalid_grant" })).await;
    Mock::given(method("GET"))
        .and(path(DP_PATH))
        .respond_with(ResponseTemplate::new(401))
        .expect(1)
        .mount(&server)
        .await;

    let client = HealthClient::new(format!("{}/v4", server.uri()), None).unwrap();
    let err = client
        .list_all_data_points(
            &common::authenticator(&server),
            data_types::DAILY_HEART_RATE_VARIABILITY,
            None,
            None,
        )
        .await
        .unwrap_err();
    assert_eq!(err.exit_code(), EXIT_AUTH_EXPIRED);
}
