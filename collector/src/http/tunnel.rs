//! libsql リモート接続用の HTTP CONNECT トンネル。
//!
//! libsql 0.10 はプロキシ環境変数を読まないため、`Builder::connector` に渡すコネクタを自前で用意する。
//! プロキシ対象の宛先には CONNECT でトンネルを張り、TLS は `hyper_rustls` が OS の証明書ストアで検証する。
//! libsql 既定のコネクタは証明書ストアの読み込み失敗で panic するため、プロキシ未設定時も
//! 同じ構成（`HttpConnector` + 起動時に読んだ `TlsRoots`）のコネクタを渡す。

use std::future::Future;
use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use http02::Uri;
use hyper::client::HttpConnector;
use hyper_util::client::proxy::matcher::Matcher;
use rustls::pki_types::CertificateDer;
use rustls::{ClientConfig, RootCertStore};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::ProxyConfig;
use crate::{Error, Result};

const MAX_RESPONSE_HEAD: usize = 8 * 1024;

/// プロキシへの TCP 接続と CONNECT 応答の受信にかける時間の上限。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// TLS で信頼するルート証明書。
#[derive(Clone)]
pub struct TlsRoots(Arc<RootCertStore>);

impl TlsRoots {
    /// OS の証明書ストア（`SSL_CERT_FILE` / `SSL_CERT_DIR` があればそれ）を読む。起動時に1回呼ぶ。
    pub fn native() -> Result<Self> {
        Self::from_loaded(rustls_native_certs::load_native_certs())
    }

    /// エラーにパスや証明書の内容は含めない（`io::Error` のメッセージにはパスが入るため使わない）。
    pub fn from_loaded(loaded: io::Result<Vec<CertificateDer<'static>>>) -> Result<Self> {
        let certs = loaded.map_err(|e| {
            Error::Config(format!(
                "failed to load the OS certificate store (check SSL_CERT_FILE / SSL_CERT_DIR): {:?}",
                e.kind()
            ))
        })?;
        let mut store = RootCertStore::empty();
        store.add_parsable_certificates(certs);
        if store.is_empty() {
            return Err(Error::Config(
                "the OS certificate store has no valid root certificates (check SSL_CERT_FILE / SSL_CERT_DIR)".into(),
            ));
        }
        Ok(Self(Arc::new(store)))
    }

    /// 何も信頼しない（ローカル DB と、TLS に到達しないテスト用）。
    pub fn empty() -> Self {
        Self(Arc::new(RootCertStore::empty()))
    }

    fn https_builder(
        &self,
    ) -> hyper_rustls::HttpsConnectorBuilder<hyper_rustls::builderstates::WantsSchemes> {
        hyper_rustls::HttpsConnectorBuilder::new().with_tls_config(
            ClientConfig::builder()
                .with_root_certificates(self.0.clone())
                .with_no_client_auth(),
        )
    }
}

/// プロキシ未設定時のコネクタ。libsql 既定のコネクタと同じ構成で、ルート証明書だけ `roots` を使う。
pub fn direct_connector(roots: &TlsRoots) -> hyper_rustls::HttpsConnector<HttpConnector> {
    let mut http = HttpConnector::new();
    http.enforce_http(false);
    http.set_nodelay(true);
    roots
        .https_builder()
        .https_or_http()
        .enable_http1()
        .wrap_connector(http)
}

/// プロキシ設定時のコネクタ。
pub type HttpsTunnelConnector = hyper_rustls::HttpsConnector<TunnelConnector>;

pub fn https_connector(proxy: &ProxyConfig, roots: &TlsRoots) -> Result<HttpsTunnelConnector> {
    Ok(roots
        .https_builder()
        .https_or_http()
        .enable_http1()
        .wrap_connector(TunnelConnector::new(proxy)?))
}

#[derive(Debug, PartialEq, Eq)]
pub enum Route {
    Direct {
        authority: String,
    },
    Tunnel {
        proxy: String,
        authority: String,
        /// `Proxy-Authorization` ヘッダの値。
        auth: Option<Vec<u8>>,
    },
}

#[derive(Clone)]
pub struct TunnelConnector {
    matcher: Arc<Matcher>,
    /// `NO_PROXY=*`。hyper-util の `Matcher` は IP アドレスの宛先に `*` を適用しない。
    bypass_all: bool,
    connect_timeout: Duration,
    source: &'static str,
}

impl TunnelConnector {
    pub fn new(proxy: &ProxyConfig) -> Result<Self> {
        let url = normalize_proxy_url(proxy.url.expose())
            .ok_or_else(|| Error::Config(format!("{} is not a valid proxy URL", proxy.source)))?;
        if !url.starts_with("http://") {
            return Err(Error::Config(format!(
                "{} must be an http:// proxy for the Turso connection",
                proxy.source
            )));
        }
        let no_proxy = proxy.no_proxy.as_deref().unwrap_or_default();
        let matcher = Matcher::builder()
            .http(url.clone())
            .https(url)
            .no(no_proxy)
            .build();
        Ok(Self {
            matcher: Arc::new(matcher),
            bypass_all: no_proxy.split(',').any(|h| h.trim() == "*"),
            connect_timeout: CONNECT_TIMEOUT,
            source: proxy.source,
        })
    }

    /// 宛先ごとに直接接続かトンネルかを決める。エラーにプロキシ URL は含めない。
    pub fn route(&self, dst: &Uri) -> io::Result<Route> {
        let host = dst
            .host()
            .ok_or_else(|| invalid_input("destination URI has no host"))?;
        let port = dst.port_u16().unwrap_or(match dst.scheme_str() {
            Some("http") => 80,
            _ => 443,
        });
        let authority = format!("{host}:{port}");
        let dst: http::Uri = dst
            .to_string()
            .parse()
            .map_err(|_| invalid_input("destination URI is invalid"))?;
        // ループバックは平文接続が許されるため、プロキシに DB トークンを渡さないよう常に直接接続する。
        if self.bypass_all || is_loopback(host) {
            return Ok(Route::Direct { authority });
        }
        let Some(intercept) = self.matcher.intercept(&dst) else {
            return Ok(Route::Direct { authority });
        };
        let proxy = intercept.uri();
        let proxy_host = proxy
            .host()
            .ok_or_else(|| invalid_input(&format!("{} has no host", self.source)))?;
        Ok(Route::Tunnel {
            proxy: format!("{proxy_host}:{}", proxy.port_u16().unwrap_or(80)),
            authority,
            auth: intercept.basic_auth().map(|v| v.as_bytes().to_vec()),
        })
    }

    async fn connect(self, dst: Uri) -> io::Result<TcpStream> {
        match self.route(&dst)? {
            Route::Direct { authority } => TcpStream::connect(authority).await,
            Route::Tunnel {
                proxy,
                authority,
                auth,
            } => {
                let tunnel = async {
                    let stream = TcpStream::connect(proxy).await.map_err(|e| {
                        io::Error::new(
                            e.kind(),
                            format!("failed to connect to proxy (from {}): {e}", self.source),
                        )
                    })?;
                    stream.set_nodelay(true)?;
                    connect_tunnel(stream, &authority, auth.as_deref()).await
                };
                tokio::time::timeout(self.connect_timeout, tunnel)
                    .await
                    .map_err(|_| {
                        io::Error::new(
                            io::ErrorKind::TimedOut,
                            format!(
                                "proxy CONNECT (from {}) timed out after {:?}",
                                self.source, self.connect_timeout
                            ),
                        )
                    })?
            }
        }
    }
}

impl tower::Service<Uri> for TunnelConnector {
    type Response = TcpStream;
    type Error = io::Error;
    type Future = Pin<Box<dyn Future<Output = io::Result<TcpStream>> + Send>>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, dst: Uri) -> Self::Future {
        Box::pin(self.clone().connect(dst))
    }
}

/// CONNECT を送り、2xx が返ればトンネル済みのストリームを返す。
pub async fn connect_tunnel(
    mut stream: TcpStream,
    authority: &str,
    auth: Option<&[u8]>,
) -> io::Result<TcpStream> {
    let mut request = format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n").into_bytes();
    if let Some(auth) = auth {
        request.extend_from_slice(b"Proxy-Authorization: ");
        request.extend_from_slice(auth);
        request.extend_from_slice(b"\r\n");
    }
    request.extend_from_slice(b"\r\n");
    stream.write_all(&request).await?;

    let mut head = Vec::new();
    let mut buf = [0u8; 1024];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        if head.len() > MAX_RESPONSE_HEAD {
            return Err(proxy_error("proxy CONNECT response header is too large"));
        }
        let n = stream.read(&mut buf).await?;
        if n == 0 {
            return Err(proxy_error("proxy closed the connection during CONNECT"));
        }
        head.extend_from_slice(&buf[..n]);
    }
    let status_line = head.split(|&b| b == b'\r').next().unwrap_or_default();
    let status = std::str::from_utf8(status_line)
        .ok()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok());
    match status {
        Some(200..=299) => Ok(stream),
        Some(code) => Err(proxy_error(&format!(
            "proxy CONNECT to {authority} failed with HTTP {code}"
        ))),
        None => Err(proxy_error("proxy returned an invalid CONNECT response")),
    }
}

/// reqwest と同じく、スキーム省略時は `http://` とみなし、userinfo の非 ASCII 文字をパーセントエンコードする。
/// `http::Uri` として解釈できない URL は `None`（`Matcher` は黙って直接接続にしてしまうため）。
fn normalize_proxy_url(url: &str) -> Option<String> {
    let url = if url.contains("://") {
        url.to_string()
    } else {
        format!("http://{url}")
    };
    let url = reqwest::Url::parse(&url).ok()?.to_string();
    url.parse::<http::Uri>().ok()?;
    Some(url)
}

fn is_loopback(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn invalid_input(msg: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg.to_string())
}

fn proxy_error(msg: &str) -> io::Error {
    io::Error::other(msg.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connector(vars: &[(&str, &str)]) -> TunnelConnector {
        let vars: Vec<(String, String)> = vars
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let proxy = ProxyConfig::from_lookup(|k| {
            vars.iter()
                .find(|(key, _)| key == k)
                .map(|(_, v)| v.clone())
        })
        .unwrap()
        .unwrap();
        TunnelConnector::new(&proxy).unwrap()
    }

    fn uri(s: &str) -> Uri {
        s.parse().unwrap()
    }

    #[test]
    fn https_destination_is_tunneled_with_basic_auth() {
        let c = connector(&[("HTTPS_PROXY", "http://user:p4ss@proxy.internal:3128")]);
        let route = c.route(&uri("https://db.example.turso.io")).unwrap();
        assert_eq!(
            route,
            Route::Tunnel {
                proxy: "proxy.internal:3128".into(),
                authority: "db.example.turso.io:443".into(),
                // "user:p4ss" の Base64
                auth: Some(b"Basic dXNlcjpwNHNz".to_vec()),
            }
        );
    }

    #[test]
    fn proxy_without_port_or_scheme_defaults_to_http_80() {
        let c = connector(&[("http_proxy", "proxy.internal")]);
        let route = c.route(&uri("http://db.example:8080")).unwrap();
        assert_eq!(
            route,
            Route::Tunnel {
                proxy: "proxy.internal:80".into(),
                authority: "db.example:8080".into(),
                auth: None,
            }
        );
    }

    #[test]
    fn no_proxy_hosts_connect_directly() {
        let c = connector(&[
            ("HTTPS_PROXY", "http://proxy.internal:3128"),
            ("NO_PROXY", "localhost, .turso.io"),
        ]);
        assert_eq!(
            c.route(&uri("https://db.example.turso.io")).unwrap(),
            Route::Direct {
                authority: "db.example.turso.io:443".into()
            }
        );
        assert!(matches!(
            c.route(&uri("https://db.example.com")).unwrap(),
            Route::Tunnel { .. }
        ));
    }

    #[test]
    fn https_proxy_scheme_is_a_config_error_without_leaking_url() {
        let proxy = ProxyConfig::from_lookup(|k| {
            (k == "HTTPS_PROXY").then(|| "https://user:p4ss@proxy.internal:3128".to_string())
        })
        .unwrap()
        .unwrap();
        let Err(err) = TunnelConnector::new(&proxy) else {
            panic!("https:// proxy must be rejected");
        };
        let msg = err.to_string();
        assert!(msg.contains("HTTPS_PROXY"), "{msg}");
        assert!(
            !msg.contains("p4ss") && !msg.contains("proxy.internal"),
            "{msg}"
        );
    }

    #[test]
    fn unreadable_certificate_store_is_a_config_error_without_path() {
        let loaded = Err(io::Error::new(
            io::ErrorKind::NotFound,
            "could not load certs from file /secret/ca.pem: No such file or directory",
        ));
        let Err(err) = TlsRoots::from_loaded(loaded) else {
            panic!("load failure must be an error");
        };
        assert!(matches!(err, Error::Config(_)));
        let msg = err.to_string();
        assert!(msg.contains("SSL_CERT_FILE"), "{msg}");
        assert!(!msg.contains("/secret"), "{msg}");

        let Err(err) = TlsRoots::from_loaded(Ok(vec![CertificateDer::from(vec![0u8; 4])])) else {
            panic!("a store without valid certificates must be an error");
        };
        assert!(matches!(err, Error::Config(_)));
    }

    #[test]
    fn non_ascii_proxy_password_still_tunnels() {
        let c = connector(&[("HTTPS_PROXY", "http://user:pä@proxy.internal:3128")]);
        assert_eq!(
            c.route(&uri("https://db.example.turso.io")).unwrap(),
            Route::Tunnel {
                proxy: "proxy.internal:3128".into(),
                authority: "db.example.turso.io:443".into(),
                // "user:pä"（UTF-8）の Base64
                auth: Some(b"Basic dXNlcjpww6Q=".to_vec()),
            }
        );
    }

    #[test]
    fn no_proxy_wildcard_also_bypasses_ip_destinations() {
        let c = connector(&[
            ("HTTPS_PROXY", "http://proxy.internal:3128"),
            ("NO_PROXY", "*"),
        ]);
        assert_eq!(
            c.route(&uri("https://10.0.0.5:8080")).unwrap(),
            Route::Direct {
                authority: "10.0.0.5:8080".into()
            }
        );
    }

    #[test]
    fn loopback_destinations_never_use_the_proxy() {
        let c = connector(&[("HTTPS_PROXY", "http://proxy.internal:3128")]);
        for (dst, authority) in [
            ("http://localhost:8080", "localhost:8080"),
            ("http://127.0.0.1:8080", "127.0.0.1:8080"),
            ("http://[::1]:8080", "[::1]:8080"),
        ] {
            assert_eq!(
                c.route(&uri(dst)).unwrap(),
                Route::Direct {
                    authority: authority.into()
                },
                "{dst}"
            );
        }
    }

    #[tokio::test]
    async fn silent_proxy_times_out() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hold = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            tokio::time::sleep(Duration::from_secs(5)).await;
            drop(stream);
        });
        let mut c = connector(&[("HTTPS_PROXY", &format!("http://{addr}"))]);
        c.connect_timeout = Duration::from_millis(200);
        let err = c
            .connect(uri("https://db.example.turso.io"))
            .await
            .unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut, "{err}");
        assert!(!err.to_string().contains("127.0.0.1"), "{err}");
        hold.abort();
    }
}
