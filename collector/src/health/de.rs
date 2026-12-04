//! 数値が JSON 文字列で返るフィールド（proto3 JSON の int64 など）を受けるためのデシリアライザ。
//!
//! `"217"` / `217` / `217.0` / `"217.0"` / `null` のいずれも受け付ける。空文字は `None` として扱う。
//! 小数部のある値を整数として、`"NaN"` / `"inf"` などの非有限値を数値として受けることはない。

use serde::{de, Deserialize, Deserializer};

#[derive(Deserialize)]
#[serde(untagged)]
enum NumOrStr {
    Int(i64),
    Float(f64),
    Str(String),
}

/// 整数値として表せる f64 を i64 に変換する（小数部あり・範囲外・非有限は不可）。
fn f64_to_i64(v: f64) -> Option<i64> {
    // i64::MAX as f64 は 2^63 なので、上端は未満で比較する。
    (v.is_finite() && v.fract() == 0.0 && v >= i64::MIN as f64 && v < i64::MAX as f64)
        .then_some(v as i64)
}

impl NumOrStr {
    fn into_i64<E: de::Error>(self) -> Result<Option<i64>, E> {
        match self {
            Self::Int(v) => Ok(Some(v)),
            Self::Float(v) => f64_to_i64(v)
                .map(Some)
                .ok_or_else(|| E::custom(format!("expected integer, got {v}"))),
            Self::Str(s) => {
                let s = s.trim();
                if s.is_empty() {
                    return Ok(None);
                }
                if let Ok(v) = s.parse::<i64>() {
                    return Ok(Some(v));
                }
                s.parse::<f64>()
                    .ok()
                    .and_then(f64_to_i64)
                    .map(Some)
                    .ok_or_else(|| E::custom(format!("invalid integer string {s:?}")))
            }
        }
    }

    fn into_f64<E: de::Error>(self) -> Result<Option<f64>, E> {
        let v = match self {
            Self::Int(v) => v as f64,
            Self::Float(v) => v,
            Self::Str(s) => {
                let s = s.trim();
                if s.is_empty() {
                    return Ok(None);
                }
                s.parse::<f64>()
                    .map_err(|e| E::custom(format!("invalid number string {s:?}: {e}")))?
            }
        };
        if v.is_finite() {
            Ok(Some(v))
        } else {
            Err(E::custom(format!("expected finite number, got {v}")))
        }
    }
}

pub fn opt_i64<'de, D: Deserializer<'de>>(d: D) -> Result<Option<i64>, D::Error> {
    match Option::<NumOrStr>::deserialize(d)? {
        Some(v) => v.into_i64(),
        None => Ok(None),
    }
}

pub fn opt_f64<'de, D: Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    match Option::<NumOrStr>::deserialize(d)? {
        Some(v) => v.into_f64(),
        None => Ok(None),
    }
}

pub fn i64<'de, D: Deserializer<'de>>(d: D) -> Result<i64, D::Error> {
    opt_i64(d)?.ok_or_else(|| de::Error::custom("expected a number"))
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct T {
        #[serde(default, deserialize_with = "super::opt_i64")]
        i: Option<i64>,
        #[serde(default, deserialize_with = "super::opt_f64")]
        f: Option<f64>,
    }

    fn parse(json: &str) -> T {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn accepts_strings_numbers_and_null() {
        let t = parse(r#"{"i":"217","f":"95.5"}"#);
        assert_eq!((t.i, t.f), (Some(217), Some(95.5)));
        let t = parse(r#"{"i":217,"f":95}"#);
        assert_eq!((t.i, t.f), (Some(217), Some(95.0)));
        let t = parse(r#"{"i":null,"f":""}"#);
        assert_eq!((t.i, t.f), (None, None));
        let t = parse(r#"{}"#);
        assert_eq!((t.i, t.f), (None, None));
    }

    #[test]
    fn rejects_garbage() {
        assert!(serde_json::from_str::<T>(r#"{"i":"abc"}"#).is_err());
        assert!(serde_json::from_str::<T>(r#"{"i":1.5}"#).is_err());
        assert!(serde_json::from_str::<T>(r#"{"i":"1.5"}"#).is_err());
        assert!(serde_json::from_str::<T>(r#"{"i":1e19}"#).is_err());
        assert!(serde_json::from_str::<T>(r#"{"f":"NaN"}"#).is_err());
        assert!(serde_json::from_str::<T>(r#"{"f":"inf"}"#).is_err());
        assert!(serde_json::from_str::<T>(r#"{"f":true}"#).is_err());
    }
}
