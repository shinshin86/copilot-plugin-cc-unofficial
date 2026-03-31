import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  renderCancelReport,
  renderReviewResult,
  renderStatusReport,
  renderStoredJobResult
} from "../plugins/copilot/scripts/lib/render.mjs";

describe("render.mjs", () => {
  it("renders structured review output with Copilot branding and severity ordering", () => {
    const output = renderReviewResult(
      {
        parsed: {
          verdict: "needs-attention",
          summary: "Two issues found.",
          findings: [
            {
              severity: "low",
              title: "Minor issue",
              body: "A small cleanup is needed.",
              file: "src/low.mjs",
              line_start: 8
            },
            {
              severity: "critical",
              title: "Critical issue",
              body: "This can break production.",
              file: "src/high.mjs",
              line_start: 3,
              line_end: 5,
              recommendation: "Add a guard clause."
            }
          ],
          next_steps: ["Fix the critical issue", "Re-run the review"]
        },
        rawOutput: "",
        parseError: null
      },
      {
        reviewLabel: "Adversarial Review",
        targetLabel: "working tree diff",
        reasoningSummary: ["Checked permission boundaries"]
      }
    );

    assert.match(output, /^# Copilot Adversarial Review/m);
    assert.match(output, /Target: working tree diff/);
    assert.match(output, /Verdict: needs-attention/);
    assert.ok(output.indexOf("[critical] Critical issue") < output.indexOf("[low] Minor issue"));
    assert.match(output, /Recommendation: Add a guard clause\./);
    assert.match(output, /Reasoning:/);
    assert.match(output, /Checked permission boundaries/);
  });

  it("renders status output with Copilot commands and session resume hints", () => {
    const output = renderStatusReport({
      sessionRuntime: { label: "sdk" },
      config: { stopReviewGate: true },
      running: [
        {
          id: "job-1",
          kindLabel: "Task",
          status: "running",
          phase: "executing",
          elapsed: "12s",
          threadId: "sess_123",
          summary: "Working"
        }
      ],
      latestFinished: {
        id: "job-2",
        kindLabel: "Review",
        status: "completed",
        duration: "30s",
        title: "Copilot Review",
        threadId: "sess_456",
        summary: "Done"
      },
      recent: [],
      needsReview: true
    });

    assert.match(output, /^# Copilot Status/m);
    assert.match(output, /`\/copilot:status job-1`/);
    assert.match(output, /`\/copilot:cancel job-1`/);
    assert.match(output, /Copilot session ID: sess_123/);
    assert.match(output, /Resume in Copilot: copilot resume sess_123/);
    assert.match(output, /The stop-time review gate is enabled\./);
  });

  it("prefers rendered structured results and appends Copilot session details", () => {
    const output = renderStoredJobResult(
      {
        id: "review-123",
        status: "completed",
        title: "Copilot Adversarial Review",
        jobClass: "review",
        threadId: "sess_123"
      },
      {
        threadId: "sess_123",
        rendered: "# Copilot Adversarial Review\n\nTarget: working tree diff\nVerdict: approve\n",
        result: {
          result: {
            verdict: "approve",
            summary: "Looks good.",
            findings: [],
            next_steps: []
          },
          rawOutput: "{\"verdict\":\"approve\",\"summary\":\"Looks good.\",\"findings\":[],\"next_steps\":[]}"
        }
      }
    );

    assert.match(output, /^# Copilot Adversarial Review/m);
    assert.doesNotMatch(output, /^\{/);
    assert.match(output, /Copilot session ID: sess_123/);
    assert.match(output, /Resume in Copilot: copilot resume sess_123/);
  });

  it("renders cancel output with Copilot-specific command hints", () => {
    const output = renderCancelReport({
      id: "job-9",
      title: "Copilot Task",
      summary: "Stopped by user"
    });

    assert.match(output, /^# Copilot Cancel/m);
    assert.match(output, /Cancelled job-9\./);
    assert.match(output, /Check `\/copilot:status` for the updated queue\./);
  });
});
