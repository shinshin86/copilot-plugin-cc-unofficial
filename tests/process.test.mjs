import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { runCommand, terminateProcessTree } from "../plugins/copilot/scripts/lib/process.mjs";

describe("process.mjs", () => {
  it("runCommand captures stdout, stderr, and exit status from a spawned process", () => {
    const result = runCommand(process.execPath, [
      "-e",
      "process.stdout.write('ok\\n'); process.stderr.write('warn\\n'); process.exit(3);"
    ]);

    assert.equal(result.command, process.execPath);
    assert.equal(result.status, 3);
    assert.equal(result.signal, null);
    assert.equal(result.stdout, "ok\n");
    assert.equal(result.stderr, "warn\n");
    assert.equal(result.error, null);
  });

  it("terminateProcessTree uses taskkill on Windows", () => {
    let captured = null;
    const outcome = terminateProcessTree(1234, {
      platform: "win32",
      runCommandImpl(command, args) {
        captured = { command, args };
        return {
          command,
          args,
          status: 0,
          signal: null,
          stdout: "",
          stderr: "",
          error: null
        };
      },
      killImpl() {
        throw new Error("kill fallback should not run");
      }
    });

    assert.deepEqual(captured, {
      command: "taskkill",
      args: ["/PID", "1234", "/T", "/F"]
    });
    assert.equal(outcome.delivered, true);
    assert.equal(outcome.method, "taskkill");
  });

  it("terminateProcessTree falls back to process.kill on Windows when taskkill is unavailable", () => {
    const calls = [];
    const outcome = terminateProcessTree(4321, {
      platform: "win32",
      runCommandImpl(command, args) {
        return {
          command,
          args,
          status: 0,
          signal: null,
          stdout: "",
          stderr: "",
          error: Object.assign(new Error("missing"), { code: "ENOENT" })
        };
      },
      killImpl(pid) {
        calls.push(pid);
      }
    });

    assert.deepEqual(calls, [4321]);
    assert.equal(outcome.attempted, true);
    assert.equal(outcome.delivered, true);
    assert.equal(outcome.method, "kill");
  });

  it("terminateProcessTree falls back from process group termination to the direct process on non-Windows", () => {
    const calls = [];
    const outcome = terminateProcessTree(9876, {
      platform: "darwin",
      killImpl(pid, signal) {
        calls.push({ pid, signal });
        if (pid === -9876) {
          throw Object.assign(new Error("group failed"), { code: "EPERM" });
        }
      }
    });

    assert.deepEqual(calls, [
      { pid: -9876, signal: "SIGTERM" },
      { pid: 9876, signal: "SIGTERM" }
    ]);
    assert.equal(outcome.attempted, true);
    assert.equal(outcome.delivered, true);
    assert.equal(outcome.method, "process");
  });
});
