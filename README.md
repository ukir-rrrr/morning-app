# morning-app

睡眠・健康データを収集・蓄積するためのリポジトリ。

- リポジトリ直下：朝に開く1画面アプリ（Next.js App Router）。下記「フロントエンド」参照
- `collector/`：Google Health API からデータを取得して Turso に蓄積する Rust 製コレクタ（[README](collector/README.md)）
- `.mcp.json`：本プロジェクトの UI 設計で使う [Doop](https://doop.design/mcp) の MCP サーバ設定です。意図して追加したもので、認証情報は含みません。

## フロントエンド

天気（Open-Meteo）・昨夜の睡眠・前日の歩行を1画面に表示します。睡眠・歩行は Turso の蓄積データをサーバー側で読みます。

```sh
npm install
TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... npm run dev
npm run build
npm run lint
```

| 変数 | 説明 |
| --- | --- |
| `TURSO_DATABASE_URL` | 読み取り先。未設定なら睡眠・歩行欄に「データベースが設定されていません」を出す（`.env` は読まない） |
| `TURSO_AUTH_TOKEN` | Turso の認証トークン |
| `APP_PASSCODE` | 合言葉。設定時のみ入力画面を出す（未設定ならゲートなし）。照合はサーバー側で行い、正解後は発行時刻とその署名を httpOnly Cookie に 30 日保存する（期限はサーバー側でも確認）。同じ IP（`x-real-ip`、なければ `x-forwarded-for` の末尾）から続けて 5 回間違えると 60 秒受け付けない |
| `APP_PASSCODE_SIGNING_KEY` | Cookie の署名鍵。未設定なら `APP_PASSCODE` を鍵に使う（ローカル開発用） |

- 出発・帰宅時刻、フォールバック地点（前橋市）、歩行の昼/夕の時間帯などの定数は `lib/config.ts` にまとめています。
- 背景・キャラ画像は `public/assets/`（`backgrounds/` `characters/` `characters-rain/`）を参照します。
- 現在地名は BigDataCloud の逆ジオコーディング（キー不要のクライアント向け API）で取得し、取れないときは「現在地」と表示します。
