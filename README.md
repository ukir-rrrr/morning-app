# morning-app

睡眠・健康データを収集・蓄積するためのリポジトリ。

- `collector/`：Google Health API からデータを取得して Turso に蓄積する Rust 製コレクタ（[README](collector/README.md)）
- `.mcp.json`：本プロジェクトの UI 設計で使う [Doop](https://doop.design/mcp) の MCP サーバ設定です。意図して追加したもので、認証情報は含みません。
