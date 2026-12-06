import type { HerdrEventBuffer } from "./event-buffer.ts";
import type { HerdrClient } from "./herdr-client.ts";
import type { MailboxStore } from "./mailbox.ts";
import type { OwnershipRegistry } from "./ownership.ts";

export const HERDR_SERVER_INSTRUCTIONS = [
  "Herdr MCP Server built-in CLI agent field guide:",
  "1. Discovery: prefer `herdr_agents_digest` over full `herdr_session_snapshot` to save context tokens.",
  "2. Sending prompts: prefer `herdr_smart_prompt` (auto-routes named agents via `agent.prompt` and unnamed/manual TUI agents via `pane.send_text` + delayed Enter). If using `herdr_pane_send_text` directly, never forget `submit: true` or a follow-up `herdr_pane_send_keys(keys=['Enter'])`.",
  "3. Interactive menus: inspect terminal output (`herdr_pane_read`) for selection menus like `Enter to select · ↑/↓ to navigate · Esc to cancel`, and navigate with `herdr_pane_send_keys` (`up`, `down`, `enter`, `esc`).",
  "4. CodeBuddy dialogs & model quota: on `Do you want to proceed(...` confirmation menus, use `up`/`down` + `enter` to pick the auto-approve/permission option; if free model quota is exhausted, send `/model` + `enter`, then use `up`/`down` + `enter` to switch to a low-cost paid model.",
  "5. Interrupting / steering busy agents: watch terminal hints — most agents (including CodeBuddy) accept `esc` to interrupt an active turn; for Kimi Code, send `ctrl+s` to inject a queued message directly into the active model call.",
  "6. Short timeouts & callbacks: use `herdr_events_poll` + `herdr_pane_read(since_revision, tail_lines)` instead of long blocking waits, and use `herdr_mailbox_read` / `POST /mailbox/<channel>` for structured worker callbacks.",
].join("\n");

export const CLI_AGENTS_FIELD_GUIDE_MARKDOWN = [
  "# Herdr CLI Agents Field Guide (Built-in Skill)",
  "",
  "## 1. Prompting Unrecognized / Manual TUI Agents",
  "- Prefer `herdr_smart_prompt`: checks `blocked` first, uses `agent.prompt` for named Herdr agents, and falls back to `pane.send_text` + delayed `Enter` for manual TUI agents (such as `cbc`).",
  "- When calling `herdr_pane_send_text` directly, **never forget Enter**: pass `submit: true` (default 150ms delay) or follow with `herdr_pane_send_keys(pane_id, ['Enter'])`.",
  "",
  "## 2. Interactive Question & Selection Menus",
  "- Check terminal output via `herdr_pane_read` for prompts like `Enter to select · ↑/↓ to navigate · Esc to cancel`.",
  "- Drive menus with `herdr_pane_send_keys` (`up`, `down`, `enter`, `esc`, `tab`).",
  "",
  "## 3. CodeBuddy (`cbc`) Specific Tips",
  "- **Confirmation menus**: on `Do you want to proceed(...` prompts, send `up`/`down` + `enter` to select the non-interactive permission mode option.",
  "- **Free quota exhausted**: send `/model` with `submit: true` (or `enter`), then inspect the menu and use `up`/`down` + `enter` to switch to a paid model (prefer low-cost models first).",
  "- **Interrupting**: send `esc` via `herdr_pane_send_keys` to interrupt an active turn.",
  "",
  "## 4. Steering Busy Agents (Queued Input)",
  "- Some agents queue messages sent while busy. Inspect terminal footer hints:",
  "  - **Kimi Code**: send `ctrl+s` to inject the message directly into the active model context.",
  "  - **CodeBuddy & most CLI agents**: send `esc` to interrupt execution, then submit the updated instruction.",
  "",
  "## 5. Short Timeouts & Bidirectional Mailbox Callbacks",
  "- Use `herdr_events_poll(since_seq)` for non-blocking status transitions and `herdr_pane_read(since_revision, tail_lines)` for incremental reads.",
  "- Ask Herdr workers to POST structured JSON results to `/mailbox/<channel>` and read them via `herdr_mailbox_read`.",
].join("\n");

export interface AgentDigestItem {
  name?: string;
  pane_id: string;
  agent?: string;
  agent_status: string;
  workspace_id: string;
  revision: number;
  focused: boolean;
}

export interface AgentsDigestResult {
  total: number;
  shown: number;
  truncated: boolean;
  agents: AgentDigestItem[];
}

export interface AgentsDigestOptions {
  workspace_id?: string;
  include_idle?: boolean;
  limit?: number;
}

export async function buildAgentsDigest(
  client: HerdrClient,
  options: AgentsDigestOptions = {},
): Promise<AgentsDigestResult> {
  const res = await client.request("agent.list", {});
  const rawAgents = Array.isArray(res.agents)
    ? (res.agents as Array<Record<string, unknown>>)
    : [];

  const includeIdle = options.include_idle ?? true;
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);

  const filtered = rawAgents.filter((a) => {
    if (options.workspace_id && a.workspace_id !== options.workspace_id) {
      return false;
    }
    if (!includeIdle && a.agent_status === "idle") {
      return false;
    }
    return true;
  });

  const shown = filtered.slice(0, limit).map((a): AgentDigestItem => {
    const item: AgentDigestItem = {
      pane_id: String(a.pane_id ?? ""),
      agent_status: String(a.agent_status ?? "unknown"),
      workspace_id: String(a.workspace_id ?? ""),
      revision: typeof a.revision === "number" ? a.revision : 0,
      focused: Boolean(a.focused),
    };
    if (typeof a.name === "string" && a.name.trim() !== "") {
      item.name = a.name;
    }
    if (typeof a.agent === "string" && a.agent.trim() !== "") {
      item.agent = a.agent;
    }
    return item;
  });

  return {
    total: filtered.length,
    shown: shown.length,
    truncated: filtered.length > shown.length,
    agents: shown,
  };
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export const HERDR_RESOURCES: McpResourceDefinition[] = [
  {
    uri: "herdr://agents/digest",
    name: "Herdr Live Agents Digest",
    description: "Compact token-efficient summary of live agents in Herdr.",
    mimeType: "application/json",
  },
  {
    uri: "herdr://events/recent",
    name: "Herdr Recent Events",
    description: "Recent buffered Herdr lifecycle and synthesized agent.status_changed events.",
    mimeType: "application/json",
  },
  {
    uri: "herdr://mailbox/channels",
    name: "Herdr Mailbox Channels",
    description: "Summary of active bidirectional mailbox channels (counts and latest_seq, no bodies).",
    mimeType: "application/json",
  },
  {
    uri: "herdr://ownership/summary",
    name: "Herdr Owned Resources",
    description: "Workspaces, tabs, and panes created and owned by this MCP server process.",
    mimeType: "application/json",
  },
  {
    uri: "herdr://guide/cli-agents",
    name: "Herdr CLI Agents Field Guide",
    description:
      "Built-in operational skill covering TUI Enter submission, interactive menus, CodeBuddy dialogs and /model switching, Kimi ctrl+s steering, and esc interruption.",
    mimeType: "text/markdown",
  },
];

export interface McpPromptDefinition {
  name: string;
  description: string;
  arguments: Array<{
    name: string;
    description: string;
    required?: boolean;
  }>;
}

export const HERDR_PROMPTS: McpPromptDefinition[] = [
  {
    name: "herdr_external_orchestration_guide",
    description:
      "Best-practice guide for an external MCP agent orchestrating coding agents inside Herdr (discovery, smart_prompt, mailbox callbacks, short timeouts, and ownership cleanup).",
    arguments: [],
  },
  {
    name: "herdr_delegate_with_callback",
    description:
      "Generate a ready-to-send task prompt instructing a Herdr worker agent to execute a task and POST a structured JSON summary back to a mailbox channel.",
    arguments: [
      {
        name: "target",
        description: "Target Herdr pane ID or agent name (e.g. wF:p3).",
        required: true,
      },
      {
        name: "task",
        description: "Concrete task description for the Herdr worker.",
        required: true,
      },
      {
        name: "callback_channel",
        description: "Mailbox channel name for the structured callback (e.g. task-123).",
        required: true,
      },
    ],
  },
];

export async function readHerdrResource(
  uri: string,
  ctx: {
    client: HerdrClient;
    eventBuffer?: HerdrEventBuffer;
    mailbox: MailboxStore;
    ownership: OwnershipRegistry;
  },
): Promise<{ contents: Array<{ uri: string; mimeType: string; text: string }> } | null> {
  switch (uri) {
    case "herdr://agents/digest": {
      const digest = await buildAgentsDigest(ctx.client, { limit: 50 });
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(digest, null, 2),
          },
        ],
      };
    }
    case "herdr://events/recent": {
      const data = ctx.eventBuffer
        ? ctx.eventBuffer.poll({ limit: 50 })
        : { events: [], latest_seq: 0, dropped_count: 0, connected: false };
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(data, null, 2),
          },
        ],
      };
    }
    case "herdr://mailbox/channels": {
      const data = { channels: ctx.mailbox.channels() };
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(data, null, 2),
          },
        ],
      };
    }
    case "herdr://ownership/summary": {
      const data = ctx.ownership.summary();
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(data, null, 2),
          },
        ],
      };
    }
    case "herdr://guide/cli-agents": {
      return {
        contents: [
          {
            uri,
            mimeType: "text/markdown",
            text: CLI_AGENTS_FIELD_GUIDE_MARKDOWN,
          },
        ],
      };
    }
    default:
      return null;
  }
}

export function getHerdrPrompt(
  name: string,
  rawArgs: Record<string, unknown> | undefined,
  serverBaseUrl: string,
): {
  description: string;
  messages: Array<{ role: "user"; content: { type: "text"; text: string } }>;
} | null {
  switch (name) {
    case "herdr_external_orchestration_guide": {
      const text = CLI_AGENTS_FIELD_GUIDE_MARKDOWN.replaceAll(
        "http://127.0.0.1:8787",
        serverBaseUrl,
      );
      return {
        description: HERDR_PROMPTS[0]!.description,
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    }

    case "herdr_delegate_with_callback": {
      const target = typeof rawArgs?.target === "string" ? rawArgs.target.trim() : "";
      const task = typeof rawArgs?.task === "string" ? rawArgs.task.trim() : "";
      const channel =
        typeof rawArgs?.callback_channel === "string" ? rawArgs.callback_channel.trim() : "";
      if (!target || !task || !channel) {
        return null;
      }
      const text = [
        `Delegate the following task to Herdr target \`${target}\` using \`herdr_smart_prompt\`, then poll \`herdr_mailbox_read(channel="${channel}")\` for the structured result:`,
        "",
        "--- Prompt to send ---",
        task,
        "",
        `When finished, report your structured result by running:`,
        `curl -sS -X POST ${serverBaseUrl}/mailbox/${channel} -H 'Content-Type: application/json' -d '{"payload":{"status":"done","summary":"<concise summary>","files":[]}}'`,
      ].join("\n");
      return {
        description: HERDR_PROMPTS[1]!.description,
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    }

    default:
      return null;
  }
}
