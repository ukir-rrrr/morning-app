mod common;

use std::collections::HashMap;

use morning_collector::auth::Authenticator;
use morning_collector::http::{self, ProxyConfig};
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn proxy_from(vars: &[(&str, &str)]) -> Option<ProxyConfig> {
    let map: HashMap<String, String> = vars
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    ProxyConfig::from_lookup(|k| map.get(k).cloned()).unwrap()
}

/// 何も listen していないローカルのポート（プロキシとして使うと接続に失敗する）。
fn closed_port_url() -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    format!("http://127.0.0.1:{port}")
}

#[tokio::test]
async fn requests_go_through_proxy_from_env() {
    // プロキシ役のサーバ。名前解決できないホスト宛てでも、プロキシ経由なら届く。
    let proxy_server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/ping"))
        .and(header("host", "health.invalid"))
        .respond_with(ResponseTemplate::new(200).set_body_string("via-proxy"))
        .expect(1)
        .mount(&proxy_server)
        .await;

    let proxy = proxy_from(&[("https_proxy", &proxy_server.uri())]);
    let client = http::client(proxy.as_ref()).unwrap();
    let body = client
        .get("http://health.invalid/ping")
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert_eq!(body, "via-proxy");
}

#[tokio::test]
async fn token_refresh_uses_proxy() {
    let proxy_server = MockServer::start().await;
    common::mount_token(&proxy_server, "token-via-proxy").await;

    let proxy = proxy_from(&[("HTTP_PROXY", &proxy_server.uri())]);
    let auth = Authenticator::with_endpoint(
        common::credentials(),
        format!("http://oauth.invalid{}", common::TOKEN_PATH),
        proxy.as_ref(),
    )
    .unwrap();
    let token = auth.access_token().await.unwrap();
    assert_eq!(token.as_str(), "token-via-proxy");
}

#[tokio::test]
async fn no_proxy_hosts_bypass_proxy() {
    let direct = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/ping"))
        .respond_with(ResponseTemplate::new(200).set_body_string("direct"))
        .mount(&direct)
        .await;
    let dead_proxy = closed_port_url();
    let url = format!("{}/ping", direct.uri());

    let bypassed = proxy_from(&[("HTTPS_PROXY", &dead_proxy), ("NO_PROXY", "127.0.0.1")]);
    let body = http::client(bypassed.as_ref())
        .unwrap()
        .get(&url)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert_eq!(body, "direct");

    let proxied = proxy_from(&[("HTTPS_PROXY", &dead_proxy), ("no_proxy", "other.example")]);
    assert!(http::client(proxied.as_ref())
        .unwrap()
        .get(&url)
        .send()
        .await
        .is_err());
}

#[tokio::test]
async fn without_proxy_variables_connects_directly() {
    let direct = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/ping"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&direct)
        .await;
    assert!(proxy_from(&[]).is_none());
    let status = http::client(None)
        .unwrap()
        .get(format!("{}/ping", direct.uri()))
        .send()
        .await
        .unwrap()
        .status();
    assert_eq!(status, 200);
}
