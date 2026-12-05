import os from "node:os";
import path from "node:path";

export interface ServerConfig {
  host: string;
  port: number;
  token: string | null;
  socketPath: string;
  requestTimeoutMs: number;
  maxWaitMs: number;
}

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 8787;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_WAIT_MS = 120_000;

export function resolveHerdrConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) {
    return path.join(xdg, "herdr");
  }
  return path.join(os.homedir(), ".config", "herdr");
}

export function resolveHerdrSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicitPath = env.HERDR_SOCKET_PATH?.trim();
  if (explicitPath) {
    return explicitPath;
  }

  const configDir = resolveHerdrConfigDir(env);
  const session = env.HERDR_SESSION?.trim();
  if (session && session !== "default") {
    return path.join(configDir, "sessions", session, "herdr.sock");
  }

  return path.join(configDir, "herdr.sock");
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

  return {
    host,
    port,
    token,
    socketPath,
    requestTimeoutMs,
    maxWaitMs,
  };
}
