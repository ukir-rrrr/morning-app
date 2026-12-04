use chrono::{DateTime, Days, NaiveDate, Utc};
use chrono_tz::Tz;
use clap::Parser;

use crate::{Error, Result};

#[derive(Debug, Clone, Parser)]
#[command(name = "morning-collector", version, about)]
pub struct Cli {
    /// バックフィル開始日（YYYY-MM-DD）。指定時は この日〜今日 を取得する
    #[arg(long, value_name = "YYYY-MM-DD", value_parser = parse_date)]
    pub from: Option<NaiveDate>,

    /// 通常時に取得する日数（今日を含めて遡る日数、1〜3650）
    #[arg(long, value_name = "N", default_value_t = 3)]
    pub days: u32,
}

/// `--days` の上限（約 10 年）。
pub const MAX_DAYS: u32 = 3650;

/// 利用者タイムゾーンでの「今日」。
pub fn today_in(tz: Tz, now: DateTime<Utc>) -> NaiveDate {
    now.with_timezone(&tz).date_naive()
}

/// 取得対象の日付範囲（両端を含む、利用者タイムゾーンの日付）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DateRange {
    pub start: NaiveDate,
    pub end: NaiveDate,
}

impl DateRange {
    pub fn contains(&self, date: NaiveDate) -> bool {
        self.start <= date && date <= self.end
    }
}

impl Cli {
    pub fn date_range(&self, today: NaiveDate) -> Result<DateRange> {
        let start = match self.from {
            Some(from) => {
                if from > today {
                    return Err(Error::InvalidArgs(format!(
                        "--from {from} is in the future (today is {today})"
                    )));
                }
                from
            }
            None => {
                if !(1..=MAX_DAYS).contains(&self.days) {
                    return Err(Error::InvalidArgs(format!(
                        "--days must be between 1 and {MAX_DAYS} (got {})",
                        self.days
                    )));
                }
                today
                    .checked_sub_days(Days::new(u64::from(self.days - 1)))
                    .ok_or_else(|| {
                        Error::InvalidArgs(format!(
                            "--days {} goes before the earliest supported date",
                            self.days
                        ))
                    })?
            }
        };
        Ok(DateRange { start, end: today })
    }
}

fn parse_date(s: &str) -> std::result::Result<NaiveDate, String> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|e| format!("expected YYYY-MM-DD: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        parse_date(s).unwrap()
    }

    #[test]
    fn default_is_last_three_days() {
        let cli = Cli::try_parse_from(["morning-collector"]).unwrap();
        assert_eq!(cli.days, 3);
        let r = cli.date_range(d("2026-11-24")).unwrap();
        assert_eq!(r.start, d("2026-11-22"));
        assert_eq!(r.end, d("2026-11-24"));
        assert!(r.contains(d("2026-11-22")) && r.contains(d("2026-11-24")));
        assert!(!r.contains(d("2026-11-21")) && !r.contains(d("2026-11-25")));
    }

    #[test]
    fn from_overrides_days() {
        let cli = Cli::try_parse_from(["morning-collector", "--from", "2026-10-01", "--days", "7"])
            .unwrap();
        let r = cli.date_range(d("2026-11-24")).unwrap();
        assert_eq!(r.start, d("2026-10-01"));
    }

    #[test]
    fn rejects_invalid_input() {
        assert!(Cli::try_parse_from(["morning-collector", "--from", "2026/10/01"]).is_err());
        let cli = Cli::try_parse_from(["morning-collector", "--days", "0"]).unwrap();
        assert!(cli.date_range(d("2026-11-24")).is_err());
        let cli = Cli::try_parse_from(["morning-collector", "--from", "2026-12-01"]).unwrap();
        assert!(cli.date_range(d("2026-11-24")).is_err());
        assert!(Cli::try_parse_from(["morning-collector", "--days", "4294967296"]).is_err());
    }

    fn days(n: &str) -> Cli {
        Cli::try_parse_from(["morning-collector", "--days", n]).unwrap()
    }

    #[test]
    fn days_upper_bound() {
        let today = d("2026-11-24");
        let r = days("3650").date_range(today).unwrap();
        assert_eq!(r.start, d("2016-11-27"));
        assert_eq!((r.end - r.start).num_days(), 3649);
        let r = days("1").date_range(today).unwrap();
        assert_eq!((r.start, r.end), (today, today));

        for n in ["3651", "4294967295"] {
            let err = days(n).date_range(today).unwrap_err();
            assert_eq!(err.exit_code(), crate::EXIT_FAILURE);
            assert!(err.to_string().contains("--days"));
        }
    }

    #[test]
    fn days_underflow_is_an_error_not_a_panic() {
        let err = days("2").date_range(NaiveDate::MIN).unwrap_err();
        assert_eq!(err.exit_code(), crate::EXIT_FAILURE);
        let r = days("1").date_range(NaiveDate::MIN).unwrap();
        assert_eq!(r.start, NaiveDate::MIN);
        let near_min = NaiveDate::MIN + Days::new(3648);
        assert!(days("3650").date_range(near_min).is_err());
        assert!(days("3649").date_range(near_min).is_ok());
    }

    #[test]
    fn today_follows_user_timezone() {
        use chrono::TimeZone;
        // 2026-11-23 22:30 UTC = 2026-11-24 07:30 JST（UTC サーバで朝に実行）
        let now = Utc.with_ymd_and_hms(2026, 11, 23, 22, 30, 0).unwrap();
        assert_eq!(today_in(chrono_tz::Asia::Tokyo, now), d("2026-11-24"));
        assert_eq!(today_in(chrono_tz::UTC, now), d("2026-11-23"));
        assert_eq!(
            today_in(chrono_tz::America::Los_Angeles, now),
            d("2026-11-23")
        );
        let cli = Cli::try_parse_from(["morning-collector"]).unwrap();
        let r = cli
            .date_range(today_in(chrono_tz::Asia::Tokyo, now))
            .unwrap();
        assert!(r.contains(d("2026-11-24")));
    }
}
