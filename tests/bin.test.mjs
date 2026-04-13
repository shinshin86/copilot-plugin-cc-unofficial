import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";

describe("standalone bin", () => {
  it("prints usage via the published bin entry", () => {
    const result = spawnSync(process.execPath, ["bin/copilot-companion.mjs", "--help"], {
      cwd: process.cwd(),
      encoding: "utf8"
    });

    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage:/);
    assert.equal(result.stderr, "");
  });
});
