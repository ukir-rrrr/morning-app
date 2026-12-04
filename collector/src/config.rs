//! 設定は環境変数からのみ読み込む（ファイルからの読み込みは行わない）。

use std::fmt;

use chrono_tz::Tz;

use crate::http::ProxyConfig;
use crate::{Error, Result};

pub const ENV_GOOGLE_CLIENT_ID: &str = "GOOGLE_CLIENT_ID";
pub const ENV_GOOGLE_CLIENT_SECRET: &str = "GOOGLE_CLIENT_SECRET";
pub const ENV_GOOGLE_REFRESH_TOKEN: &str = "GOOGLE_REFRESH_TOKEN";
pub const ENV_TURSO_DATABASE_URL: &str = "TURSO_DATABASE_URL";
pub const ENV_TURSO_AUTH_TOKEN: &str = "TURSO_AUTH_TOKEN";
pub const ENV_TZ: &str = "TZ";

/// `TZ` 未設定時の利用者タイムゾーン。
pub const DEFAULT_TIMEZONE: Tz = Tz::Asia__Tokyo;

/// Debug / Display で値を出さない秘密値。
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DatabaseTarget {
    /// Turso / sqld などのリモート libSQL。
    Remote { url: String, auth_token: Secret },
    /// ローカルファイル DB（`file:<path>` で明示したときだけ）。
    Local { path: String },
}

#[derive(Debug, Clone)]
pub struct GoogleCredentials {
    pub client_id: String,
    pub client_secret: Secret,
    pub refresh_token: Secret,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub database: DatabaseTarget,
    /// 利用者タイムゾーン。「今日」と日付範囲の判定はすべてこれを基準にする。
    pub timezone: Tz,
    /// `timezone` が `TZ` から来たか（false なら既定値）。
    pub timezone_from_env: bool,
    /// `HTTPS_PROXY` などから読んだプロキシ。`None` なら直接接続。
    pub proxy: Option<ProxyConfig>,
    google_client_id: Option<String>,
    google_client_secret: Option<Secret>,
    google_refresh_token: Option<Secret>,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    /// テスト用に任意のルックアップ関数から構築する。空文字は未設定扱い。
    pub fn from_lookup<F>(lookup: F) -> Result<Self>
    where
        F: Fn(&str) -> Option<String>,
    {
        let get = |key: &str| lookup(key).filter(|v| !v.trim().is_empty());

        let database = match get(ENV_TURSO_DATABASE_URL) {
            None => {
                return Err(Error::Config(format!(
                    "{ENV_TURSO_DATABASE_URL} is not set; set a remote URL (libsql://<db>-<org>.turso.io with {ENV_TURSO_AUTH_TOKEN}) or file:<path> for a local DB"
                )))
            }
            Some(url) => match url.strip_prefix("file:") {
                Some(path) if path.trim().is_empty() => {
                    return Err(Error::Config(format!(
                    "{ENV_TURSO_DATABASE_URL}=file: requires a path (e.g. file:./morning-local.db)"
                )))
                }
                Some(path) => DatabaseTarget::Local {
                    path: path.to_string(),
                },
                None => {
                    if is_plaintext_remote(&url) {
                        return Err(Error::Config(format!(
                            "{ENV_TURSO_DATABASE_URL} must use TLS (libsql:// / https://); plaintext is allowed only for localhost"
                        )));
                    }
                    let auth_token = get(ENV_TURSO_AUTH_TOKEN).ok_or_else(|| {
                        Error::Config(format!(
                            "{ENV_TURSO_AUTH_TOKEN} is required when {ENV_TURSO_DATABASE_URL} is a remote URL"
                        ))
                    })?;
                    DatabaseTarget::Remote {
                        url,
                        auth_token: Secret::new(auth_token),
                    }
                }
            },
        };

        let tz_var = get(ENV_TZ);
        let timezone = match &tz_var {
            None => DEFAULT_TIMEZONE,
            Some(name) => {
                let name = name.trim();
                name.strip_prefix(':')
                    .unwrap_or(name)
                    .parse::<Tz>()
                    .map_err(|_| {
                        Error::Config(format!(
                            "{ENV_TZ}={name:?} is not an IANA time zone name (e.g. Asia/Tokyo)"
                        ))
                    })?
            }
        };

        Ok(Self {
            database,
            timezone,
            timezone_from_env: tz_var.is_some(),
            proxy: ProxyConfig::from_lookup(&lookup)?,
            google_client_id: get(ENV_GOOGLE_CLIENT_ID),
            google_client_secret: get(ENV_GOOGLE_CLIENT_SECRET).map(Secret::new),
            google_refresh_token: get(ENV_GOOGLE_REFRESH_TOKEN).map(Secret::new),
        })
    }

    /// Google OAuth の資格情報。欠けている環境変数があればまとめてエラーにする。
    pub fn google_credentials(&self) -> Result<GoogleCredentials> {
        let mut missing = Vec::new();
        if self.google_client_id.is_none() {
            missing.push(ENV_GOOGLE_CLIENT_ID);
        }
        if self.google_client_secret.is_none() {
            missing.push(ENV_GOOGLE_CLIENT_SECRET);
        }
        if self.google_refresh_token.is_none() {
            missing.push(ENV_GOOGLE_REFRESH_TOKEN);
        }
        match (
            &self.google_client_id,
            &self.google_client_secret,
            &self.google_refresh_token,
        ) {
            (Some(id), Some(secret), Some(refresh)) => Ok(GoogleCredentials {
                client_id: id.clone(),
                client_secret: secret.clone(),
                refresh_token: refresh.clone(),
            }),
            _ => Err(Error::Config(format!(
                "missing environment variables: {}",
                missing.join(", ")
            ))),
        }
    }
}

/// `http://` / `ws://` で、ループバック以外のホストを指しているか。
fn is_plaintext_remote(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let Some(rest) = lower
        .strip_prefix("http://")
        .or_else(|| lower.strip_prefix("ws://"))
    else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host = if let Some(v6) = host_port.strip_prefix('[') {
        v6.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    !matches!(host, "localhost" | "127.0.0.1" | "::1")
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn config(vars: &[(&str, &str)]) -> Result<Config> {
        let map: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        Config::from_lookup(|k| map.get(k).cloned())
    }

    #[test]
    fn database_url_is_required() {
        let err = config(&[]).unwrap_err();
        assert_eq!(err.exit_code(), crate::EXIT_FAILURE);
        assert!(err.to_string().contains(ENV_TURSO_DATABASE_URL));
        assert!(config(&[(ENV_TURSO_DATABASE_URL, "  ")]).is_err());
    }

    #[test]
    fn local_db_only_when_explicit() {
        assert!(config(&[(ENV_TURSO_DATABASE_URL, "file:")]).is_err());
        let c = config(&[(ENV_TURSO_DATABASE_URL, "file:/tmp/dev.db")]).unwrap();
        assert_eq!(
            c.database,
            DatabaseTarget::Local {
                path: "/tmp/dev.db".into()
            }
        );
    }

    #[test]
    fn timezone_defaults_to_tokyo_and_reads_tz() {
        let local = (ENV_TURSO_DATABASE_URL, "file:/tmp/dev.db");
        let c = config(&[local]).unwrap();
        assert_eq!(c.timezone, chrono_tz::Asia::Tokyo);
        assert!(!c.timezone_from_env);

        let c = config(&[local, (ENV_TZ, "UTC")]).unwrap();
        assert_eq!(c.timezone, chrono_tz::UTC);
        assert!(c.timezone_from_env);
        let c = config(&[local, (ENV_TZ, ":America/New_York")]).unwrap();
        assert_eq!(c.timezone, chrono_tz::America::New_York);

        assert!(config(&[local, (ENV_TZ, "JST-9")]).is_err());
        assert!(config(&[local, (ENV_TZ, "Mars/Olympus")]).is_err());
    }

    #[test]
    fn remote_requires_auth_token() {
        assert!(config(&[(ENV_TURSO_DATABASE_URL, "libsql://example.turso.io")]).is_err());
        let c = config(&[
            (ENV_TURSO_DATABASE_URL, "libsql://example.turso.io"),
            (ENV_TURSO_AUTH_TOKEN, "dummy"),
        ])
        .unwrap();
        assert!(matches!(c.database, DatabaseTarget::Remote { .. }));
    }

    #[test]
    fn rejects_plaintext_remote_except_localhost() {
        let with_token = |url: &str| {
            config(&[
                (ENV_TURSO_DATABASE_URL, url),
                (ENV_TURSO_AUTH_TOKEN, "dummy"),
            ])
        };
        assert!(with_token("http://example.turso.io").is_err());
        assert!(with_token("ws://example.turso.io:8080/").is_err());
        assert!(with_token("http://localhost.evil.example").is_err());
        assert!(with_token("http://127.0.0.1:8080").is_ok());
        assert!(with_token("http://localhost:8080").is_ok());
        assert!(with_token("http://[::1]:8080").is_ok());
        assert!(with_token("https://example.turso.io").is_ok());
        assert!(with_token("libsql://example.turso.io").is_ok());
    }

    #[test]
    fn google_credentials_reports_missing_and_redacts() {
        let local = (ENV_TURSO_DATABASE_URL, "file:/tmp/dev.db");
        let err = config(&[local, (ENV_GOOGLE_CLIENT_ID, "id")])
            .unwrap()
            .google_credentials()
            .unwrap_err()
            .to_string();
        assert!(err.contains(ENV_GOOGLE_CLIENT_SECRET));
        assert!(err.contains(ENV_GOOGLE_REFRESH_TOKEN));

        let creds = config(&[
            local,
            (ENV_GOOGLE_CLIENT_ID, "id"),
            (ENV_GOOGLE_CLIENT_SECRET, "dummy-secret"),
            (ENV_GOOGLE_REFRESH_TOKEN, "dummy-refresh"),
        ])
        .unwrap()
        .google_credentials()
        .unwrap();
        let debug = format!("{creds:?}");
        assert!(!debug.contains("dummy-secret"));
        assert!(!debug.contains("dummy-refresh"));
    }
}
