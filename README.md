# herdr-mcp-server

<p align="center">
  <strong>Zero-dependency Streamable HTTP MCP Server for orchestrating local <a href="https://github.com/wubuku/herdr">Herdr</a> workspaces, terminals, and CLI coding agents.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.18-brightgreen.svg" alt="Node.js >= 22.18">
  <img src="https://img.shields.io/badge/dependencies-0-success.svg" alt="Zero Dependencies">
  <img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-purple.svg" alt="MCP Streamable HTTP">
  <img src="https://img.shields.io/badge/tools-46-informational.svg" alt="46 Safe Tools">
</p>

<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

---

Connect **Claude Code**, **Codex**, **Gemini**, **Cursor**, or any Streamable HTTP [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) client directly to your local [Herdr](https://github.com/wubuku/herdr) session (`~/.config/herdr/herdr.sock`) — with **zero npm dependencies**, native TypeScript execution on Node `>= 22.18`, built-in safety guardrails, bidirectional worker callbacks, and an embedded CLI agent field guide.

## Why `herdr-mcp-server`?

- **Zero dependencies, instant startup**: Pure Node.js built-ins + native TypeScript type stripping (`v0.3.0`). No `npm install`, no build step.
- **Unified prompting (`herdr_smart_prompt`)**: Automatically routes named Herdr agents via `agent.prompt` and manually launched TUI agents (such as `cbc` / Claude) via `pane.send_text` + delayed `Enter`, with a pre-flight `blocked` guard.
- **High-level orchestration**: Token-efficient `herdr_agents_digest`, one-shot `herdr_spawn_worker` (auto-tracks ownership for safe cleanup), and `herdr_fanout_prompt` (up to 8 concurrent targets with per-target failure isolation).
- **Bidirectional HTTP Mailbox**: `POST/GET /mailbox/:channel` + `herdr_mailbox_*` tools let workers inside Herdr push structured JSON callbacks back to your orchestrating agent.
- **Built-in CLI Agent Field Guide**: Automatically delivered via MCP `initialize.instructions` and `herdr://guide/cli-agents` so connected agents know how to submit TUI prompts, navigate interactive menus, handle CodeBuddy permissions/`/model` switching, interrupt with `esc`, and steer Kimi Code with `ctrl+s`.
- **Local-first security**: Binds to `127.0.0.1` by default, enforces loopback `Host`/`Origin` anti-CSRF checks even without a token, gates close operations via an in-process ownership whitelist, redacts audit logs fail-closed, and intentionally never exposes `server.stop` or `worktree.remove`.

## Architecture

```mermaid
graph LR
    Client["External MCP Client (Claude / Codex / Gemini / Cursor)"] -->|"POST /mcp (JSON-RPC 2.0)"| Server["herdr-mcp-server (Node >= 22.18 · 0 deps)"]
    Worker["Herdr CLI Worker"] -->|"POST /mailbox/:channel"| Server
    Server -->|"NDJSON over Unix Socket"| Herdr[("Herdr (~/.config/herdr/herdr.sock)")]
    Herdr --> Targets["Workspaces · Worktrees · Tabs · Panes · CLI Agents"]
```

## Quick Start

### Prerequisites

- **Node.js `>= 22.18`** (`node -v`)
- **Herdr** running locally with `~/.config/herdr/herdr.sock` available

### 1. Clone & Start

```bash
git clone https://github.com/wubuku/herdr-mcp-server.git
cd herdr-mcp-server
npm start
```

> **Local no-token mode (recommended for easiest setup):** `HERDR_MCP_TOKEN` is **optional** and may be left empty for local-only use. Some MCP clients do not handle custom auth headers or query tokens well; even without a token, the server binds to `127.0.0.1` and enforces loopback `Host`/`Origin` checks (anti-CSRF & DNS rebinding). Set `HERDR_MCP_TOKEN="<your-token>"` if you want Bearer / `?token=` auth enabled.

Default endpoints:
- **MCP**: `http://127.0.0.1:8787/mcp`
- **Health check**: `GET http://127.0.0.1:8787/health` (returns `"ok": true` and `"events": { "connected": true }`)
- **Mailbox**: `POST/GET http://127.0.0.1:8787/mailbox/<channel>`

> Need another Herdr session? Pass `HERDR_SESSION=work` or `HERDR_SOCKET_PATH=/path/to/herdr.sock`. See [`.env.example`](.env.example) for all 15 environment variables.

### 2. Connect Your MCP Client

**Local no-token setup (works with all clients):**

```json
{
  "mcpServers": {
    "herdr": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:8787/mcp"
    }
  }
}
```

If you set `HERDR_MCP_TOKEN`, pass `"headers": { "Authorization": "Bearer <your-token>" }` — or use `http://127.0.0.1:8787/mcp?token=<your-token>` for clients without custom header support (append `&session=<name>` to target another Herdr session).

> **Tip**: After upgrading and restarting the server, some clients (such as Gemini App) cache the previous `tools/list` snapshot. Remove and re-add the MCP server in client settings to refresh all 46 tools and `instructions`.

## Everyday Workflows

### Low-Token Discovery & Unified Prompting

1. Call `herdr_agents_digest` for a compact list of live agents instead of dumping full session snapshots.
2. Send work with `herdr_smart_prompt(target="<name-or-pane-id>", text="...")` — if the target is waiting at an approval menu, it returns the terminal tail instead of typing blindly.
3. Track progress without hitting 5-second MCP client timeouts using `herdr_events_poll(since_seq)` and incremental `herdr_pane_read(since_revision, tail_lines)`.

### One-Shot Worker Spawn + Mailbox Callback

1. Spawn an isolated worker with `herdr_spawn_worker(cwd="/path/to/repo", label="worker-1", command="cbc")` (automatically registered in the ownership whitelist).
2. Use the `herdr_delegate_with_callback` MCP Prompt so the worker POSTs `{"payload":{"status":"done","summary":"..."}}` to `/mailbox/<channel>` when finished.
3. Consume the structured result via `herdr_mailbox_read(channel="<channel>", consume=true)` and clean up safely with `herdr_workspace_close`.

### Built-In CLI Agent Tips (Auto-Injected via `initialize.instructions`)

1. **Manual TUI submission**: Prefer `herdr_smart_prompt`; when calling `herdr_pane_send_text` directly, always set `submit: true` or follow up with `herdr_pane_send_keys(["Enter"])`.
2. **Interactive menus**: Watch for `Enter to select · ↑/↓ to navigate · Esc to cancel` and drive with `up` / `down` / `enter` / `esc`.
3. **CodeBuddy dialogs & quota**: Confirm `Do you want to proceed(...` menus with `up`/`down` + `enter`; if free quota runs out, send `/model` + `enter` to pick a low-cost paid model.
4. **Steering busy agents**: Send `ctrl+s` to inject queued input into Kimi Code; send `esc` to interrupt CodeBuddy and most CLI agents.
5. **Short timeouts**: All blocking waits default to `3500ms` and degrade gracefully with `timed_out: true` + latest state.

## Surface Overview (`v0.3.0`)

- **46 Tools** (all annotated `destructiveHint: false`): connectivity & events, workspace/worktree/tab/pane control, `herdr_smart_prompt`, `herdr_agents_digest`, `herdr_spawn_worker`, `herdr_fanout_prompt`, `herdr_mailbox_*`, `herdr_audit_tail`.
- **5 Read-Only Resources**: `herdr://agents/digest`, `herdr://events/recent`, `herdr://mailbox/channels`, `herdr://ownership/summary`, `herdr://guide/cli-agents`.
- **2 Prompts**: `herdr_external_orchestration_guide`, `herdr_delegate_with_callback`.

## Testing & Verification

```bash
npm test          # Unit + mock HTTP integration tests (zero external dependencies)
npm run test:e2e  # Live end-to-end UX acceptance suite against real Herdr (ephemeral port, zero residue)
```

## Documentation

Detailed engineering docs live in `docs/` (written in Chinese):

- **Documentation Hub**: [`docs/index.md`](docs/index.md)
- **Full API, 46 Tools & Env Reference**: [`docs/API-REFERENCE.md`](docs/API-REFERENCE.md)
- **Architecture & Layer Model**: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/LAYERS.md`](docs/LAYERS.md)
- **Quality, Security & Verification Harness**: [`docs/QUALITY.md`](docs/QUALITY.md) · [`docs/HARNESS.md`](docs/HARNESS.md)
- **Troubleshooting**: [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md)
- **AI Agent Navigation & Changelog**: [`AGENTS.md`](AGENTS.md) · [`CHANGELOG.md`](CHANGELOG.md)

## License

[MIT](LICENSE) © 2026 wubuku
