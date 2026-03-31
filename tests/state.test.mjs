import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { makeTempDir } from "./helpers.mjs";
import {
  listJobs,
  loadState,
  readJobFile,
  resolveJobFile,
  resolveJobLogFile,
  resolveStateFile,
  saveState,
  upsertJob,
  writeJobFile
} from "../plugins/copilot/scripts/lib/state.mjs";

function makeStateWorkspace(t, prefix) {
  const workspace = makeTempDir(t, prefix);
  const pluginData = makeTempDir(t, "copilot-plugin-data-");
  const previous = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = pluginData;
  t.after(() => {
    if (previous == null) {
      delete process.env.CLAUDE_PLUGIN_DATA;
    } else {
      process.env.CLAUDE_PLUGIN_DATA = previous;
    }
  });
  return workspace;
}

describe("state.mjs", () => {
  it("loadState returns the default shape when no state file exists", (t) => {
    const workspace = makeStateWorkspace(t, "copilot-state-workspace-");

    assert.deepEqual(loadState(workspace), {
      version: 1,
      config: {
        stopReviewGate: false
      },
      jobs: []
    });
  });

  it("loadState falls back to the default state when the file contains invalid JSON", (t) => {
    const workspace = makeStateWorkspace(t, "copilot-state-invalid-");
    const stateFile = resolveStateFile(workspace);
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, "{not json", "utf8");

    assert.deepEqual(loadState(workspace), {
      version: 1,
      config: {
        stopReviewGate: false
      },
      jobs: []
    });
  });

  it("saveState writes normalized state and listJobs reads it back", (t) => {
    const workspace = makeStateWorkspace(t, "copilot-state-save-");

    const saved = saveState(workspace, {
      config: {
        stopReviewGate: true
      },
      jobs: [
        {
          id: "job-2",
          status: "completed",
          updatedAt: "2026-01-02T00:00:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z"
        },
        {
          id: "job-1",
          status: "running",
          updatedAt: "2026-01-03T00:00:00.000Z",
          createdAt: "2026-01-01T00:00:00.000Z"
        }
      ]
    });

    assert.equal(saved.version, 1);
    assert.deepEqual(saved.config, { stopReviewGate: true });
    assert.deepEqual(
      saved.jobs.map((job) => job.id),
      ["job-1", "job-2"]
    );
    assert.deepEqual(
      listJobs(workspace).map((job) => job.id),
      ["job-1", "job-2"]
    );
  });

  it("upsertJob inserts new jobs and updates existing ones in place", async (t) => {
    const workspace = makeStateWorkspace(t, "copilot-state-upsert-");

    upsertJob(workspace, {
      id: "job-1",
      status: "queued",
      title: "Initial title"
    });

    const [createdJob] = listJobs(workspace);
    assert.equal(createdJob.id, "job-1");
    assert.equal(createdJob.status, "queued");
    assert.equal(typeof createdJob.createdAt, "string");
    assert.equal(typeof createdJob.updatedAt, "string");

    await new Promise((resolve) => setTimeout(resolve, 10));

    upsertJob(workspace, {
      id: "job-1",
      status: "completed",
      summary: "Finished"
    });

    const [updatedJob] = listJobs(workspace);
    assert.equal(updatedJob.id, "job-1");
    assert.equal(updatedJob.status, "completed");
    assert.equal(updatedJob.title, "Initial title");
    assert.equal(updatedJob.summary, "Finished");
    assert.equal(updatedJob.createdAt, createdJob.createdAt);
    assert.ok(updatedJob.updatedAt >= createdJob.updatedAt);
  });

  it("readJobFile returns the payload written by writeJobFile", (t) => {
    const workspace = makeStateWorkspace(t, "copilot-state-jobfile-");

    const payload = {
      threadId: "copilot-session-123",
      result: {
        verdict: "approve"
      }
    };
    const jobFile = writeJobFile(workspace, "job-1", payload);

    assert.equal(jobFile, resolveJobFile(workspace, "job-1"));
    assert.deepEqual(readJobFile(jobFile), payload);
  });

  it("saveState prunes old jobs and removes dropped artifacts beyond the cap", (t) => {
    const workspace = makeStateWorkspace(t, "copilot-state-prune-");
    const stateFile = resolveStateFile(workspace);
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });

    const jobs = Array.from({ length: 51 }, (_, index) => {
      const jobId = `job-${index}`;
      const timestamp = new Date(Date.UTC(2026, 0, 1, 0, index, 0)).toISOString();
      const logFile = resolveJobLogFile(workspace, jobId);
      const jobFile = resolveJobFile(workspace, jobId);
      fs.writeFileSync(logFile, `log ${jobId}\n`, "utf8");
      fs.writeFileSync(jobFile, `${JSON.stringify({ id: jobId })}\n`, "utf8");

      return {
        id: jobId,
        status: "completed",
        logFile,
        createdAt: timestamp,
        updatedAt: timestamp
      };
    });

    fs.writeFileSync(
      stateFile,
      `${JSON.stringify(
        {
          version: 1,
          config: { stopReviewGate: false },
          jobs
        },
        null,
        2
      )}\n`,
      "utf8"
    );

    const saved = saveState(workspace, {
      version: 1,
      config: { stopReviewGate: false },
      jobs
    });

    assert.equal(saved.jobs.length, 50);
    assert.deepEqual(
      saved.jobs.map((job) => job.id),
      Array.from({ length: 50 }, (_, index) => `job-${50 - index}`)
    );
    assert.equal(fs.existsSync(resolveJobFile(workspace, "job-0")), false);
    assert.equal(fs.existsSync(resolveJobLogFile(workspace, "job-0")), false);
    assert.equal(fs.existsSync(resolveJobFile(workspace, "job-50")), true);
    assert.equal(fs.existsSync(resolveJobLogFile(workspace, "job-50")), true);
  });
});
