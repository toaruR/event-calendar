---
type: spec
---

# 指定地域イベントカレンダー収集・生成システム 設計仕様書

## §1 課題背景と目的

本システム（Regional Event Calendar System, `recs`）は、指定地域（都道府県・市区町村識別子）のイベント情報をウェブ上の情報収集先（HTML, RSS/Atom, iCalendar `.ics`, JSON API）から定期的に自動収集し、重複排除・日時正規化を経てイベントカレンダー（RFC 5545 `.ics` およびJSON）を生成する。同一コアエンジン（`RecsEngine`）上に **(1) CLI（`recs` コマンド）** および **(2) 専用Web GUI（内蔵HTTPサーバ `http://127.0.0.1:18420`）** の2系統インタフェースを提供し、情報収集先（`Source`）を再起動なしで動的追加・更新・削除できる（SQLite WALモードおよび `busyTimeoutMs` によるCLI/GUI同時アクセス制御・次回Tick即時反映）。

---

## §2 規範定数・既定値一覧（Single Source of Truth）

全設定値・閾値は本表および `RecsOptions` 型（§3.1）で唯一無二に定義される。

| 設定名 (`RecsOptions` フィールド) | 既定値 | 型 | 単位 | 決定理由（根拠） |
|---|---|---|---|---|
| `dbPath` | `"./data/recs.sqlite"` | `string` | パス | 単一ファイルでWAL並行読み書きとトランザクションを保証するため |
| `busyTimeoutMs` | `5000` | `number` | ミリ秒 | CLIと専用GUIの同時書き込み競合時にSQLiteロック待機で失敗を防ぐため |
| `defaultRegion` | `"tokyo-chiyoda"` | `string` | 地域識別子 | 未指定時のフォールバック対象地域を明確化するため |
| `defaultTimezone` | `"Asia/Tokyo"` | `string` | IANA TZ | タイムゾーン省略時の日時解釈基準を統一するため |
| `schedulerTickMs` | `60000` | `number` | ミリ秒 | 1分周期の起床で `nextFetchAtMs` 到来を過不足なく判定するため |
| `defaultPollIntervalSec` | `3600` | `number` | 秒 | 地域イベント更新頻度（1時間）と相手先サーバ負荷の均衡点 |
| `minPollIntervalSec` | `300` | `number` | 秒 | 動的更新時の短周期設定ミスによる対象サーバDoS化を防ぐため（最短5分） |
| `maxPollIntervalSec` | `604800` | `number` | 秒 | 7日間超の長周期設定ミスによる情報陳腐化を防ぐため |
| `maxSources` | `200` | `number` | 件 | 単一インスタンスの巡回スループットとSQLite管理上限を守るため |
| `maxEventsCapacity` | `10000` | `number` | 件 | カレンダー出力と索引の応答時間を保証する保持イベント数上限 |
| `defaultQueryLimit` | `100` | `number` | 件 | クエリ未指定時の標準返却件数を適度に保つため |
| `maxQueryLimit` | `500` | `number` | 件 | 単一クエリでの大量取得によるメモリ圧迫を防ぐ最大件数 |
| `fetchTimeoutMs` | `10000` | `number` | ミリ秒 | 応答遅延サイトによるワーカー占有を10秒で遮断するため |
| `maxResponseBytes` | `5242880` | `number` | バイト | 巨大ファイル誤取得によるOOMを防ぐ上限（5 MiB = 5,242,880 bytes） |
| `rateLimitWindowMs` | `60000` | `number` | ミリ秒 | ホスト別スライディングウィンドウレート制限の基準窓長（60秒） |
| `rateLimitMaxPerHost` | `6` | `number` | リクエスト数 | 同一ホスト60秒あたり最大6リクエストに抑え負荷集中を防ぐため |
| `backoffBaseSec` | `60` | `number` | 秒 | 取得失敗時の指数バックオフ初期待機時間（60秒） |
| `backoffMaxSec` | `21600` | `number` | 秒 | 指数バックオフ上限待機時間（6時間 = 21,600秒） |
| `circuitBreakerThreshold` | `5` | `number` | 回 | 連続5回失敗で `SUSPENDED` へ遷移させ無駄な通信を遮断するため |
| `dedupTitleSimilarityThreshold` | `0.85` | `number` | 比率 (0.0–1.0) | 同一地域・同一開始時刻でDice係数0.85以上を同一イベントと統合するため |
| `guiBindHost` | `"127.0.0.1"` | `string` | IPアドレス | ローカルループバックに限定し外部からの不正操作を防ぐため |
| `guiPort` | `18420` | `number` | ポート番号 | 主要開発ポート（3000, 8080等）との衝突を避ける専用ポート |

---

## §3 外部インタフェース・データスキーマ完全定義

### §3.1 コアTypeScript型定義と公開APIシグネチャ

全公開APIメソッドは非同期（`Promise<T>`）で統一される。

```typescript
export interface RecsOptions {
  dbPath: string;
  busyTimeoutMs: number;
  defaultRegion: string;
  defaultTimezone: string;
  schedulerTickMs: number;
  defaultPollIntervalSec: number;
  minPollIntervalSec: number;
  maxPollIntervalSec: number;
  maxSources: number;
  maxEventsCapacity: number;
  defaultQueryLimit: number;
  maxQueryLimit: number;
  fetchTimeoutMs: number;
  maxResponseBytes: number;
  rateLimitWindowMs: number;
  rateLimitMaxPerHost: number;
  backoffBaseSec: number;
  backoffMaxSec: number;
  circuitBreakerThreshold: number;
  dedupTitleSimilarityThreshold: number;
  guiBindHost: string;
  guiPort: number;
}

export type SourceFormat = "html" | "rss" | "ics" | "json";
export type SourceStatus = "ACTIVE" | "BACKOFF" | "SUSPENDED" | "DISABLED";

export interface ExtractionRule {
  itemSelector?: string;
  titleSelector?: string;
  startAtSelector?: string;
  endAtSelector?: string;
  locationSelector?: string;
  urlSelector?: string;
  timezone: string; // defaults to RecsOptions.defaultTimezone ("Asia/Tokyo")
}

export interface SourceRecord {
  sourceId: string;           // ^src_[a-z0-9]{12}$
  name: string;               // 1..120 chars
  url: string;                // https?:// (public IP only)
  region: string;             // ^[a-z0-9-]{1,64}$
  format: SourceFormat;
  pollIntervalSec: number;    // minPollIntervalSec..maxPollIntervalSec
  extractionRule: ExtractionRule;
  status: SourceStatus;
  consecutiveFailures: number;
  lastFetchedAtMs: number | null;
  nextFetchAtMs: number;
  etag: string | null;
  lastModified: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CalendarEvent {
  eventId: string;            // ^evt_[a-f0-9]{24}$
  sourceId: string;
  region: string;
  title: string;              // 1..200 chars
  normalizedTitle: string;
  startAtMs: number;          // UTC epoch ms
  endAtMs: number;            // UTC epoch ms (startAtMs <= endAtMs)
  location: string;           // 0..200 chars
  canonicalUrl: string;
  description: string;        // 0..2000 chars
  fingerprint: string;        // sha256 hex64
  updatedAtMs: number;
}

export interface UpsertSourceInput {
  sourceId?: string;
  name: string;
  url: string;
  region: string;
  format: SourceFormat;
  pollIntervalSec?: number;
  extractionRule?: Partial<ExtractionRule>;
  enabled?: boolean;
}

export interface QueryEventsInput {
  region?: string;
  fromMs: number;
  toMs: number;
  keyword?: string;
  limit?: number;             // 1..maxQueryLimit (500), default defaultQueryLimit (100)
  exportFormat?: "json" | "ics";
}

export interface CollectResult {
  sourceId: string;
  status: SourceStatus;
  fetchedAtMs: number;
  insertedCount: number;
  updatedCount: number;
  dedupMergedCount: number;
  evictedCount: number;
  nextFetchAtMs: number;
  retryAfterMs?: number;
  errorCode?: RecsErrorCode;
}

export type RecsErrorCode =
  | "E_INVALID_INPUT"
  | "E_INVALID_URL"
  | "E_SSRF_BLOCKED"
  | "E_SOURCE_NOT_FOUND"
  | "E_SOURCE_LIMIT_REACHED"
  | "E_RATE_LIMITED"
  | "E_FETCH_TIMEOUT"
  | "E_RESPONSE_TOO_LARGE"
  | "E_PARSE_FAILED"
  | "E_CAPACITY_EXCEEDED";

export interface RecsEngine {
  upsertSource(input: UpsertSourceInput, nowMs: number): Promise<SourceRecord>;
  removeSource(sourceId: string): Promise<{ deleted: boolean; removedEvents: number }>;
  listSources(region?: string): Promise<{ sources: SourceRecord[] }>;
  collectDueSources(nowMs: number): Promise<{ results: CollectResult[] }>;
  collectSourceById(sourceId: string, nowMs: number, force?: boolean): Promise<CollectResult>;
  queryEvents(input: QueryEventsInput): Promise<{ events: CalendarEvent[]; icsText?: string }>;
  startGuiServer(host?: string, port?: number): Promise<{ url: string; close: () => Promise<void> }>;
}
```

### §3.2 JSON Schema（CLI・専用GUI HTTP API共通バリデーション）

#### (1) `source_upsert`
- **入力 JSON Schema**:
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "required": ["name", "url", "region", "format"],
  "properties": {
    "sourceId": { "type": "string", "pattern": "^src_[a-z0-9]{12}$" },
    "name": { "type": "string", "minLength": 1, "maxLength": 120 },
    "url": { "type": "string", "format": "uri", "pattern": "^https?://" },
    "region": { "type": "string", "pattern": "^[a-z0-9-]{1,64}$" },
    "format": { "type": "string", "enum": ["html", "rss", "ics", "json"] },
    "pollIntervalSec": { "type": "integer", "minimum": 300, "maximum": 604800 },
    "enabled": { "type": "boolean" },
    "extractionRule": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "itemSelector": { "type": "string", "maxLength": 200 },
        "titleSelector": { "type": "string", "maxLength": 200 },
        "startAtSelector": { "type": "string", "maxLength": 200 },
        "endAtSelector": { "type": "string", "maxLength": 200 },
        "locationSelector": { "type": "string", "maxLength": 200 },
        "urlSelector": { "type": "string", "maxLength": 200 },
        "timezone": { "type": "string", "default": "Asia/Tokyo" }
      }
    }
  }
}
```
- **出力スキーマ**: `SourceRecord` オブジェクト（§3.1）。
- **エラー条件**: `http(s)://` 以外は `E_INVALID_URL` (HTTP 400 / CLI exit 2)。DNS解決先またはホストがループバック・プライベート・リンクローカルIP（`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`）は `E_SSRF_BLOCKED` (HTTP 403 / exit 3)。`pollIntervalSec` 範囲外は `E_INVALID_INPUT` (HTTP 400 / exit 2)。新規追加時 `maxSources` (200) 到達済みは `E_SOURCE_LIMIT_REACHED` (HTTP 409 / exit 4)。指定 `sourceId` 未存在時は `E_SOURCE_NOT_FOUND` (HTTP 404 / exit 5)。

#### (2) `source_delete`
- **入力 JSON Schema**:
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "required": ["sourceId"],
  "properties": {
    "sourceId": { "type": "string", "pattern": "^src_[a-z0-9]{12}$" }
  }
}
```
- **出力スキーマ**: `{ "deleted": true, "removedEvents": <integer> }`
- **エラー条件**: 形式不正は `E_INVALID_INPUT` (HTTP 400 / exit 2)、対象 `sourceId` 未存在時は `E_SOURCE_NOT_FOUND` (HTTP 404 / exit 5)。

#### (3) `source_list`
- **入力 JSON Schema**:
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "region": { "type": "string", "pattern": "^[a-z0-9-]{1,64}$" }
  }
}
```
- **出力スキーマ**: `{ "sources": [ SourceRecord ] }`
- **エラー条件**: `region` パターン不正時は `E_INVALID_INPUT` (HTTP 400 / exit 2)。

#### (4) `source_collect`
- **入力 JSON Schema**:
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "sourceId": { "type": "string", "pattern": "^src_[a-z0-9]{12}$" },
    "force": { "type": "boolean", "default": false }
  }
}
```
- **出力スキーマ**: `{ "results": [ CollectResult ] }`
- **エラー条件**: 未存在 `sourceId` は `E_SOURCE_NOT_FOUND` (HTTP 404 / exit 5)、HTTP接続直前のDNS再解決でプライベートIP検出時は `E_SSRF_BLOCKED` (HTTP 403 / exit 3)、レート制限超過時は `E_RATE_LIMITED` (`retryAfterMs` 付与, HTTP 429 / exit 6)、10,000ms超過は `E_FETCH_TIMEOUT` (HTTP 504 / exit 7)、5,242,880 bytes超過は `E_RESPONSE_TOO_LARGE` (HTTP 502 / exit 8)、日時・構造解析失敗は `E_PARSE_FAILED` (HTTP 422 / exit 9)、容量退避不可時は `E_CAPACITY_EXCEEDED` (HTTP 507 / exit 10)。

#### (5) `calendar_query`
- **入力 JSON Schema**:
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "required": ["fromMs", "toMs"],
  "properties": {
    "region": { "type": "string", "pattern": "^[a-z0-9-]{1,64}$" },
    "fromMs": { "type": "integer", "minimum": 0 },
    "toMs": { "type": "integer", "minimum": 0 },
    "keyword": { "type": "string", "maxLength": 100 },
    "limit": { "type": "integer", "minimum": 1, "maximum": 500, "default": 100 },
    "exportFormat": { "type": "string", "enum": ["json", "ics"], "default": "json" }
  }
}
```
- **出力スキーマ**: `{ "events": [ CalendarEvent ], "icsText": "BEGIN:VCALENDAR\r\n..." }`
- **エラー条件**: `fromMs > toMs` または `limit` 範囲外は `E_INVALID_INPUT` (HTTP 400 / exit 2)。

### §3.3 2系統のインタフェースマッピング（CLI / 専用GUI）

| 操作識別子 | コアメソッド (`RecsEngine`) | CLIサブコマンド (`recs`) | 専用GUI HTTP API (`http://127.0.0.1:18420`) |
|---|---|---|---|
| `source_upsert` | `upsertSource` | `recs source upsert --json '<payload>'` | `POST /api/sources` |
| `source_delete` | `removeSource` | `recs source delete --id <sourceId>` | `DELETE /api/sources/:sourceId` |
| `source_list` | `listSources` | `recs source list [--region <region>]` | `GET /api/sources?region=<region>` |
| `source_collect` | `collectDueSources` / `collectSourceById` | `recs collect [--id <sourceId>] [--force]` | `POST /api/collect` |
| `calendar_query` | `queryEvents` | `recs calendar query --from <ms> --to <ms> [--region <r>] [--format json\|ics]` | `GET /api/events?region=<r>&fromMs=<n>&toMs=<n>&exportFormat=json\|ics` |
| `gui_serve` | `startGuiServer` | `recs gui [--host 127.0.0.1] [--port 18420]` | `GET /` (カレンダー表示・収集先動的編集Web UI配信) |

---

## §4 アルゴリズミック仕様・数式・状態遷移・計算量

### §4.1 情報収集先（Source）の状態機械と指数バックオフ計算式（数式1）

各 `SourceRecord` は `ACTIVE`, `BACKOFF`, `SUSPENDED`, `DISABLED` の4状態を持つ。時刻 $t_{\text{now}}$ における状態遷移と `nextFetchAtMs` は次式で定まる：
1. **取得成功時（HTTP 200 / 304）**: $f' = 0,\; \text{status}' = \text{ACTIVE},\; \text{nextFetchAtMs} = t_{\text{now}} + \text{pollIntervalSec} \times 1000$
2. **取得失敗時**: $f' = f + 1$
   - $f' \ge \text{circuitBreakerThreshold}$ ($5$): $\text{status}' = \text{SUSPENDED},\; \text{nextFetchAtMs} = 9007199254740991$ (`Number.MAX_SAFE_INTEGER`)
   - $1 \le f' < 5$: $\text{status}' = \text{BACKOFF},\; \Delta_{\text{backoff}}(f') = \min(\text{backoffMaxSec},\; \text{backoffBaseSec} \times 2^{f'-1}),\; \text{nextFetchAtMs} = t_{\text{now}} + \Delta_{\text{backoff}}(f') \times 1000$
3. **動的更新（`upsertSource`）時の再計算（式1c）**: `enabled === false` なら `status = DISABLED`。それ以外は $f'=0, \text{status}'=\text{ACTIVE}$ とし、既存 `lastFetchedAtMs` ($t_{\text{last}}$) が非nullなら $\text{nextFetchAtMs} = \max(t_{\text{now}}, t_{\text{last}} + P_{\text{new}} \times 1000)$、nullなら $\text{nextFetchAtMs} = t_{\text{now}}$。

### §4.2 ドメイン単位のスライディングウィンドウ・レート制限（数式2）

窓長 $W = \text{rateLimitWindowMs} = 60000\text{ ms}$、上限 $L = \text{rateLimitMaxPerHost} = 6$。現在窓 $w_{\text{cur}} = \lfloor t_{\text{now}} / W \rfloor$、窓開始 $t_{\text{winStart}} = w_{\text{cur}} W$、窓内経過比率 $r = (t_{\text{now}} - t_{\text{winStart}}) / W \in [0, 1)$ とし、前窓数 $C_{\text{prev}}$、現在窓数 $C_{\text{cur}}$ から有効重み $E(t_{\text{now}})$ を計算する（窓が1つ進んだら $C_{\text{prev}} \leftarrow C_{\text{cur}}, C_{\text{cur}} \leftarrow 0$、2つ以上進んだら両方 $0$ にスライドする）：
$$E(t_{\text{now}}) = C_{\text{prev}} \times (1 - r) + C_{\text{cur}}$$
- $E(t_{\text{now}}) + 1 \le L$: **ALLOW**（$C_{\text{cur}} \leftarrow C_{\text{cur}} + 1$）。
- $E(t_{\text{now}}) + 1 > L$: **REJECT（`E_RATE_LIMITED`）**。待機時間 $\text{retryAfterMs}$ は：
  - **(式2a: $C_{\text{cur}} < L \land C_{\text{prev}} > 0$)**: $r_{\text{target}} = 1 - \dfrac{L - 1 - C_{\text{cur}}}{C_{\text{prev}}},\quad \text{retryAfterMs} = \left\lceil r_{\text{target}} W - (t_{\text{now}} - t_{\text{winStart}}) \right\rceil$
  - **(式2b: $C_{\text{cur}} \ge L$)**: $\text{retryAfterMs} = (W - (t_{\text{now}} - t_{\text{winStart}})) + \left\lceil \left(1 - \dfrac{L - 1}{C_{\text{cur}}}\right) W \right\rceil$

### §4.3 イベント重複排除とBigram Dice類似度（数式3）

1. **完全一致**: $\text{fingerprint} = \text{SHA256}(\text{region} + \text{"|"} + \text{String}(\text{startAtMs}) + \text{"|"} + \text{normalizedTitle})$ が一致すれば既存レコードを上書き更新する。
2. **ファジー重複排除**: 同一 `(region, startAtMs)` バケット内の既存イベントに対し、正規化タイトル $A, B$ のユニーク隣接2文字集合 $G(A), G(B)$ のSorensen-Dice係数を計算する：
   $$\text{Dice}(A, B) = \frac{2 \times |G(A) \cap G(B)|}{|G(A)| + |G(B)|} \quad (|A| \ge 2 \land |B| \ge 2;\; \text{2文字未満は完全一致時 } 1.0 \text{ 他 } 0.0)$$
   $\text{Dice}(A, B) \ge \text{dedupTitleSimilarityThreshold}$ ($0.85$) のとき同一イベントとして既存レコードへマージ更新する。

### §4.4 イベント保持上限（`maxEventsCapacity`）到達時の退避ポリシー分岐順序

新規イベント投入時は以下の**4段階排他分岐（Policy Trace）**を順に評価する：
1. **Step 1（重複マージ優先）**: 同一 `fingerprint` または $\text{Dice} \ge 0.85$ の既存イベントが存在する場合は総数が増えないため無条件に **UPDATE（マージ）**。
2. **Step 2（容量余裕あり）**: 保持総数 $N < \text{maxEventsCapacity}$ ($10000$) なら退避なしで **INSERT**。
3. **Step 3（終了済み過去イベントのFIFO退避）**: $N \ge 10000$ かつ `endAtMs < nowMs` の過去イベントが存在する場合、最小 `endAtMs` の過去イベント1件を削除（Evict）して **INSERT**（`evictedCount += 1`）。
4. **Step 4（全件未来イベント時の最遠端比較）**: $N \ge 10000$ かつ過去イベントが0件の場合：
   - 新規が過去イベント（`newEvent.endAtMs < nowMs`）なら **REJECT（`E_CAPACITY_EXCEEDED`）**。
   - 新規が未来イベント（`newEvent.endAtMs >= nowMs`）なら、DB内の最大 `startAtMs` を持つ最遠未来イベント $e_{\max}$ と比較し、`newEvent.startAtMs < e_max.startAtMs` なら $e_{\max}$ を削除して **INSERT**、それ以外は **REJECT（`E_CAPACITY_EXCEEDED`）**。

### §4.5 データ構造と最悪計算量（Complexity Trace）

$S \le 200$（Source数）、$N \le 10000$（Event数）、$K \le 50$（同一 `(region, startAtMs)` バケット内件数）、$L_{\text{title}} \le 200$（タイトル長）とする。

| 操作 | 採用データ構造・SQLiteインデックス | 最悪計算量 | 導出根拠（実操作トレース） |
|---|---|---|---|
| `collectDueSources` | B-Tree `idx_sources_status_next(status, nextFetchAtMs)` | $\mathcal{O}(\log S + M)$ | `status IN ('ACTIVE','BACKOFF') AND nextFetchAtMs <= nowMs` の範囲走査（該当 $M$ 件） |
| `checkRateLimit` | `Map<string, WindowState>`（ホスト名ハッシュ表） | $\mathcal{O}(1)$ | O(1) Map参照と固定個数の算術演算のみ |
| `upsertEvent` | 1) `idx_events_fingerprint(fingerprint)` UNIQUE B-Tree<br>2) `idx_events_region_start(region, startAtMs)` B-Tree<br>3) `idx_events_end(endAtMs)` B-Tree<br>4) `idx_events_start(startAtMs)` B-Tree | $\mathcal{O}(\log N + K \cdot L_{\text{title}})$ | 1) Fingerprint検索 $\mathcal{O}(\log N)$<br>2) バケット候補 $K$ 件のBigram生成・積集合計算 $\mathcal{O}(K \cdot L_{\text{title}})$<br>3) Step 3最小 `endAtMs` 取得（`idx_events_end`）および Step 4最大 `startAtMs` 取得（`idx_events_start`）と削除・挿入に $\mathcal{O}(\log N)$ |
| `queryEvents` | B-Tree `idx_events_region_start(region, startAtMs)` | $\mathcal{O}(\log N + R)$ | 指定地域の期間開始点探索 $\mathcal{O}(\log N)$ + 返却 $R \le 500$ 件の順次走査 |

---

## §5 具体値による検算・往復チェック（Numeric Roundtrip & Traces）

### §5.1 数式1（指数バックオフ・動的周期更新・状態遷移）の検算と往復チェック
$t_0 = 1700000000000\text{ ms}$, `pollIntervalSec` $= 3600$, `backoffBaseSec` $= 60$, `backoffMaxSec` $= 21600$, `circuitBreakerThreshold` $= 5$：
- **ケース1 ($f'=1$ 失敗)**: $\Delta_{\text{backoff}}(1) = 60\text{ s} \implies \text{nextFetchAtMs} = 1700000060000$ (`BACKOFF`)。
- **ケース2 ($f'=4$, 遮断直前境界)**: $\Delta_{\text{backoff}}(4) = 60 \times 2^3 = 480\text{ s} \implies \text{nextFetchAtMs} = t_{\text{now}} + 480000$ (`BACKOFF`)。
- **ケース3 ($f'=5$, 遮断境界)**: $f'=5 \ge 5 \implies \text{status}' = \text{SUSPENDED},\; \text{nextFetchAtMs} = 9007199254740991$。
- **ケース4（式1c: 動的周期更新の再計算）**: $t_{\text{last}} = 1700000000000$ で取得済みのSourceに対し、$t_{\text{now}} = 1700000600000$ で $P_{\text{new}} = 1800\text{ s}$ に更新すると $\text{nextFetchAtMs} = \max(1700000600000, 1700000000000 + 1800000) = 1700001800000$（`AT-01` と一致）。さらに $t_{\text{now}} = 1700002000000$ で $P_{\text{new}} = 1800\text{ s}$ に更新した場合は $\max(1700002000000, 1700001800000) = 1700002000000$（即時収集対象）。
- **往復チェック**: ケース1の待機後 $t = 1700000059999$ では `collectDueSources(t)` 抽出は `0` 件、返却待機時間 $60000\text{ ms}$ 経過後の $t = 1700000060000$ で1件抽出・許可され、成功時に $f'=0, \text{status}'=\text{ACTIVE}, \text{nextFetchAtMs} = 1700003660000$ へ復帰する。

### §5.2 数式2（スライディングウィンドウ・レート制限）の検算と窓スライド往復チェック
$W = 60000\text{ ms}, L = 6$。
- **ケースA（式2a: 窓スライド後の按分減衰と往復チェック）**:
  前窓 $w=0: [0, 60000)$ で4件リクエスト済み（$C_0 = 4$）。現在窓 $w=1: [60000, 120000)$ の $t_{\text{now}} = 75000$ で内部状態が $C_{\text{prev}} = 4, C_{\text{cur}} = 0$ へスライド。$r = 15000/60000 = 0.25$, 前窓寄与 $4 \times 0.75 = 3.0$。
  - $t=75000$ の1〜3回目：$E+1 = 4.0, 5.0, 6.0 \le 6 \implies$ **ALLOW** ($C_{\text{cur}} = 3$)。
  - $t=75000$ の4回目：$E+1 = 7.0 > 6 \implies$ **REJECT (`E_RATE_LIMITED`)**。式2aより $r_{\text{target}} = 1 - (6 - 1 - 3)/4 = 0.5$、$\text{retryAfterMs} = \lceil 0.5 \times 60000 - 15000 \rceil = 15000\text{ ms}$。
  - **往復チェック**: $t' = 89999$ では $E = 4(1 - 29999/60000) + 3 = 5.000066... \implies E+1 > 6$ で **REJECT**。ちょうど $15000\text{ ms}$ 進めた $t'' = 90000$ では $r = 0.5, E = 5.0 \implies E+1 = 6.0 \le 6$ で **ALLOW** ($C_{\text{cur}} = 4$)。
- **ケースB（式2b: 現在窓単独で上限 $C_{\text{cur}} \ge L$ 到達時の検算と往復チェック）**:
  前窓 $C_{\text{prev}} = 0$、現在窓 $w=2: [120000, 180000)$ の $t_{\text{now}} = 150000$（経過 $30000\text{ ms}$）に6回実行し $C_{\text{cur}} = 6$ 到達後、同刻7回目を試行：$E + 1 = 7 > 6 \implies$ **REJECT (`E_RATE_LIMITED`)**。
  式2bより $\text{retryAfterMs} = (60000 - 30000) + \lceil (1 - 5/6) \times 60000 \rceil = 40000\text{ ms}$。
  - **往復チェック**: $t = 189999$（次窓 $w=3$ へスライドし $C_{\text{prev}}=6, C_{\text{cur}}=0$、経過 $9999\text{ ms}$）では $E = 6(1 - 9999/60000) = 5.0001 \implies E+1 > 6$ で **REJECT**。ちょうど $40000\text{ ms}$ 進めた $t = 190000$（経過 $10000\text{ ms}, r = 1/6$）では $E = 6(5/6) = 5.0 \implies E+1 = 6.0 \le 6$ で **ALLOW**。

### §5.3 数式3（Bigram Dice類似度）の境界値検算
閾値 `dedupTitleSimilarityThreshold` $= 0.85$。
- **ケース1（表記揺れ同一イベント）**: $A = \text{"千代田区納涼まつり2026"}$ ($|A|=13, |G(A)|=12$)、$B = \text{"千代田区納涼まつり2026年"}$ ($|B|=14, |G(B)|=13, |G(A) \cap G(B)| = 12$)。$\text{Dice}(A, B) = 24 / 25 = 0.960 \ge 0.85 \implies$ **重複マージ**。
- **ケース2（別イベント境界下）**: $A = \text{"千代田区納涼まつり2026"}$ ($|G(A)|=12$) と $C = \text{"千代田区音楽フェス2026"}$ ($|C|=13, |G(C)|=12$, 共通Bigram $6$ 個)。$\text{Dice}(A, C) = 12 / 24 = 0.500 < 0.85 \implies$ **新規登録**。

---

## §6 失敗モードと対応機構（1対1マッピング）

| 失敗モードID | 失敗モードの内容 | 対応する防御機構（1対1） | 動作規定 |
|---|---|---|---|
| `FM-01` | 不正URLスキームや内部IP指定、または登録後のDNS RebindingによるSSRF脆弱性 | URLスキーム検証 + 登録時（`upsertSource`）およびHTTP接続直前（`collect`）の2段階DNS解決IP検証 (`ssrfGuard`) | `http(s)://` 以外を `E_INVALID_URL`、プライベート/ループバック/リンクローカルIP解決を登録時・取得時ともに `E_SSRF_BLOCKED` で遮断 |
| `FM-02` | 動的更新で極端に短いポーリング間隔が設定され相手先サーバをDoS攻撃する | ポーリング間隔範囲検証 (`minPollIntervalSec = 300`, `maxPollIntervalSec = 604800`) | 範囲外の指定を `E_INVALID_INPUT` で拒否 |
| `FM-03` | 同一ホスト配下の複数Sourceが同時期にスケジュールされアクセスが集中する | ホスト別2窓スライディングウィンドウ・レート制限 (`rateLimitMaxPerHost = 6 / 60s`) | 上限超過時に `E_RATE_LIMITED` と正確な `retryAfterMs` を返し通信を延期 |
| `FM-04` | 外部サーバの応答遅延や巨大レスポンス返却によるワーカー枯渇・OOM | `fetchTimeoutMs = 10000` タイムアウト + `maxResponseBytes = 5242880` ストリーム上限 | 10秒超過で `E_FETCH_TIMEOUT`、5 MiB超過時点で即時切断し `E_RESPONSE_TOO_LARGE` |
| `FM-05` | 外部サイト閉鎖や構造変更で恒久エラーが続き無駄なリトライが繰り返される | 指数バックオフ (`backoffBaseSec = 60`, 最大 `21600`) + 連続5回失敗サーキットブレーカ (`circuitBreakerThreshold = 5`) | 1〜4回目は `BACKOFF`、5回目到達で `SUSPENDED` へ遷移し自動巡回から隔離 |
| `FM-06` | 複数情報源に同一地域イベントが掲載されカレンダーが重複予定で埋まる | 同一 `(region, startAtMs)` 内の SHA-256 Fingerprint + Bigram Dice係数（閾値 `0.85`）重複統合 | 類似度0.85以上を既存レコードへマージし `dedupMergedCount` に計上 |
| `FM-07` | 長期稼働で保持イベント数が際限なく増加しDB・クエリメモリが枯渇する | `maxEventsCapacity = 10000` 上限と §4.4 の4段階排他退避ポリシー | 終了済み過去イベントをFIFO退避、全件未来時は最遠未来イベントと比較・置換または `E_CAPACITY_EXCEEDED` 拒否 |
| `FM-08` | 不正日時表記や `startAtMs > endAtMs` の逆転データ混入によるカレンダー破損 | `defaultTimezone` 基準の厳格日時パーサ + `startAtMs <= endAtMs` 検証 | 解釈不能または逆転データを `E_PARSE_FAILED` で破棄 |
| `FM-09` | CAPTCHAや難読化SPA専用サイトからの収集失敗 | **【守れない（防衛限界）】** ヘッドレスブラウザ・CAPTCHA突破機構は持たない | `E_PARSE_FAILED` 5回で `SUSPENDED` へ遷移させ、公式フィードURLへの変更を促す |

---

## §7 防御機構のトレードオフと正当ケースへの影響（Defense Tradeoffs）

1. **2段階プライベートIP遮断 (`ssrfGuard`, `FM-01`)**: 庁内イントラネット（`192.168.x.x`）のイベントサーバを収集したい正当ケースが失敗する。許可CIDR設定案もあるが動的更新時の誤設定リスクを防ぐため **拒否（`E_SSRF_BLOCKED`）** とする。
2. **ポーリング間隔下限 (`minPollIntervalSec = 300`, `FM-02`)**: 1分単位で更新される緊急行事ページを短周期自動収集したい正当ケースが設定できない。相手先IPブロックを防ぐため **拒否（`E_INVALID_INPUT`）** とし手動 `force` 収集で補う。
3. **ホスト別レート制限 (`rateLimitMaxPerHost = 6 / 60s`, `FM-03`)**: 同一自治体ドメイン配下の7個以上の部門別ページを初回一括収集する正当ケースで7件目以降が待機となる。相手先負荷保護のため **拒否（`E_RATE_LIMITED` で次回延期）** とする。
4. **レスポンスサイズ上限 (`maxResponseBytes = 5242880`, `FM-04`)**: 高解像度Base64画像埋め込みで5 MiBを超える正当な年間イベント一覧ページが失敗する。OOM防止のため **拒否（`E_RESPONSE_TOO_LARGE`）** とする。
5. **連続失敗サーキットブレーカ (`circuitBreakerThreshold = 5`, `FM-05`)**: 夜間長期メンテナンス中に5回失敗すると `SUSPENDED` となり自動復帰しない。無期限リトライによる閉鎖サイト残留を防ぐため **記録（`SUSPENDED` をDB記録しGUI/CLIで警告表示）** とする。
6. **Bigram Dice重複排除 (`dedupTitleSimilarityThreshold = 0.85`, `FM-06`)**: 同一地域・同一開始時刻に別会場で同時開催される「千代田区令和8年度春季市民講座第1回」と「千代田区令和8年度春季市民講座第2回」（各18文字・Bigram 17個中15個共通、$\text{Dice} = 30/34 \approx 0.882 \ge 0.85$）がマージされる正当ケースがある。表記揺れ吸収を優先し **記録（既存へマージし `dedupMergedCount` に記録）** とする。
7. **保持上限退避ポリシー (`maxEventsCapacity = 10000`, `FM-07`)**: 10,000件超の過去イベントを長期統計用に全件保持したい正当ケースで古い過去イベントが削除される。検索性能維持のため **記録（過去イベント退避を `evictedCount` に記録、最遠未来超過時は拒否）** とする。
8. **厳格日時パーサ (`FM-08`)**: 「来月中旬頃」等の曖昧な自然言語日時のみ記載された正当な地域告知が登録されない。LLM推測案は誤日時登録リスクが高いため **拒否（`E_PARSE_FAILED` で破棄）** とする。
9. **GUIループバック限定バインド (`guiBindHost = "127.0.0.1"`)**: 同一LAN内の別端末ブラウザから専用GUIへ直接アクセスしたい正当ケースが遮断される。認証なし外部公開リスクを防ぐため既定はループバック限定（**拒否**）とし、SSHポートフォワーディングまたは明示的 `--host` 指定で代替する。

---

## §8 テスト（受け入れテストシナリオ）

| テストID | 検証対象 | 入力（事前状態・パラメータ） | 期待出力 | 合否判定基準（アサーション） |
|---|---|---|---|---|
| `AT-01` | 正常系: 動的追加・周期更新・一覧・削除 | `t=1700000000000` で `pollIntervalSec:3600` 登録・1件イベント取得後、`t=1700000600000` に `pollIntervalSec:1800` で更新し、`listSources` 後に `removeSource` を実行 | 更新時 `nextFetchAtMs: 1700001800000`、削除時 `{deleted: true, removedEvents: 1}` | 式1c通り `nextFetchAtMs === 1700001800000` となり、削除後にSource・Eventとも0件になること |
| `AT-02` | `FM-01`: SSRF遮断（登録時＋取得時DNS Rebinding） | 1) `http://127.0.0.1/e` で `upsertSource`<br>2) 登録時は公開IP、取得時に `169.254.169.254` を返すモックDNSで `collect` | 1), 2) ともにエラーコード `E_SSRF_BLOCKED` (HTTP 403 / exit 3) | 1) は登録拒否、2) はHTTP通信前に遮断され `consecutiveFailures: 1` となること |
| `AT-03` | `FM-02`: ポーリング間隔境界値 | `pollIntervalSec` に `299`, `300`, `604800`, `604801` を指定して `upsertSource` | `299`, `604801` は `E_INVALID_INPUT`、`300`, `604800` は成功 | `300` と `604800` が `ACTIVE` で保存され境界外2件が拒否されること |
| `AT-04` | `FM-03`: 2窓レート制限（式2a・式2b往復） | Case A: 前窓4件＋`t=75000` で4件試行後 `t=89999`, `t=90000` 再試行。<br>Case B: 前窓0件＋`t=150000` で7件試行後 `t=189999`, `t=190000` 再試行 | Case A: 4件目 `retryAfterMs: 15000`, `89999` 拒否, `90000` 許可。<br>Case B: 7件目 `retryAfterMs: 40000`, `189999` 拒否, `190000` 許可 | §5.2 の検算値と `retryAfterMs` および再試行結果が完全一致すること |
| `AT-05` | `FM-04`: タイムアウト・サイズ上限 | 1) 11秒遅延モック、2) `5242881` bytes 返却モックを `collectSourceById` | 1) `E_FETCH_TIMEOUT`、2) `E_RESPONSE_TOO_LARGE` | 両ケースとも `status: "BACKOFF"`, `nextFetchAtMs: t + 60000` となること |
| `AT-06` | `FM-05`: 指数バックオフと5回目遮断 | `t=1700000000000` から連続5回失敗後、`collectDueSources` 実行、その後 `force: true` で成功取得 | 1〜4回目待機 `60, 120, 240, 480s`、5回目 `SUSPENDED`、`force` 成功後 `ACTIVE` | 5回目後 `status === "SUSPENDED"` かつ自動抽出0件、`force` 後 `consecutiveFailures === 0` |
| `AT-07` | `FM-06`: Bigram Dice重複排除境界（0.960 vs 0.500） | `region:"tokyo-chiyoda", startAtMs:1700100000000` で `"千代田区納涼まつり2026"` 登録後、1) `"千代田区納涼まつり2026年"` (`Dice=0.960`)、2) `"千代田区音楽フェス2026"` (`Dice=0.500`) を投入 | 1) はマージ更新（`dedupMergedCount: 1`）、2) は新規追加（`insertedCount: 1`） | DB内イベント総数が `2` 件であり、1) の属性がマージ更新されていること |
| `AT-08` | `FM-07`: 容量上限10,000件退避順序 | `nowMs=1700000000000`、DB 10,000件。Case A: 最古過去イベント `endAtMs=1699900000000` が1件存在時に新規投入。Case B: 全件未来（最遠 `startAtMs=1709000000000`）で 1) `startAtMs=1705000000000`、2) `startAtMs=1709500000000` を投入 | Case A: `endAtMs=1699900000000` を退避しINSERT。Case B-1: 最遠未来を退避しINSERT。Case B-2: `E_CAPACITY_EXCEEDED` | 全ケースでDB件数が `10000` 件を維持し、退避・拒否結果が §4.4 と一致すること |
| `AT-09` | `FM-08` & ICS出力: 不正日時破棄とRFC 5545生成 | 正常イベント1件（`startAtMs:1700100000000, endAtMs:1700107200000`）と逆転イベント1件（`startAtMs:1700107200000, endAtMs:1700100000000`）を収集後、`exportFormat:"ics"` でクエリ | 逆転イベントは `E_PARSE_FAILED` 破棄、正常1件の `icsText` が返る | `events.length === 1` かつ `icsText` に `BEGIN:VCALENDAR`, `BEGIN:VEVENT`, `UID:evt_` が含まれること |

---

## §9 範囲外事項（Out of Scope）

- Model Context Protocol (MCP) サーバ機能（stdio JSON-RPC 2.0 ツール提供）、クラウド本番環境へのコンテナ配布パッケージ作成、CI/CDパイプライン構築、外部公開用TLS証明書・リバースプロキシ運用手順、およびヘッドレスブラウザによるCAPTCHA突破・ログイン認証付き会員サイトのスクレイピングは本設計の範囲外とする。
