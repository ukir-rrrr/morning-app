use crate::auth::{AccessToken, Authenticator};
use crate::error::AuthError;
use crate::http::ProxyConfig;
use crate::{Error, Result};

use chrono::NaiveDate;
use serde::de::DeserializeOwned;

use super::models::{
    CivilDate, CivilDateInterval, DailyRollUpRequest, DailyRollUpResponse, Date,
    ListDataPointsResponse,
};

pub const DEFAULT_BASE_URL: &str = "https://health.googleapis.com/v4";

/// 無限ページングを防ぐための上限。
const MAX_PAGES: usize = 1000;
const ERROR_BODY_LIMIT: usize = 512;
/// dailyRollUp の 1 リクエストで指定できる最大日数（steps 等。API 上限）。
const ROLLUP_MAX_RANGE_DAYS: u64 = 90;
/// dailyRollUp の最大ページサイズ（API 上限）。
const ROLLUP_PAGE_SIZE: u32 = 90;

/// `GET /v4/users/me/dataTypes/{dataType}/dataPoints` のクエリパラメータ。
#[derive(Debug, Clone, Default)]
pub struct ListRequest<'a> {
    pub filter: Option<&'a str>,
    pub page_size: Option<u32>,
    pub page_token: Option<&'a str>,
}

#[derive(Debug, Clone)]
pub struct HealthClient {
    http: reqwest::Client,
    base_url: String,
}

impl HealthClient {
    pub fn new(base_url: impl Into<String>, proxy: Option<&ProxyConfig>) -> Result<Self> {
        let http = crate::http::client(proxy)?;
        Ok(Self {
            http,
            base_url: base_url.into().trim_end_matches('/').to_string(),
        })
    }

    fn data_points_url(&self, data_type: &str) -> String {
        format!(
            "{}/users/me/dataTypes/{}/dataPoints",
            self.base_url, data_type
        )
    }

    /// 1 ページ分を取得する。401 が返ったらアクセストークンを 1 回だけ取り直して再試行する。
    pub async fn list_data_points(
        &self,
        auth: &Authenticator,
        data_type: &str,
        req: &ListRequest<'_>,
    ) -> Result<ListDataPointsResponse> {
        let token = auth.access_token().await?;
        match self.fetch_page(&token, data_type, req).await {
            Err(Error::Auth(AuthError::Unauthorized)) => {
                eprintln!(
                    "[morning-collector] warn: {data_type}: HTTP 401; refreshing access token and retrying once"
                );
                let token = auth.refresh().await?;
                self.fetch_page(&token, data_type, req).await
            }
            other => other,
        }
    }

    async fn fetch_page(
        &self,
        token: &AccessToken,
        data_type: &str,
        req: &ListRequest<'_>,
    ) -> Result<ListDataPointsResponse> {
        let mut query: Vec<(&str, String)> = Vec::new();
        if let Some(filter) = req.filter {
            query.push(("filter", filter.to_string()));
        }
        if let Some(size) = req.page_size {
            query.push(("pageSize", size.to_string()));
        }
        if let Some(page_token) = req.page_token {
            query.push(("pageToken", page_token.to_string()));
        }

        let resp = self
            .http
            .get(self.data_points_url(data_type))
            .bearer_auth(token.as_str())
            .query(&query)
            .send()
            .await?;
        read_json(resp).await
    }

    /// dailyRollUp を 1 ページ分取得する。401 の扱いは `list_data_points` と同じ。
    pub async fn daily_roll_up(
        &self,
        auth: &Authenticator,
        data_type: &str,
        req: &DailyRollUpRequest,
    ) -> Result<DailyRollUpResponse> {
        let token = auth.access_token().await?;
        match self.post_roll_up(&token, data_type, req).await {
            Err(Error::Auth(AuthError::Unauthorized)) => {
                eprintln!(
                    "[morning-collector] warn: {data_type}: HTTP 401; refreshing access token and retrying once"
                );
                let token = auth.refresh().await?;
                self.post_roll_up(&token, data_type, req).await
            }
            other => other,
        }
    }

    async fn post_roll_up(
        &self,
        token: &AccessToken,
        data_type: &str,
        req: &DailyRollUpRequest,
    ) -> Result<DailyRollUpResponse> {
        let resp = self
            .http
            .post(format!("{}:dailyRollUp", self.data_points_url(data_type)))
            .bearer_auth(token.as_str())
            .json(req)
            .send()
            .await?;
        read_json(resp).await
    }

    /// `start..=end` の日ごとの集計を返す。API の範囲上限（90 日）ごとに分け、各範囲をページングする。
    pub async fn daily_roll_up_all(
        &self,
        auth: &Authenticator,
        data_type: &str,
        start: NaiveDate,
        end: NaiveDate,
    ) -> Result<Vec<serde_json::Value>> {
        let next_day = |d: NaiveDate| {
            d.succ_opt()
                .ok_or_else(|| Error::Pagination(format!("{data_type}: date out of range")))
        };
        let mut all = Vec::new();
        let mut chunk_start = start;
        while chunk_start <= end {
            let chunk_end = chunk_start
                .checked_add_days(chrono::Days::new(ROLLUP_MAX_RANGE_DAYS - 1))
                .map_or(end, |d| d.min(end));
            let range = CivilDateInterval {
                start: CivilDate {
                    date: Date::from_naive(chunk_start),
                },
                end: CivilDate {
                    date: Date::from_naive(next_day(chunk_end)?),
                },
            };
            let mut page_token: Option<String> = None;
            let mut pages = 0;
            loop {
                if pages == MAX_PAGES {
                    return Err(Error::Pagination(format!(
                        "{data_type}: exceeded {MAX_PAGES} pages"
                    )));
                }
                pages += 1;
                let req = DailyRollUpRequest {
                    range: range.clone(),
                    window_size_days: 1,
                    page_size: ROLLUP_PAGE_SIZE,
                    page_token: page_token.clone(),
                };
                let page = self.daily_roll_up(auth, data_type, &req).await?;
                all.extend(page.rollup_data_points);
                match page.next_page_token.filter(|t| !t.is_empty()) {
                    Some(next) if Some(&next) != page_token.as_ref() => page_token = Some(next),
                    Some(_) => {
                        return Err(Error::Pagination(format!(
                            "{data_type}: nextPageToken did not advance"
                        )))
                    }
                    None => break,
                }
            }
            chunk_start = next_day(chunk_end)?;
        }
        Ok(all)
    }

    /// `nextPageToken` が尽きるまでページングして全件を（ポイントごとの生 JSON で）返す。
    pub async fn list_all_data_points(
        &self,
        auth: &Authenticator,
        data_type: &str,
        filter: Option<&str>,
        page_size: Option<u32>,
    ) -> Result<Vec<serde_json::Value>> {
        let mut all = Vec::new();
        let mut page_token: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let req = ListRequest {
                filter,
                page_size,
                page_token: page_token.as_deref(),
            };
            let page = self.list_data_points(auth, data_type, &req).await?;
            all.extend(page.data_points);
            match page.next_page_token.filter(|t| !t.is_empty()) {
                Some(next) if Some(&next) != page_token.as_ref() => page_token = Some(next),
                Some(_) => {
                    return Err(Error::Pagination(format!(
                        "{data_type}: nextPageToken did not advance"
                    )))
                }
                None => return Ok(all),
            }
        }
        Err(Error::Pagination(format!(
            "{data_type}: exceeded {MAX_PAGES} pages"
        )))
    }
}

/// 401 を `AuthError::Unauthorized`、その他の非 2xx を本文の先頭付きの `Error::Api` にする。
async fn read_json<T: DeserializeOwned>(resp: reqwest::Response) -> Result<T> {
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(AuthError::Unauthorized.into());
    }
    let body = resp.bytes().await?;
    if !status.is_success() {
        let mut text = String::from_utf8_lossy(&body).into_owned();
        if text.len() > ERROR_BODY_LIMIT {
            let cut = (0..=ERROR_BODY_LIMIT)
                .rev()
                .find(|&i| text.is_char_boundary(i))
                .unwrap_or(0);
            text.truncate(cut);
            text.push('…');
        }
        return Err(Error::Api {
            status: status.as_u16(),
            body: text,
        });
    }
    Ok(serde_json::from_slice(&body)?)
}
