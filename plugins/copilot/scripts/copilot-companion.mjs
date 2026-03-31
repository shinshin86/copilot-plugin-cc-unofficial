#!/usr/bin/env node
// Derived from codex-plugin-cc by OpenAI (Apache 2.0). Adapted for Copilot SDK.

import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { parseArgs, splitRawArgumentString } from "./lib/args.mjs";
import {
  abortSession,
  getCopilotAvailability,
  getCopilotSdkAvailability,
  listCopilotSessions,
  resumeCopilotSession,
  sendTask,
  startCopilotSession,
  stopClient
} from "./lib/copilot.mjs";
import { collectReviewContext, ensureGitRepository, resolveReviewTarget } from "./lib/git.mjs";
import { createPermissionHandler, PERMISSION_MODES } from "./lib/permission.mjs";
import { readStdinIfPiped } from "./lib/fs.mjs";
import { binaryAvailable, terminateProcessTree } from "./lib/process.mjs";
import { loadPromptTemplate, interpolateTemplate } from "./lib/prompts.mjs";
import {
  generateJobId,
  getConfig,
  listJobs,
  SESSION_ID_ENV,
  upsertJob,
  writeJobFile
} from "./lib/state.mjs";
import {
  buildSingleJobSnapshot,
  buildStatusSnapshot,
  readStoredJob,
  resolveCancelableJob,
  resolveResultJob,
  sortJobsNewestFirst
} from "./lib/job-control.mjs";
import {
  appendLogLine,
  createJobLogFile,
  createJobProgressUpdater,
  createJobRecord,
  createProgressReporter,
  nowIso,
  runTrackedJob
} from "./lib/tracked-jobs.mjs";
import {
  renderCancelReport,
  renderJobStatusReport,
  renderReviewResult,
  renderSetupReport,
  renderStatusReport,
  renderStoredJobResult,
  renderTaskResult
} from "./lib/render.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEFAULT_CONTINUE_PROMPT = "Continue the previous Copilot task from the current repository state.";
const RESUME_SESSION_LOOKBACK_MS = 1000 * 60 * 60 * 24 * 7;

function printUsage() {
  console.log(
    [
      "Usage:",
      "  node scripts/copilot-companion.mjs setup [--json]",
      "  node scripts/copilot-companion.mjs review [--wait|--background] [--base <ref>] [--scope <auto|working-tree|branch>] [--json]",
      "  node scripts/copilot-companion.mjs adversarial-review [--wait|--background] [--base <ref>] [--scope <auto|working-tree|branch>] [focus text] [--json]",
      "  node scripts/copilot-companion.mjs task [--background] [--write] [--resume-last|--resume] [--json] [prompt]",
      "  node scripts/copilot-companion.mjs review-worker --job-id <id> [--cwd <dir>]",
      "  node scripts/copilot-companion.mjs task-worker --job-id <id> [--cwd <dir>]",
      "  node scripts/copilot-companion.mjs status [job-id] [--all] [--json]",
      "  node scripts/copilot-companion.mjs result [job-id] [--json]",
      "  node scripts/copilot-companion.mjs cancel [job-id] [--json]",
      "  node scripts/copilot-companion.mjs task-resume-candidate [--json]"
    ].join("\n")
  );
}

function outputResult(value, asJson) {
  if (asJson) {
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  process.stdout.write(value);
}

function outputCommandResult(payload, rendered, asJson) {
  outputResult(asJson ? payload : rendered, asJson);
}

function normalizeArgv(argv) {
  if (argv.length === 1) {
    const [raw] = argv;
    if (!raw || !raw.trim()) {
      return [];
    }
    return splitRawArgumentString(raw);
  }
  return argv;
}

function parseCommandInput(argv, config = {}) {
  return parseArgs(normalizeArgv(argv), {
    ...config,
    aliasMap: {
      C: "cwd",
      ...(config.aliasMap ?? {})
    }
  });
}

function resolveCommandCwd(options = {}) {
  return options.cwd ? path.resolve(process.cwd(), options.cwd) : process.cwd();
}

function resolveCommandWorkspace(options = {}) {
  return resolveWorkspaceRoot(resolveCommandCwd(options));
}

function getCurrentSessionId(options = {}) {
  return options.env?.[SESSION_ID_ENV] ?? process.env[SESSION_ID_ENV] ?? null;
}

function shorten(text, limit = 96) {
  const normalized = String(text ?? "").trim().replace(/\s+/g, " ");
  if (!normalized) {
    return "";
  }
  if (normalized.length <= limit) {
    return normalized;
  }
  return `${normalized.slice(0, limit - 3)}...`;
}

function firstMeaningfulLine(text, fallback) {
  const line = String(text ?? "")
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find(Boolean);
  return line ?? fallback;
}

function isObject(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function pickFirstString(values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function getPathValue(value, keys) {
  let current = value;
  for (const key of keys) {
    if (!isObject(current) && !Array.isArray(current)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

function extractSessionId(value, options = {}) {
  const candidates = [
    getPathValue(value, ["sessionId"]),
    getPathValue(value, ["threadId"]),
    getPathValue(value, ["conversationId"]),
    getPathValue(value, ["session", "sessionId"]),
    getPathValue(value, ["session", "threadId"]),
    getPathValue(value, ["result", "sessionId"]),
    getPathValue(value, ["result", "threadId"])
  ];

  if (options.allowBareId) {
    candidates.push(getPathValue(value, ["id"]), getPathValue(value, ["session", "id"]));
  }

  return pickFirstString(candidates);
}

function extractTurnId(value) {
  return pickFirstString([
    getPathValue(value, ["turnId"]),
    getPathValue(value, ["messageId"]),
    getPathValue(value, ["result", "turnId"]),
    getPathValue(value, ["result", "messageId"]),
    getPathValue(value, ["reply", "id"])
  ]);
}

function extractTextFromContent(value) {
  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => extractTextFromContent(entry))
      .filter((entry) => typeof entry === "string" && entry.trim());
    return parts.length > 0 ? parts.join("\n") : "";
  }

  if (!isObject(value)) {
    return "";
  }

  if (typeof value.text === "string" && value.text.trim()) {
    return value.text;
  }
  if (typeof value.content === "string" && value.content.trim()) {
    return value.content;
  }
  if (Array.isArray(value.content)) {
    return extractTextFromContent(value.content);
  }

  for (const key of ["message", "finalMessage", "reply", "output", "response", "result"]) {
    const nested = extractTextFromContent(value[key]);
    if (nested.trim()) {
      return nested;
    }
  }

  return "";
}

function extractTaskOutput(value) {
  return extractTextFromContent(value).trim();
}

function extractTimestamp(value) {
  const candidates = [
    value?.updatedAt,
    value?.lastUpdatedAt,
    value?.modifiedAt,
    value?.createdAt,
    value?.lastUsedAt
  ];
  for (const candidate of candidates) {
    const timestamp = Date.parse(candidate ?? "");
    if (Number.isFinite(timestamp)) {
      return timestamp;
    }
  }
  return 0;
}

function formatErrorDetail(error, fallback) {
  if (!error) {
    return fallback;
  }
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  if (isObject(error)) {
    return pickFirstString([error.message, error.detail, error.code, fallback]) ?? fallback;
  }
  return String(error);
}

function extractJsonCandidate(rawOutput) {
  const trimmed = String(rawOutput ?? "").trim();
  if (!trimmed) {
    return "";
  }

  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fencedMatch?.[1]) {
    return fencedMatch[1].trim();
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }

  return trimmed;
}

function parseStructuredOutput(rawOutput, fallback = {}) {
  if (!rawOutput) {
    return {
      parsed: null,
      parseError: fallback.failureMessage ?? "Copilot did not return a final structured message.",
      rawOutput: rawOutput ?? "",
      ...fallback
    };
  }

  const candidate = extractJsonCandidate(rawOutput);
  try {
    return {
      parsed: JSON.parse(candidate),
      parseError: null,
      rawOutput,
      ...fallback
    };
  } catch (error) {
    return {
      parsed: null,
      parseError: error instanceof Error ? error.message : String(error),
      rawOutput,
      ...fallback
    };
  }
}

async function ensureCopilotReady(cwd) {
  const availability = await getCopilotAvailability(cwd);
  if (!availability.available) {
    throw new Error(
      `Copilot CLI is not available. ${formatErrorDetail(
        availability.error,
        "Install or expose the `copilot` CLI, then rerun /copilot:setup."
      )}`
    );
  }
}

async function buildSetupReport(cwd) {
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const [copilot, sdkStatus] = await Promise.all([
    getCopilotAvailability(cwd),
    getCopilotSdkAvailability()
  ]);
  const nodeStatus = binaryAvailable("node", ["--version"], { cwd });
  const npmStatus = binaryAvailable("npm", ["--version"], { cwd });
  const config = getConfig(workspaceRoot);
  const statusReport = buildStatusSnapshot(cwd);
  const nextSteps = [];

  if (!copilot.available) {
    nextSteps.push("Install or expose the `copilot` CLI.");
  }
  if (!nodeStatus.available) {
    nextSteps.push("Install Node.js 18.18+.");
  }
  if (!sdkStatus.available) {
    nextSteps.push("Install `@github/copilot-sdk` in the plugin package.");
  }

  return {
    ready: nodeStatus.available && copilot.available && sdkStatus.available,
    node: nodeStatus,
    npm: npmStatus,
    copilot: {
      available: copilot.available,
      detail: copilot.available ? copilot.version ?? "ok" : formatErrorDetail(copilot.error, "unavailable")
    },
    sdk: {
      available: sdkStatus.available,
      detail: sdkStatus.available ? "importable" : formatErrorDetail(sdkStatus.error, "not importable")
    },
    sessionRuntime: statusReport.sessionRuntime,
    reviewGateEnabled: Boolean(config.stopReviewGate),
    actionsTaken: [],
    nextSteps
  };
}

function getJobKindLabel(kind, jobClass) {
  if (kind === "adversarial-review") {
    return "adversarial-review";
  }
  if (kind === "task") {
    return "rescue";
  }
  return jobClass === "review" ? "review" : kind;
}

function createCompanionJob({ prefix, kind, title, workspaceRoot, jobClass, summary, write = false }) {
  return createJobRecord({
    id: generateJobId(prefix),
    kind,
    kindLabel: getJobKindLabel(kind, jobClass),
    title,
    workspaceRoot,
    jobClass,
    summary,
    write
  });
}

function createTrackedProgress(job, options = {}) {
  const logFile = options.logFile ?? createJobLogFile(job.workspaceRoot, job.id, job.title);
  return {
    logFile,
    progress: createProgressReporter({
      stderr: Boolean(options.stderr),
      logFile,
      onEvent: createJobProgressUpdater(job.workspaceRoot, job.id)
    })
  };
}

function buildTaskRunMetadata({ prompt, resumeLast = false }) {
  return {
    title: resumeLast ? "Copilot Resume" : "Copilot Task",
    summary: shorten(prompt || DEFAULT_CONTINUE_PROMPT)
  };
}

function buildReviewPrompt(context, options = {}) {
  const templateName = options.templateName ?? "review";
  const template = loadPromptTemplate(ROOT_DIR, templateName);
  const metadata = [
    `Repository root: ${context.repoRoot}`,
    `Current branch: ${context.branch}`,
    `Target: ${context.target.label}`,
    `Summary: ${context.summary}`,
    context.metadata
  ]
    .filter(Boolean)
    .join("\n");

  return interpolateTemplate(template, {
    TARGET_LABEL: context.target.label,
    REVIEW_METADATA: metadata,
    FILE_LIST: context.fileListText,
    DIFF_CONTENT: context.diffContent,
    USER_FOCUS: options.focusText?.trim() || "No extra focus provided."
  });
}

function buildReviewJobMetadata(reviewName, target) {
  return {
    kind: reviewName === "Adversarial Review" ? "adversarial-review" : "review",
    title: reviewName === "Review" ? "Copilot Review" : `Copilot ${reviewName}`,
    summary: `${reviewName} ${target.label}`
  };
}

function buildTaskJob(workspaceRoot, taskMetadata, write) {
  return createCompanionJob({
    prefix: "task",
    kind: "task",
    title: taskMetadata.title,
    workspaceRoot,
    jobClass: "task",
    summary: taskMetadata.summary,
    write
  });
}

function buildReviewJob(workspaceRoot, reviewMetadata) {
  return createCompanionJob({
    prefix: "review",
    kind: reviewMetadata.kind,
    title: reviewMetadata.title,
    workspaceRoot,
    jobClass: "review",
    summary: reviewMetadata.summary
  });
}

function buildTaskRequest({ cwd, prompt, write, resumeLast, jobId }) {
  return {
    cwd,
    prompt,
    write,
    resumeLast,
    jobId
  };
}

function buildReviewRequest({ cwd, base, scope, jobId, reviewName, focusText }) {
  return {
    cwd,
    base,
    scope,
    reviewName,
    focusText,
    jobId
  };
}

function readTaskPrompt(positionals) {
  const positionalPrompt = positionals.join(" ");
  return positionalPrompt || readStdinIfPiped();
}

function requireTaskRequest(prompt, resumeLast) {
  if (!prompt && !resumeLast) {
    throw new Error("Provide a prompt, piped stdin, or use --resume-last.");
  }
}

function renderQueuedTaskLaunch(payload) {
  return `${payload.title} started in the background as ${payload.jobId}. Check /copilot:status ${payload.jobId} for progress.\n`;
}

function renderQueuedReviewLaunch(payload) {
  return `${payload.title} started in the background as ${payload.jobId}. Check /copilot:status ${payload.jobId} for progress.\n`;
}

async function runForegroundCommand(job, runner, options = {}) {
  const { logFile, progress } = createTrackedProgress(job, {
    logFile: options.logFile,
    stderr: !options.json
  });
  const execution = await runTrackedJob(job, () => runner(progress), { logFile });
  outputResult(options.json ? execution.payload : execution.rendered, options.json);
  if (execution.exitStatus !== 0) {
    process.exitCode = execution.exitStatus;
  }
  return execution;
}

function spawnDetachedWorker(cwd, subcommand, jobId) {
  const child = spawn(process.execPath, [SCRIPT_PATH, subcommand, "--cwd", cwd, "--job-id", jobId], {
    cwd,
    env: process.env,
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  child.unref();
  return child;
}

function enqueueBackgroundJob(cwd, workerSubcommand, job, request) {
  const { logFile } = createTrackedProgress(job);
  appendLogLine(logFile, "Queued for background execution.");

  const child = spawnDetachedWorker(cwd, workerSubcommand, job.id);
  const queuedRecord = {
    ...job,
    status: "queued",
    phase: "queued",
    pid: child.pid ?? null,
    logFile,
    request
  };
  writeJobFile(job.workspaceRoot, job.id, queuedRecord);
  upsertJob(job.workspaceRoot, queuedRecord);

  return {
    payload: {
      jobId: job.id,
      status: "queued",
      title: job.title,
      summary: job.summary,
      logFile
    }
  };
}

function enqueueBackgroundTask(cwd, job, request) {
  return enqueueBackgroundJob(cwd, "task-worker", job, request);
}

function enqueueBackgroundReview(cwd, job, request) {
  return enqueueBackgroundJob(cwd, "review-worker", job, request);
}

function isActiveTaskJob(job) {
  return job?.jobClass === "task" && (job.status === "queued" || job.status === "running");
}

function isCompletedTaskResumeJob(job) {
  return job?.jobClass === "task" && job.status === "completed" && job.threadId;
}

function listScopedTaskJobs(workspaceRoot, options = {}) {
  const sessionId = getCurrentSessionId(options);
  return sortJobsNewestFirst(listJobs(workspaceRoot))
    .filter((job) => job.jobClass === "task")
    .filter((job) => job.id !== options.excludeJobId)
    .filter((job) => !sessionId || job.sessionId === sessionId);
}

async function resolveTaskResumeCandidate(cwd, options = {}) {
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const sessionId = getCurrentSessionId(options);
  const jobs = listScopedTaskJobs(workspaceRoot, options);
  const activeTask = jobs.find((job) => isActiveTaskJob(job));
  if (activeTask) {
    return {
      sessionId,
      blockingJob: activeTask,
      candidate: null
    };
  }

  const trackedTask = jobs.find((job) => isCompletedTaskResumeJob(job));
  if (trackedTask) {
    return {
      sessionId,
      blockingJob: null,
      candidate: {
        source: "job",
        sessionId: trackedTask.threadId,
        candidate: trackedTask
      }
    };
  }

  if (sessionId) {
    return {
      sessionId,
      blockingJob: null,
      candidate: null
    };
  }

  const sessionsResult = await listCopilotSessions(workspaceRoot, { cwd: workspaceRoot });
  if (sessionsResult.error) {
    return {
      sessionId,
      blockingJob: null,
      candidate: null
    };
  }

  const sessions = Array.isArray(sessionsResult.sessions) ? sessionsResult.sessions : [];
  const recentSession = sessions
    .filter((session) => extractSessionId(session, { allowBareId: true }))
    .filter((session) => {
      const updatedAt = extractTimestamp(session);
      return updatedAt === 0 || Date.now() - updatedAt <= RESUME_SESSION_LOOKBACK_MS;
    })
    .sort((left, right) => extractTimestamp(right) - extractTimestamp(left))[0];

  if (!recentSession) {
    return {
      sessionId,
      blockingJob: null,
      candidate: null
    };
  }

  return {
    sessionId,
    blockingJob: null,
    candidate: {
      source: "session",
      sessionId: extractSessionId(recentSession, { allowBareId: true }),
      candidate: recentSession
    }
  };
}

function buildTaskSessionOptions(write) {
  const permissionMode = write ? PERMISSION_MODES.WRITE : PERMISSION_MODES.READ_ONLY;
  return {
    onPermissionRequest: createPermissionHandler(permissionMode)
  };
}

function buildReviewSessionOptions() {
  return {
    onPermissionRequest: createPermissionHandler(PERMISSION_MODES.READ_ONLY)
  };
}

async function executeReviewRun(request) {
  await ensureCopilotReady(request.cwd);
  ensureGitRepository(request.cwd);

  const target = resolveReviewTarget(request.cwd, {
    base: request.base,
    scope: request.scope
  });
  const context = collectReviewContext(request.cwd, target);
  const reviewName = request.reviewName ?? "Review";
  const focusText = request.focusText?.trim() ?? "";
  const prompt = buildReviewPrompt(context, {
    templateName: reviewName === "Adversarial Review" ? "adversarial-review" : "review",
    focusText
  });

  request.onProgress?.({
    message: `Collected review context for ${target.label}.`,
    phase: "starting"
  });

  const sessionLaunch = await startCopilotSession(context.repoRoot, buildReviewSessionOptions());
  if (sessionLaunch.error || !sessionLaunch.session) {
    throw new Error(formatErrorDetail(sessionLaunch.error, `Failed to start a Copilot ${reviewName.toLowerCase()} session.`));
  }

  const { client, session } = sessionLaunch;
  const initialThreadId = extractSessionId(session, { allowBareId: true });
  if (initialThreadId) {
    request.onProgress?.({
      message: `Copilot ${reviewName.toLowerCase()} session ready: ${initialThreadId}.`,
      phase: "reviewing",
      threadId: initialThreadId
    });
  }

  try {
    const taskResponse = await sendTask(session, prompt);
    if (taskResponse.error) {
      throw new Error(formatErrorDetail(taskResponse.error, `Copilot ${reviewName.toLowerCase()} failed.`));
    }

    const threadId = extractSessionId(taskResponse.result) ?? extractSessionId(session, { allowBareId: true });
    const turnId = extractTurnId(taskResponse.result);
    const rawOutput = extractTaskOutput(taskResponse.result);
    const parsed = parseStructuredOutput(rawOutput, {
      failureMessage: "Copilot did not return a final structured review."
    });
    const exitStatus = parsed.parsed ? 0 : 1;

    request.onProgress?.({
      message: threadId ? `${reviewName} completed in session ${threadId}.` : `${reviewName} completed.`,
      phase: exitStatus === 0 ? "done" : "failed",
      threadId,
      turnId
    });

    const rendered = renderReviewResult(parsed, {
      reviewLabel: reviewName,
      targetLabel: context.target.label
    });

    return {
      exitStatus,
      threadId,
      turnId,
      payload: {
        status: exitStatus,
        review: reviewName,
        target,
        threadId,
        turnId,
        context: {
          repoRoot: context.repoRoot,
          branch: context.branch,
          summary: context.summary,
          fileList: context.fileList
        },
        copilot: {
          stdout: rawOutput
        },
        result: parsed.parsed,
        rawOutput: parsed.rawOutput,
        parseError: parsed.parseError
      },
      rendered,
      summary: parsed.parsed?.summary ?? parsed.parseError ?? firstMeaningfulLine(rawOutput, `Copilot ${reviewName} finished.`),
      jobTitle: `Copilot ${reviewName}`,
      jobClass: "review",
      targetLabel: context.target.label
    };
  } finally {
    const stopResult = await stopClient(client);
    if (stopResult.error) {
      request.onProgress?.({
        message: `Copilot client stop reported an error: ${formatErrorDetail(stopResult.error, "unknown error")}.`
      });
    }
  }
}

async function executeTaskRun(request) {
  await ensureCopilotReady(request.cwd);

  const taskMetadata = buildTaskRunMetadata({
    prompt: request.prompt,
    resumeLast: request.resumeLast
  });
  const sessionOptions = buildTaskSessionOptions(Boolean(request.write));
  const prompt = request.prompt || (request.resumeLast ? DEFAULT_CONTINUE_PROMPT : "");
  let resumedSessionId = null;

  if (!prompt) {
    throw new Error("Provide a prompt, piped stdin, or use --resume-last.");
  }

  let sessionLaunch;
  if (request.resumeLast) {
    const resumeResolution = await resolveTaskResumeCandidate(request.cwd, {
      excludeJobId: request.jobId
    });
    if (resumeResolution.blockingJob) {
      throw new Error(
        `Task ${resumeResolution.blockingJob.id} is still running. Use /copilot:status ${resumeResolution.blockingJob.id} before resuming it.`
      );
    }
    if (!resumeResolution.candidate?.sessionId) {
      throw new Error("No previous Copilot task session was found for this repository.");
    }
    resumedSessionId = resumeResolution.candidate.sessionId;
    request.onProgress?.({
      message: `Resuming Copilot session ${resumedSessionId}.`,
      phase: "starting",
      threadId: resumedSessionId
    });
    sessionLaunch = await resumeCopilotSession(request.cwd, resumedSessionId, sessionOptions);
  } else {
    request.onProgress?.({
      message: "Starting Copilot session.",
      phase: "starting"
    });
    sessionLaunch = await startCopilotSession(request.cwd, sessionOptions);
  }

  if (sessionLaunch.error || !sessionLaunch.session) {
    throw new Error(formatErrorDetail(sessionLaunch.error, "Failed to start a Copilot session."));
  }

  const { client, session } = sessionLaunch;
  const initialThreadId = extractSessionId(session, { allowBareId: true }) ?? resumedSessionId;
  if (initialThreadId) {
    request.onProgress?.({
      message: `Copilot session ready: ${initialThreadId}.`,
      phase: "running",
      threadId: initialThreadId
    });
  }

  try {
    const taskResponse = await sendTask(session, prompt);
    if (taskResponse.error) {
      throw new Error(formatErrorDetail(taskResponse.error, "Copilot task failed."));
    }

    const threadId =
      extractSessionId(taskResponse.result) ??
      extractSessionId(session, { allowBareId: true }) ??
      resumedSessionId;
    const turnId = extractTurnId(taskResponse.result);
    const rawOutput = extractTaskOutput(taskResponse.result);
    const failureMessage = rawOutput ? "" : "Copilot did not return a final message.";

    request.onProgress?.({
      message: threadId ? `Task completed in session ${threadId}.` : "Task completed.",
      phase: "done",
      threadId,
      turnId
    });

    const rendered = renderTaskResult(
      {
        rawOutput,
        failureMessage
      },
      {
        title: taskMetadata.title,
        jobId: request.jobId ?? null,
        write: Boolean(request.write)
      }
    );

    return {
      exitStatus: 0,
      threadId,
      turnId,
      payload: {
        status: 0,
        threadId,
        turnId,
        rawOutput,
        prompt,
        resumed: Boolean(request.resumeLast),
        write: Boolean(request.write)
      },
      rendered,
      summary: firstMeaningfulLine(rawOutput, `${taskMetadata.title} finished.`),
      jobTitle: taskMetadata.title,
      jobClass: "task",
      write: Boolean(request.write)
    };
  } finally {
    const stopResult = await stopClient(client);
    if (stopResult.error) {
      request.onProgress?.({
        message: `Copilot client stop reported an error: ${formatErrorDetail(stopResult.error, "unknown error")}.`
      });
    }
  }
}

function validateReviewRequest(focusText) {
  if (!focusText.trim()) {
    return;
  }

  throw new Error(
    `\`/copilot:review\` does not support custom focus text. Retry with \`/copilot:adversarial-review ${focusText.trim()}\` for a challenge review.`
  );
}

async function handleSetup(argv) {
  const { options } = parseCommandInput(argv, {
    valueOptions: ["cwd"],
    booleanOptions: ["json"]
  });

  const cwd = resolveCommandCwd(options);
  const report = await buildSetupReport(cwd);
  outputResult(options.json ? report : renderSetupReport(report), options.json);
}

async function handleReviewCommand(argv, config) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "base", "scope"],
    booleanOptions: ["json", "wait", "background"]
  });

  if (options.wait && options.background) {
    throw new Error("Choose either --wait or --background.");
  }

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const focusText = positionals.join(" ").trim();
  config.validateRequest?.(focusText);
  const target = resolveReviewTarget(cwd, {
    base: options.base,
    scope: options.scope
  });
  const reviewMetadata = buildReviewJobMetadata(config.reviewName, target);

  if (options.background) {
    await ensureCopilotReady(cwd);
    ensureGitRepository(cwd);

    const job = buildReviewJob(workspaceRoot, reviewMetadata);
    const request = buildReviewRequest({
      cwd,
      base: options.base,
      scope: options.scope,
      reviewName: config.reviewName,
      focusText,
      jobId: job.id
    });
    const { payload } = enqueueBackgroundReview(cwd, job, request);
    outputCommandResult(payload, renderQueuedReviewLaunch(payload), options.json);
    return;
  }

  const job = buildReviewJob(workspaceRoot, reviewMetadata);
  await runForegroundCommand(
    job,
    (progress) =>
      executeReviewRun({
        cwd,
        base: options.base,
        scope: options.scope,
        reviewName: config.reviewName,
        focusText,
        jobId: job.id,
        onProgress: progress
      }),
    { json: options.json }
  );
}

async function handleReview(argv) {
  return handleReviewCommand(argv, {
    reviewName: "Review",
    validateRequest: validateReviewRequest
  });
}

async function handleAdversarialReview(argv) {
  return handleReviewCommand(argv, {
    reviewName: "Adversarial Review"
  });
}

async function handleTask(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd"],
    booleanOptions: ["json", "write", "resume-last", "resume", "background"]
  });

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const prompt = readTaskPrompt(positionals);
  const resumeLast = Boolean(options["resume-last"] || options.resume);
  const write = Boolean(options.write);
  const taskMetadata = buildTaskRunMetadata({
    prompt,
    resumeLast
  });

  if (options.background) {
    await ensureCopilotReady(cwd);
    requireTaskRequest(prompt, resumeLast);

    const job = buildTaskJob(workspaceRoot, taskMetadata, write);
    const request = buildTaskRequest({
      cwd,
      prompt,
      write,
      resumeLast,
      jobId: job.id
    });
    const { payload } = enqueueBackgroundTask(cwd, job, request);
    outputCommandResult(payload, renderQueuedTaskLaunch(payload), options.json);
    return;
  }

  const job = buildTaskJob(workspaceRoot, taskMetadata, write);
  await runForegroundCommand(
    job,
    (progress) =>
      executeTaskRun({
        cwd,
        prompt,
        write,
        resumeLast,
        jobId: job.id,
        onProgress: progress
      }),
    { json: options.json }
  );
}

async function handleTaskWorker(argv) {
  const { options } = parseCommandInput(argv, {
    valueOptions: ["cwd", "job-id"]
  });

  if (!options["job-id"]) {
    throw new Error("Missing required --job-id for task-worker.");
  }

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const storedJob = readStoredJob(workspaceRoot, options["job-id"]);
  if (!storedJob) {
    throw new Error(`No stored job found for ${options["job-id"]}.`);
  }

  const request = storedJob.request;
  if (!isObject(request)) {
    throw new Error(`Stored job ${options["job-id"]} is missing its task request payload.`);
  }

  const { logFile, progress } = createTrackedProgress(
    {
      ...storedJob,
      workspaceRoot
    },
    {
      logFile: storedJob.logFile ?? null
    }
  );

  const execution = await runTrackedJob(
    {
      ...storedJob,
      workspaceRoot,
      logFile
    },
    () =>
      executeTaskRun({
        ...request,
        cwd,
        onProgress: progress
      }),
    { logFile }
  );
  if (execution.exitStatus !== 0) {
    process.exitCode = execution.exitStatus;
  }
}

async function handleReviewWorker(argv) {
  const { options } = parseCommandInput(argv, {
    valueOptions: ["cwd", "job-id"]
  });

  if (!options["job-id"]) {
    throw new Error("Missing required --job-id for review-worker.");
  }

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const storedJob = readStoredJob(workspaceRoot, options["job-id"]);
  if (!storedJob) {
    throw new Error(`No stored job found for ${options["job-id"]}.`);
  }

  const request = storedJob.request;
  if (!isObject(request)) {
    throw new Error(`Stored job ${options["job-id"]} is missing its review request payload.`);
  }

  const { logFile, progress } = createTrackedProgress(
    {
      ...storedJob,
      workspaceRoot
    },
    {
      logFile: storedJob.logFile ?? null
    }
  );

  const execution = await runTrackedJob(
    {
      ...storedJob,
      workspaceRoot,
      logFile
    },
    () =>
      executeReviewRun({
        ...request,
        cwd: request.cwd ?? cwd,
        onProgress: progress
      }),
    { logFile }
  );
  if (execution.exitStatus !== 0) {
    process.exitCode = execution.exitStatus;
  }
}

async function handleStatus(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd"],
    booleanOptions: ["json", "all"]
  });

  const cwd = resolveCommandCwd(options);
  const reference = positionals[0] ?? "";
  if (reference) {
    const snapshot = buildSingleJobSnapshot(cwd, reference);
    outputCommandResult(snapshot, renderJobStatusReport(snapshot.job), options.json);
    return;
  }

  const report = buildStatusSnapshot(cwd, { all: options.all });
  outputResult(options.json ? report : renderStatusReport(report), options.json);
}

function handleResult(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd"],
    booleanOptions: ["json"]
  });

  const cwd = resolveCommandCwd(options);
  const reference = positionals[0] ?? "";
  const { workspaceRoot, job } = resolveResultJob(cwd, reference);
  const storedJob = readStoredJob(workspaceRoot, job.id);
  const payload = {
    job,
    storedJob
  };

  outputCommandResult(payload, renderStoredJobResult(job, storedJob), options.json);
}

async function handleCancel(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd"],
    booleanOptions: ["json"]
  });

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const reference = positionals[0] ?? "";
  const resolution = reference
    ? resolveCancelableJob(cwd, reference)
    : (() => {
        const sessionId = getCurrentSessionId(options);
        const activeJobs = sortJobsNewestFirst(listJobs(workspaceRoot))
          .filter((candidate) => candidate.status === "queued" || candidate.status === "running")
          .filter((candidate) => !sessionId || candidate.sessionId === sessionId);

        if (activeJobs.length === 1) {
          return { workspaceRoot, job: activeJobs[0] };
        }
        if (activeJobs.length > 1) {
          throw new Error("Multiple Copilot jobs are active. Pass a job id to /copilot:cancel.");
        }
        throw new Error(
          sessionId ? "No active Copilot jobs to cancel for the current session." : "No active Copilot jobs to cancel."
        );
      })();
  const { job } = resolution;
  const existing = readStoredJob(workspaceRoot, job.id) ?? {};
  const threadId = existing.threadId ?? job.threadId ?? null;
  const logFile = existing.logFile ?? job.logFile ?? null;

  let sessionAbortAttempted = false;
  let sessionAborted = false;
  let sessionAbortDetail = null;

  if (threadId) {
    let resumedClient = null;
    try {
      sessionAbortAttempted = true;
      const resumed = await resumeCopilotSession(cwd, threadId);
      if (resumed.error || !resumed.session) {
        sessionAbortDetail = formatErrorDetail(resumed.error, `Failed to resume Copilot session ${threadId}.`);
      } else {
        resumedClient = resumed.client;
        const aborted = await abortSession(resumed.session);
        sessionAborted = Boolean(aborted.aborted);
        if (aborted.error) {
          sessionAbortDetail = formatErrorDetail(aborted.error, `Failed to abort Copilot session ${threadId}.`);
        }
      }
    } finally {
      if (resumedClient) {
        const stopResult = await stopClient(resumedClient);
        if (!sessionAbortDetail && stopResult.error) {
          sessionAbortDetail = formatErrorDetail(
            stopResult.error,
            `Failed to stop Copilot client after aborting session ${threadId}.`
          );
        }
      }
    }
  }

  const processTermination = terminateProcessTree(job.pid ?? Number.NaN);

  if (sessionAbortAttempted) {
    appendLogLine(
      logFile,
      sessionAborted
        ? `Requested Copilot session abort for ${threadId}.`
        : `Copilot session abort failed${sessionAbortDetail ? `: ${sessionAbortDetail}` : "."}`
    );
  }
  if (processTermination.attempted) {
    appendLogLine(
      logFile,
      processTermination.delivered
        ? `Sent termination signal via ${processTermination.method ?? "unknown"} for PID ${job.pid}.`
        : `No running process found for PID ${job.pid}.`
    );
  }
  appendLogLine(logFile, "Cancelled by user.");

  const completedAt = nowIso();
  const nextJob = {
    ...job,
    status: "cancelled",
    phase: "cancelled",
    pid: null,
    completedAt,
    errorMessage: "Cancelled by user."
  };

  writeJobFile(workspaceRoot, job.id, {
    ...existing,
    ...nextJob,
    cancelledAt: completedAt
  });
  upsertJob(workspaceRoot, {
    id: job.id,
    status: "cancelled",
    phase: "cancelled",
    pid: null,
    errorMessage: "Cancelled by user.",
    completedAt
  });

  const payload = {
    jobId: job.id,
    status: "cancelled",
    title: job.title,
    sessionAbortAttempted,
    sessionAborted,
    processTerminationAttempted: processTermination.attempted,
    processTerminated: processTermination.delivered
  };
  if (sessionAbortDetail) {
    payload.sessionAbortDetail = sessionAbortDetail;
  }

  outputCommandResult(payload, renderCancelReport(nextJob), options.json);
}

function normalizeResumeCandidate(candidate) {
  if (!candidate) {
    return null;
  }

  if (candidate.source === "job") {
    const job = candidate.candidate;
    return {
      id: job.id,
      status: job.status,
      title: job.title ?? null,
      summary: job.summary ?? null,
      threadId: candidate.sessionId,
      completedAt: job.completedAt ?? null,
      updatedAt: job.updatedAt ?? null,
      source: "job"
    };
  }

  const session = candidate.candidate;
  return {
    id: null,
    status: "available",
    title: pickFirstString([session?.title, session?.name]) ?? null,
    summary: null,
    threadId: candidate.sessionId,
    completedAt: null,
    updatedAt: pickFirstString([session?.updatedAt, session?.lastUpdatedAt, session?.createdAt]) ?? null,
    source: "session"
  };
}

async function handleTaskResumeCandidate(argv) {
  const { options } = parseCommandInput(argv, {
    valueOptions: ["cwd"],
    booleanOptions: ["json"]
  });

  const cwd = resolveCommandCwd(options);
  const resolution = await resolveTaskResumeCandidate(cwd);
  const candidate = normalizeResumeCandidate(resolution.candidate);
  const blockingJob = resolution.blockingJob
    ? {
        id: resolution.blockingJob.id,
        status: resolution.blockingJob.status,
        title: resolution.blockingJob.title ?? null,
        summary: resolution.blockingJob.summary ?? null
      }
    : null;

  const payload = {
    available: Boolean(candidate),
    sessionId: resolution.sessionId,
    blockingJob,
    candidate
  };

  const rendered = blockingJob
    ? `No resumable task found: ${blockingJob.id} is still ${blockingJob.status}. Check /copilot:status ${blockingJob.id} first.\n`
    : candidate
      ? `Resumable task found: ${candidate.threadId}${candidate.id ? ` (${candidate.id})` : ""}.\n`
      : "No resumable task found for this session.\n";
  outputCommandResult(payload, rendered, options.json);
}

async function main() {
  const [subcommand, ...argv] = process.argv.slice(2);
  if (!subcommand || subcommand === "help" || subcommand === "--help") {
    printUsage();
    return;
  }

  switch (subcommand) {
    case "setup":
      await handleSetup(argv);
      break;
    case "review":
      await handleReview(argv);
      break;
    case "adversarial-review":
      await handleAdversarialReview(argv);
      break;
    case "review-worker":
      await handleReviewWorker(argv);
      break;
    case "task":
      await handleTask(argv);
      break;
    case "task-worker":
      await handleTaskWorker(argv);
      break;
    case "status":
      await handleStatus(argv);
      break;
    case "result":
      handleResult(argv);
      break;
    case "cancel":
      await handleCancel(argv);
      break;
    case "task-resume-candidate":
      await handleTaskResumeCandidate(argv);
      break;
    default:
      throw new Error(`Unknown subcommand: ${subcommand}`);
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
