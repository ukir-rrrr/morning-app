//! Google API 向け HTTP クライアントの構築とプロキシ設定。
//!
//! プロキシは環境変数からのみ読む。URL には認証情報が含まれうるため、ログやエラーには出さない。

use std::fmt;
use std::time::Duration;

use crate::config::Secret;
use crate::{Error, Result};

pub mod tunnel;

/// 優先順。先に見つかった空でない値を使う。`ALL_PROXY` は reqwest の既定動作との互換のため最後に見る。
pub const PROXY_ENV_VARS: [&str; 6] = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
];
pub const NO_PROXY_ENV_VARS: [&str; 2] = ["NO_PROXY", "no_proxy"];

const TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct ProxyConfig {
    url: Secret,
    source: &'static str,
    no_proxy: Option<String>,
}

impl fmt::Debug for ProxyConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProxyConfig")
            .field("url", &self.url)
            .field("source", &self.source)
            .field("no_proxy", &self.no_proxy)
            .finish()
    }
}

impl ProxyConfig {
    /// プロキシ環境変数を読む。設定が無ければ `None`（直接接続）。空文字は未設定扱い。
    pub fn from_lookup<F>(lookup: F) -> Result<Option<Self>>
    where
        F: Fn(&str) -> Option<String>,
    {
        let get = |key: &str| {
            lookup(key)
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let Some((source, url)) = PROXY_ENV_VARS
            .iter()
            .find_map(|&key| get(key).map(|v| (key, v)))
        else {
            return Ok(None);
        };
        let config = Self {
            url: Secret::new(url),
            source,
            no_proxy: NO_PROXY_ENV_VARS.iter().find_map(|&key| get(key)),
        };
        config.to_reqwest()?;
        Ok(Some(config))
    }

    /// URL を読んだ環境変数名。
    pub fn source(&self) -> &'static str {
        self.source
    }

    fn to_reqwest(&self) -> Result<reqwest::Proxy> {
        let invalid = || Error::Config(format!("{} is not a valid proxy URL", self.source));
        // reqwest は http/https 以外のスキームも受理するが、接続時には黙って無視して直接接続する。
        if let Some((scheme, _)) = self.url.expose().split_once("://") {
            if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
                return Err(invalid());
            }
        }
        let proxy = reqwest::Proxy::all(self.url.expose()).map_err(|_| invalid())?;
        Ok(proxy.no_proxy(
            self.no_proxy
                .as_deref()
                .and_then(reqwest::NoProxy::from_string),
        ))
    }
}

/// 起動ログ用の説明。プロキシ URL は含めない。
pub fn describe_proxy(proxy: Option<&ProxyConfig>) -> String {
    match proxy {
        None => "disabled (no proxy environment variables)".into(),
        Some(p) if p.no_proxy.is_some() => {
            format!("enabled (from {}; NO_PROXY hosts bypass it)", p.source)
        }
        Some(p) => format!("enabled (from {})", p.source),
    }
}

/// タイムアウトと User-Agent を設定したクライアント。`proxy` が `None` なら直接接続する。
pub fn client(proxy: Option<&ProxyConfig>) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(concat!("morning-collector/", env!("CARGO_PKG_VERSION")))
        .no_proxy();
    if let Some(proxy) = proxy {
        builder = builder.proxy(proxy.to_reqwest()?);
    }
    Ok(builder.build()?)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    const URL_WITH_CREDS: &str = "http://user:p4ss@proxy.internal:3128";

    fn proxy(vars: &[(&str, &str)]) -> Result<Option<ProxyConfig>> {
        let map: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        ProxyConfig::from_lookup(|k| map.get(k).cloned())
    }

    #[test]
    fn no_proxy_variables_means_direct() {
        assert!(proxy(&[]).unwrap().is_none());
        assert!(proxy(&[("HTTPS_PROXY", "  "), ("http_proxy", "")])
            .unwrap()
            .is_none());
        assert!(proxy(&[("NO_PROXY", "localhost")]).unwrap().is_none());
        assert!(client(None).is_ok());
    }

    #[test]
    fn https_proxy_takes_precedence_over_http_proxy() {
        let all = [
            ("all_proxy", "http://f:1"),
            ("ALL_PROXY", "http://e:1"),
            ("http_proxy", "http://d:1"),
            ("HTTP_PROXY", "http://c:1"),
            ("https_proxy", "http://b:1"),
            ("HTTPS_PROXY", "http://a:1"),
        ];
        for (i, expected) in PROXY_ENV_VARS.iter().enumerate() {
            let p = proxy(&all[..6 - i]).unwrap().unwrap();
            assert_eq!(p.source(), *expected);
            assert_eq!(p.url.expose(), all[5 - i].1);
        }
    }

    #[test]
    fn reads_no_proxy_upper_then_lower() {
        let p = proxy(&[
            ("HTTPS_PROXY", "http://a:1"),
            ("no_proxy", "lower.example"),
            ("NO_PROXY", "upper.example"),
        ])
        .unwrap()
        .unwrap();
        assert_eq!(p.no_proxy.as_deref(), Some("upper.example"));
        let p = proxy(&[("HTTPS_PROXY", "http://a:1"), ("no_proxy", "lower.example")])
            .unwrap()
            .unwrap();
        assert_eq!(p.no_proxy.as_deref(), Some("lower.example"));
    }

    #[test]
    fn logs_and_debug_do_not_leak_proxy_url() {
        let p = proxy(&[("HTTPS_PROXY", URL_WITH_CREDS)]).unwrap();
        assert_eq!(describe_proxy(p.as_ref()), "enabled (from HTTPS_PROXY)");
        assert!(!format!("{p:?}").contains("p4ss"));
        let p = proxy(&[("https_proxy", URL_WITH_CREDS), ("NO_PROXY", "localhost")]).unwrap();
        let described = describe_proxy(p.as_ref());
        assert!(
            described.starts_with("enabled (from https_proxy"),
            "{described}"
        );
        assert!(!described.contains("proxy.internal"));
        assert_eq!(
            describe_proxy(None),
            "disabled (no proxy environment variables)"
        );
    }

    #[test]
    fn invalid_proxy_url_is_a_config_error_without_the_url() {
        for url in [
            "http://user:p4ss@[bad",
            "ftp://user:p4ss@proxy.internal:21",
            "socks5://user:p4ss@proxy.internal:1080",
        ] {
            let err = proxy(&[("HTTPS_PROXY", url)]).unwrap_err();
            assert_eq!(err.exit_code(), crate::EXIT_FAILURE);
            let msg = err.to_string();
            assert!(msg.contains("HTTPS_PROXY"), "{msg}");
            assert!(!msg.contains("p4ss"), "{msg}");
        }
        for url in [
            "https://proxy.internal:3128",
            "HTTP://proxy.internal:3128",
            "proxy.internal:3128",
        ] {
            assert!(proxy(&[("HTTPS_PROXY", url)]).unwrap().is_some(), "{url}");
        }
    }
}
