# copilot-plugin-cc-unofficial

[English README](./README.md)

> **非公式に関する注意:** このプロジェクトは GitHub, Inc. またはその関連会社とは一切関係がなく、承認やサポートも受けていません。`GitHub Copilot` は GitHub, Inc. の商標です。このプラグインは GitHub Copilot SDK（Technical Preview）を利用しており、SDK の変更により予告なく動作しなくなる可能性があります。

## これは何か

**copilot-plugin-cc-unofficial** は、Copilot SDK を通じて GitHub Copilot に処理を委譲する Claude Code プラグインです。Claude Code から、実装・調査・レビューなどの作業を GitHub Copilot に 1 コマンドで任せられます。

同じランタイムは、Codex CLI から使う standalone なターミナルコマンドとしても利用できます。

設計やアーキテクチャの方針は、OpenAI の [codex-plugin-cc](https://github.com/openai/codex-plugin-cc) を参考にしつつ、GitHub Copilot SDK 向けに再実装しています。

## できること

| コマンド | 説明 |
|---------|------|
| `/copilot:setup` | Copilot CLI と SDK の利用可否を確認 |
| `/copilot:rescue` | Copilot にタスクを委譲 (`--background`, `--resume`, `--fresh`) |
| `/copilot:review` | プロンプトベースのコードレビューを実行 |
| `/copilot:adversarial-review` | 設計判断に疑義を投げかけるレビューを実行 |
| `/copilot:status` | 実行中または完了済みジョブの状況を表示 |
| `/copilot:result` | 完了済みジョブの最終結果を表示 |
| `/copilot:cancel` | バックグラウンド実行中のジョブを停止 |

## 要件

- **Node.js** 18.18.0 以上
- **GitHub Copilot CLI** がインストール済みで、事前にログイン済みであること (`copilot login`)
  - このプラグインは認証処理を行いません。ローカル環境の Copilot CLI ログイン状態をそのまま利用します。

## インストール

### 1. リポジトリを clone

```bash
git clone https://github.com/shinshin86/copilot-plugin-cc-unofficial.git
cd copilot-plugin-cc-unofficial
```

### 2. 依存関係をインストール

```bash
npm install
```

`@github/copilot-sdk`（Technical Preview）などの依存関係がインストールされます。

### 任意: standalone CLI を GitHub からインストール

別リポジトリから `copilot-companion` を使いたい場合は、GitHub からグローバルインストールできます。

```bash
npm install -g github:shinshin86/copilot-plugin-cc-unofficial
copilot-companion --help
```

npm レジストリへ公開しなくても、グローバルコマンドとして利用できます。

git URL を直接使いたい場合はこちらです。

```bash
npm install -g git+https://github.com/shinshin86/copilot-plugin-cc-unofficial.git
copilot-companion --help
```

### 3. Claude Code をプラグイン付きで起動

```bash
claude --plugin-dir /path/to/copilot-plugin-cc-unofficial/plugins/copilot
```

`/path/to/` は clone した実際のパスに置き換えてください。

### 4. プラグインが読み込まれていることを確認

Claude Code 上で次を実行します。

```bash
/copilot:setup
```

正しく構成されていれば `ready: true` が表示されます。

## Standalone CLI

このパッケージは standalone コマンドとしても使えます。

```bash
copilot-companion <subcommand> [options]
```

既定ではカレントディレクトリを対象に動作するため、通常は対象リポジトリへ `cd` してから実行します。

```bash
copilot-companion setup
copilot-companion review --base main
copilot-companion task "テスト失敗の原因を調査して"
```

`cd` せずに別ディレクトリを対象にしたい場合は、任意オプションの `--cwd` で明示的に指定できます。

```bash
copilot-companion review --cwd /path/to/target-repo --base main
```

利用できるサブコマンド:

- `setup`
- `review`
- `adversarial-review`
- `task`
- `status`
- `result`
- `cancel`
- `task-resume-candidate`

引数の詳細は `copilot-companion --help` で確認できます。

## Codex CLI から使う

このプロジェクトを Codex CLI から使うために、特別なプラグインブリッジは不要です。`copilot-companion` を一度インストールしておけば、対象リポジトリ内から Codex に実行させられます（必要に応じて `--cwd` で別ディレクトリを指定することもできます）。

```bash
copilot-companion review --base main
copilot-companion task "最小の安全な修正で failing test を直して"
copilot-companion status
```

Codex CLI での依頼例:

```text
このリポジトリで `copilot-companion review --base main` を実行して
```

```text
このリポジトリで `copilot-companion task "failing test を調査して"` を実行して
```

Claude Code のプラグインローダーに依存せず、同じレビュー・タスク実行エンジンを再利用できる最もシンプルな方法です。

## 最初の実行例

```bash
/copilot:rescue 挨拶して、自分が GitHub Copilot であることを教えて
```

## 使い方

### `/copilot:rescue`

`copilot:copilot-rescue` サブエージェント経由で Copilot にタスクを渡します。

Copilot に以下を任せたいときに使います。

- バグ調査
- 修正の試行
- 以前の Copilot タスクの続き

`--background`, `--wait`, `--resume`, `--fresh` をサポートしています。`--resume` と `--fresh` を省略すると、このリポジトリに対する直近の rescue スレッドを続行するかどうか提案される場合があります。

例:

```bash
/copilot:rescue テストが失敗し始めた原因を調査して
/copilot:rescue 失敗しているテストを最小の安全な修正で直して
/copilot:rescue --resume 前回の実行で提案された最有力の修正を適用して
/copilot:rescue --background リグレッションの原因を調査して
```

### `/copilot:review`

現在の変更に対してプロンプトベースのコードレビューを実行します。

> **Note:** 複数ファイルにまたがるレビューは時間がかかることがあります。通常はバックグラウンド実行を推奨します。

ブランチ比較レビューには `--base <ref>` を使います。`--wait` と `--background` も利用できます。

例:

```bash
/copilot:review
/copilot:review --base main
/copilot:review --background
```

このコマンドは読み取り専用で、コード変更は行いません。

### `/copilot:adversarial-review`

実装や設計判断に疑義を投げかける steerable review を実行します。`/copilot:review` と異なり、フラグの後ろに追加の観点テキストを渡せます。

例:

```bash
/copilot:adversarial-review
/copilot:adversarial-review --base main このキャッシュ設計が妥当か疑ってレビューして
/copilot:adversarial-review --background レースコンディションがないか観点を絞ってレビューして
```

このコマンドは読み取り専用で、修正は行いません。

### `/copilot:status`

現在のリポジトリに対する Copilot ジョブの実行状況と最近の結果を表示します。

```bash
/copilot:status
/copilot:status task-abc123
```

### `/copilot:result`

完了済みジョブの最終結果を表示します。利用可能な場合は、Copilot CLI で再開するための Copilot session ID も表示します。

```bash
/copilot:result
/copilot:result task-abc123
```

### `/copilot:cancel`

バックグラウンド実行中の Copilot ジョブを停止します。

```bash
/copilot:cancel
/copilot:cancel task-abc123
```

### `/copilot:setup`

Copilot CLI と SDK が利用可能かどうかを確認します。

```bash
/copilot:setup
```

## 典型的な使い方

### デプロイ前のレビュー

```bash
/copilot:review
```

### 問題を Copilot に渡す

```bash
/copilot:rescue CI でビルドが失敗している原因を調査して
```

### 長めの処理を開始する

```bash
/copilot:adversarial-review --background
/copilot:rescue --background flaky なテストの原因を調査して
```

その後、以下で進捗を確認します。

```bash
/copilot:status
/copilot:result
```

## 謝辞

このプロジェクトは、OpenAI の **[codex-plugin-cc](https://github.com/openai/codex-plugin-cc)** を参考にした派生実装であり、Apache License 2.0 のもとで公開されています。アーキテクチャ、設計方針、状態管理、ジョブ制御、進捗追跡、git 操作、出力整形などの一部モジュール構成は元プロジェクトを参考にしています。

- **元プロジェクト:** Copyright 2026 OpenAI
- **本プロジェクト:** Copyright 2026 Yuki Shindo

詳細は [NOTICE](./NOTICE) を参照してください。

## ライセンス

このプロジェクトは [Apache License 2.0](./LICENSE) のもとで提供されます。
