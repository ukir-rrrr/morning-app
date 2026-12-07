//! 収集の流れ：各データ型を取得 → 検証・行へ変換 → 日付範囲で絞る → upsert。

use chrono_tz::Tz;

use crate::auth::Authenticator;
use crate::cli::DateRange;
use crate::db::Writer;
use crate::health::{self, data_types, HealthClient};
use crate::mapping::{self, InvalidPoint};
use crate::{Error, Result};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Summary {
    pub sleep_sessions: usize,
    pub exercises: usize,
    pub daily_metrics: usize,
    /// 不正としてスキップしたポイント数。
    pub skipped: usize,
}

trait RowDate {
    fn date(&self) -> &str;
}

macro_rules! impl_row_date {
    ($($t:ty),*) => {$(
        impl RowDate for $t {
            fn date(&self) -> &str {
                &self.date
            }
        }
    )*};
}
impl_row_date!(
    crate::db::SleepSessionRow,
    crate::db::ExerciseRow,
    crate::db::DailyMetricsRow
);

/// ポイントを行に変換し、不正なものはログに出してスキップし、範囲外の日付は捨てる。
fn to_rows<T: RowDate>(
    data_type: &str,
    points: &[serde_json::Value],
    range: &DateRange,
    parse: impl Fn(&serde_json::Value) -> std::result::Result<T, InvalidPoint>,
    skipped: &mut usize,
) -> Vec<T> {
    let mut rows = Vec::new();
    for point in points {
        match parse(point) {
            Ok(row) => {
                let in_range = row
                    .date()
                    .parse()
                    .map(|d| range.contains(d))
                    .unwrap_or(false);
                if in_range {
                    rows.push(row);
                }
            }
            Err(invalid) => {
                *skipped += 1;
                eprintln!(
                    "[morning-collector] warn: {data_type}: skipped invalid data point {invalid}"
                );
            }
        }
    }
    rows
}

pub async fn collect(
    client: &HealthClient,
    auth: &Authenticator,
    writer: &Writer,
    range: &DateRange,
    tz: Tz,
) -> Result<Summary> {
    let mut summary = Summary::default();

    let filter = health::sleep_filter(range);
    let points = client
        .list_all_data_points(
            auth,
            data_types::SLEEP,
            Some(&filter),
            Some(health::SESSION_PAGE_SIZE),
        )
        .await?;
    let rows = to_rows(
        data_types::SLEEP,
        &points,
        range,
        |p| mapping::parse_sleep(p, tz),
        &mut summary.skipped,
    );
    summary.sleep_sessions = writer.upsert_sleep_sessions(&rows).await?;

    // exercise は日付フィルタが 400 になるため、無フィルタで取得してクライアント側で絞る。
    let points = client
        .list_all_data_points(
            auth,
            data_types::EXERCISE,
            None,
            Some(health::SESSION_PAGE_SIZE),
        )
        .await?;
    let rows = to_rows(
        data_types::EXERCISE,
        &points,
        range,
        |p| mapping::parse_exercise(p, tz),
        &mut summary.skipped,
    );
    summary.exercises = writer.upsert_exercises(&rows).await?;

    for data_type in [
        data_types::DAILY_HEART_RATE_VARIABILITY,
        data_types::DAILY_OXYGEN_SATURATION,
        data_types::DAILY_RESTING_HEART_RATE,
    ] {
        let points = list_daily(client, auth, data_type, range).await?;
        let rows = to_rows(
            data_type,
            &points,
            range,
            mapping::parse_daily_metrics,
            &mut summary.skipped,
        );
        summary.daily_metrics += writer.upsert_daily_metrics(&rows).await?;
    }

    let points = client
        .daily_roll_up_all(auth, data_types::STEPS, range.start, range.end)
        .await?;
    let rows: Vec<_> = to_rows(
        data_types::STEPS,
        &points,
        range,
        mapping::parse_daily_steps,
        &mut summary.skipped,
    )
    .into_iter()
    .filter(|row| !row.has_no_values())
    .collect();
    summary.daily_metrics += writer.upsert_daily_metrics(&rows).await?;

    Ok(summary)
}

/// 日次サマリ系はフィルタ付きで取得し、フィルタが 400 で拒否されたら無フィルタで取り直す。
async fn list_daily(
    client: &HealthClient,
    auth: &Authenticator,
    data_type: &str,
    range: &DateRange,
) -> Result<Vec<serde_json::Value>> {
    let filter = health::daily_filter(data_type, range);
    match client
        .list_all_data_points(auth, data_type, Some(&filter), None)
        .await
    {
        Err(Error::Api { status: 400, .. }) => {
            eprintln!(
                "[morning-collector] warn: {data_type}: filter rejected (HTTP 400); retrying without filter"
            );
            client
                .list_all_data_points(auth, data_type, None, None)
                .await
        }
        other => other,
    }
}
