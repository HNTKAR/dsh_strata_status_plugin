# @local/strata-status

ローカルの Strata 推論エンジン用の、色付きのライブ状態バッジ。

## 表示

チャットボックスの下、コンテキスト使用量メーターがすでにあるドック行に、メーターの**右**へバッジが表示されます: 色付きのドットと 1 語のラベル —

| 状態 | 意味 | 色トークン |
| --- | --- | --- |
| Idle | サーバーは稼働中、なにも実行していない | `--dsw-alias-state-idle-primary` |
| Reading | 新しいプリフィル（読み込み）中 | `--dsw-alias-brand-primary` |
| Generating | トークンをデコード中 | `--dsw-alias-state-success-primary` |
| Queued | リクエストが待機中、実行中はない | `--dsw-alias-state-warn-primary` |
| Error | プローブ失敗（サーバー停止、ユニット停止、誤ったキー） | `--dsw-alias-state-error-primary` |

Reading / Generating のときはドットがパルスします。ツールチップにはエンジンのフェーズ、キューの深さ、生成済み/最大トークン数、デコード速度（tok/s）、読み込み進捗、コンテキスト容量付きのモデル名が載ります。

## 仕組み

- **Host 側**（`index.js`）は一定間隔で `baseUrl + statusPath`（既定 `http://127.0.0.1:8080/metrics`）をプローブし、折りたたみ済みのスナップショットを `GET /api/strata-status/snapshot` で提供します。API キーは資格情報参照（`apiKeyEnv`、既定 `STRATA_API_KEY`）として解決されます — DSH の資格情報ストア、次に Host プロセスの環境変数の順で、strata モデルプロバイダの `apiKeyEnv` が指すのと同じ参照です。行の `apiKey` がこれを上書きします。
- 最後のページポーリングから `idleTimeoutMs` 経過するとプローブを停止し、次のポーリングで再開します。
- **Client 側**（`client.js`）はそのルートをポーリングし、`conversation.composer.dock` を描画します。flex の `order: 10` により、バッジは Host の ContextMeter の後に置かれます。

## 設定（行の `config`）

| キー | 既定値 | 目的 |
| --- | --- | --- |
| `baseUrl` | `http://127.0.0.1:8080` | Strata の HTTP オリジン |
| `statusPath` | `/metrics` | `live` ブロックを持つエンドポイント |
| `apiKeyEnv` | `STRATA_API_KEY` | API キーの解決に使う資格情報参照 |
| `apiKey` | `''` | リテラルのキー。`apiKeyEnv` より優先 |
| `pollIntervalMs` | `1200` | プローブの間隔。バッジの更新間にもなる |
| `probeTimeoutMs` | `2500` | 1 回のプローブのタイムアウト |
| `idleTimeoutMs` | `90000` | ポーリングしなくなったときのプローブ停止。`0` = 常時 |

Host は `strataStatus` Host サービス（`snapshot()` / `status()`）経由でもスナップショットを読めます。