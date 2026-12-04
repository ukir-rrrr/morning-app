#![allow(dead_code)]

use morning_collector::auth::Authenticator;
use morning_collector::config::{GoogleCredentials, Secret};
use serde_json::json;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

pub const TOKEN_PATH: &str = "/token";

pub fn credentials() -> GoogleCredentials {
    GoogleCredentials {
        client_id: "test-client".into(),
        client_secret: Secret::new("test-secret"),
        refresh_token: Secret::new("test-refresh"),
    }
}

pub fn authenticator(server: &MockServer) -> Authenticator {
    Authenticator::with_endpoint(credentials(), format!("{}{TOKEN_PATH}", server.uri()), None)
        .unwrap()
}

pub fn token_ok(access_token: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({
        "access_token": access_token,
        "expires_in": 3599,
        "scope": "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
        "token_type": "Bearer"
    }))
}

/// トークンエンドポイントが常に `access_token` を返すようにする。
pub async fn mount_token(server: &MockServer, access_token: &str) {
    Mock::given(method("POST"))
        .and(path(TOKEN_PATH))
        .respond_with(token_ok(access_token))
        .mount(server)
        .await;
}

pub fn fixture(name: &str) -> serde_json::Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    let json = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_str(&json).unwrap_or_else(|e| panic!("{name}: {e}"))
}
