import { type AuditLogger } from "./audit.ts";
import { type HerdrEventBuffer } from "./event-buffer.ts";
import { HerdrApiError, HerdrTransportError, type HerdrClient } from "./herdr-client.ts";
import { MailboxError, type MailboxStore } from "./mailbox.ts";
import { buildAgentsDigest } from "./mcp-resources.ts";
import { OwnershipRegistry } from "./ownership.ts";

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

const READ_ONLY_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const CONTROL_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};

export interface McpToolCallResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ToolRegistryOptions {
  client: HerdrClient;
  maxWaitMs: number;
  ownership?: OwnershipRegistry;
  eventBuffer?: HerdrEventBuffer;
  mailbox?: MailboxStore;
  audit?: AuditLogger;
}

const VALID_READ_SOURCES = new Set(["visible", "recent", "recent_unwrapped", "detection"]);
const VALID_READ_FORMATS = new Set(["text", "ansi"]);
const VALID_AGENT_STATUSES = new Set(["idle", "working", "blocked", "done", "unknown"]);
const VALID_SPLIT_DIRECTIONS = new Set(["right", "down"]);
const VALID_AGENT_NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const DEFAULT_SHORT_WAIT_MS = 3_500;

export const HERDR_TOOLS: McpToolDefinition[] = [
  {
    name: "herdr_ping",
    description:
      "Check connectivity to the running Herdr server and inspect its version, protocol number, and capabilities.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_session_snapshot",
    description:
      "Fetch a full snapshot of the active Herdr session (all workspaces, tabs, panes, and agents) in one call.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_events_poll",
    description:
      "Poll recent Herdr lifecycle and synthesized agent.status_changed events from the server's background events.subscribe ring buffer without blocking. Pass since_seq from the previous call to read only new events.",
    inputSchema: {
      type: "object",
      properties: {
        since_seq: {
          type: "integer",
          minimum: 0,
          description: "Return only events with seq > since_seq. Defaults to 0.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum number of events to return (default 50, max 200).",
        },
        types: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional event type filter (e.g. ['agent.status_changed', 'pane.exited', 'pane.agent_detected']).",
        },
        pane_id: {
          type: "string",
          description: "Optional pane ID filter.",
        },
        workspace_id: {
          type: "string",
          description: "Optional workspace ID filter.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_notification_show",
    description:
      "Show a toast notification in the foreground Herdr UI (useful when an external agent finishes a task or needs user attention).",
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Notification title.",
        },
        body: {
          type: "string",
          description: "Optional notification body text.",
        },
        sound: {
          type: "string",
          enum: ["none", "done", "request"],
          description: "Optional notification sound. Defaults to 'none'.",
        },
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_workspace_list",
    description:
      "List all Herdr workspaces with their IDs, labels, pane/tab counts, and rolled-up agent status.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_workspace_create",
    description:
      "Create a new Herdr workspace (returns workspace, initial tab, and root_pane). Defaults focus=false so it does not steal the user's UI focus.",
    inputSchema: {
      type: "object",
      properties: {
        label: {
          type: "string",
          description: "Optional workspace label displayed in the sidebar.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory for the initial root pane.",
        },
        source_workspace_id: {
          type: "string",
          description: "Optional existing workspace ID whose focused pane supplies follow-cwd policy.",
        },
        focus: {
          type: "boolean",
          description: "Whether to focus the new workspace. Defaults to false.",
        },
        env: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional extra environment variables for the initial shell.",
        },
      },
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_workspace_rename",
    description: "Rename an existing workspace.",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Explicit workspace ID (e.g. w1).",
        },
        label: {
          type: "string",
          description: "New workspace label.",
        },
      },
      required: ["workspace_id", "label"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_workspace_focus",
    description:
      "Focus a workspace in the foreground Herdr UI (useful when directing the user to a workspace needing attention).",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Explicit workspace ID (e.g. w1).",
        },
      },
      required: ["workspace_id"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_workspace_close",
    description:
      "Close a Herdr workspace. By default strictly ownership-gated to only close workspaces created by this MCP server process (protects user workspaces).",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Explicit workspace ID previously created by this MCP server.",
        },
        close_group: {
          type: "boolean",
          description: "Optional close_group flag for worktree workspace groups. Defaults to false.",
        },
      },
      required: ["workspace_id"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_worktree_list",
    description: "List git worktrees associated with a workspace or repository path.",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Optional workspace ID to resolve the git repository.",
        },
        cwd: {
          type: "string",
          description: "Optional repository path.",
        },
        trust_repository: {
          type: "boolean",
          description: "Optional explicit Git repository trust flag. Defaults to false.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_worktree_create",
    description:
      "Create a new git worktree and open a linked Herdr workspace for isolated parallel agent work. Defaults focus=false.",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Optional source workspace ID.",
        },
        cwd: {
          type: "string",
          description: "Optional repository checkout path.",
        },
        branch: {
          type: "string",
          description: "Optional branch name to create.",
        },
        base: {
          type: "string",
          description: "Optional base branch/ref.",
        },
        path: {
          type: "string",
          description: "Optional target filesystem path for the new worktree.",
        },
        label: {
          type: "string",
          description: "Optional workspace label.",
        },
        focus: {
          type: "boolean",
          description: "Whether to focus the new workspace. Defaults to false.",
        },
        trust_repository: {
          type: "boolean",
          description: "Optional explicit Git repository trust flag. Defaults to false.",
        },
      },
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_worktree_open",
    description:
      "Open an existing git worktree as a Herdr workspace. Defaults focus=false.",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Optional source workspace ID.",
        },
        cwd: {
          type: "string",
          description: "Optional repository path.",
        },
        path: {
          type: "string",
          description: "Optional worktree path to open.",
        },
        branch: {
          type: "string",
          description: "Optional worktree branch name to open.",
        },
        label: {
          type: "string",
          description: "Optional workspace label.",
        },
        focus: {
          type: "boolean",
          description: "Whether to focus the opened workspace. Defaults to false.",
        },
        trust_repository: {
          type: "boolean",
          description: "Optional explicit Git repository trust flag. Defaults to false.",
        },
      },
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_tab_list",
    description: "List tabs across all workspaces or within a specific workspace.",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Optional workspace ID (e.g. w1) to filter tabs.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_tab_create",
    description:
      "Create a new tab inside an explicit workspace (returns tab and root_pane). Defaults focus=false so it does not steal the user's UI focus.",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Explicit workspace ID (e.g. w1) where the tab will be created.",
        },
        label: {
          type: "string",
          description: "Optional tab label.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory for the new tab's root pane.",
        },
        focus: {
          type: "boolean",
          description: "Whether to focus the new tab. Defaults to false.",
        },
        env: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional extra environment variables for the root pane shell.",
        },
      },
      required: ["workspace_id"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_tab_rename",
    description: "Rename an existing tab.",
    inputSchema: {
      type: "object",
      properties: {
        tab_id: {
          type: "string",
          description: "Explicit tab ID (e.g. w1:t2).",
        },
        label: {
          type: "string",
          description: "New tab label.",
        },
      },
      required: ["tab_id", "label"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_tab_close",
    description:
      "Close a Herdr tab. By default strictly ownership-gated to only close tabs created by this MCP server process.",
    inputSchema: {
      type: "object",
      properties: {
        tab_id: {
          type: "string",
          description: "Explicit tab ID previously created by this MCP server.",
        },
      },
      required: ["tab_id"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_pane_list",
    description:
      "List terminal panes across all workspaces or within a specific workspace, including cwd, agent kind, and agent status.",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Optional workspace ID (e.g. w1) to filter panes.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_pane_get",
    description: "Get detailed metadata and current agent status for a single pane.",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p1).",
        },
      },
      required: ["pane_id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_pane_layout",
    description:
      "Inspect the split layout geometry (rects and pane dimensions) for a pane's tab so you can choose right vs down splits cleanly.",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p1).",
        },
      },
      required: ["pane_id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_pane_process_info",
    description:
      "Inspect the shell PID and foreground processes of a pane to check whether it is an idle shell ready for commands or agent start.",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p1).",
        },
      },
      required: ["pane_id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_pane_rename",
    description: "Assign or clear a human-readable label for a pane.",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p1).",
        },
        label: {
          type: ["string", "null"],
          description: "New pane label, or null to clear.",
        },
      },
      required: ["pane_id"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_pane_focus",
    description:
      "Focus a specific pane in the foreground Herdr UI (useful when an agent is blocked on approval and needs user attention).",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p1).",
        },
      },
      required: ["pane_id"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_pane_close",
    description:
      "Close a Herdr pane. By default strictly ownership-gated to only close panes created by this MCP server process.",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID previously created by this MCP server.",
        },
      },
      required: ["pane_id"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_pane_read",
    description:
      "Read terminal output from any pane. Defaults to source='recent_unwrapped' and format='text'. Supports optional since_revision (skip unchanged output) and tail_lines (return only last N lines).",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p1).",
        },
        source: {
          type: "string",
          enum: ["visible", "recent", "recent_unwrapped", "detection"],
          description: "Snapshot source. Prefer 'recent_unwrapped' for transcripts and logs.",
        },
        lines: {
          type: "integer",
          minimum: 1,
          description: "Optional maximum number of lines to read from Herdr.",
        },
        tail_lines: {
          type: "integer",
          minimum: 1,
          description: "Optional post-read trim to return only the last N lines.",
        },
        since_revision: {
          type: "integer",
          minimum: 0,
          description: "If provided and pane revision <= since_revision, returns { changed: false } without text.",
        },
        format: {
          type: "string",
          enum: ["text", "ansi"],
          description: "Output format. Defaults to 'text'.",
        },
      },
      required: ["pane_id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_pane_split",
    description:
      "Split an existing pane right or down to create a new shell pane. Requires an explicit target_pane_id and defaults focus=false so it does not steal the user's UI focus.",
    inputSchema: {
      type: "object",
      properties: {
        target_pane_id: {
          type: "string",
          description: "Explicit pane ID to split (e.g. w1:p1).",
        },
        direction: {
          type: "string",
          enum: ["right", "down"],
          description: "Split direction.",
        },
        ratio: {
          type: "number",
          exclusiveMinimum: 0,
          exclusiveMaximum: 1,
          description: "Optional split ratio between 0 and 1.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory for the new shell pane.",
        },
        focus: {
          type: "boolean",
          description: "Whether to focus the new pane. Defaults to false.",
        },
        env: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional extra environment variables for the new shell.",
        },
      },
      required: ["target_pane_id", "direction"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_pane_run",
    description:
      "Run a shell command in an existing pane by atomically sending command text followed by Enter.",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p2).",
        },
        command: {
          type: "string",
          description: "Shell command line to execute.",
        },
      },
      required: ["pane_id", "command"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_pane_send_text",
    description:
      "Write raw text directly into a pane's input (bypassing agent detection). Useful for TUI agents that Herdr does not recognize for agent.prompt. Set submit=true to automatically send Enter after submit_delay_ms (default 150ms), or follow up with herdr_pane_send_keys(['Enter']).",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p2).",
        },
        text: {
          type: "string",
          description: "Text to write into the pane.",
        },
        submit: {
          type: "boolean",
          description: "If true, sends Enter after writing text (with optional submit_delay_ms). Defaults to false.",
        },
        submit_delay_ms: {
          type: "integer",
          minimum: 0,
          maximum: 5000,
          description: "Delay in ms between sending text and sending Enter when submit=true (default 150, range 0..5000).",
        },
      },
      required: ["pane_id", "text"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_pane_send_keys",
    description:
      "Send logical keys (e.g. ['Enter'], ['esc'], ['ctrl+c'], ['down', 'enter']) directly to a pane, bypassing agent detection.",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p2).",
        },
        keys: {
          type: "array",
          minItems: 1,
          items: { type: "string" },
          description: "Logical key names validated by Herdr (e.g. Enter, esc, ctrl+c, tab, up, down).",
        },
      },
      required: ["pane_id", "keys"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_pane_wait_output",
    description:
      "Wait until a pane's output matches a literal substring or Rust regex pattern, or until timeout_ms expires (default 3500ms to fit 5s MCP client timeouts). When return_state_on_timeout=true (default), timeouts gracefully return latest pane output instead of failing.",
    inputSchema: {
      type: "object",
      properties: {
        pane_id: {
          type: "string",
          description: "Explicit pane ID (e.g. w1:p2).",
        },
        match_type: {
          type: "string",
          enum: ["substring", "regex"],
          description: "Matcher type: 'substring' or 'regex'. Defaults to 'substring'.",
        },
        pattern: {
          type: "string",
          description: "Literal substring or Rust regex pattern to match.",
        },
        source: {
          type: "string",
          enum: ["visible", "recent", "recent_unwrapped", "detection"],
          description: "Snapshot source. Defaults to 'recent_unwrapped'.",
        },
        lines: {
          type: "integer",
          minimum: 1,
          description: "Optional line count window.",
        },
        timeout_ms: {
          type: "integer",
          minimum: 1,
          description: "Wait timeout in milliseconds (defaults to 3500, capped by server maxWaitMs).",
        },
        return_state_on_timeout: {
          type: "boolean",
          description: "If true (default), return { timed_out: true, read } on timeout instead of an error.",
        },
      },
      required: ["pane_id", "pattern"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_agent_list",
    description:
      "List all live coding agents currently recognized by Herdr, including their unique name, pane_id, kind, workspace_id, and lifecycle status (idle/working/blocked/done/unknown).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_agent_get",
    description: "Inspect a single live agent by its unique name or current pane_id.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Live agent name (e.g. 'reviewer') or pane ID (e.g. 'w1:p1').",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_agent_explain",
    description:
      "Diagnose how Herdr classifies a live agent's detection manifest, matched rule, and lifecycle state.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Live agent name or pane ID.",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_agent_start",
    description:
      "Start a supported coding agent (e.g. codex, claude, opencode, pi) inside an existing idle shell pane with a unique name. By default waits until the agent is interactive-ready.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Unique live agent name matching ^[a-z][a-z0-9_-]{0,31}$.",
        },
        kind: {
          type: "string",
          description: "Supported Herdr agent kind (e.g. codex, claude, opencode, pi, kimi, qwen).",
        },
        pane_id: {
          type: "string",
          description: "Existing idle shell pane ID (e.g. w1:p2). Use herdr_pane_split first if needed.",
        },
        args: {
          type: "array",
          items: { type: "string" },
          description: "Optional native CLI arguments passed to the agent.",
        },
        timeout_ms: {
          type: "integer",
          minimum: 3001,
          maximum: 300000,
          description: "Startup timeout in ms (must be 3001..300000, default 30000).",
        },
        wait_ready: {
          type: "boolean",
          description: "Wait until interactive_ready before returning. Defaults to true.",
        },
      },
      required: ["name", "kind", "pane_id"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_smart_prompt",
    description:
      "Unified smart prompt sender for both named Herdr agents and manually launched TUI agents (like cbc/claude). Checks if the target is blocked first (returns screen tail without typing unless allow_blocked=true); uses agent.prompt for named agents and automatically falls back to pane.send_text + delayed Enter for unnamed TUI panes.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Live agent name (e.g. 'reviewer') or pane ID (e.g. 'wF:p3').",
        },
        text: {
          type: "string",
          description: "Prompt text to deliver.",
        },
        submit_delay_ms: {
          type: "integer",
          minimum: 0,
          maximum: 5000,
          description: "Delay in ms before sending Enter when using pane_send_text fallback (default 300; Codex uses a deterministic paste boundary instead).",
        },
        allow_blocked: {
          type: "boolean",
          description: "If false (default), refuses to send when agent_status is 'blocked' and returns screen tail.",
        },
      },
      required: ["target", "text"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_agent_prompt",
    description:
      "Submit a prompt to a live named Herdr agent. To avoid HTTP timeouts on long tasks, default wait=false (async submit); pass wait=true with timeout_ms (default 3500) for short turns, or follow up with herdr_agent_wait + herdr_agent_read. For manually launched unnamed TUI agents, prefer herdr_smart_prompt.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Live agent name or pane ID.",
        },
        text: {
          type: "string",
          description: "Prompt text to send to the agent.",
        },
        wait: {
          type: "boolean",
          description: "If true, wait for settled state (idle/done/blocked) up to timeout_ms. Defaults to false.",
        },
        until: {
          type: "array",
          items: {
            type: "string",
            enum: ["idle", "working", "blocked", "done", "unknown"],
          },
          description: "Optional explicit target statuses when wait=true.",
        },
        timeout_ms: {
          type: "integer",
          minimum: 1,
          description: "Wait timeout in ms when wait=true (default 3500, capped by server maxWaitMs).",
        },
      },
      required: ["target", "text"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_agent_wait",
    description:
      "Wait for a live agent to reach a settled state (default: idle, done, or blocked) or specified statuses, bounded by timeout_ms (default 3500ms to fit 5s MCP client timeouts). When return_state_on_timeout=true (default), returns current agent state and tail output instead of failing on timeout.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Live agent name or pane ID.",
        },
        until: {
          type: "array",
          items: {
            type: "string",
            enum: ["idle", "working", "blocked", "done", "unknown"],
          },
          description: "Optional target statuses to wait for.",
        },
        timeout_ms: {
          type: "integer",
          minimum: 1,
          description: "Wait timeout in ms (default 3500, capped by server maxWaitMs).",
        },
        return_state_on_timeout: {
          type: "boolean",
          description: "If true (default), return { timed_out: true, agent, tail_text } on timeout.",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_agent_read",
    description:
      "Read recent output from a live agent's pane. Defaults to source='recent_unwrapped', lines=120, format='text'. Supports optional since_revision and tail_lines.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Live agent name or pane ID.",
        },
        source: {
          type: "string",
          enum: ["visible", "recent", "recent_unwrapped", "detection"],
          description: "Snapshot source. Defaults to 'recent_unwrapped'.",
        },
        lines: {
          type: "integer",
          minimum: 1,
          description: "Number of lines to read from Herdr. Defaults to 120.",
        },
        tail_lines: {
          type: "integer",
          minimum: 1,
          description: "Optional post-read trim to return only the last N lines.",
        },
        since_revision: {
          type: "integer",
          minimum: 0,
          description: "If provided and revision <= since_revision, returns { changed: false } without text.",
        },
        format: {
          type: "string",
          enum: ["text", "ansi"],
          description: "Output format. Defaults to 'text'.",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_agent_send_keys",
    description:
      "Send logical keys (e.g. ['esc'], ['ctrl+c'], ['enter']) to a live agent for interrupting or interacting with an approval/question UI.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Live agent name or pane ID.",
        },
        keys: {
          type: "array",
          minItems: 1,
          items: { type: "string" },
          description: "Logical key names validated by Herdr.",
        },
      },
      required: ["target", "keys"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_agent_rename",
    description: "Assign or clear a unique live name for an agent.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Current live agent name or pane ID.",
        },
        name: {
          type: ["string", "null"],
          description: "New unique name matching ^[a-z][a-z0-9_-]{0,31}$, or null to clear.",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_mailbox_post",
    description:
      "Post a structured JSON message to an in-memory bidirectional mailbox channel (mirrors POST /mailbox/:channel).",
    inputSchema: {
      type: "object",
      properties: {
        channel: {
          type: "string",
          description: "Channel name matching ^[A-Za-z0-9._-]{1,64}$.",
        },
        payload: {
          description: "Arbitrary JSON payload to post to the channel.",
        },
        meta: {
          type: "object",
          description: "Optional JSON metadata object (e.g. sender, task_id).",
        },
      },
      required: ["channel", "payload"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_mailbox_read",
    description:
      "Read structured JSON messages from a mailbox channel (supports since_seq, limit, and optional consume=true to dequeue read messages).",
    inputSchema: {
      type: "object",
      properties: {
        channel: {
          type: "string",
          description: "Channel name matching ^[A-Za-z0-9._-]{1,64}$.",
        },
        since_seq: {
          type: "integer",
          minimum: 0,
          description: "Return only messages with seq > since_seq. Defaults to 0.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum number of messages to return (default 50, max 100).",
        },
        consume: {
          type: "boolean",
          description: "If true, remove returned messages from the channel. Defaults to false.",
        },
      },
      required: ["channel"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_mailbox_clear",
    description: "Clear all buffered messages in a mailbox channel.",
    inputSchema: {
      type: "object",
      properties: {
        channel: {
          type: "string",
          description: "Channel name matching ^[A-Za-z0-9._-]{1,64}$.",
        },
      },
      required: ["channel"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_agents_digest",
    description:
      "Return a compact, token-efficient summary of live Herdr agents (name, pane_id, agent, status, workspace_id, revision, focused) instead of a verbose full session snapshot.",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Optional workspace ID filter.",
        },
        include_idle: {
          type: "boolean",
          description: "Whether to include idle agents. Defaults to true.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum number of agents to return (default 50, max 200).",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "herdr_spawn_worker",
    description:
      "High-level one-shot worker spawner: creates a new workspace, tab (if workspace_id given), or split pane (if target_pane_id given), registers ownership for safe cleanup, and optionally launches a named Herdr agent (agent_kind + agent_name) or custom CLI command (e.g. 'cbc').",
    inputSchema: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Create a new tab inside this workspace (ignored if target_pane_id is set).",
        },
        target_pane_id: {
          type: "string",
          description: "Split this existing pane instead of creating a new workspace or tab.",
        },
        direction: {
          type: "string",
          enum: ["right", "down"],
          description: "Split direction when target_pane_id is set. Defaults to 'right'.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory for the new worker pane.",
        },
        label: {
          type: "string",
          description: "Optional label for the created workspace, tab, or pane.",
        },
        focus: {
          type: "boolean",
          description: "Whether to focus the new resource. Defaults to false.",
        },
        env: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional extra environment variables for the shell.",
        },
        agent_kind: {
          type: "string",
          description: "Optional Herdr agent kind to start (e.g. codex, claude, opencode, pi, kimi). Requires agent_name.",
        },
        agent_name: {
          type: "string",
          description: "Unique live agent name matching ^[a-z][a-z0-9_-]{0,31}$ (required when agent_kind is set).",
        },
        agent_args: {
          type: "array",
          items: { type: "string" },
          description: "Optional CLI arguments passed to agent_kind.",
        },
        command: {
          type: "string",
          description: "Optional shell command to run in the new pane (e.g. 'cbc'). Mutually exclusive with agent_kind.",
        },
        wait_ready: {
          type: "boolean",
          description: "Wait until interactive_ready when agent_kind is set. Defaults to true.",
        },
        timeout_ms: {
          type: "integer",
          minimum: 3001,
          maximum: 300000,
          description: "Optional startup timeout in ms when agent_kind is set (3001..300000).",
        },
      },
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_fanout_prompt",
    description:
      "Dispatch prompts concurrently to multiple Herdr agents/panes using smart_prompt semantics with per-target failure isolation and bounded concurrency (max 8).",
    inputSchema: {
      type: "object",
      properties: {
        targets: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  target: { type: "string" },
                  text: { type: "string" },
                },
                required: ["target"],
                additionalProperties: false,
              },
            ],
          },
          description: "List of target agent names/pane IDs or { target, text } objects (1..20).",
        },
        text: {
          type: "string",
          description: "Default prompt text used for targets that do not specify their own text.",
        },
        concurrency: {
          type: "integer",
          minimum: 1,
          maximum: 8,
          description: "Max concurrent deliveries (default 4, max 8).",
        },
        submit_delay_ms: {
          type: "integer",
          minimum: 0,
          maximum: 5000,
          description: "Delay in ms before Enter when using pane_send_text fallback (default 300; Codex uses a deterministic paste boundary instead).",
        },
        allow_blocked: {
          type: "boolean",
          description: "If false (default), skips blocked targets and returns their screen_tail.",
        },
      },
      required: ["targets"],
      additionalProperties: false,
    },
    annotations: CONTROL_ANNOTATIONS,
  },
  {
    name: "herdr_audit_tail",
    description:
      "Read recent redacted structured audit log entries (tool calls, HTTP mailbox ops, security denials) from the in-memory ring buffer.",
    inputSchema: {
      type: "object",
      properties: {
        since_seq: {
          type: "integer",
          minimum: 0,
          description: "Return only entries with seq > since_seq. Defaults to 0.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum number of entries to return (default 50, max 200).",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
];

function asRecord(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) {
    return {};
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Tool arguments must be a JSON object");
  }
  return value as Record<string, unknown>;
}

function requireNonEmptyString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string" || val.trim() === "") {
    throw new Error(`Missing or invalid required string parameter '${key}'`);
  }
  return val;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== "string") {
    throw new Error(`Parameter '${key}' must be a string`);
  }
  return val;
}

function optionalPositiveInt(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== "number" || !Number.isInteger(val) || val <= 0) {
    throw new Error(`Parameter '${key}' must be a positive integer`);
  }
  return val;
}

function optionalNonNegativeInt(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== "number" || !Number.isInteger(val) || val < 0) {
    throw new Error(`Parameter '${key}' must be a non-negative integer`);
  }
  return val;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== "boolean") {
    throw new Error(`Parameter '${key}' must be a boolean`);
  }
  return val;
}

function optionalEnvMap(
  args: Record<string, unknown>,
  key = "env",
): Record<string, string> | undefined {
  const raw = args[key];
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Parameter '${key}' must be an object mapping strings to strings`);
  }
  const envMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") {
      throw new Error(`Environment variable '${k}' must have a string value`);
    }
    envMap[k] = v;
  }
  return Object.keys(envMap).length > 0 ? envMap : undefined;
}

function parseReadSource(raw: unknown, fallback = "recent_unwrapped"): string {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  if (typeof raw !== "string") {
    throw new Error("Parameter 'source' must be a string");
  }
  const normalized = raw === "recent-unwrapped" ? "recent_unwrapped" : raw;
  if (!VALID_READ_SOURCES.has(normalized)) {
    throw new Error(
      `Invalid source '${raw}'. Expected one of: visible, recent, recent_unwrapped, detection`,
    );
  }
  return normalized;
}

function parseReadFormat(raw: unknown): { format: string; strip_ansi: boolean } {
  if (raw === undefined || raw === null) {
    return { format: "text", strip_ansi: true };
  }
  if (typeof raw !== "string" || !VALID_READ_FORMATS.has(raw)) {
    throw new Error(`Invalid format '${String(raw)}'. Expected 'text' or 'ansi'`);
  }
  return { format: raw, strip_ansi: raw !== "ansi" };
}

function parseUntilStatuses(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new Error("Parameter 'until' must be an array of status strings");
  }
  const statuses: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !VALID_AGENT_STATUSES.has(item)) {
      throw new Error(
        `Invalid status '${String(item)}' in 'until'. Expected idle, working, blocked, done, or unknown`,
      );
    }
    statuses.push(item);
  }
  return statuses;
}

function clampWaitTimeout(
  raw: number | undefined,
  maxWaitMs: number,
  defaultMs = DEFAULT_SHORT_WAIT_MS,
): number {
  const requested = raw ?? defaultMs;
  return Math.min(Math.max(requested, 1), maxWaitMs);
}

function trimTailLines(text: string, tailLines: number): string {
  const lines = text.split("\n");
  if (lines.length <= tailLines) {
    return text;
  }
  return lines.slice(-tailLines).join("\n");
}

function applyReadPostProcessing(
  result: Record<string, unknown>,
  sinceRevision: number | undefined,
  tailLines: number | undefined,
): Record<string, unknown> {
  const read = result.read as Record<string, unknown> | undefined;
  if (!read || typeof read !== "object") {
    return result;
  }
  const revision = typeof read.revision === "number" ? read.revision : undefined;
  if (sinceRevision !== undefined && revision !== undefined && revision <= sinceRevision) {
    return {
      type: result.type ?? "pane_read",
      changed: false,
      pane_id: read.pane_id,
      revision,
    };
  }
  if (tailLines !== undefined && typeof read.text === "string") {
    return {
      ...result,
      changed: true,
      read: {
        ...read,
        text: trimTailLines(read.text, tailLines),
      },
    };
  }
  return { ...result, changed: true };
}

function okResult(data: Record<string, unknown>): McpToolCallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
    isError: false,
  };
}

function errorResult(code: string, message: string): McpToolCallResult {
  const payload = { error: { code, message } };
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: true,
  };
}

export function createToolExecutor(options: ToolRegistryOptions) {
  const { client, maxWaitMs, eventBuffer, mailbox, audit } = options;
  const ownership = options.ownership ?? new OwnershipRegistry();

  async function deliverSmartPrompt(params: {
    target: string;
    text: string;
    allowBlocked: boolean;
    submitDelayMs: number;
  }): Promise<Record<string, unknown>> {
    const { target, text, allowBlocked, submitDelayMs } = params;
    let resolvedPaneId = target;
    let agentName: string | undefined;
    let agentStatus: string | undefined;
    let agentKind: string | undefined;

    try {
      const info = await client.request("agent.get", { target });
      const agent = info.agent as Record<string, unknown> | undefined;
      if (agent) {
        if (typeof agent.pane_id === "string") resolvedPaneId = agent.pane_id;
        if (typeof agent.name === "string" && agent.name.trim() !== "") {
          agentName = agent.name;
        }
        if (typeof agent.agent_status === "string") agentStatus = agent.agent_status;
        if (typeof agent.agent === "string") agentKind = agent.agent;
      }
    } catch {
      const paneInfo = await client.request("pane.get", { pane_id: target });
      const pane = paneInfo.pane as Record<string, unknown> | undefined;
      if (pane) {
        if (typeof pane.pane_id === "string") resolvedPaneId = pane.pane_id;
        if (typeof pane.agent_status === "string") agentStatus = pane.agent_status;
        if (typeof pane.agent === "string") agentKind = pane.agent;
      }
    }

    if (agentStatus === "blocked" && !allowBlocked) {
      const screen = await client.request("pane.read", {
        pane_id: resolvedPaneId,
        source: "visible",
        lines: 30,
        format: "text",
        strip_ansi: true,
      });
      const read = screen.read as Record<string, unknown> | undefined;
      return {
        sent: false,
        blocked: true,
        pane_id: resolvedPaneId,
        agent_status: "blocked",
        screen_tail: typeof read?.text === "string" ? trimTailLines(read.text, 25) : "",
        hint: "Target is waiting at an approval/question prompt. Inspect screen_tail and respond with herdr_pane_send_keys or herdr_agent_send_keys, or pass allow_blocked=true.",
      };
    }

    if (agentName) {
      try {
        const prompted = await client.request("agent.prompt", {
          target: agentName,
          text,
        });
        return {
          sent: true,
          mode: "agent_prompt",
          target: agentName,
          pane_id: resolvedPaneId,
          result: prompted,
        };
      } catch (err) {
        if (!(err instanceof HerdrApiError) || err.code !== "agent_not_ready") {
          throw err;
        }
      }
    }

    // Codex buffers bracketed-paste bursts and rewrites a too-soon Enter into a
    // newline, leaving the text in the input box without submitting. Herdr's own
    // agent.prompt solves this with a non-character "right" key as a deterministic
    // paste boundary. Mirror that here with a single pane.send_input so text and
    // the boundary+Enter keystrokes land in one enqueue (no split-send race).
    if (typeof agentKind === "string" && agentKind.toLowerCase() === "codex") {
      await client.request("pane.send_input", {
        pane_id: resolvedPaneId,
        text,
        keys: ["right", "Enter"],
      });
      return {
        sent: true,
        mode: "pane_send_input",
        submit_method: "codex_paste_boundary",
        pane_id: resolvedPaneId,
        submitted: true,
        submit_delay_ms: submitDelayMs,
      };
    }

    await client.request("pane.send_text", { pane_id: resolvedPaneId, text });
    if (submitDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, submitDelayMs));
    }
    await client.request("pane.send_keys", { pane_id: resolvedPaneId, keys: ["Enter"] });
    return {
      sent: true,
      mode: "pane_send_text",
      submit_method: "delayed_enter",
      pane_id: resolvedPaneId,
      submitted: true,
      submit_delay_ms: submitDelayMs,
    };
  }

  return async function executeTool(
    name: string,
    rawArgs: unknown,
  ): Promise<McpToolCallResult> {
    try {
      const args = asRecord(rawArgs);

      switch (name) {
        case "herdr_ping": {
          const result = await client.request("ping", {});
          return okResult(result);
        }

        case "herdr_session_snapshot": {
          const result = await client.request("session.snapshot", {});
          return okResult(result);
        }

        case "herdr_events_poll": {
          if (!eventBuffer) {
            return okResult({
              events: [],
              latest_seq: 0,
              dropped_count: 0,
              connected: false,
              last_error: "Event buffer is only active for the default configured session",
            });
          }
          const since_seq = optionalNonNegativeInt(args, "since_seq");
          const limit = optionalPositiveInt(args, "limit");
          let types: string[] | undefined;
          if (args.types !== undefined && args.types !== null) {
            if (
              !Array.isArray(args.types) ||
              !args.types.every((item) => typeof item === "string" && item.trim() !== "")
            ) {
              throw new Error("Parameter 'types' must be an array of non-empty strings");
            }
            types = args.types;
          }
          const pane_id = optionalString(args, "pane_id");
          const workspace_id = optionalString(args, "workspace_id");
          const polled = eventBuffer.poll({
            since_seq,
            limit,
            types,
            pane_id,
            workspace_id,
          });
          return okResult(polled as unknown as Record<string, unknown>);
        }

        case "herdr_notification_show": {
          const title = requireNonEmptyString(args, "title");
          const body = optionalString(args, "body");
          const sound = optionalString(args, "sound");
          if (sound !== undefined && sound !== "none" && sound !== "done" && sound !== "request") {
            throw new Error(`Invalid sound '${sound}'. Expected 'none', 'done', or 'request'`);
          }
          const params: Record<string, unknown> = { title };
          if (body !== undefined) {
            params.body = body;
          }
          if (sound !== undefined && sound !== "none") {
            params.sound = sound;
          }
          const result = await client.request("notification.show", params);
          return okResult(result);
        }

        case "herdr_workspace_list": {
          const result = await client.request("workspace.list", {});
          return okResult(result);
        }

        case "herdr_workspace_create": {
          const params: Record<string, unknown> = {
            focus: optionalBoolean(args, "focus") ?? false,
          };
          const label = optionalString(args, "label");
          if (label !== undefined) {
            params.label = label;
          }
          const cwd = optionalString(args, "cwd");
          if (cwd !== undefined) {
            params.cwd = cwd;
          }
          const source_workspace_id = optionalString(args, "source_workspace_id");
          if (source_workspace_id !== undefined) {
            params.source_workspace_id = source_workspace_id;
          }
          const envMap = optionalEnvMap(args);
          if (envMap) {
            params.env = envMap;
          }
          const result = await client.request("workspace.create", params);
          ownership.trackFromCreateResult(result);
          return okResult(result);
        }

        case "herdr_workspace_rename": {
          const workspace_id = requireNonEmptyString(args, "workspace_id");
          const label = requireNonEmptyString(args, "label");
          const result = await client.request("workspace.rename", { workspace_id, label });
          return okResult(result);
        }

        case "herdr_workspace_focus": {
          const workspace_id = requireNonEmptyString(args, "workspace_id");
          const result = await client.request("workspace.focus", { workspace_id });
          return okResult(result);
        }

        case "herdr_workspace_close": {
          const workspace_id = requireNonEmptyString(args, "workspace_id");
          if (!ownership.canClose("workspace", workspace_id)) {
            return errorResult(
              "ownership_denied",
              `Refusing to close workspace '${workspace_id}' because it was not created by this MCP server process (set HERDR_MCP_ALLOW_UNOWNED_CLOSE=1 to override)`,
            );
          }
          const close_group = optionalBoolean(args, "close_group") ?? false;
          const params: Record<string, unknown> = { workspace_id };
          if (close_group) {
            params.close_group = true;
          }
          const result = await client.request("workspace.close", params);
          ownership.untrack("workspace", workspace_id);
          return okResult(result);
        }

        case "herdr_worktree_list": {
          const params: Record<string, unknown> = {};
          const workspace_id = optionalString(args, "workspace_id");
          if (workspace_id !== undefined) params.workspace_id = workspace_id;
          const cwd = optionalString(args, "cwd");
          if (cwd !== undefined) params.cwd = cwd;
          const trust_repository = optionalBoolean(args, "trust_repository");
          if (trust_repository) params.trust_repository = true;
          const result = await client.request("worktree.list", params);
          return okResult(result);
        }

        case "herdr_worktree_create": {
          const params: Record<string, unknown> = {
            focus: optionalBoolean(args, "focus") ?? false,
          };
          for (const key of ["workspace_id", "cwd", "branch", "base", "path", "label"] as const) {
            const val = optionalString(args, key);
            if (val !== undefined) params[key] = val;
          }
          if (optionalBoolean(args, "trust_repository")) {
            params.trust_repository = true;
          }
          const result = await client.request("worktree.create", params);
          ownership.trackFromCreateResult(result);
          return okResult(result);
        }

        case "herdr_worktree_open": {
          const params: Record<string, unknown> = {
            focus: optionalBoolean(args, "focus") ?? false,
          };
          for (const key of ["workspace_id", "cwd", "path", "branch", "label"] as const) {
            const val = optionalString(args, key);
            if (val !== undefined) params[key] = val;
          }
          if (optionalBoolean(args, "trust_repository")) {
            params.trust_repository = true;
          }
          const result = await client.request("worktree.open", params);
          if (result.already_open !== true) {
            ownership.trackFromCreateResult(result);
          }
          return okResult(result);
        }

        case "herdr_tab_list": {
          const workspace_id = optionalString(args, "workspace_id");
          const params = workspace_id ? { workspace_id } : {};
          const result = await client.request("tab.list", params);
          return okResult(result);
        }

        case "herdr_tab_create": {
          const workspace_id = requireNonEmptyString(args, "workspace_id");
          const params: Record<string, unknown> = {
            workspace_id,
            focus: optionalBoolean(args, "focus") ?? false,
          };
          const label = optionalString(args, "label");
          if (label !== undefined) {
            params.label = label;
          }
          const cwd = optionalString(args, "cwd");
          if (cwd !== undefined) {
            params.cwd = cwd;
          }
          const envMap = optionalEnvMap(args);
          if (envMap) {
            params.env = envMap;
          }
          const result = await client.request("tab.create", params);
          ownership.trackFromCreateResult(result);
          return okResult(result);
        }

        case "herdr_tab_rename": {
          const tab_id = requireNonEmptyString(args, "tab_id");
          const label = requireNonEmptyString(args, "label");
          const result = await client.request("tab.rename", { tab_id, label });
          return okResult(result);
        }

        case "herdr_tab_close": {
          const tab_id = requireNonEmptyString(args, "tab_id");
          if (!ownership.canClose("tab", tab_id)) {
            return errorResult(
              "ownership_denied",
              `Refusing to close tab '${tab_id}' because it was not created by this MCP server process (set HERDR_MCP_ALLOW_UNOWNED_CLOSE=1 to override)`,
            );
          }
          const result = await client.request("tab.close", { tab_id });
          ownership.untrack("tab", tab_id);
          return okResult(result);
        }

        case "herdr_pane_list": {
          const workspace_id = optionalString(args, "workspace_id");
          const params = workspace_id ? { workspace_id } : {};
          const result = await client.request("pane.list", params);
          return okResult(result);
        }

        case "herdr_pane_get": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          const result = await client.request("pane.get", { pane_id });
          return okResult(result);
        }

        case "herdr_pane_layout": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          const result = await client.request("pane.layout", { pane_id });
          return okResult(result);
        }

        case "herdr_pane_process_info": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          const result = await client.request("pane.process_info", { pane_id });
          return okResult(result);
        }

        case "herdr_pane_rename": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          const label = args.label;
          if (label !== undefined && label !== null && typeof label !== "string") {
            throw new Error("Parameter 'label' must be a string or null");
          }
          const params: Record<string, unknown> = { pane_id };
          if (typeof label === "string") {
            params.label = label;
          }
          const result = await client.request("pane.rename", params);
          return okResult(result);
        }

        case "herdr_pane_focus": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          const result = await client.request("pane.focus", { pane_id });
          return okResult(result);
        }

        case "herdr_pane_close": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          if (!ownership.canClose("pane", pane_id)) {
            return errorResult(
              "ownership_denied",
              `Refusing to close pane '${pane_id}' because it was not created by this MCP server process (set HERDR_MCP_ALLOW_UNOWNED_CLOSE=1 to override)`,
            );
          }
          const result = await client.request("pane.close", { pane_id });
          ownership.untrack("pane", pane_id);
          return okResult(result);
        }

        case "herdr_pane_read": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          const source = parseReadSource(args.source);
          const lines = optionalPositiveInt(args, "lines");
          const tailLines = optionalPositiveInt(args, "tail_lines");
          const sinceRevision = optionalNonNegativeInt(args, "since_revision");
          const { format, strip_ansi } = parseReadFormat(args.format);
          const params: Record<string, unknown> = { pane_id, source, format, strip_ansi };
          if (lines !== undefined) {
            params.lines = lines;
          }
          const result = await client.request("pane.read", params);
          return okResult(applyReadPostProcessing(result, sinceRevision, tailLines));
        }

        case "herdr_pane_split": {
          const target_pane_id = requireNonEmptyString(args, "target_pane_id");
          const direction = requireNonEmptyString(args, "direction");
          if (!VALID_SPLIT_DIRECTIONS.has(direction)) {
            throw new Error(`Invalid direction '${direction}'. Expected 'right' or 'down'`);
          }
          const params: Record<string, unknown> = {
            target_pane_id,
            direction,
            focus: optionalBoolean(args, "focus") ?? false,
          };
          if (args.ratio !== undefined && args.ratio !== null) {
            if (
              typeof args.ratio !== "number" ||
              !Number.isFinite(args.ratio) ||
              args.ratio <= 0 ||
              args.ratio >= 1
            ) {
              throw new Error("Parameter 'ratio' must be a number strictly between 0 and 1");
            }
            params.ratio = args.ratio;
          }
          const cwd = optionalString(args, "cwd");
          if (cwd !== undefined) {
            params.cwd = cwd;
          }
          const envMap = optionalEnvMap(args);
          if (envMap) {
            params.env = envMap;
          }
          const result = await client.request("pane.split", params);
          ownership.trackFromCreateResult(result);
          return okResult(result);
        }

        case "herdr_pane_run": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          const command = requireNonEmptyString(args, "command");
          const result = await client.request("pane.send_input", {
            pane_id,
            text: command,
            keys: ["Enter"],
          });
          return okResult(result);
        }

        case "herdr_pane_send_text": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          const text = requireNonEmptyString(args, "text");
          const submit = optionalBoolean(args, "submit") ?? false;
          const rawDelay = args.submit_delay_ms;
          if (!submit && rawDelay !== undefined && rawDelay !== null) {
            throw new Error("'submit_delay_ms' requires submit=true");
          }
          let submitDelayMs = 150;
          if (rawDelay !== undefined && rawDelay !== null) {
            if (
              typeof rawDelay !== "number" ||
              !Number.isInteger(rawDelay) ||
              rawDelay < 0 ||
              rawDelay > 5000
            ) {
              throw new Error("Parameter 'submit_delay_ms' must be an integer between 0 and 5000");
            }
            submitDelayMs = rawDelay;
          }
          const result = await client.request("pane.send_text", { pane_id, text });
          if (!submit) {
            return okResult(result);
          }
          if (submitDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, submitDelayMs));
          }
          await client.request("pane.send_keys", { pane_id, keys: ["Enter"] });
          return okResult({ ...result, submitted: true, submit_delay_ms: submitDelayMs });
        }

        case "herdr_pane_send_keys": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          if (
            !Array.isArray(args.keys) ||
            args.keys.length === 0 ||
            !args.keys.every((k) => typeof k === "string" && k.length > 0)
          ) {
            throw new Error("Parameter 'keys' must be a non-empty array of strings");
          }
          const result = await client.request("pane.send_keys", {
            pane_id,
            keys: args.keys,
          });
          return okResult(result);
        }

        case "herdr_pane_wait_output": {
          const pane_id = requireNonEmptyString(args, "pane_id");
          const pattern = requireNonEmptyString(args, "pattern");
          const matchType = optionalString(args, "match_type") ?? "substring";
          if (matchType !== "substring" && matchType !== "regex") {
            throw new Error(`Invalid match_type '${matchType}'. Expected 'substring' or 'regex'`);
          }
          const source = parseReadSource(args.source);
          const lines = optionalPositiveInt(args, "lines");
          const timeout_ms = clampWaitTimeout(optionalPositiveInt(args, "timeout_ms"), maxWaitMs);
          const returnStateOnTimeout = optionalBoolean(args, "return_state_on_timeout") ?? true;
          const params: Record<string, unknown> = {
            pane_id,
            source,
            match: { type: matchType, value: pattern },
            timeout_ms,
            strip_ansi: true,
          };
          if (lines !== undefined) {
            params.lines = lines;
          }
          try {
            const result = await client.request(
              "pane.wait_for_output",
              params,
              timeout_ms + 5_000,
            );
            return okResult({ ...result, timed_out: false });
          } catch (err) {
            if (returnStateOnTimeout && err instanceof HerdrApiError && err.code === "timeout") {
              const latest = await client.request("pane.read", {
                pane_id,
                source,
                lines: lines ?? 40,
                format: "text",
                strip_ansi: true,
              });
              return okResult({
                timed_out: true,
                pane_id,
                read: latest.read,
              });
            }
            throw err;
          }
        }

        case "herdr_agent_list": {
          const result = await client.request("agent.list", {});
          return okResult(result);
        }

        case "herdr_agent_get": {
          const target = requireNonEmptyString(args, "target");
          const result = await client.request("agent.get", { target });
          return okResult(result);
        }

        case "herdr_agent_explain": {
          const target = requireNonEmptyString(args, "target");
          const result = await client.request("agent.explain", { target });
          return okResult(result);
        }

        case "herdr_agent_start": {
          const agentName = requireNonEmptyString(args, "name");
          if (!VALID_AGENT_NAME_RE.test(agentName)) {
            throw new Error(
              `Invalid agent name '${agentName}'. Must match ^[a-z][a-z0-9_-]{0,31}$`,
            );
          }
          const kind = requireNonEmptyString(args, "kind");
          const pane_id = requireNonEmptyString(args, "pane_id");
          let agentArgs: string[] | undefined;
          if (args.args !== undefined && args.args !== null) {
            if (
              !Array.isArray(args.args) ||
              !args.args.every((item) => typeof item === "string")
            ) {
              throw new Error("Parameter 'args' must be an array of strings");
            }
            agentArgs = args.args;
          }
          const timeout_ms = optionalPositiveInt(args, "timeout_ms");
          if (timeout_ms !== undefined && (timeout_ms <= 3000 || timeout_ms > 300_000)) {
            throw new Error("Parameter 'timeout_ms' for agent.start must be between 3001 and 300000");
          }
          const wait_ready = optionalBoolean(args, "wait_ready") ?? true;
          const result = await client.startAgent({
            name: agentName,
            kind,
            pane_id,
            args: agentArgs,
            timeout_ms,
            wait_ready,
          });
          return okResult(result as unknown as Record<string, unknown>);
        }

        case "herdr_smart_prompt": {
          const target = requireNonEmptyString(args, "target");
          const text = requireNonEmptyString(args, "text");
          const allowBlocked = optionalBoolean(args, "allow_blocked") ?? false;
          const rawDelay = args.submit_delay_ms;
          let submitDelayMs = 300;
          if (rawDelay !== undefined && rawDelay !== null) {
            if (
              typeof rawDelay !== "number" ||
              !Number.isInteger(rawDelay) ||
              rawDelay < 0 ||
              rawDelay > 5000
            ) {
              throw new Error("Parameter 'submit_delay_ms' must be an integer between 0 and 5000");
            }
            submitDelayMs = rawDelay;
          }
          const delivered = await deliverSmartPrompt({
            target,
            text,
            allowBlocked,
            submitDelayMs,
          });
          // A blocked target means nothing was sent. Surface it as an error so a
          // calling agent cannot mistake it for a successful delivery and wait.
          if (delivered.blocked === true) {
            return { ...okResult(delivered), isError: true };
          }
          return okResult(delivered);
        }

        case "herdr_agent_prompt": {
          const target = requireNonEmptyString(args, "target");
          const text = requireNonEmptyString(args, "text");
          const wait = optionalBoolean(args, "wait") ?? false;
          const until = parseUntilStatuses(args.until);
          const rawTimeout = optionalPositiveInt(args, "timeout_ms");

          if (!wait && (until !== undefined || rawTimeout !== undefined)) {
            throw new Error("'until' and 'timeout_ms' require wait=true");
          }

          const params: Record<string, unknown> = { target, text };
          let socketTimeout: number | undefined;
          if (wait) {
            const timeout_ms = clampWaitTimeout(rawTimeout, maxWaitMs);
            const waitObj: Record<string, unknown> = { timeout_ms };
            if (until && until.length > 0) {
              waitObj.until = until;
            }
            params.wait = waitObj;
            socketTimeout = timeout_ms + 5_000;
          }

          const result = await client.request("agent.prompt", params, socketTimeout);
          return okResult(result);
        }

        case "herdr_agent_wait": {
          const target = requireNonEmptyString(args, "target");
          const until = parseUntilStatuses(args.until);
          const timeout_ms = clampWaitTimeout(optionalPositiveInt(args, "timeout_ms"), maxWaitMs);
          const returnStateOnTimeout = optionalBoolean(args, "return_state_on_timeout") ?? true;
          const params: Record<string, unknown> = { target, timeout_ms };
          if (until && until.length > 0) {
            params.until = until;
          }
          try {
            const result = await client.request("agent.wait", params, timeout_ms + 5_000);
            return okResult({ ...result, timed_out: false });
          } catch (err) {
            if (returnStateOnTimeout && err instanceof HerdrApiError && err.code === "timeout") {
              const current = await client.request("agent.get", { target });
              let tailText = "";
              try {
                const readRes = await client.request("agent.read", {
                  target,
                  source: "recent_unwrapped",
                  lines: 30,
                  format: "text",
                  strip_ansi: true,
                });
                const read = readRes.read as Record<string, unknown> | undefined;
                if (typeof read?.text === "string") {
                  tailText = trimTailLines(read.text, 20);
                }
              } catch {
                // Best-effort tail capture on timeout.
              }
              return okResult({
                timed_out: true,
                agent: current.agent,
                tail_text: tailText,
              });
            }
            throw err;
          }
        }

        case "herdr_agent_read": {
          const target = requireNonEmptyString(args, "target");
          const source = parseReadSource(args.source);
          const lines = optionalPositiveInt(args, "lines") ?? 120;
          const tailLines = optionalPositiveInt(args, "tail_lines");
          const sinceRevision = optionalNonNegativeInt(args, "since_revision");
          const { format, strip_ansi } = parseReadFormat(args.format);
          const result = await client.request("agent.read", {
            target,
            source,
            lines,
            format,
            strip_ansi,
          });
          return okResult(applyReadPostProcessing(result, sinceRevision, tailLines));
        }

        case "herdr_agent_send_keys": {
          const target = requireNonEmptyString(args, "target");
          if (
            !Array.isArray(args.keys) ||
            args.keys.length === 0 ||
            !args.keys.every((k) => typeof k === "string" && k.length > 0)
          ) {
            throw new Error("Parameter 'keys' must be a non-empty array of strings");
          }
          const result = await client.request("agent.send_keys", {
            target,
            keys: args.keys,
          });
          return okResult(result);
        }

        case "herdr_agent_rename": {
          const target = requireNonEmptyString(args, "target");
          const newName = args.name;
          if (newName !== undefined && newName !== null) {
            if (typeof newName !== "string" || !VALID_AGENT_NAME_RE.test(newName)) {
              throw new Error(
                `Invalid agent name '${String(newName)}'. Must match ^[a-z][a-z0-9_-]{0,31}$ or null`,
              );
            }
          }
          const params: Record<string, unknown> = { target };
          if (typeof newName === "string") {
            params.name = newName;
          }
          const result = await client.request("agent.rename", params);
          return okResult(result);
        }

        case "herdr_mailbox_post": {
          if (!mailbox) {
            return errorResult("mailbox_unavailable", "Mailbox store is not configured");
          }
          const channel = requireNonEmptyString(args, "channel");
          if (!Object.prototype.hasOwnProperty.call(args, "payload")) {
            throw new Error("Missing required parameter 'payload'");
          }
          let meta: Record<string, unknown> | undefined;
          if (args.meta !== undefined && args.meta !== null) {
            if (typeof args.meta !== "object" || Array.isArray(args.meta)) {
              throw new Error("Parameter 'meta' must be a JSON object");
            }
            meta = args.meta as Record<string, unknown>;
          }
          const posted = mailbox.post(channel, args.payload, meta);
          return okResult(posted as unknown as Record<string, unknown>);
        }

        case "herdr_mailbox_read": {
          if (!mailbox) {
            return errorResult("mailbox_unavailable", "Mailbox store is not configured");
          }
          const channel = requireNonEmptyString(args, "channel");
          const since_seq = optionalNonNegativeInt(args, "since_seq");
          const limit = optionalPositiveInt(args, "limit");
          if (limit !== undefined && limit > 100) {
            throw new Error("Parameter 'limit' must be between 1 and 100");
          }
          const consume = optionalBoolean(args, "consume") ?? false;
          const res = mailbox.read(channel, { since_seq, limit, consume });
          return okResult(res as unknown as Record<string, unknown>);
        }

        case "herdr_mailbox_clear": {
          if (!mailbox) {
            return errorResult("mailbox_unavailable", "Mailbox store is not configured");
          }
          const channel = requireNonEmptyString(args, "channel");
          const res = mailbox.clear(channel);
          return okResult(res as unknown as Record<string, unknown>);
        }

        case "herdr_agents_digest": {
          const workspace_id = optionalString(args, "workspace_id");
          const include_idle = optionalBoolean(args, "include_idle") ?? true;
          const limit = optionalPositiveInt(args, "limit");
          if (limit !== undefined && limit > 200) {
            throw new Error("Parameter 'limit' must be between 1 and 200");
          }
          const digest = await buildAgentsDigest(client, {
            workspace_id,
            include_idle,
            limit,
          });
          return okResult(digest as unknown as Record<string, unknown>);
        }

        case "herdr_spawn_worker": {
          const workspaceIdArg = optionalString(args, "workspace_id");
          const targetPaneId = optionalString(args, "target_pane_id");
          const direction = optionalString(args, "direction") ?? "right";
          if (!VALID_SPLIT_DIRECTIONS.has(direction)) {
            throw new Error(`Invalid direction '${direction}'. Expected 'right' or 'down'`);
          }
          const cwd = optionalString(args, "cwd");
          const label = optionalString(args, "label");
          const focus = optionalBoolean(args, "focus") ?? false;
          const envMap = optionalEnvMap(args);
          const agentKind = optionalString(args, "agent_kind");
          const agentName = optionalString(args, "agent_name");
          const command = optionalString(args, "command");
          const waitReady = optionalBoolean(args, "wait_ready") ?? true;
          const timeoutMs = optionalPositiveInt(args, "timeout_ms");

          if (agentKind && command) {
            throw new Error("Parameters 'agent_kind' and 'command' are mutually exclusive");
          }
          if (agentKind) {
            if (!agentName || !VALID_AGENT_NAME_RE.test(agentName)) {
              throw new Error(
                "Parameter 'agent_name' (matching ^[a-z][a-z0-9_-]{0,31}$) is required when 'agent_kind' is specified",
              );
            }
            if (timeoutMs !== undefined && (timeoutMs <= 3000 || timeoutMs > 300_000)) {
              throw new Error("Parameter 'timeout_ms' must be between 3001 and 300000");
            }
          }
          let agentArgs: string[] | undefined;
          if (args.agent_args !== undefined && args.agent_args !== null) {
            if (
              !Array.isArray(args.agent_args) ||
              !args.agent_args.every((item) => typeof item === "string")
            ) {
              throw new Error("Parameter 'agent_args' must be an array of strings");
            }
            agentArgs = args.agent_args;
          }

          let createdWorkspaceId: string | undefined;
          let createdTabId: string | undefined;
          let createdPaneId: string | undefined;
          let topology: "split" | "tab" | "workspace";

          if (targetPaneId) {
            topology = "split";
            const splitParams: Record<string, unknown> = {
              target_pane_id: targetPaneId,
              direction,
              focus,
            };
            if (cwd !== undefined) splitParams.cwd = cwd;
            if (envMap) splitParams.env = envMap;
            const splitRes = await client.request("pane.split", splitParams);
            ownership.trackFromCreateResult(splitRes);
            const pane = splitRes.pane as Record<string, unknown> | undefined;
            createdPaneId = typeof pane?.pane_id === "string" ? pane.pane_id : undefined;
            createdTabId = typeof pane?.tab_id === "string" ? pane.tab_id : undefined;
            createdWorkspaceId =
              typeof pane?.workspace_id === "string" ? pane.workspace_id : undefined;
            if (createdPaneId && label) {
              try {
                await client.request("pane.rename", { pane_id: createdPaneId, label });
              } catch {
                // Best-effort label on split pane.
              }
            }
          } else if (workspaceIdArg) {
            topology = "tab";
            const tabParams: Record<string, unknown> = {
              workspace_id: workspaceIdArg,
              focus,
            };
            if (label !== undefined) tabParams.label = label;
            if (cwd !== undefined) tabParams.cwd = cwd;
            if (envMap) tabParams.env = envMap;
            const tabRes = await client.request("tab.create", tabParams);
            ownership.trackFromCreateResult(tabRes);
            const tab = tabRes.tab as Record<string, unknown> | undefined;
            const rootPane = tabRes.root_pane as Record<string, unknown> | undefined;
            createdWorkspaceId = workspaceIdArg;
            createdTabId = typeof tab?.tab_id === "string" ? tab.tab_id : undefined;
            createdPaneId = typeof rootPane?.pane_id === "string" ? rootPane.pane_id : undefined;
          } else {
            topology = "workspace";
            const wsParams: Record<string, unknown> = { focus };
            if (label !== undefined) wsParams.label = label;
            if (cwd !== undefined) wsParams.cwd = cwd;
            if (envMap) wsParams.env = envMap;
            const wsRes = await client.request("workspace.create", wsParams);
            ownership.trackFromCreateResult(wsRes);
            const ws = wsRes.workspace as Record<string, unknown> | undefined;
            const tab = wsRes.tab as Record<string, unknown> | undefined;
            const rootPane = wsRes.root_pane as Record<string, unknown> | undefined;
            createdWorkspaceId =
              typeof ws?.workspace_id === "string" ? ws.workspace_id : undefined;
            createdTabId = typeof tab?.tab_id === "string" ? tab.tab_id : undefined;
            createdPaneId = typeof rootPane?.pane_id === "string" ? rootPane.pane_id : undefined;
          }

          if (!createdPaneId) {
            return errorResult("spawn_failed", "Herdr did not return a pane_id for the new worker");
          }

          ownership.trackCreated({
            workspace_id: topology === "workspace" ? createdWorkspaceId : undefined,
            tab_id: topology !== "split" ? createdTabId : undefined,
            pane_id: createdPaneId,
          });

          let launchMode: "shell" | "agent" | "command" = "shell";
          let agentInfo: Record<string, unknown> | undefined;
          if (agentKind && agentName) {
            launchMode = "agent";
            agentInfo = (await client.startAgent({
              name: agentName,
              kind: agentKind,
              pane_id: createdPaneId,
              args: agentArgs,
              timeout_ms: timeoutMs,
              wait_ready: waitReady,
            })) as unknown as Record<string, unknown>;
          } else if (command) {
            launchMode = "command";
            await client.request("pane.send_input", {
              pane_id: createdPaneId,
              text: command,
              keys: ["Enter"],
            });
          }

          return okResult({
            ok: true,
            topology,
            launch_mode: launchMode,
            workspace_id: createdWorkspaceId,
            tab_id: createdTabId,
            pane_id: createdPaneId,
            owned: true,
            ...(agentInfo ? { agent: agentInfo } : {}),
          });
        }

        case "herdr_fanout_prompt": {
          if (!Array.isArray(args.targets) || args.targets.length === 0 || args.targets.length > 20) {
            throw new Error("Parameter 'targets' must be an array of 1 to 20 targets");
          }
          const defaultText = optionalString(args, "text");
          const allowBlocked = optionalBoolean(args, "allow_blocked") ?? false;
          const rawConcurrency = optionalPositiveInt(args, "concurrency") ?? 4;
          const concurrency = Math.min(Math.max(rawConcurrency, 1), 8);
          const rawDelay = args.submit_delay_ms;
          let submitDelayMs = 300;
          if (rawDelay !== undefined && rawDelay !== null) {
            if (
              typeof rawDelay !== "number" ||
              !Number.isInteger(rawDelay) ||
              rawDelay < 0 ||
              rawDelay > 5000
            ) {
              throw new Error("Parameter 'submit_delay_ms' must be an integer between 0 and 5000");
            }
            submitDelayMs = rawDelay;
          }

          const items: Array<{ target: string; text: string }> = [];
          for (const rawItem of args.targets) {
            if (typeof rawItem === "string" && rawItem.trim() !== "") {
              if (!defaultText || defaultText.trim() === "") {
                throw new Error(
                  `Target '${rawItem}' requires top-level 'text' when specified as a string`,
                );
              }
              items.push({ target: rawItem, text: defaultText });
            } else if (rawItem && typeof rawItem === "object" && !Array.isArray(rawItem)) {
              const obj = rawItem as Record<string, unknown>;
              const t = requireNonEmptyString(obj, "target");
              const itemText = optionalString(obj, "text") ?? defaultText;
              if (!itemText || itemText.trim() === "") {
                throw new Error(`Target '${t}' requires 'text' (per-item or top-level)`);
              }
              items.push({ target: t, text: itemText });
            } else {
              throw new Error("Each element in 'targets' must be a string or { target, text } object");
            }
          }

          const results: Array<Record<string, unknown>> = new Array(items.length);
          let nextIdx = 0;
          const workerCount = Math.min(concurrency, items.length);
          await Promise.all(
            Array.from({ length: workerCount }, async () => {
              while (true) {
                const idx = nextIdx;
                nextIdx += 1;
                if (idx >= items.length) break;
                const item = items[idx]!;
                try {
                  const delivered = await deliverSmartPrompt({
                    target: item.target,
                    text: item.text,
                    allowBlocked,
                    submitDelayMs,
                  });
                  results[idx] = { target: item.target, ok: true, ...delivered };
                } catch (err) {
                  const code =
                    err instanceof HerdrApiError
                      ? err.code
                      : err instanceof HerdrTransportError
                        ? "herdr_transport_error"
                        : "fanout_error";
                  results[idx] = {
                    target: item.target,
                    ok: false,
                    sent: false,
                    error: { code, message: err instanceof Error ? err.message : String(err) },
                  };
                }
              }
            }),
          );

          const succeeded = results.filter((r) => r.ok === true && r.sent === true).length;
          const blocked = results.filter((r) => r.ok === true && r.blocked === true).length;
          const failed = results.filter((r) => r.ok === false).length;
          return okResult({
            total: items.length,
            succeeded,
            blocked,
            failed,
            concurrency: workerCount,
            results,
          });
        }

        case "herdr_audit_tail": {
          if (!audit) {
            return okResult({
              entries: [],
              latest_seq: 0,
              dropped_count: 0,
              file_enabled: false,
              buffer_size: 0,
            });
          }
          const since_seq = optionalNonNegativeInt(args, "since_seq");
          const limit = optionalPositiveInt(args, "limit");
          if (limit !== undefined && limit > 200) {
            throw new Error("Parameter 'limit' must be between 1 and 200");
          }
          return okResult(audit.tail({ since_seq, limit }) as unknown as Record<string, unknown>);
        }

        default:
          return errorResult("unknown_tool", `Unknown tool '${name}'`);
      }
    } catch (err) {
      if (err instanceof MailboxError) {
        return errorResult(err.code, err.message);
      }
      if (err instanceof HerdrApiError) {
        return errorResult(err.code, err.message);
      }
      if (err instanceof HerdrTransportError) {
        return errorResult("herdr_transport_error", err.message);
      }
      const message = err instanceof Error ? err.message : String(err);
      return errorResult("invalid_arguments", message);
    }
  };
}
