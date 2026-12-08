# herdr-mcp-server

<p align="center">
  <strong>零外部依赖的 Streamable HTTP MCP Server，用于安全编排本机 <a href="https://github.com/wubuku/herdr">Herdr</a> 工作区、终端与 CLI Coding Agents。</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.18-brightgreen.svg" alt="Node.js >= 22.18">
  <img src="https://img.shields.io/badge/dependencies-0-success.svg" alt="Zero Dependencies">
  <img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-purple.svg" alt="MCP Streamable HTTP">
  <img src="https://img.shields.io/badge/tools-46-informational.svg" alt="46 Safe Tools">
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

---

将 **Claude Code**、**Codex**、**Gemini**、**Cursor** 等任意支持 Streamable HTTP 的 [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) 客户端连接到本机运行中的 [Herdr](https://github.com/wubuku/herdr)（`~/.config/herdr/herdr.sock`）——**零 npm 依赖**、Node `>= 22.18` 原生运行 TypeScript，内置安全护栏、双向 Mailbox 回调通道以及 CLI Agent 实操指南。

## 为什么选择 `herdr-mcp-server`？

- **零依赖、即开即用**：仅用 Node.js 内置模块 + 原生 TypeScript 类型擦除（`v0.3.0`），无需 `npm install` 或构建步骤。
- **统一派活（`herdr_smart_prompt`）**：自动识别 Herdr 命名 Agent（走 `agent.prompt`）与手动启动的 TUI Agent（如 `cbc` / Claude，自动回退 `pane.send_text` + 延迟 `Enter`），发送前先检查 `blocked` 状态。
- **高阶编排原语**：低 token 的 `herdr_agents_digest`、一键创建并自动登记所有权的 `herdr_spawn_worker`，以及支持最多 8 并发与单目标失败隔离的 `herdr_fanout_prompt`。
- **双向 HTTP Mailbox**：`POST/GET /mailbox/:channel` + `herdr_mailbox_*` 工具，让 Herdr 内的 worker 完成后主动回传结构化 JSON 给上游编排 Agent。
- **内置 CLI Agent 实操指南**：通过 `initialize.instructions` 与 `herdr://guide/cli-agents` 自动教会外部 Agent 处理 TUI 回车提交、交互菜单导航、CodeBuddy 权限弹窗与 `/model` 切换、Kimi Code `ctrl+s` 上下文注入以及 `esc` 打断。
- **本机优先的安全边界**：默认仅监听 `127.0.0.1`，无 Token 时仍强制 Loopback `Host`/`Origin` 防 CSRF，关闭类工具受进程内所有权白名单保护，审计日志 fail-closed 脱敏，刻意不暴露 `server.stop` 与 `worktree.remove`。

## 架构总览

```mermaid
graph LR
    Client["外部 MCP 客户端 (Claude / Codex / Gemini / Cursor)"] -->|"POST /mcp (JSON-RPC 2.0)"| Server["herdr-mcp-server (Node >= 22.18 · 零依赖)"]
    Worker["Herdr CLI Worker"] -->|"POST /mailbox/:channel"| Server
    Server -->|"NDJSON over Unix Socket"| Herdr[("Herdr (~/.config/herdr/herdr.sock)")]
    Herdr --> Targets["Workspaces · Worktrees · Tabs · Panes · CLI Agents"]
```

## 快速开始

### 前置条件

- **Node.js `>= 22.18`**（`node -v` 检查）
- 本机已启动 **Herdr**，且 `~/.config/herdr/herdr.sock` 可访问

### 1. 克隆并启动

```bash
git clone https://github.com/wubuku/herdr-mcp-server.git
cd herdr-mcp-server
npm start
```

> **本机免 Token 启动（最省心）：** `HERDR_MCP_TOKEN` **可以留空**。本机单人使用无需强制配置 Token，且部分 MCP 客户端对自定义认证 Header 或 URL Token 支持并不友好；即使不设 Token，服务仍默认仅监听 `127.0.0.1` 并强制校验回环 `Host`/`Origin`（防 CSRF 与 DNS rebinding）。如需额外鉴权，再设置 `HERDR_MCP_TOKEN="<your-token>"`。

默认端点：
- **MCP**：`http://127.0.0.1:8787/mcp`
- **健康检查**：`GET http://127.0.0.1:8787/health`（返回 `"ok": true` 与 `"events": { "connected": true }` 即已连通）
- **双向 Mailbox**：`POST/GET http://127.0.0.1:8787/mailbox/<channel>`

> 需要指向其他 Herdr 会话时，可设置 `HERDR_SESSION=work` 或 `HERDR_SOCKET_PATH=/path/to/herdr.sock`。全部 15 个环境变量见 [`.env.example`](.env.example)。

### 2. 接入 MCP 客户端

**本机免 Token 接入（兼容所有客户端）：**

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

若启用了 `HERDR_MCP_TOKEN`，可添加 `"headers": { "Authorization": "Bearer <your-token>" }`，或在不支持自定义 Header 的客户端使用 `http://127.0.0.1:8787/mcp?token=<your-token>`（均可附加 `session=<name>` 切换 Herdr 会话）。

> **提示**：升级并重启服务端后，部分客户端（如 Gemini App）会缓存旧的 `tools/list` 快照；在客户端 MCP 设置中**移除并重新添加**该服务即可刷新全部 46 个工具与 `instructions`。

## 常见用户场景

### 低 Token 发现与统一派活

1. 调用 `herdr_agents_digest` 查看精简在线 Agent 列表，避免每次拉取全量快照浪费上下文。
2. 调用 `herdr_smart_prompt(target="<name或pane_id>", text="...")` 派活；若目标正停在权限菜单，工具会拒绝误输入并返回终端尾部画面。
3. 使用 `herdr_events_poll(since_seq)` 与 `herdr_pane_read(since_revision, tail_lines)` 增量跟踪进度，避开 5 秒客户端超时。

### 一键拉起 Worker + Mailbox 回调闭环

1. 调用 `herdr_spawn_worker(cwd="/path/to/repo", label="worker-1", command="cbc")` 创建隔离工作区/窗格并自动登记所有权。
2. 使用 `herdr_delegate_with_callback` Prompt 模板，让 worker 完成后向 `/mailbox/<channel>` 提交 `{"payload":{"status":"done","summary":"..."}}`。
3. 外部 Agent 调用 `herdr_mailbox_read(channel="<channel>", consume=true)` 消费收取结果，最后用 `herdr_workspace_close` 安全回收临时资源。

### 内置 CLI Agent 5 条核心技巧（经 `initialize.instructions` 自动下发）

1. **手动 TUI 提交**：优先 `herdr_smart_prompt`；直接调用 `herdr_pane_send_text` 时务必加 `submit: true` 或补发 `herdr_pane_send_keys(["Enter"])`。
2. **交互式菜单**：观察 `Enter to select · ↑/↓ to navigate · Esc to cancel`，用 `up` / `down` / `enter` / `esc` 导航。
3. **CodeBuddy 权限与额度**：遇到 `Do you want to proceed(...` 用上下键 + 回车确认；免费额度耗尽时发 `/model` + 回车切换低价付费模型。
4. **打断与引导忙碌 Agent**：Kimi Code 发 `ctrl+s` 将排队消息直接注入上下文；CodeBuddy 及多数 Agent 发 `esc` 打断当前回合。
5. **短超时优雅降级**：阻塞类等待默认 `3500ms`，超时返回 `timed_out: true` 与当前状态。

## 能力总览（`v0.3.0`）

- **46 个安全工具**（全部 `destructiveHint: false`）：连通性与事件流、Workspace / Worktree / Tab / Pane 管控、`herdr_smart_prompt`、`herdr_agents_digest`、`herdr_spawn_worker`、`herdr_fanout_prompt`、`herdr_mailbox_*`、`herdr_audit_tail`。
- **5 个只读 Resource**：`herdr://agents/digest`、`herdr://events/recent`、`herdr://mailbox/channels`、`herdr://ownership/summary`、`herdr://guide/cli-agents`。
- **2 个 Prompt 模板**：`herdr_external_orchestration_guide`、`herdr_delegate_with_callback`。

## 测试与验收

```bash
npm test          # 单元测试 + Mock HTTP 集成测试（零外部依赖）
npm run test:e2e  # 真实 Herdr 端到端用户体验级验收测试（临时端口，零残留，不影响 8787）
```

## 文档导航

- **文档导航中心 & 决策树**：[`docs/index.md`](docs/index.md)
- **完整 API / 46 工具 / Resources / 环境变量**：[`docs/API-REFERENCE.md`](docs/API-REFERENCE.md)
- **系统架构与分层约束**：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/LAYERS.md`](docs/LAYERS.md)
- **质量规范与验证管线**：[`docs/QUALITY.md`](docs/QUALITY.md) · [`docs/HARNESS.md`](docs/HARNESS.md)
- **常见问题与排障手册**：[`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md)
- **AI Agent 导航与版本记录**：[`AGENTS.md`](AGENTS.md) · [`CHANGELOG.md`](CHANGELOG.md)

## 开源协议

[MIT](LICENSE) © 2026 wubuku
