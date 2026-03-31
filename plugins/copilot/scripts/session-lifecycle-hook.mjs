#!/usr/bin/env node

// Derived from codex-plugin-cc by OpenAI (Apache 2.0). Adapted for Copilot Companion session lifecycle hooks.
import fs from "node:fs";
import process from "node:process";

import { terminateProcessTree } from "./lib/process.mjs";
import { loadState, readJobFile, resolveJobFile, resolveStateFile, saveState, writeJobFile } from "./lib/state.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";

export const SESSION_ID_ENV = "COPILOT_COMPANION_SESSION_ID";
const PLUGIN_DATA_ENV = "CLAUDE_PLUGIN_DATA";

function nowIso() {
  return new Date().toISOString();
}

function readHookInput() {
  const raw = fs.readFileSync(0, "utf8").trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw);
}

function shellEscape(value) {
  return `'${String(value).replace(/'/g, `'\"'\"'`)}'`;
}

function appendEnvVar(name, value) {
  if (!process.env.CLAUDE_ENV_FILE || value == null || value === "") {
    return;
  }
  fs.appendFileSync(process.env.CLAUDE_ENV_FILE, `export ${name}=${shellEscape(value)}\n`, "utf8");
}

function cancelSessionJobs(cwd, sessionId) {
  if (!cwd || !sessionId) {
    return;
  }

  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const stateFile = resolveStateFile(workspaceRoot);
  if (!fs.existsSync(stateFile)) {
    return;
  }

  const state = loadState(workspaceRoot);
  const cancelledAt = nowIso();
  let changed = false;

  const jobs = state.jobs.map((job) => {
    if (job.sessionId !== sessionId) {
      return job;
    }
    if (job.status !== "queued" && job.status !== "running") {
      return job;
    }

    try {
      terminateProcessTree(job.pid ?? Number.NaN);
    } catch {
      // Ignore teardown failures during session shutdown.
    }

    const patch = {
      ...job,
      status: "cancelled",
      phase: "cancelled",
      pid: null,
      completedAt: job.completedAt ?? cancelledAt,
      updatedAt: cancelledAt
    };

    const jobFile = resolveJobFile(workspaceRoot, job.id);
    if (fs.existsSync(jobFile)) {
      const storedJob = readJobFile(jobFile);
      writeJobFile(workspaceRoot, job.id, {
        ...storedJob,
        ...patch
      });
    }

    changed = true;
    return patch;
  });

  if (!changed) {
    return;
  }

  saveState(workspaceRoot, {
    ...state,
    jobs
  });
}

function handleSessionStart(input) {
  appendEnvVar(SESSION_ID_ENV, input.session_id);
  appendEnvVar(PLUGIN_DATA_ENV, process.env[PLUGIN_DATA_ENV]);
}

function handleSessionEnd(input) {
  cancelSessionJobs(input.cwd || process.cwd(), input.session_id || process.env[SESSION_ID_ENV]);
}

function isSessionStartEvent(eventName) {
  return eventName === "start" || eventName === "SessionStart";
}

function isSessionEndEvent(eventName) {
  return eventName === "end" || eventName === "SessionEnd";
}

function main() {
  const input = readHookInput();
  const eventName = process.argv[2] ?? input.hook_event_name ?? "";

  if (isSessionStartEvent(eventName)) {
    handleSessionStart(input);
    return;
  }

  if (isSessionEndEvent(eventName)) {
    handleSessionEnd(input);
  }
}

main();
