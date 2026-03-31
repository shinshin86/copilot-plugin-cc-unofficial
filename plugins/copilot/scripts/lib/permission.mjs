// Permission policy for Copilot SDK onPermissionRequest handler.

export const PERMISSION_MODES = Object.freeze({
  WRITE: "write",
  READ_ONLY: "read-only",
  SELECTIVE: "selective"
});

const READ_REQUEST_KINDS = new Set(["read", "url"]);
const WRITE_REQUEST_KINDS = new Set(["write", "shell"]);
const RESTRICTED_REQUEST_KINDS = new Set(["mcp", "custom-tool", "memory", "hook"]);
const READ_ONLY_REASON = "Read-only mode";
const WRITE_MODE_REASON = "Write mode only allows file read/write and shell operations";

function normalizeMode(mode) {
  if (!mode) {
    return PERMISSION_MODES.READ_ONLY;
  }

  const normalized = String(mode).trim().toLowerCase();
  if (Object.values(PERMISSION_MODES).includes(normalized)) {
    return normalized;
  }

  throw new Error(`Unknown permission mode: ${mode}`);
}

function allow() {
  return { approved: true };
}

function deny(reason = READ_ONLY_REASON) {
  return { approved: false, reason };
}

function getRequestKind(request) {
  return String(request?.kind ?? "").trim().toLowerCase();
}

function isReadOperation(request) {
  const kind = getRequestKind(request);
  if (READ_REQUEST_KINDS.has(kind)) {
    return true;
  }

  return request?.access === "read" || request?.mode === "read" || request?.operation === "read";
}

function isWriteOperation(request) {
  const kind = getRequestKind(request);
  if (WRITE_REQUEST_KINDS.has(kind)) {
    return true;
  }

  return request?.access === "write" || request?.mode === "write" || request?.operation === "write";
}

function isRestrictedOperation(request) {
  return RESTRICTED_REQUEST_KINDS.has(getRequestKind(request));
}

function createReadOnlyHandler() {
  return (request) => {
    if (isReadOperation(request) && !isWriteOperation(request)) {
      return allow();
    }

    return deny();
  };
}

function createWriteHandler() {
  return (request) => {
    if (isRestrictedOperation(request)) {
      return deny(WRITE_MODE_REASON);
    }

    if (isReadOperation(request) || isWriteOperation(request)) {
      return allow();
    }

    return deny(WRITE_MODE_REASON);
  };
}

export function createPermissionHandler(mode = PERMISSION_MODES.READ_ONLY) {
  switch (normalizeMode(mode)) {
    case PERMISSION_MODES.WRITE:
      return createWriteHandler();
    case PERMISSION_MODES.READ_ONLY:
      return createReadOnlyHandler();
    case PERMISSION_MODES.SELECTIVE:
      return createReadOnlyHandler();
    default:
      return createReadOnlyHandler();
  }
}
