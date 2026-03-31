// Copilot SDK adapter — isolates @github/copilot-sdk dependency.
import { spawnSync } from "node:child_process";
import process from "node:process";

import { createPermissionHandler, PERMISSION_MODES } from "./permission.mjs";

const DEFAULT_CLI_COMMAND = process.env.COPILOT_CLI_PATH || "copilot";
const DEFAULT_PERMISSION_DENIED_KIND = "denied-by-rules";
const COPILOT_SDK_MODULE = "@github/copilot-sdk";

function serializeError(error, extra = {}) {
  if (!error) {
    return null;
  }

  const normalized = typeof error === "object" ? error : new Error(String(error));
  return {
    name: normalized.name ?? "Error",
    message: normalized.message ?? String(error),
    code: normalized.code ?? normalized.errno ?? null,
    ...("stack" in normalized && normalized.stack ? { stack: normalized.stack } : {}),
    ...extra
  };
}

function runCliCommand(cwd, args, options = {}) {
  const command = options.cliPath ?? DEFAULT_CLI_COMMAND;
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: options.env
  });

  return {
    command,
    args,
    status: result.status ?? 0,
    signal: result.signal ?? null,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null
  };
}

function extractVersion(output) {
  const text = String(output ?? "").trim();
  if (!text) {
    return null;
  }

  const match = text.match(/\b\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?\b/);
  return match?.[0] ?? text.split(/\s+/)[0] ?? null;
}


async function withCwd(cwd, action) {
  if (!cwd || cwd === process.cwd()) {
    return action();
  }

  const previousCwd = process.cwd();
  process.chdir(cwd);
  try {
    return await action();
  } finally {
    process.chdir(previousCwd);
  }
}

function normalizeSystemMessage(systemMessage) {
  if (systemMessage == null) {
    return undefined;
  }

  if (typeof systemMessage === "string") {
    return {
      mode: "replace",
      content: systemMessage
    };
  }

  return systemMessage;
}

function buildClientOptions(options = {}) {
  const clientOptions = {
    autoStart: false,
    ...(options.clientOptions ?? {})
  };

  const allowedKeys = [
    "cliPath",
    "cliArgs",
    "cliUrl",
    "port",
    "useStdio",
    "logLevel",
    "githubToken",
    "useLoggedInUser",
    "telemetry",
    "onGetTraceContext"
  ];

  for (const key of allowedKeys) {
    if (options[key] !== undefined) {
      clientOptions[key] = options[key];
    }
  }

  return clientOptions;
}

function normalizePermissionHandler(handler) {
  return async (request, invocation) => {
    try {
      const decision = await handler(request, invocation);
      if (decision && typeof decision === "object" && typeof decision.kind === "string") {
        return decision;
      }

      if (decision?.approved) {
        return { kind: "approved" };
      }

      return {
        kind: DEFAULT_PERMISSION_DENIED_KIND,
        ...(decision?.reason ? { reason: decision.reason } : {})
      };
    } catch (error) {
      return {
        kind: DEFAULT_PERMISSION_DENIED_KIND,
        reason: error instanceof Error ? error.message : String(error)
      };
    }
  };
}

function buildSessionOptions(options = {}) {
  const permissionHandler = normalizePermissionHandler(
    options.onPermissionRequest ??
      createPermissionHandler(options.permissionMode ?? PERMISSION_MODES.WRITE)
  );

  const sessionOptions = {
    onPermissionRequest: permissionHandler
  };

  const allowedKeys = [
    "sessionId",
    "model",
    "reasoningEffort",
    "tools",
    "infiniteSessions",
    "provider",
    "onUserInputRequest",
    "onElicitationRequest",
    "hooks"
  ];

  for (const key of allowedKeys) {
    if (options[key] !== undefined) {
      sessionOptions[key] = options[key];
    }
  }

  const systemMessage = normalizeSystemMessage(options.systemMessage);
  if (systemMessage !== undefined) {
    sessionOptions.systemMessage = systemMessage;
  }

  return sessionOptions;
}

let copilotClientClassPromise = null;

async function loadCopilotClientClass() {
  if (!copilotClientClassPromise) {
    copilotClientClassPromise = import(COPILOT_SDK_MODULE)
      .then((module) => {
        if (typeof module.CopilotClient !== "function") {
          throw new Error("Installed @github/copilot-sdk package does not export CopilotClient.");
        }
        return module.CopilotClient;
      })
      .catch((error) => {
        copilotClientClassPromise = null;
        throw error;
      });
  }

  return copilotClientClassPromise;
}

async function createClient(cwd, options = {}) {
  const CopilotClient = await loadCopilotClientClass();
  const client = new CopilotClient(buildClientOptions(options));
  await withCwd(cwd, async () => {
    await client.start();
  });
  return client;
}

export async function getCopilotAvailability(cwd) {
  try {
    const result = runCliCommand(cwd, ["--version"]);
    if (result.error) {
      return {
        available: false,
        version: null,
        error: serializeError(result.error, { command: result.command })
      };
    }

    if (result.status !== 0) {
      return {
        available: false,
        version: null,
        error: {
          message: result.stderr.trim() || result.stdout.trim() || `copilot exited with status ${result.status}`,
          status: result.status,
          signal: result.signal,
          command: result.command
        }
      };
    }

    return {
      available: true,
      version: extractVersion(result.stdout || result.stderr),
      error: null
    };
  } catch (error) {
    return {
      available: false,
      version: null,
      error: serializeError(error)
    };
  }
}


export async function getCopilotSdkAvailability() {
  try {
    await loadCopilotClientClass();
    return {
      available: true,
      error: null
    };
  } catch (error) {
    return {
      available: false,
      error: serializeError(error)
    };
  }
}

export async function startCopilotSession(cwd, options = {}) {
  let client = null;

  try {
    client = await createClient(cwd, options);
    const session = await withCwd(cwd, async () => client.createSession(buildSessionOptions(options)));
    return {
      client,
      session,
      error: null
    };
  } catch (error) {
    if (client) {
      await stopClient(client);
    }

    return {
      client: null,
      session: null,
      error: serializeError(error)
    };
  }
}

export async function resumeCopilotSession(cwd, sessionId, options = {}) {
  let client = null;

  try {
    client = await createClient(cwd, options);
    const session = await withCwd(cwd, async () => client.resumeSession(sessionId, buildSessionOptions(options)));
    return {
      client,
      session,
      error: null
    };
  } catch (error) {
    if (client) {
      await stopClient(client);
    }

    return {
      client: null,
      session: null,
      error: serializeError(error, { sessionId })
    };
  }
}

export async function sendTask(session, prompt, options = {}) {
  try {
    const messageOptions = {
      prompt
    };

    if (options.attachments !== undefined) {
      messageOptions.attachments = options.attachments;
    }
    if (options.mode !== undefined) {
      messageOptions.mode = options.mode;
    }

    const result =
      options.timeout !== undefined
        ? await session.sendAndWait(messageOptions, options.timeout)
        : await session.sendAndWait(messageOptions);

    return {
      result,
      error: null
    };
  } catch (error) {
    return {
      result: null,
      error: serializeError(error)
    };
  }
}

export async function abortSession(session) {
  try {
    await session.abort();
    return {
      aborted: true,
      error: null
    };
  } catch (error) {
    return {
      aborted: false,
      error: serializeError(error)
    };
  }
}

export async function listCopilotSessions(cwd, filter) {
  let client = null;

  try {
    client = await createClient(cwd);
    const sessions = await withCwd(cwd, async () => client.listSessions(filter ?? { cwd }));
    return {
      sessions,
      error: null
    };
  } catch (error) {
    return {
      sessions: [],
      error: serializeError(error)
    };
  } finally {
    if (client) {
      await stopClient(client);
    }
  }
}

export async function stopClient(client) {
  if (!client) {
    return {
      stopped: true,
      errors: [],
      error: null
    };
  }

  try {
    const errors = await client.stop();
    return {
      stopped: true,
      errors: Array.isArray(errors) ? errors.map((error) => serializeError(error)) : [],
      error: null
    };
  } catch (error) {
    return {
      stopped: false,
      errors: [],
      error: serializeError(error)
    };
  }
}
