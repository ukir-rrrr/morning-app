//! Google Health API から睡眠・健康データを取得し、Turso (libSQL) に冪等に書き込む。

pub mod auth;
pub mod cli;
pub mod collect;
pub mod config;
pub mod db;
pub mod error;
pub mod health;
pub mod http;
pub mod mapping;

pub use error::{Error, Result, EXIT_AUTH_EXPIRED, EXIT_FAILURE, EXIT_OK};

/// 起動 → 収集 → 終了 の 1 回分を実行する。
pub async fn run(cli: cli::Cli) -> Result<()> {
    let config = config::Config::from_env()?;
    eprintln!(
        "[morning-collector] timezone: {} ({})",
        config.timezone,
        if config.timezone_from_env {
            "from TZ"
        } else {
            "TZ unset; default"
        }
    );
    eprintln!(
        "[morning-collector] proxy: {}",
        http::describe_proxy(config.proxy.as_ref())
    );
    // Turso 用。ローカル DB では TLS を使わないため OS の証明書ストアを読まない。
    let tls_roots = match config.database {
        config::DatabaseTarget::Remote { .. } => http::tunnel::TlsRoots::native()?,
        config::DatabaseTarget::Local { .. } => http::tunnel::TlsRoots::empty(),
    };
    let today = cli::today_in(config.timezone, chrono::Utc::now());
    let range = cli.date_range(today)?;

    // 認証失効（終了コード 2）を DB 接続より先に検出する。
    let auth = auth::Authenticator::new(config.google_credentials()?, config.proxy.as_ref())?;
    auth.access_token().await?;

    let writer = db::Writer::connect(&config.database, config.proxy.as_ref(), &tls_roots).await?;
    writer.migrate().await?;

    let client = health::HealthClient::new(health::DEFAULT_BASE_URL, config.proxy.as_ref())?;
    let summary = collect::collect(&client, &auth, &writer, &range, config.timezone).await?;
    eprintln!(
        "[morning-collector] done {}..={}: sleep={} exercises={} daily={} skipped={}",
        range.start,
        range.end,
        summary.sleep_sessions,
        summary.exercises,
        summary.daily_metrics,
        summary.skipped
    );
    Ok(())
}
