//! libsql リモート接続用の HTTP CONNECT トンネル。
//!
//! libsql 0.10 はプロキシ環境変数を読まないため、`Builder::connector` に渡すコネクタを自前で用意する。
//! プロキシ対象の宛先には CONNECT でトンネルを張り、TLS は `hyper_rustls` が OS の証明書ストアで検証する。

use std::future::Future;
use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use http02::Uri;
use hyper_util::client::proxy::matcher::Matcher;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::ProxyConfig;
use crate::{Error, Result};

const MAX_RESPONSE_HEAD: usize = 8 * 1024;

/// libsql に渡すコネクタ。TLS は OS の証明書ストアで検証する（libsql 既定のコネクタと同じ）。
pub type HttpsTunnelConnector = hyper_rustls::HttpsConnector<TunnelConnector>;

pub fn https_connector(proxy: &ProxyConfig) -> Result<HttpsTunnelConnector> {
    Ok(hyper_rustls::HttpsConnectorBuilder::new()
        .with_native_roots()
        .map_err(|e| Error::Config(format!("failed to load OS certificate store: {e}")))?
        .https_or_http()
        .enable_http1()
        .wrap_connector(TunnelConnector::new(proxy)))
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
    source: &'static str,
}

impl TunnelConnector {
    pub fn new(proxy: &ProxyConfig) -> Self {
        let url = proxy.url.expose();
        let matcher = Matcher::builder()
            .http(url)
            .https(url)
            .no(proxy.no_proxy.as_deref().unwrap_or_default())
            .build();
        Self {
            matcher: Arc::new(matcher),
            source: proxy.source,
        }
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
        let Some(intercept) = self.matcher.intercept(&dst) else {
            return Ok(Route::Direct { authority });
        };
        let proxy = intercept.uri();
        if proxy.scheme_str() != Some("http") {
            return Err(invalid_input(&format!(
                "{} must be an http:// proxy for the Turso connection",
                self.source
            )));
        }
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
                let stream = TcpStream::connect(proxy).await.map_err(|e| {
                    io::Error::new(
                        e.kind(),
                        format!("failed to connect to proxy (from {}): {e}", self.source),
                    )
                })?;
                stream.set_nodelay(true)?;
                connect_tunnel(stream, &authority, auth.as_deref()).await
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
        TunnelConnector::new(&proxy)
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
    fn https_proxy_scheme_is_rejected_without_leaking_url() {
        let c = connector(&[("HTTPS_PROXY", "https://user:p4ss@proxy.internal:3128")]);
        let err = c.route(&uri("https://db.example.turso.io")).unwrap_err();
        let msg = err.to_string();
        assert!(msg.contains("HTTPS_PROXY"), "{msg}");
        assert!(
            !msg.contains("p4ss") && !msg.contains("proxy.internal"),
            "{msg}"
        );
    }
}
