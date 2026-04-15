# copilot-plugin-cc-unofficial

[日本語版 README](./README.ja.md)

> **Unofficial disclaimer:** This project is **not** affiliated with, endorsed by, or supported by GitHub, Inc. or any of its subsidiaries. "GitHub Copilot" is a trademark of GitHub, Inc. This plugin uses the GitHub Copilot SDK (Technical Preview) and may break without notice as the SDK evolves.

## What is this?

**copilot-plugin-cc-unofficial** is a Claude Code plugin that delegates tasks to GitHub Copilot via the Copilot SDK. It brings Copilot's coding capabilities into your Claude Code workflow — ask Claude to hand off implementation, debugging, or review work to Copilot with a single command.

The same runtime can also be used as a standalone terminal command from environments such as Codex CLI.

The architecture and design patterns are inspired by [codex-plugin-cc](https://github.com/openai/codex-plugin-cc) (Apache License 2.0) by OpenAI, reimplemented for the GitHub Copilot SDK.

## What You Get

| Command | Description |
|---------|-------------|
| `/copilot:setup` | Check Copilot CLI and SDK readiness |
| `/copilot:rescue` | Delegate a task to Copilot (`--background`, `--resume`, `--fresh`) |
| `/copilot:review` | Run a prompt-based code review (`--base`, `--background`) |
| `/copilot:adversarial-review` | Challenge review that questions design decisions |
| `/copilot:status` | Show progress of running or completed jobs |
| `/copilot:result` | Retrieve the final output of a completed job |
| `/copilot:cancel` | Cancel an active background job |

## Requirements

- **Node.js** 18.18.0 or later
- **GitHub Copilot CLI** installed and **logged in beforehand** (`copilot login`)
  - This plugin does not handle authentication. It uses the locally logged-in Copilot CLI as-is.

## Installation

### 1. Clone the repository

```bash
git clone https://github.com/shinshin86/copilot-plugin-cc-unofficial.git
cd copilot-plugin-cc-unofficial
```

### 2. Install dependencies

```bash
npm install
```

This installs `@github/copilot-sdk` (Technical Preview) and other dependencies.

### Optional: install the standalone CLI from GitHub

If you want to use the companion from other repositories, install it globally from GitHub:

```bash
npm install -g github:shinshin86/copilot-plugin-cc-unofficial
copilot-companion --help
```

This keeps `copilot-companion` available as a global command without publishing the package to the npm registry.

If you prefer a direct git URL:

```bash
npm install -g git+https://github.com/shinshin86/copilot-plugin-cc-unofficial.git
copilot-companion --help
```

### 3. Start Claude Code with the plugin

```bash
claude --plugin-dir /path/to/copilot-plugin-cc-unofficial/plugins/copilot
```

Replace `/path/to/` with the actual path where you cloned the repository.

### 4. Verify the plugin is loaded

Inside Claude Code, run:

```bash
/copilot:setup
```

If everything is configured correctly, you should see `ready: true`.

## Standalone CLI

The package also exposes a standalone command:

```bash
copilot-companion <subcommand> [options]
```

By default it operates on the current working directory, so the typical flow is to `cd` into the target repository first:

```bash
copilot-companion setup
copilot-companion review --base main
copilot-companion task "investigate why the tests started failing"
```

If you need to target a different directory without `cd`, pass it explicitly with the optional `--cwd` flag:

```bash
copilot-companion review --cwd /path/to/target-repo --base main
```

Available subcommands:

- `setup`
- `review`
- `adversarial-review`
- `task`
- `status`
- `result`
- `cancel`
- `task-resume-candidate`

Run `copilot-companion --help` to see the full argument list.

## Using from Codex CLI

Codex CLI does not need a plugin bridge for this project. Install `copilot-companion` once, then run it from inside the target repository (or pass `--cwd` if you prefer to stay where you are):

```bash
copilot-companion review --base main
copilot-companion task "fix the failing test with the smallest safe patch"
copilot-companion status
```

Example prompts for Codex CLI:

```text
Run `copilot-companion review --base main` in this repo
```

```text
Run `copilot-companion task "investigate the failing test"` in this repo
```

This is the simplest way to reuse the same review/task engine from Codex CLI without depending on Claude Code's plugin loader.

## First run

```bash
/copilot:rescue say hello and confirm you are GitHub Copilot
```

## Usage

### `/copilot:rescue`

Hands a task to Copilot through the `copilot:copilot-rescue` subagent.

Use it when you want Copilot to:

- investigate a bug
- try a fix
- continue a previous Copilot task

It supports `--background`, `--wait`, `--resume`, and `--fresh`. If you omit `--resume` and `--fresh`, the plugin can offer to continue the latest rescue thread for this repo.

Examples:

```bash
/copilot:rescue investigate why the tests started failing
/copilot:rescue fix the failing test with the smallest safe patch
/copilot:rescue --resume apply the top fix from the last run
/copilot:rescue --background investigate the regression
```

### `/copilot:review`

Runs a prompt-based code review on your current work.

> **Note:** Code review for multi-file changes might take a while. It's generally recommended to run it in the background.

Use `--base <ref>` for branch review. It also supports `--wait` and `--background`.

Examples:

```bash
/copilot:review
/copilot:review --base main
/copilot:review --background
```

This command is read-only and will not perform any changes.

### `/copilot:adversarial-review`

Runs a **steerable** review that questions the chosen implementation and design. Unlike `/copilot:review`, it accepts extra focus text after the flags.

Examples:

```bash
/copilot:adversarial-review
/copilot:adversarial-review --base main challenge whether this was the right caching design
/copilot:adversarial-review --background look for race conditions
```

This command is read-only. It does not fix code.

### `/copilot:status`

Shows running and recent Copilot jobs for the current repository.

```bash
/copilot:status
/copilot:status task-abc123
```

### `/copilot:result`

Shows the final output for a finished job. When available, it includes the Copilot session ID so you can resume that session directly in Copilot CLI.

```bash
/copilot:result
/copilot:result task-abc123
```

### `/copilot:cancel`

Cancels an active background Copilot job.

```bash
/copilot:cancel
/copilot:cancel task-abc123
```

### `/copilot:setup`

Checks whether Copilot CLI and the SDK are available.

```bash
/copilot:setup
```

## Typical Flows

### Review Before Shipping

```bash
/copilot:review
```

### Hand A Problem To Copilot

```bash
/copilot:rescue investigate why the build is failing in CI
```

### Start Something Long-Running

```bash
/copilot:adversarial-review --background
/copilot:rescue --background investigate the flaky test
```

Then check in with:

```bash
/copilot:status
/copilot:result
```

## Attribution

This project is a derivative work inspired by **[codex-plugin-cc](https://github.com/openai/codex-plugin-cc)** by OpenAI, licensed under the Apache License 2.0. The architecture, design patterns, and several module structures (state management, job control, progress tracking, git operations, output formatting) are based on the original project.

- **Original work:** Copyright 2026 OpenAI
- **This derivative:** Copyright 2026 Yuki Shindo

See the [NOTICE](./NOTICE) file for full attribution details.

## License

This project is licensed under the [Apache License 2.0](./LICENSE).
