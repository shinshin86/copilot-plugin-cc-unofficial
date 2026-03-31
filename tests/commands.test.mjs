import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { parseArgs, splitRawArgumentString } from "../plugins/copilot/scripts/lib/args.mjs";

describe("args.mjs", () => {
  it("parses long and short options with aliases, inline values, and booleans", () => {
    const parsed = parseArgs(
      ["review", "--model=gpt-5.4-mini", "-p", "write", "--wait=false", "-v"],
      {
        valueOptions: ["model", "permissionMode"],
        booleanOptions: ["wait", "verbose"],
        aliasMap: {
          p: "permissionMode",
          v: "verbose"
        }
      }
    );

    assert.deepEqual(parsed, {
      options: {
        model: "gpt-5.4-mini",
        permissionMode: "write",
        wait: false,
        verbose: true
      },
      positionals: ["review"]
    });
  });

  it("preserves unknown flags as positionals and stops parsing after --", () => {
    const parsed = parseArgs(
      ["task", "--unknown", "--", "--wait", "focus text"],
      {
        booleanOptions: ["wait"]
      }
    );

    assert.deepEqual(parsed, {
      options: {},
      positionals: ["task", "--unknown", "--wait", "focus text"]
    });
  });

  it("throws when a value option is missing its argument", () => {
    assert.throws(
      () =>
        parseArgs(["--model"], {
          valueOptions: ["model"]
        }),
      /Missing value for --model/
    );

    assert.throws(
      () =>
        parseArgs(["-m"], {
          valueOptions: ["model"],
          aliasMap: { m: "model" }
        }),
      /Missing value for -m/
    );
  });

  it("splits raw argument strings with quotes and escaped spaces", () => {
    const tokens = splitRawArgumentString(
      `review --model "gpt 5" path\\ with\\ spaces 'focus text' trailing\\\\`
    );

    assert.deepEqual(tokens, [
      "review",
      "--model",
      "gpt 5",
      "path with spaces",
      "focus text",
      "trailing\\"
    ]);
  });

  it("keeps a trailing backslash when the raw input ends while escaping", () => {
    assert.deepEqual(splitRawArgumentString("task trailing\\"), ["task", "trailing\\"]);
  });
});
