import crypto from "node:crypto";
import net from "node:net";

export interface BufferedHerdrEvent {
  seq: number;
  received_at: string;
  event: string;
  workspace_id?: string;
  tab_id?: string;
  pane_id?: string;
  data: Record<string, unknown>;
}

export interface EventPollOptions {
  since_seq?: number;
  limit?: number;
  types?: string[];
  pane_id?: string;
  workspace_id?: string;
}

export interface EventPollResult {
  events: BufferedHerdrEvent[];
  latest_seq: number;
  dropped_count: number;
  connected: boolean;
  last_error?: string;
}

export interface EventBufferOptions {
  socketPath: string;
  maxEvents?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

const DEFAULT_MAX_EVENTS = 500;
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 5_000;

const GLOBAL_SUBSCRIPTIONS = [
  { type: "workspace.created" },
  { type: "workspace.closed" },
  { type: "tab.created" },
  { type: "tab.closed" },
  { type: "pane.created" },
  { type: "pane.closed" },
  { type: "pane.updated" },
  { type: "pane.exited" },
  { type: "pane.agent_detected" },
];

export class HerdrEventBuffer {
  readonly socketPath: string;
  readonly maxEvents: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;

  private readonly ring: BufferedHerdrEvent[] = [];
  private readonly lastStatusByPane = new Map<string, string>();
  private seq = 0;
  private droppedCount = 0;
  private connected = false;
  private lastError: string | undefined;
  private stopped = true;
  private reconnectAttempt = 0;
  private socket: net.Socket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(options: EventBufferOptions) {
    this.socketPath = options.socketPath;
    this.maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  }

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
  }

  status(): { connected: boolean; latest_seq: number; buffered: number; last_error?: string } {
    return {
      connected: this.connected,
      latest_seq: this.seq,
      buffered: this.ring.length,
      ...(this.lastError ? { last_error: this.lastError } : {}),
    };
  }

  poll(options: EventPollOptions = {}): EventPollResult {
    const sinceSeq = options.since_seq ?? 0;
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const typeFilter = options.types && options.types.length > 0 ? new Set(options.types) : null;

    const matched: BufferedHerdrEvent[] = [];
    for (const item of this.ring) {
      if (item.seq <= sinceSeq) {
        continue;
      }
      if (typeFilter && !typeFilter.has(item.event)) {
        continue;
      }
      if (options.pane_id && item.pane_id !== options.pane_id) {
        continue;
      }
      if (options.workspace_id && item.workspace_id !== options.workspace_id) {
        continue;
      }
      matched.push(item);
      if (matched.length >= limit) {
        break;
      }
    }

    return {
      events: matched,
      latest_seq: this.seq,
      dropped_count: this.droppedCount,
      connected: this.connected,
      ...(this.lastError ? { last_error: this.lastError } : {}),
    };
  }

  /**
   * Exposed for deterministic unit testing and internal event ingestion.
   */
  ingestWireLine(line: string): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    // Ignore initial subscription_started ack.
    if ("result" in parsed && parsed.result && typeof parsed.result === "object") {
      const res = parsed.result as Record<string, unknown>;
      if (res.type === "subscription_started") {
        this.connected = true;
        this.lastError = undefined;
        this.reconnectAttempt = 0;
      }
      return;
    }

    if ("error" in parsed && parsed.error && typeof parsed.error === "object") {
      const err = parsed.error as Record<string, unknown>;
      this.lastError = `${String(err.code ?? "error")}: ${String(err.message ?? "subscription error")}`;
      return;
    }

    if (typeof parsed.event !== "string" || !parsed.data || typeof parsed.data !== "object") {
      return;
    }

    const eventName = parsed.event;
    const data = parsed.data as Record<string, unknown>;
    const ids = extractIds(data);

    // Synthesize agent.status_changed when pane.updated reports a status transition.
    if (eventName === "pane.updated" && data.pane && typeof data.pane === "object") {
      const pane = data.pane as Record<string, unknown>;
      const paneId = typeof pane.pane_id === "string" ? pane.pane_id : undefined;
      const status = typeof pane.agent_status === "string" ? pane.agent_status : undefined;
      if (paneId && status) {
        const previous = this.lastStatusByPane.get(paneId);
        this.lastStatusByPane.set(paneId, status);
        if (previous !== undefined && previous !== status) {
          this.pushEvent({
            event: "agent.status_changed",
            workspace_id: typeof pane.workspace_id === "string" ? pane.workspace_id : undefined,
            tab_id: typeof pane.tab_id === "string" ? pane.tab_id : undefined,
            pane_id: paneId,
            data: {
              pane_id: paneId,
              workspace_id: pane.workspace_id,
              tab_id: pane.tab_id,
              agent: pane.agent,
              previous_status: previous,
              agent_status: status,
              terminal_title: pane.terminal_title_stripped ?? pane.terminal_title,
              revision: pane.revision,
            },
          });
        }
      }
      return;
    }

    if (eventName === "pane.closed" && ids.pane_id) {
      this.lastStatusByPane.delete(ids.pane_id);
    }

    this.pushEvent({
      event: eventName,
      ...ids,
      data,
    });
  }

  private pushEvent(input: Omit<BufferedHerdrEvent, "seq" | "received_at">): void {
    this.seq += 1;
    this.ring.push({
      seq: this.seq,
      received_at: new Date().toISOString(),
      ...input,
    });
    if (this.ring.length > this.maxEvents) {
      this.ring.shift();
      this.droppedCount += 1;
    }
  }

  private connect(): void {
    if (this.stopped) {
      return;
    }

    const socket = net.createConnection({ path: this.socketPath });
    this.socket = socket;
    let buffer = "";

    socket.on("connect", () => {
      const req = {
        id: `mcp:events.subscribe:${crypto.randomUUID().slice(0, 8)}`,
        method: "events.subscribe",
        params: { subscriptions: GLOBAL_SUBSCRIPTIONS },
      };
      socket.write(`${JSON.stringify(req)}\n`);
    });

    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      while (true) {
        const idx = buffer.indexOf("\n");
        if (idx === -1) {
          break;
        }
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) {
          this.ingestWireLine(line);
        }
      }
    });

    socket.on("error", (err: NodeJS.ErrnoException) => {
      this.connected = false;
      this.lastError = err.message;
    });

    socket.on("close", () => {
      this.connected = false;
      if (this.socket === socket) {
        this.socket = null;
      }
      if (!this.stopped) {
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) {
      return;
    }
    const delay = Math.min(
      this.reconnectBaseMs * Math.pow(2, this.reconnectAttempt),
      this.reconnectMaxMs,
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}

function extractIds(data: Record<string, unknown>): {
  workspace_id?: string;
  tab_id?: string;
  pane_id?: string;
} {
  const pane = data.pane && typeof data.pane === "object"
    ? (data.pane as Record<string, unknown>)
    : undefined;
  const tab = data.tab && typeof data.tab === "object"
    ? (data.tab as Record<string, unknown>)
    : undefined;
  const workspace = data.workspace && typeof data.workspace === "object"
    ? (data.workspace as Record<string, unknown>)
    : undefined;

  const workspace_id =
    typeof data.workspace_id === "string"
      ? data.workspace_id
      : typeof pane?.workspace_id === "string"
        ? pane.workspace_id
        : typeof tab?.workspace_id === "string"
          ? tab.workspace_id
          : typeof workspace?.workspace_id === "string"
            ? workspace.workspace_id
            : undefined;

  const tab_id =
    typeof data.tab_id === "string"
      ? data.tab_id
      : typeof pane?.tab_id === "string"
        ? pane.tab_id
        : typeof tab?.tab_id === "string"
          ? tab.tab_id
          : undefined;

  const pane_id =
    typeof data.pane_id === "string"
      ? data.pane_id
      : typeof pane?.pane_id === "string"
        ? pane.pane_id
        : undefined;

  return {
    ...(workspace_id ? { workspace_id } : {}),
    ...(tab_id ? { tab_id } : {}),
    ...(pane_id ? { pane_id } : {}),
  };
}
