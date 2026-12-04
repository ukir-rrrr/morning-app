//! OAuth 2.0 リフレッシュトークンによるアクセストークンの取得と、メモリ内での保持。
//!
//! - `invalid_grant`（リフレッシュトークンの失効・取り消し）は `AuthError::RefreshTokenExpired`（終了コード 2）。
//! - それ以外のトークンエンドポイントの失敗は終了コード 1。

use std::fmt;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::config::GoogleCredentials;
use crate::error::AuthError;
use crate::Result;

/// Google OAuth 2.0 のトークンエンドポイント。
pub const TOKEN_ENDPOINT: &str = "https://oauth2.googleapis.com/token";

/// 期限切れ直前のトークンを使わないための余裕。
const EXPIRY_MARGIN: Duration = Duration::from_secs(60);
const ERROR_DESCRIPTION_LIMIT: usize = 200;

/// Health API 呼び出しに使う Bearer アクセストークン。
#[derive(Clone, PartialEq, Eq)]
pub struct AccessToken(String);

impl AccessToken {
    pub fn new(token: impl Into<String>) -> Self {
        Self(token.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for AccessToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("AccessToken(***)")
    }
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default, deserialize_with = "crate::health::de::opt_i64")]
    expires_in: Option<i64>,
}

#[derive(Deserialize)]
struct TokenErrorResponse {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
}

struct CachedToken {
    token: AccessToken,
    expires_at: Option<Instant>,
}

impl CachedToken {
    fn is_fresh(&self) -> bool {
        self.expires_at
            .is_none_or(|at| Instant::now() + EXPIRY_MARGIN < at)
    }
}

/// リフレッシュトークンからアクセストークンを取得し、実行中はメモリ内に保持する。
pub struct Authenticator {
    http: reqwest::Client,
    endpoint: String,
    credentials: GoogleCredentials,
    cached: Mutex<Option<CachedToken>>,
}

impl fmt::Debug for Authenticator {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Authenticator")
            .field("endpoint", &self.endpoint)
            .finish_non_exhaustive()
    }
}

impl Authenticator {
    pub fn new(credentials: GoogleCredentials) -> Result<Self> {
        Self::with_endpoint(credentials, TOKEN_ENDPOINT)
    }

    /// トークンエンドポイントを差し替える（テスト用）。
    pub fn with_endpoint(
        credentials: GoogleCredentials,
        endpoint: impl Into<String>,
    ) -> Result<Self> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent(concat!("morning-collector/", env!("CARGO_PKG_VERSION")))
            .build()?;
        Ok(Self {
            http,
            endpoint: endpoint.into(),
            credentials,
            cached: Mutex::new(None),
        })
    }

    /// 保持中のトークンが有効ならそれを、無ければリフレッシュして返す。
    pub async fn access_token(&self) -> Result<AccessToken> {
        if let Some(cached) = self.lock().as_ref().filter(|c| c.is_fresh()) {
            return Ok(cached.token.clone());
        }
        self.refresh().await
    }

    /// 保持中のトークンを捨てて、トークンエンドポイントから取り直す。
    pub async fn refresh(&self) -> Result<AccessToken> {
        *self.lock() = None;
        let form = [
            ("grant_type", "refresh_token"),
            ("client_id", self.credentials.client_id.as_str()),
            ("client_secret", self.credentials.client_secret.expose()),
            ("refresh_token", self.credentials.refresh_token.expose()),
        ];
        let resp = self.http.post(&self.endpoint).form(&form).send().await?;
        let status = resp.status();
        let body = resp.bytes().await?;

        if !status.is_success() {
            return Err(token_error(status.as_u16(), &body).into());
        }
        let parsed: TokenResponse = serde_json::from_slice(&body)
            .map_err(|e| AuthError::InvalidTokenResponse(e.to_string()))?;
        if parsed.access_token.trim().is_empty() {
            return Err(AuthError::InvalidTokenResponse("empty access_token".into()).into());
        }
        let token = AccessToken::new(parsed.access_token);
        let expires_at = parsed
            .expires_in
            .and_then(|s| u64::try_from(s).ok())
            .map(|s| Instant::now() + Duration::from_secs(s));
        *self.lock() = Some(CachedToken {
            token: token.clone(),
            expires_at,
        });
        Ok(token)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<CachedToken>> {
        self.cached.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn token_error(status: u16, body: &[u8]) -> AuthError {
    match serde_json::from_slice::<TokenErrorResponse>(body) {
        Ok(e) if e.error == "invalid_grant" => AuthError::RefreshTokenExpired,
        Ok(e) => AuthError::TokenEndpoint {
            status,
            error: e.error,
            description: e
                .error_description
                .map(|d| d.chars().take(ERROR_DESCRIPTION_LIMIT).collect())
                .unwrap_or_default(),
        },
        Err(_) => AuthError::TokenEndpoint {
            status,
            error: "unknown".into(),
            description: String::new(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_token_errors() {
        let e = token_error(
            400,
            br#"{"error":"invalid_grant","error_description":"Token has been expired or revoked."}"#,
        );
        assert!(matches!(e, AuthError::RefreshTokenExpired));
        let e = token_error(401, br#"{"error":"invalid_client"}"#);
        assert!(
            matches!(e, AuthError::TokenEndpoint { status: 401, ref error, .. } if error == "invalid_client")
        );
        let e = token_error(503, b"<html>unavailable</html>");
        assert!(matches!(e, AuthError::TokenEndpoint { status: 503, .. }));
    }
}
