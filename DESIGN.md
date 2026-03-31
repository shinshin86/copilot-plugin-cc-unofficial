# copilot-plugin-cc-unofficial Design Overview

## Overview

**copilot-plugin-cc-unofficial** is an unofficial Claude Code plugin that calls GitHub Copilot from within Claude Code.

Its architecture and design patterns are inspired by [codex-plugin-cc](https://github.com/openai/codex-plugin-cc) (Apache License 2.0) by OpenAI, reimplemented on top of the GitHub Copilot SDK.

> **Note:** This project is not affiliated with, endorsed by, or supported by GitHub, Inc. It is an unofficial Claude Code plugin that uses the GitHub Copilot SDK (Technical Preview).

---

## Relationship to the Original Project

### License

| Item | Details |
|------|---------|
| Original | [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) |
| License | Apache License 2.0 |
| Copyright | Copyright 2026 OpenAI |

In compliance with the Derivative Works clause (Section 4) of Apache 2.0:

1. **LICENSE file** — A copy of the Apache License 2.0 is included
2. **NOTICE file** — Attribution to the original work is preserved, with this project's own attribution appended
3. **Change notices** — Files derived from the original carry a file header noting the modification
4. **Trademarks** — OpenAI / Codex trademarks are used only to describe the origin of the work

### Derived and New Modules

This project does not directly copy the original code. It is a **reimplementation inspired by the architecture and design patterns** of codex-plugin-cc.

Modules whose structure and logic closely reference the original (noted in NOTICE):
- `lib/state.mjs`, `lib/job-control.mjs`, `lib/tracked-jobs.mjs`, `lib/git.mjs` — Job management and Git operations
- `lib/render.mjs`, `lib/args.mjs`, `lib/fs.mjs`, `lib/process.mjs` — Utilities
- `copilot-companion.mjs` — Command routing structure

Modules designed and implemented entirely from scratch:
- `lib/copilot.mjs` — Copilot SDK adapter layer
- `lib/permission.mjs` — `onPermissionRequest` policy
- `prompts/review.md`, `prompts/adversarial-review.md` — Review prompt templates

---

## Architecture

### High-Level Flow

```
Claude Code
  | /copilot:rescue "fix the flaky test"
  v
plugins/copilot/commands/rescue.md
  | Bash(node ...)
  v
copilot-companion.mjs (command router)
  |
  v
lib/copilot.mjs (SDK adapter)
  | @github/copilot-sdk
  v
Copilot CLI (server mode, JSON-RPC)
  |
  v
GitHub Copilot Agent
```

### Design Principles

1. **Keep Claude-side commands thin** — Commands and agents hold no logic; all processing is delegated to the companion script
2. **Centralize responsibility in the companion** — Argument parsing, foreground/background control, session management, and result formatting
3. **Isolate SDK calls behind an adapter** — All `@github/copilot-sdk` dependencies are confined to `lib/copilot.mjs`, making the codebase resilient to breaking changes in the Technical Preview
4. **Prompt-based reviews** — Instead of relying on a dedicated review API (as Codex does), reviews are driven by prompt templates

### Key Differences from the Codex Version

| Aspect | Codex version | Copilot version |
|--------|--------------|-----------------|
| SDK dependency | None (custom JSON-RPC client) | `@github/copilot-sdk` (npm) |
| Code review | Dedicated `review/start` API | Prompt-based |
| Session management | App Server thread/turn | SDK `createSession` / `resumeSession` |
| Cancellation | `turn/interrupt` RPC | `session.abort()` |
| Permission handling | None (handled by Codex) | `onPermissionRequest` required |

---

## Directory Structure

```
copilot-plugin-cc-unofficial/
├── plugins/copilot/
│   ├── .claude-plugin/
│   │   └── plugin.json              # Plugin manifest
│   ├── commands/
│   │   ├── setup.md
│   │   ├── rescue.md
│   │   ├── status.md
│   │   ├── result.md
│   │   ├── cancel.md
│   │   ├── review.md
│   │   └── adversarial-review.md
│   ├── agents/
│   │   └── copilot-rescue.md
│   ├── hooks/
│   │   └── hooks.json               # SessionStart / SessionEnd
│   ├── prompts/
│   │   ├── review.md
│   │   └── adversarial-review.md
│   └── scripts/
│       ├── copilot-companion.mjs    # Main runtime
│       ├── session-lifecycle-hook.mjs
│       └── lib/
│           ├── copilot.mjs          # Copilot SDK adapter
│           ├── permission.mjs       # Permission policy
│           ├── state.mjs            # Job state management
│           ├── job-control.mjs      # Status display
│           ├── tracked-jobs.mjs     # Progress tracking
│           ├── git.mjs              # Git operations and review context
│           ├── render.mjs           # Output formatting
│           ├── args.mjs             # Argument parsing
│           ├── fs.mjs               # File utilities
│           ├── process.mjs          # Process execution
│           ├── prompts.mjs          # Template loading
│           └── workspace.mjs        # Workspace detection
├── tests/
├── package.json
├── LICENSE                           # Apache License 2.0
├── NOTICE                            # Attribution notices
├── DESIGN.md                         # This document
└── README.md
```

---

## Commands

### `/copilot:setup`

Checks the readiness of Copilot CLI and SDK.

```bash
/copilot:setup
```

Verifies: Node.js, Copilot CLI, and `@github/copilot-sdk` availability.  
The Copilot CLI must already be logged in — the plugin does not perform authentication checks.

### `/copilot:rescue`

Delegates a task to Copilot.

```bash
/copilot:rescue investigate why tests are flaky
/copilot:rescue --background fix the broken migration
/copilot:rescue --resume apply the smallest safe fix
```

Flags: `--background`, `--wait` (default), `--resume`, `--fresh`

### `/copilot:status`

Shows job progress.

```bash
/copilot:status
/copilot:status task-abc123
```

### `/copilot:result`

Retrieves the final output of a completed job.

```bash
/copilot:result
/copilot:result task-abc123
```

### `/copilot:cancel`

Cancels a background job. Calls `session.abort()` and terminates the worker process.

```bash
/copilot:cancel
/copilot:cancel task-abc123
```

### `/copilot:review`

Prompt-based code review.

```bash
/copilot:review
/copilot:review --base main
/copilot:review --background
```

1. Collects diff via `lib/git.mjs`
2. Interpolates the diff into the `prompts/review.md` template
3. Sends it to a Copilot session in read-only mode
4. Returns the review result

### `/copilot:adversarial-review`

A challenge review that questions design decisions. Accepts optional focus text.

```bash
/copilot:adversarial-review
/copilot:adversarial-review challenge whether the error handling is robust enough
```

---

## Key Modules

### `lib/copilot.mjs` — SDK Adapter

A thin wrapper around `@github/copilot-sdk`. Isolates all SDK-specific code so that breaking changes in the Technical Preview affect only this module.

```javascript
export async function getCopilotAvailability(cwd)
export async function getCopilotSdkAvailability()
export async function startCopilotSession(cwd, options)
export async function resumeCopilotSession(cwd, sessionId, options)
export async function sendTask(session, prompt, options)
export async function abortSession(session)
export async function listCopilotSessions(cwd, filter)
export async function stopClient(client)
```

### `lib/permission.mjs` — Permission Policy

Provides `onPermissionRequest` handlers. The mode is selected per command:

| Mode | Used by | Behavior |
|------|---------|----------|
| `write` | rescue tasks | Allows file read/write and shell; denies mcp, hook, custom-tool |
| `read-only` | review commands | Allows reads only; denies all writes |
| `selective` | future use | Allowlist-based (currently behaves like read-only) |

### `copilot-companion.mjs` — Main Runtime

Command router with handlers for each subcommand:

- `setup` — Environment check
- `task` / `task-worker` — Task execution (foreground / background)
- `status` — Job progress display
- `result` — Result retrieval
- `cancel` — Job cancellation
- `review` / `adversarial-review` — Code review
- `task-resume-candidate` — Session resume candidate check

### State Management

File-based job state, isolated per workspace:

```
${CLAUDE_PLUGIN_DATA:-/tmp}/copilot-companion/
└── <workspace-slug>-<hash>/
    ├── state.json
    └── jobs/
        ├── task-abc123.json
        └── task-abc123.log
```

---

## Testing

Uses the built-in `node:test` runner (no external test dependencies).

```bash
node --test tests/commands.test.mjs tests/permission.test.mjs tests/process.test.mjs tests/render.test.mjs tests/state.test.mjs tests/copilot-adapter.test.mjs
```

> **Note:** Glob expansion (`tests/*.test.mjs`) may cause the SDK to launch the Copilot CLI, triggering macOS Keychain dialogs. Specify test files individually as shown above.

---

## Risks and Mitigations

### Copilot SDK is in Technical Preview

Breaking API changes are likely. The adapter pattern (`lib/copilot.mjs`) confines SDK calls to a single module, minimizing the blast radius of upstream changes.

### No Dedicated Review API

Unlike the Codex version, there is no dedicated review RPC. Review quality depends on the prompt templates (`prompts/*.md`), which are managed as external files for easy iteration.

### Permission Design

Review commands use `read-only` mode; rescue uses `write` mode (file read/write and shell only — mcp, hook, and custom-tool are denied). A `selective` (allowlist-based) mode is planned for the future.

### License Compliance

The NOTICE file attributes the original work. Files with high derivation carry a file header noting the change. The LICENSE file is included in the distribution.
