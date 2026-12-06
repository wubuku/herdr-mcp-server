import os from "node:os";
import path from "node:path";

export interface ServerConfig {
  host: string;
  port: number;
  token: string | null;
  socketPath: string;
  requestTimeoutMs: number;
  maxWaitMs: number;
  allowUnownedClose: boolean;
  allowRemoteOrigin: boolean;
  enableEvents: boolean;
  eventBufferSize: number;
  mailboxMaxChannels: number;
  mailboxMaxMessages: number;
  auditBufferSize: number;
  auditLogPath: string | null;
}

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 8787;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_WAIT_MS = 120_000;
const DEFAULT_EVENT_BUFFER_SIZE = 500;
const DEFAULT_MAILBOX_MAX_CHANNELS = 64;
const DEFAULT_MAILBOX_MAX_MESSAGES = 100;
const DEFAULT_AUDIT_BUFFER_SIZE = 200;
const SESSION_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function resolveHerdrConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) {
    return path.join(xdg, "herdr");
  }
  return path.join(os.homedir(), ".config", "herdr");
}

export function resolveHerdrSocketPathForSession(
  session: string | undefined | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configDir = resolveHerdrConfigDir(env);
  const trimmed = session?.trim();
  if (!trimmed || trimmed === "default") {
    return path.join(configDir, "herdr.sock");
  }
  if (trimmed === "." || trimmed === ".." || !SESSION_NAME_RE.test(trimmed)) {
    throw new Error(
      `Invalid Herdr session name '${trimmed}': expected 1..64 ASCII letters, numbers, '.', '_', or '-'`,
    );
  }
  return path.join(configDir, "sessions", trimmed, "herdr.sock");
}

export function resolveHerdrSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicitPath = env.HERDR_SOCKET_PATH?.trim();
  if (explicitPath) {
    return explicitPath;
  }
  return resolveHerdrSocketPathForSession(env.HERDR_SESSION, env);
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid ${name}: expected positive integer, got "${raw}"`);
  }
  return value;
}

function parseBooleanFlag(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no") {
    return false;
  }
  return fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const host = env.HERDR_MCP_HOST?.trim() || DEFAULT_HOST;
  const port = parsePositiveInt(env.HERDR_MCP_PORT, DEFAULT_PORT, "HERDR_MCP_PORT");
  const token = env.HERDR_MCP_TOKEN?.trim() || null;
  const socketPath = resolveHerdrSocketPath(env);
  const requestTimeoutMs = parsePositiveInt(
    env.HERDR_MCP_REQUEST_TIMEOUT_MS,
    DEFAULT_REQUEST_TIMEOUT_MS,
    "HERDR_MCP_REQUEST_TIMEOUT_MS",
  );
  const maxWaitMs = parsePositiveInt(
    env.HERDR_MCP_MAX_WAIT_MS,
    DEFAULT_MAX_WAIT_MS,
    "HERDR_MCP_MAX_WAIT_MS",
  );
  const allowUnownedClose = parseBooleanFlag(env.HERDR_MCP_ALLOW_UNOWNED_CLOSE, false);
  const allowRemoteOrigin = parseBooleanFlag(env.HERDR_MCP_ALLOW_REMOTE_ORIGIN, false);
  const enableEvents = parseBooleanFlag(env.HERDR_MCP_ENABLE_EVENTS, true);
  const eventBufferSize = parsePositiveInt(
    env.HERDR_MCP_EVENT_BUFFER_SIZE,
    DEFAULT_EVENT_BUFFER_SIZE,
    "HERDR_MCP_EVENT_BUFFER_SIZE",
  );
  const mailboxMaxChannels = parsePositiveInt(
    env.HERDR_MCP_MAILBOX_MAX_CHANNELS,
    DEFAULT_MAILBOX_MAX_CHANNELS,
    "HERDR_MCP_MAILBOX_MAX_CHANNELS",
  );
  const mailboxMaxMessages = parsePositiveInt(
    env.HERDR_MCP_MAILBOX_MAX_MESSAGES,
    DEFAULT_MAILBOX_MAX_MESSAGES,
    "HERDR_MCP_MAILBOX_MAX_MESSAGES",
  );
  const auditBufferSize = parsePositiveInt(
    env.HERDR_MCP_AUDIT_BUFFER_SIZE,
    DEFAULT_AUDIT_BUFFER_SIZE,
    "HERDR_MCP_AUDIT_BUFFER_SIZE",
  );
  const auditLogPath = env.HERDR_MCP_AUDIT_LOG_PATH?.trim() || null;

  return {
    host,
    port,
    token,
    socketPath,
    requestTimeoutMs,
    maxWaitMs,
    allowUnownedClose,
    allowRemoteOrigin,
    enableEvents,
    eventBufferSize,
    mailboxMaxChannels,
    mailboxMaxMessages,
    auditBufferSize,
    auditLogPath,
  };
}
