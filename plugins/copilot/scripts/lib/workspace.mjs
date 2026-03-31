// Derived from codex-plugin-cc by OpenAI (Apache 2.0). Adapted for Copilot SDK.
import { spawnSync } from "node:child_process";
import path from "node:path";

function ensureGitRepository(cwd) {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8"
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error("This command must run inside a Git repository.");
  }
  return result.stdout.trim();
}

export function resolveWorkspaceRoot(cwd) {
  try {
    return ensureGitRepository(cwd);
  } catch {
    return cwd;
  }
}

export function toWorkspaceSlug(workspaceRoot) {
  const slugSource = path.basename(workspaceRoot) || "workspace";
  return slugSource.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
}
