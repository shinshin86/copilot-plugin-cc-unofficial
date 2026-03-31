---
description: Check whether the local Copilot CLI and Copilot SDK are ready
allowed-tools: Bash(node:*), Bash(npm:*), AskUserQuestion
---

First, check whether `@github/copilot-sdk` is resolvable from the Copilot plugin package root by running:

```bash
cd "${CLAUDE_PLUGIN_ROOT}/../.." && node --input-type=module -e "import('@github/copilot-sdk').then(() => process.stdout.write('ok\\n')).catch((error) => { process.stderr.write(String(error?.message ?? error) + '\\n'); process.exit(1); })"
```

If the SDK check succeeds, run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/copilot-companion.mjs" setup --json "$ARGUMENTS"
```

If the SDK check fails and npm is available:
- Use `AskUserQuestion` exactly once to ask whether Claude should show the manual install command now.
- Put the install option first and suffix it with `(Recommended)`.
- Use these two options:
  - `Show Copilot SDK install command (Recommended)`
  - `Skip for now`
- Do not run `npm install` automatically.
- If the user chooses install, present the failing SDK status and this manual command:

```bash
cd "${CLAUDE_PLUGIN_ROOT}/../.." && npm install @github/copilot-sdk
```

- If the user chooses skip, present the failing SDK status without extra steps.

If the SDK check fails and npm is unavailable:
- Do not ask about installation.
- Tell the user that `@github/copilot-sdk` is missing and npm is unavailable.

Output rules:
- Present the final setup output to the user.
- If the SDK check failed, make it explicit that Copilot is not ready yet.
- Do not claim that installation was performed automatically.
- This plugin assumes Copilot CLI is already logged in. Do not check or prompt for authentication.
