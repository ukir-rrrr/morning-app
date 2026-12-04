//! HTTP CONNECT トンネル（Google API・Turso）と Turso の直接接続を、偽のプロキシ・サーバで確認する。
//! TLS には到達させないため、実行環境の `SSL_CERT_FILE` 等に左右されない。

use morning_collector::config::{DatabaseTarget, Secret};
use morning_collector::db::Writer;
use morning_collector::http::tunnel::{TlsRoots, TunnelConnector};
use morning_collector::http::{self, ProxyConfig};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;
use tower::Service;

fn proxy_config(url: &str) -> ProxyConfig {
    let url = url.to_string();
    ProxyConfig::from_lookup(|k| (k == "HTTPS_PROXY").then(|| url.clone()))
        .unwrap()
        .unwrap()
}

async fn read_head(stream: &mut TcpStream) -> String {
    let mut head = Vec::new();
    let mut buf = [0u8; 512];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = stream.read(&mut buf).await.unwrap();
        assert!(n > 0, "client closed before sending CONNECT");
        head.extend_from_slice(&buf[..n]);
    }
    String::from_utf8(head).unwrap()
}

/// 接続を1回受けてリクエストヘッダを記録し、`response` を返す。200 ならその後1回だけエコーする。
async fn fake_server(response: &'static str) -> (std::net::SocketAddr, JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let head = read_head(&mut stream).await;
        stream.write_all(response.as_bytes()).await.unwrap();
        if response.starts_with("HTTP/1.1 200") {
            let mut buf = [0u8; 64];
            if let Ok(n) = stream.read(&mut buf).await {
                let _ = stream.write_all(&buf[..n]).await;
            }
        }
        head
    });
    (addr, handle)
}

/// 認証付きの偽プロキシ。
async fn fake_proxy(response: &'static str) -> (String, JoinHandle<String>) {
    let (addr, handle) = fake_server(response).await;
    (format!("http://user:p4ss@{addr}"), handle)
}

const ESTABLISHED: &str = "HTTP/1.1 200 Connection established\r\n\r\n";
const SERVER_ERROR: &str = "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n";

fn remote(url: String) -> DatabaseTarget {
    DatabaseTarget::Remote {
        url,
        auth_token: Secret::new("dummy-token"),
    }
}

#[tokio::test]
async fn connector_tunnels_through_connect() {
    let (url, proxy) = fake_proxy(ESTABLISHED).await;
    let mut connector = TunnelConnector::new(&proxy_config(&url)).unwrap();
    let mut stream = connector
        .call("http://db.example.invalid:8080".parse().unwrap())
        .await
        .unwrap();
    stream.write_all(b"ping").await.unwrap();
    let mut echoed = [0u8; 4];
    stream.read_exact(&mut echoed).await.unwrap();
    assert_eq!(&echoed, b"ping");

    let head = proxy.await.unwrap();
    assert!(
        head.starts_with("CONNECT db.example.invalid:8080 HTTP/1.1\r\n"),
        "{head}"
    );
    assert!(head.contains("Host: db.example.invalid:8080\r\n"), "{head}");
    assert!(
        head.contains("Proxy-Authorization: Basic dXNlcjpwNHNz\r\n"),
        "{head}"
    );
}

#[tokio::test]
async fn rejected_connect_is_an_error_without_credentials() {
    let (url, proxy) = fake_proxy("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n").await;
    let mut connector = TunnelConnector::new(&proxy_config(&url)).unwrap();
    let err = connector
        .call("https://db.example.invalid".parse().unwrap())
        .await
        .unwrap_err();
    let msg = err.to_string();
    assert!(msg.contains("407"), "{msg}");
    assert!(!msg.contains("p4ss") && !msg.contains("127.0.0.1"), "{msg}");
    proxy.await.unwrap();
}

#[tokio::test]
async fn turso_remote_connection_goes_through_proxy() {
    // TLS ハンドシェイクは偽プロキシが応答しないため失敗するが、CONNECT がプロキシに届くことを確認する。
    let (url, proxy) = fake_proxy(ESTABLISHED).await;
    let target = remote("libsql://db.example.invalid".into());
    let writer = Writer::connect(&target, Some(&proxy_config(&url)), &TlsRoots::empty())
        .await
        .unwrap();
    assert!(writer.migrate().await.is_err());

    let head = proxy.await.unwrap();
    assert!(
        head.starts_with("CONNECT db.example.invalid:443 HTTP/1.1\r\n"),
        "{head}"
    );
}

#[tokio::test]
async fn google_https_request_goes_through_connect() {
    // 偽プロキシは CONNECT を受理するが TLS には応じないため、リクエスト自体は失敗する。
    let (url, proxy) = fake_proxy(ESTABLISHED).await;
    let client = http::client(Some(&proxy_config(&url))).unwrap();
    assert!(client
        .get("https://health.example.invalid/v4/ping")
        .send()
        .await
        .is_err());

    let head = proxy.await.unwrap();
    assert!(
        head.starts_with("CONNECT health.example.invalid:443 HTTP/1.1\r\n"),
        "{head}"
    );
    assert!(
        head.to_ascii_lowercase()
            .contains("proxy-authorization: basic dxnlcjpwnhnz\r\n"),
        "{head}"
    );
}

#[tokio::test]
async fn turso_without_proxy_connects_directly() {
    let (addr, server) = fake_server(SERVER_ERROR).await;
    let writer = Writer::connect(&remote(format!("http://{addr}")), None, &TlsRoots::empty())
        .await
        .unwrap();
    assert!(writer.migrate().await.is_err());

    let head = server.await.unwrap();
    assert!(head.starts_with("POST /"), "{head}");
}

#[tokio::test]
async fn turso_loopback_bypasses_proxy() {
    // プロキシは何も listen していないポート。経由しようとすれば DB に届かない。
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let proxy_url = format!("http://{}", closed.local_addr().unwrap());
    drop(closed);
    let (addr, server) = fake_server(SERVER_ERROR).await;
    let writer = Writer::connect(
        &remote(format!("http://{addr}")),
        Some(&proxy_config(&proxy_url)),
        &TlsRoots::empty(),
    )
    .await
    .unwrap();
    assert!(writer.migrate().await.is_err());

    let head = server.await.unwrap();
    assert!(head.starts_with("POST /"), "{head}");
}
