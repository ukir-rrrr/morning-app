# morning-collector

Google Health API（Fitbit の後継 API, v4）から睡眠・健康データを取得し、Turso（libSQL）に蓄積する単一バイナリです。
cron / systemd timer などから定期実行する想定で、**起動 → 収集 → 終了** の 1 回実行型です。書き込みはすべて upsert のため、同じ期間を何度実行しても結果は同じ（冪等）です。

## 実行方法

```sh
cd collector
cargo build --release

# 通常実行（今日を含む直近 3 日分）
./target/release/morning-collector

# 取得日数を変える
./target/release/morning-collector --days 7

# バックフィル（指定日〜今日）
./target/release/morning-collector --from 2026-01-01
```

| 引数 | 説明 | デフォルト |
| --- | --- | --- |
| `--from YYYY-MM-DD` | バックフィル開始日。指定時は この日〜今日 を取得（`--days` より優先） | なし |
| `--days N` | 今日を含めて遡って取得する日数（1〜3650）。範囲外は引数エラー（終了コード 1） | `3` |

「今日」と範囲の判定は、実行環境のローカル時刻ではなく**利用者タイムゾーン**（環境変数 `TZ`、未設定なら `Asia/Tokyo`）で行います。UTC のサーバで動かしても、JST の当日朝に起床した分が範囲に入ります。起動時に `[morning-collector] timezone: Asia/Tokyo (TZ unset; default)` のように実効タイムゾーンをログに出します。

範囲に含めるかの判定に使う日付は次の通りです。API の civil 日付が無いポイントは、UTC の時刻を利用者タイムゾーンに変換した日付を使います。

| データ型 | 日付 |
| --- | --- |
| `sleep` | 起床日（`civilEndTime` の日付。無ければ `endTime` を `TZ` で見た日付） |
| `exercise` | 開始日（`civilStartTime` の日付。無ければ `startTime` を `TZ` で見た日付） |
| `daily-*` | API の `date` |

| データ型 | API 側のフィルタ | 補足 |
| --- | --- | --- |
| `sleep` | `sleep.interval.civil_end_time >= "開始日"` | 上端はクライアント側で判定。昼寝は別ポイントとして別行になる |
| `exercise` | なし（同形式のフィルタは 400 になる） | 全件をページングで取得し、クライアント側で日付を判定 |
| `daily-*` | `{type}.date >= "開始日"` | 400 が返ったら無フィルタで取り直す |

### 既知の制限

- `exercise` は API 側で日付を絞れないため、毎回全履歴をページングで取得します（`pageSize=25`）。ページ数の上限は 1,000（25,000 件）です。API の返却順（新しい順かどうか）を確認できていないため、対象期間より古いページでの打ち切りは入れていません。運動記録が 25,000 件を超えると、毎回の実行が終了コード 1 で失敗し続けるようになります。

不正なデータポイント（必須フィールドの欠落、数値として読めない値、終了が開始より前の区間、負の分数、範囲外の SpO2 など）は 1 件ずつ警告ログを出してスキップし、書き込みません。実行全体は止めません。

## 環境変数

設定は**環境変数からのみ**読み込みます（`.env` などのファイルは読みません）。値をリポジトリ内のファイルに置かず、シークレットマネージャやリポジトリ外のファイル（権限 600）から実行時に注入してください。

| 変数 | 必須 | 説明 |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | ○ | OAuth クライアント ID |
| `GOOGLE_CLIENT_SECRET` | ○ | OAuth クライアントシークレット |
| `GOOGLE_REFRESH_TOKEN` | ○ | 初回認可で得たリフレッシュトークン |
| `TURSO_DATABASE_URL` | ○ | 書き込み先。例: `libsql://<db>-<org>.turso.io`。ローカルファイル DB を使うときは `file:./morning-local.db` のように `file:<path>` で明示する。未設定なら設定エラー（終了コード 1）で、どこにも書き込まない。平文の `http://` / `ws://` は localhost 以外では拒否 |
| `TURSO_AUTH_TOKEN` | リモート時 ○ | Turso の認証トークン |
| `TZ` | – | 利用者タイムゾーン（IANA 名。例: `Asia/Tokyo`）。未設定なら `Asia/Tokyo`。IANA 名でない値（`JST-9` など）は設定エラー（終了コード 1） |
| `HTTPS_PROXY` / `https_proxy` / `HTTP_PROXY` / `http_proxy` / `ALL_PROXY` / `all_proxy` | – | Google API（OAuth・Health API）と Turso（リモート時）向けの HTTP プロキシ。Turso へは `http://` のプロキシに HTTP CONNECT でトンネルを張る（ループバック宛ては常に直接接続。プロキシへの TCP 接続と CONNECT 応答の受信は 30 秒でタイムアウト）。リモートの Turso を使うときに `https://` のプロキシを指定すると、Turso 接続の前に設定エラー（終了コード 1）になる。この順で最初に見つかった値を使う。未設定なら直接接続。起動時に `proxy: enabled (from HTTPS_PROXY)` のように**変数名だけ**をログに出し、URL（認証情報を含みうる）は出さない。不正な URL は設定エラー（終了コード 1） |
| `NO_PROXY` / `no_proxy` | – | プロキシを経由しないホスト（カンマ区切り） |

### TLS 証明書の検証

Google API と Turso の TLS は、組み込みの公開ルート（webpki-roots）に加えて **OS の証明書ストア**も信頼します（Turso は OS ストアのみ）。TLS を中継する出口プロキシの独自 CA が OS ストアにだけ入っている環境でも検証が通ります。OS ストア以外の CA を使うときは `SSL_CERT_FILE`（ファイル）/ `SSL_CERT_DIR`（ディレクトリ）で指定できます。

証明書ストアは保存先がリモートの Turso のとき、起動時に1回読み込みます（`file:` のローカル DB では読みません）。指定したパスが存在しない・読めない、または有効なルート証明書が1つもない場合は設定エラー（終了コード 1）になります。エラーメッセージには原因の種類（例：`NotFound`）だけを出し、パスや証明書の内容はログに出しません。

### 以前の実接続が失敗した原因

プロキシ経由でしか外に出られない実行 VM で旧コレクタが失敗した原因は、次の2つでした。

1. **Google API（reqwest）：TLS 中継プロキシの独自 CA による `UnknownIssuer`。** reqwest はプロキシ環境変数を読んでプロキシには届いていましたが、出口プロキシが TLS を中継し、OS ストアにだけある独自 CA で発行した証明書を提示していました。webpki-roots だけを信頼していた旧コレクタは `caused by: invalid peer certificate: UnknownIssuer` で失敗していました（curl は OS ストアを使うので成功）。→ OS の証明書ストアを信頼するようにして解消。
2. **Turso（libsql）：プロキシ環境変数を読まない。** libsql のリモート接続は reqwest と違ってプロキシ環境変数を読まず、常に直接接続しようとするため、直接の外向き通信ができない VM からは Turso に届きませんでした。→ libsql にカスタムコネクタを渡し、プロキシに HTTP CONNECT でトンネルを張るようにして解消。

## 書き込み先テーブル

起動時に `CREATE TABLE IF NOT EXISTS` で作成します。

| テーブル | 一意キー | 取得元データ型 |
| --- | --- | --- |
| `sleep_sessions` | `point_name` | `sleep` |
| `exercises` | `point_name` | `exercise` |
| `daily_metrics` | `date` | `daily-heart-rate-variability` / `daily-oxygen-saturation` / `daily-resting-heart-rate` / `steps`（`dataPoints:dailyRollUp` の日ごとの合計） |

`daily_metrics` は複数のデータ型から列ごとに埋まるため、upsert 時に NULL で既存値を上書きしません。`steps` は `POST /v4/users/me/dataTypes/steps/dataPoints:dailyRollUp`（`windowSizeDays=1`）の `steps.countSum` を、集計窓の開始日（`civilStartTime`）の行に入れます。1 リクエストの範囲上限（90 日）を超える期間は分割して取得します。歩数の無い日は書き込みません。必要なスコープは `exercise` と同じ `googlehealth.activity_and_fitness.readonly` です。

## 終了コード

| コード | 意味 | 運用上の対応 |
| --- | --- | --- |
| `0` | 成功 | – |
| `2` | 認証失効（トークンエンドポイントが `invalid_grant` を返した） | 通知して再認証する |
| `1` | その他の失敗（引数・設定不備、ネットワーク、`invalid_grant` 以外のトークンエラー、API エラー、DB エラーなど） | ログを確認。一時的な失敗なら次回実行で回復 |

アクセストークンは起動時に `POST https://oauth2.googleapis.com/token`（`grant_type=refresh_token`）で取得してメモリ内に保持します。API が 401 を返したら 1 回だけ取り直して再試行し、それでも 401 なら終了コード 1 です。

## トークン管理の状態遷移

OAuth 同意画面が「テスト」状態のアプリでは、リフレッシュトークンは約 7 日で失効します。失効を終了コード 2 で検知し、通知 → 再認証で復旧します。

```mermaid
stateDiagram-v2
    [*] --> 有効: 初回認可でリフレッシュトークン取得
    有効 --> 有効: 定期実行（アクセストークン更新 → 収集, 終了コード 0）
    有効 --> 失効: 約 7 日経過 / 取り消し
    失効 --> 通知: 実行が終了コード 2 で終了
    通知 --> 再認証: 利用者が認可フローを再実行
    再認証 --> 有効: 新しいリフレッシュトークンを環境変数に再設定
```

## 開発

```sh
cargo build
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt --check
```

- `tests/fixtures/` に実レスポンス形の JSON（匿名化したダミー値。睡眠の本睡眠・昼寝・不正ポイント混在ページ、HRV、SpO2、安静時心拍、運動）を置き、`tests/fixtures_parse.rs` でパース・検証・行変換を確認しています。
- `tests/proptests.rs` は文字列数値デシリアライザとポイントパースの proptest です。
- `tests/auth_refresh.rs` / `tests/collect_flow.rs` はトークンエンドポイントと Health API を wiremock で立てて、リフレッシュ・401 再試行・収集の流れを確認します。
- Health API は int64 を JSON 文字列（例: `"minutes": "217"`）で返すため、`src/health/de.rs` のデシリアライザで文字列・数値の両方を受けます。
- ローカルで動作確認するときは `TURSO_DATABASE_URL=file:./morning-local.db` を指定します（未設定では起動しません）。
