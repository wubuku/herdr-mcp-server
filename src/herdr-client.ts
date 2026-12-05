import crypto from "node:crypto";
import net from "node:net";

export interface HerdrRequest {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

export interface HerdrErrorBody {
  code: string;
  message: string;
}

export interface HerdrSuccessResponse<T = Record<string, unknown>> {
  id: string;
  result: T;
}

export interface HerdrErrorResponse {
  id: string;
  error: HerdrErrorBody;
}

export type HerdrWireResponse<T = Record<string, unknown>> =
  | HerdrSuccessResponse<T>
  | HerdrErrorResponse;

export class HerdrApiError extends Error {
  readonly code: string;
  readonly requestId: string;

  constructor(code: string, message: string, requestId: string) {
    super(message);
    this.name = "HerdrApiError";
    this.code = code;
    this.requestId = requestId;
  }
}

export class HerdrTransportError extends Error {
  readonly socketPath: string;
  readonly causeError?: unknown;

  constructor(message: string, socketPath: string, causeError?: unknown) {
    super(message);
    this.name = "HerdrTransportError";
    this.socketPath = socketPath;
    this.causeError = causeError;
  }
}

export interface AgentInfo {
  terminal_id: string;
  name?: string;
  agent?: string;
  title?: string;
  display_agent?: string;
  agent_status: "idle" | "working" | "blocked" | "done" | "unknown";
  workspace_id: string;
  tab_id: string;
  pane_id: string;
  focused: boolean;
  launch_pending?: boolean;
  interactive_ready?: boolean;
  state_change_seq?: number;
  completion_seq?: number;
  cwd?: string;
  foreground_cwd?: string;
  revision: number;
}

export interface AgentStartOptions {
  name: string;
  kind: string;
  pane_id: string;
  args?: string[];
  timeout_ms?: number;
  wait_ready?: boolean;
}

export interface AgentStartResult {
  type: "agent_started";
  agent: AgentInfo;
  argv: string[];
}

export interface HerdrClientOptions {
  socketPath: string;
  defaultTimeoutMs?: number;
}

const AGENT_START_POLL_INTERVAL_MS = 100;
const DEFAULT_AGENT_START_TIMEOUT_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HerdrClient {
  readonly socketPath: string;
  readonly defaultTimeoutMs: number;

  constructor(options: HerdrClientOptions) {
    this.socketPath = options.socketPath;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15_000;
  }

  async request<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<T> {
    const id = `mcp:${method}:${crypto.randomUUID().slice(0, 8)}`;
    const payload: HerdrRequest = { id, method, params };
    const effectiveTimeout = timeoutMs ?? this.defaultTimeoutMs;
    const rawLine = await this.sendLine(JSON.stringify(payload), effectiveTimeout);

    let parsed: HerdrWireResponse<T>;
    try {
      parsed = JSON.parse(rawLine) as HerdrWireResponse<T>;
    } catch (err) {
      throw new HerdrTransportError(
        `Invalid JSON response from Herdr server for ${method}`,
        this.socketPath,
        err,
      );
    }

    if ("error" in parsed && parsed.error) {
      throw new HerdrApiError(
        parsed.error.code || "unknown_error",
        parsed.error.message || "Herdr returned an error",
        parsed.id || id,
      );
    }

    if (!("result" in parsed)) {
      throw new HerdrTransportError(
        `Malformed response from Herdr server for ${method}: missing result`,
        this.socketPath,
      );
    }

    return parsed.result;
  }

  /**
   * Mirrors `herdr agent start` CLI semantics: issues `agent.start` and, when
   * `wait_ready` is true (default), polls `agent.get` until the started agent
   * reaches interactive readiness, becomes blocked, exits, or times out.
   */
  async startAgent(options: AgentStartOptions): Promise<AgentStartResult> {
    const startupTimeoutMs = options.timeout_ms ?? DEFAULT_AGENT_START_TIMEOUT_MS;
    const params: Record<string, unknown> = {
      name: options.name,
      kind: options.kind,
      pane_id: options.pane_id,
    };
    if (options.args && options.args.length > 0) {
      params.args = options.args;
    }
    if (options.timeout_ms !== undefined) {
      params.timeout_ms = options.timeout_ms;
    }

    const started = await this.request<AgentStartResult>(
      "agent.start",
      params,
      Math.max(this.defaultTimeoutMs, startupTimeoutMs + 5_000),
    );

    if (options.wait_ready === false) {
      return started;
    }

    const expectedTerminalId = started.agent?.terminal_id;
    if (!expectedTerminalId) {
      throw new HerdrApiError(
        "agent_start_failed",
        "agent.start response did not include terminal_id",
        "mcp:agent.start",
      );
    }

    const deadline = Date.now() + startupTimeoutMs;
    const expectedKind = options.kind.toLowerCase();

    while (true) {
      if (Date.now() >= deadline) {
        try {
          await this.request("agent.get", { target: options.name }, 2_000);
        } catch {
          // Best-effort server reconciliation matching CLI behavior.
        }
        throw new HerdrApiError(
          "timeout",
          `timed out waiting for agent '${options.name}' startup after ${startupTimeoutMs}ms`,
          "mcp:agent.start",
        );
      }

      let agent: AgentInfo | null = null;
      try {
        const res = await this.request<{ agent: AgentInfo }>(
          "agent.get",
          { target: options.name },
          Math.min(this.defaultTimeoutMs, 5_000),
        );
        agent = res.agent;
      } catch {
        try {
          const fallback = await this.request<{ agent: AgentInfo }>(
            "agent.get",
            { target: options.pane_id },
            Math.min(this.defaultTimeoutMs, 5_000),
          );
          agent = fallback.agent;
        } catch {
          await sleep(AGENT_START_POLL_INTERVAL_MS);
          continue;
        }
      }

      if (!agent) {
        await sleep(AGENT_START_POLL_INTERVAL_MS);
        continue;
      }

      if (agent.terminal_id !== expectedTerminalId || agent.name !== options.name) {
        throw new HerdrApiError(
          "agent_name_not_found",
          `named agent '${options.name}' no longer owns the target terminal`,
          "mcp:agent.start",
        );
      }

      if (agent.agent && agent.agent.toLowerCase() !== expectedKind) {
        throw new HerdrApiError(
          "agent_kind_mismatch",
          `expected ${expectedKind}, detected ${agent.agent}`,
          "mcp:agent.start",
        );
      }

      const status = agent.agent_status;
      if (status === "blocked") {
        throw new HerdrApiError(
          "agent_not_ready",
          `agent '${options.name}' is blocked during startup and is not ready for prompts`,
          "mcp:agent.start",
        );
      }

      if (status === "unknown" && expectedKind === "codex" && agent.interactive_ready === true) {
        return { ...started, agent };
      }

      if ((status === "idle" || status === "done") && agent.interactive_ready === true) {
        return { ...started, agent };
      }

      if ((status === "idle" || status === "done") && !agent.launch_pending) {
        throw new HerdrApiError(
          "agent_start_failed",
          `agent '${options.name}' process exited before becoming interactive`,
          "mcp:agent.start",
        );
      }

      await sleep(AGENT_START_POLL_INTERVAL_MS);
    }
  }

  private sendLine(jsonLine: string, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ path: this.socketPath });
      let buffer = "";
      let settled = false;

      const finish = (err: Error | null, line?: string) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) {
          reject(err);
        } else {
          resolve(line ?? "");
        }
      };

      const timer = setTimeout(() => {
        finish(
          new HerdrTransportError(
            `Herdr socket request timed out after ${timeoutMs}ms`,
            this.socketPath,
          ),
        );
      }, timeoutMs);

      socket.on("connect", () => {
        socket.write(`${jsonLine}\n`);
      });

      socket.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        const newlineIndex = buffer.indexOf("\n");
        if (newlineIndex !== -1) {
          const line = buffer.slice(0, newlineIndex).trim();
          if (!line) {
            finish(
              new HerdrTransportError(
                "Received empty response from Herdr server",
                this.socketPath,
              ),
            );
          } else {
            finish(null, line);
          }
        }
      });

      socket.on("end", () => {
        const trimmed = buffer.trim();
        if (trimmed) {
          finish(null, trimmed);
        } else {
          finish(
            new HerdrTransportError(
              "Herdr server closed connection before sending a response",
              this.socketPath,
            ),
          );
        }
      });

      socket.on("error", (err: NodeJS.ErrnoException) => {
        const hint =
          err.code === "ENOENT" || err.code === "ECONNREFUSED"
            ? `Herdr server is not running or unreachable at ${this.socketPath} (${err.code})`
            : `Herdr socket error at ${this.socketPath}: ${err.message}`;
        finish(new HerdrTransportError(hint, this.socketPath, err));
      });
    });
  }
}
