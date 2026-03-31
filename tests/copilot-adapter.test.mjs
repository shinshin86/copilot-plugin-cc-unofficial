import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { makeTempDir, writeExecutable } from "./helpers.mjs";

const MODULE_URL = new URL("../plugins/copilot/scripts/lib/copilot.mjs", import.meta.url);

function writeFakeCopilotCli(t, source) {
  const dir = makeTempDir(t, "copilot-cli-");
  const cliPath = path.join(dir, "copilot");
  writeExecutable(cliPath, source);
  return cliPath;
}

async function importCopilotModule(t, cliPath) {
  const previous = process.env.COPILOT_CLI_PATH;
  if (cliPath == null) {
    delete process.env.COPILOT_CLI_PATH;
  } else {
    process.env.COPILOT_CLI_PATH = cliPath;
  }

  t.after(() => {
    if (previous == null) {
      delete process.env.COPILOT_CLI_PATH;
    } else {
      process.env.COPILOT_CLI_PATH = previous;
    }
  });

  const cacheBust = `test=${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return import(`${MODULE_URL.href}?${cacheBust}`);
}

describe("copilot.mjs", () => {
  it("getCopilotAvailability reads the CLI version without requiring the SDK", async (t) => {
    const cliPath = writeFakeCopilotCli(
      t,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--version") {
  console.log("copilot 1.2.3");
  process.exit(0);
}
console.error("unexpected arguments");
process.exit(1);
`
    );
    const { getCopilotAvailability } = await importCopilotModule(t, cliPath);

    const result = await getCopilotAvailability(process.cwd());

    assert.deepEqual(result, {
      available: true,
      version: "1.2.3",
      error: null
    });
  });

  it("getCopilotAvailability reports unavailable when CLI is missing", async (t) => {
    const { getCopilotAvailability } = await importCopilotModule(t, "/nonexistent/copilot");

    const result = await getCopilotAvailability(process.cwd());

    assert.equal(result.available, false);
    assert.ok(result.error);
  });
});
