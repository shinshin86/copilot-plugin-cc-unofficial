import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { createPermissionHandler, PERMISSION_MODES } from "../plugins/copilot/scripts/lib/permission.mjs";

describe("permission.mjs", () => {
  it("exports the expected permission mode constants", () => {
    assert.deepEqual(PERMISSION_MODES, {
      WRITE: "write",
      READ_ONLY: "read-only",
      SELECTIVE: "selective"
    });
  });

  it("write mode allows file writes and shell, but blocks restricted tools", () => {
    const handler = createPermissionHandler(PERMISSION_MODES.WRITE);

    assert.deepEqual(handler({ kind: "write" }), { approved: true });
    assert.deepEqual(handler({ kind: "shell" }), { approved: true });
    assert.deepEqual(handler({ kind: "read" }), { approved: true });
    assert.deepEqual(handler({ kind: "mcp" }), {
      approved: false,
      reason: "Write mode only allows file read/write and shell operations"
    });
    assert.deepEqual(handler({ kind: "memory" }), {
      approved: false,
      reason: "Write mode only allows file read/write and shell operations"
    });
  });

  it("read-only mode allows reads and blocks writes", () => {
    const handler = createPermissionHandler(PERMISSION_MODES.READ_ONLY);

    assert.deepEqual(handler({ kind: "read" }), { approved: true });
    assert.deepEqual(handler({ kind: "url" }), { approved: true });
    assert.deepEqual(handler({ kind: "write" }), {
      approved: false,
      reason: "Read-only mode"
    });
    assert.deepEqual(handler({ kind: "shell" }), {
      approved: false,
      reason: "Read-only mode"
    });
  });

  it("selective mode currently behaves like read-only mode", () => {
    const handler = createPermissionHandler(PERMISSION_MODES.SELECTIVE);

    assert.deepEqual(handler({ access: "read" }), { approved: true });
    assert.deepEqual(handler({ operation: "write" }), {
      approved: false,
      reason: "Read-only mode"
    });
  });

  it("rejects unknown permission modes", () => {
    assert.throws(() => createPermissionHandler("invalid-mode"), /Unknown permission mode: invalid-mode/);
  });
});
