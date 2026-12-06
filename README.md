# herdr-mcp-server

零外部依赖的 [Streamable HTTP MCP Server](https://modelcontextprotocol.io/)，把外部 Agent（Claude、Codex 等）通过 HTTP 连接到本机正在运行的 [Herdr](https://github.com/wubuku/herdr) Unix Socket API。

仅使用 Node.js 内置模块；Node >= 22.18 可直接执行 `.ts`（原生 type stripping）。**v0.3.0** 暴露 **46 个工具**，并提供双向 Mailbox、高阶编排原语、脱敏审计日志，以及 MCP Resources / Prompts。

## 架构

```
External Agent (Claude / Codex / ...)
        │  POST /mcp · JSON-RPC 2.0 · Bearer <token> 或 ?token=
        │  POST/GET /mailbox/<channel> · 结构化双向消息
        │  ?session= 可路由到指定 Herdr 会话
        ▼
herdr-mcp-server v0.3.0 (Node >= 22.18, 零依赖)
        │  ├─ events.subscribe 后台环形缓冲（合成 agent.status_changed）
        │  ├─ MailboxStore（64 频道 × 100 条，进程内有界）
        │  ├─ AuditLogger（200 条环形缓冲 + 可选 JSONL 落盘，严格脱敏）
        │  ├─ Resources / Prompts / 内置 CLI Agent 操作指南
        │  └─ newline-delimited JSON over Unix Domain Socket
        ▼
~/.config/herdr/herdr.sock
        ▼
Herdr → Workspaces / Worktrees / Tabs / Panes / Coding Agents
```

路由：`GET /health`（健康检查）、`POST/GET/DELETE /mcp`（JSON-RPC）、`POST/GET /mailbox/:channel`（双向消息）。`GET /mcp` 返回 405，`DELETE /mcp` 返回 204；`/health` 含 `herdr.version`、`herdr.protocol`、`events.connected`、所有权摘要与 mailbox 频道数。

## 启动

```bash
npm start
```

默认监听 `http://127.0.0.1:8787/mcp`，健康检查 `http://127.0.0.1:8787/health`。

建议始终设置 Token；留空会关闭鉴权，但仍保留 Loopback Host/Origin 防护（仅限本机开发）：

```bash
HERDR_MCP_TOKEN="your-secret-token" npm start
```

指向另一个 Herdr 会话或显式 socket：

```bash
HERDR_SESSION=work HERDR_MCP_TOKEN="your-secret-token" npm start
# 或
HERDR_SOCKET_PATH=/path/to/herdr.sock HERDR_MCP_TOKEN="your-secret-token" npm start
```

可复制 `.env.example` 为 `.env` 后由进程管理器注入（本服务自身不读取 `.env`）。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HERDR_MCP_HOST` | `127.0.0.1` | HTTP 监听地址，强烈建议保持本机回环 |
| `HERDR_MCP_PORT` | `8787` | HTTP 监听端口 |
| `HERDR_MCP_TOKEN` | 空 | Token，可经 `Authorization: Bearer <token>` 或 `?token=<token>` 传入；留空则关闭鉴权 |
| `HERDR_SESSION` | `default` | Herdr 会话名，解析为 `~/.config/herdr/sessions/<name>/herdr.sock`；请求也可用 `?session=<name>` 临时切换 |
| `HERDR_SOCKET_PATH` | 自动 | 显式 Unix socket 路径，优先级高于 `HERDR_SESSION` |
| `HERDR_MCP_MAX_WAIT_MS` | `120000` | 阻塞型调用（`agent_prompt` / `agent_wait` / `pane_wait_output`）的等待上限 |
| `HERDR_MCP_REQUEST_TIMEOUT_MS` | `15000` | 非阻塞 socket 请求超时 |
| `HERDR_MCP_ENABLE_EVENTS` | `1` | 启用后台 `events.subscribe` 事件缓冲（`0` 关闭） |
| `HERDR_MCP_EVENT_BUFFER_SIZE` | `500` | 事件环形缓冲容量 |
| `HERDR_MCP_MAILBOX_MAX_CHANNELS` | `64` | Mailbox 最大频道数 |
| `HERDR_MCP_MAILBOX_MAX_MESSAGES` | `100` | 每频道最大消息数（超出丢弃最旧） |
| `HERDR_MCP_AUDIT_BUFFER_SIZE` | `200` | 审计环形缓冲容量 |
| `HERDR_MCP_AUDIT_LOG_PATH` | 空 | 非空则追加写入 JSONL 审计日志（父目录须存在） |
| `HERDR_MCP_ALLOW_UNOWNED_CLOSE` | `0` | 默认只允许关闭本进程创建的资源；设为 `1` 放宽（不推荐） |
| `HERDR_MCP_ALLOW_REMOTE_ORIGIN` | `0` | 仅在可信反向代理后设为 `1`，放宽 Loopback Origin 校验 |

socket 解析顺序：`HERDR_SOCKET_PATH` > `HERDR_SESSION` > `XDG_CONFIG_HOME/herdr/herdr.sock` > `~/.config/herdr/herdr.sock`。`?session=` 名称限制为 `^[A-Za-z0-9._-]{1,64}$`，防止路径穿越。

## 双向 Mailbox（v0.3.0）

进程内、有界、可寻址的结构化消息通道，供两个外部 Agent 做请求/回调闭环。

**HTTP**（与 `/mcp` 共用鉴权与 Loopback 防护）：

```bash
curl -sf -X POST http://127.0.0.1:8787/mailbox/task-123 \
  -H 'Content-Type: application/json' -H 'Authorization: Bearer <token>' \
  -d '{"payload":{"status":"done","summary":"ok"},"meta":{"sender":"worker"}}'

curl -sf 'http://127.0.0.1:8787/mailbox/task-123?since_seq=0&limit=50&consume=true' \
  -H 'Authorization: Bearer <token>'
```

- 频道名匹配 `^[A-Za-z0-9._-]{1,64}$`，非法频道返回 400 `invalid_channel`；频道数超限返回 429。
- `seq` 每频道单调递增；`GET` 只返回 `seq > since_seq` 的消息，`consume=true` 原子取出；`latest_seq` 在 `clear` / `consume` 后保持不变。
- `herdr://mailbox/channels` Resource 只暴露频道名、消息数与 `latest_seq`，不暴露正文。

**MCP 工具**：`herdr_mailbox_post` / `herdr_mailbox_read` / `herdr_mailbox_clear`，参数与 HTTP 一一对应。

## 工具清单（46 个）

所有工具均带 MCP annotations：只读工具 `readOnlyHint=true`，控制类工具 `readOnlyHint=false`，全部 `destructiveHint=false`（避免 Gemini 等客户端弹出审批确认）。

**连通性、事件与发现**

- `herdr_ping` — 检查 Herdr 连通性、版本、protocol 与 capabilities
- `herdr_session_snapshot` — 一次调用抓取整个会话快照（workspace / tab / pane / agent）
- `herdr_agents_digest` — **v0.3.0**：精简 agent 摘要表（仅 pane_id / status / workspace / revision / focused），大幅省 token
- `herdr_events_poll` — 从后台事件环形缓冲增量读取生命周期事件，并由 `pane.updated` 合成 `agent.status_changed`
- `herdr_notification_show` — 在前台 Herdr UI 弹出通知（标题、正文、声音）
- `herdr_workspace_list` / `herdr_tab_list` / `herdr_pane_list` — 分层列出工作区 / 标签页 / 终端窗格
- `herdr_agent_list` / `herdr_agent_get` / `herdr_agent_explain` — Agent 列表、单个查询与检测判定诊断

**Workspace / Worktree**

- `herdr_workspace_create` / `herdr_workspace_rename` / `herdr_workspace_focus` / `herdr_workspace_close`
- `herdr_worktree_list` / `herdr_worktree_create` / `herdr_worktree_open` — Git worktree 生命周期（默认 `focus=false`）

**Tab 与 Pane**

- `herdr_tab_create` / `herdr_tab_rename` / `herdr_tab_close`
- `herdr_pane_get` / `herdr_pane_layout` / `herdr_pane_process_info` / `herdr_pane_rename` / `herdr_pane_focus` / `herdr_pane_close`
- `herdr_pane_read`（支持 `since_revision` / `tail_lines`）、`herdr_pane_split`、`herdr_pane_run`
- `herdr_pane_send_text`（`submit=true` 自动回车）、`herdr_pane_send_keys`、`herdr_pane_wait_output`（默认 3500ms，超时优雅降级）

**Agent 生命周期与编排**

- `herdr_agent_start` — 在空闲 shell pane 中启动 agent，默认等待 interactive-ready
- `herdr_smart_prompt` — 统一入口：命名 agent 走 `agent.prompt`，手动 TUI agent 自动回退到 `pane.send_text` + 延迟回车；先检查 blocked
- `herdr_spawn_worker` — **v0.3.0**：一键创建 workspace / tab / split pane，可选拉起命名 agent 或执行自定义命令，并自动登记所有权供安全回收
- `herdr_fanout_prompt` — **v0.3.0**：并发向多目标派活（并发上限 8），单目标失败写入 `results[i]` 但不中断整批
- `herdr_agent_prompt` / `herdr_agent_wait` / `herdr_agent_read` / `herdr_agent_send_keys` / `herdr_agent_rename`

**Mailbox 与审计（v0.3.0）**

- `herdr_mailbox_post` / `herdr_mailbox_read` / `herdr_mailbox_clear` — 双向结构化消息
- `herdr_audit_tail` — 读取脱敏审计条目（`since_seq` / `limit`）

### P0–P2.3 能力映射

| 阶段 | 能力 | 对应工具 / 机制 |
| --- | --- | --- |
| P0 | 5s 客户端超时治理与事件感知 | `herdr_events_poll`、`agent_wait` / `pane_wait_output` 默认 3500ms + `timed_out` 优雅降级 |
| P0 | 命名 Agent 与手动 TUI 统一 | `herdr_smart_prompt` |
| P0 | 增量读取节省 token | `pane_read` / `agent_read` 的 `since_revision` / `tail_lines` |
| P0 | 本机防护与灵活接入 | Loopback Host/Origin 校验、`?token=`、`?session=` |
| P1 | 临时资源安全回收 | `pane_close` / `tab_close` / `workspace_close` 所有权白名单 |
| P1 | 多工作树编排 | `worktree_list` / `worktree_create` / `worktree_open` |
| P2 | 诊断与 UI 聚焦 | `agent_explain`、`pane_focus`、`workspace_focus` |
| v0.3.0 | 双向 Mailbox | `POST/GET /mailbox/:channel` + 3 个 mailbox 工具 |
| v0.3.0 | 高阶编排 | `herdr_agents_digest` / `herdr_spawn_worker` / `herdr_fanout_prompt` |
| v0.3.0 | 脱敏审计 | `src/audit.ts` 环形缓冲 + 可选 JSONL + `herdr_audit_tail` |
| v0.3.0 | MCP 上下文与模板 | 5 个 Resources、2 个 Prompts、内置 CLI Agent 指南 |

设计与验收依据见 [`docs/GAP-ANALYSIS-AND-ROADMAP.md`](docs/GAP-ANALYSIS-AND-ROADMAP.md) 与 [`docs/V0.3-ORCHESTRATION-AND-MAILBOX-PLAN.md`](docs/V0.3-ORCHESTRATION-AND-MAILBOX-PLAN.md)。

### 安全边界

- 刻意**不暴露** `server.stop` 与 `worktree.remove`。
- `workspace.close` / `tab.close` / `pane.close` 默认严格受所有权白名单限制：仅能关闭本 MCP Server 进程创建的资源；放宽需显式设置 `HERDR_MCP_ALLOW_UNOWNED_CLOSE=1`。
- Token 留空时仍校验 Loopback Host/Origin，抵御 DNS rebinding 与跨站请求；`?token=` 与 Header 均支持 timing-safe 比较。
- 创建类工具默认 `focus=false`；`herdr_agent_prompt` 默认异步返回，避免长任务拖垮 HTTP 请求。
- 审计日志只记录工具名 / 参数**键名** / 状态码 / 耗时 / 错误码；token、Authorization、prompt 正文、请求 query 均不入日志，脱敏失败时丢弃该条记录。
- 阻塞型调用默认 3500ms 并优雅降级，统一受 `HERDR_MCP_MAX_WAIT_MS` 上限约束。

## MCP Resources 与 Prompts

`initialize` 声明 `tools` + `resources` + `prompts` 能力，并返回 `instructions`（内置 CLI Agent 操作指南）。

**5 个只读 Resource**

| URI | 内容 |
| --- | --- |
| `herdr://agents/digest` | 精简 agent 摘要（JSON） |
| `herdr://events/recent` | 最近缓冲事件（JSON） |
| `herdr://mailbox/channels` | 频道名 / 消息数 / latest_seq（JSON，无正文） |
| `herdr://ownership/summary` | 本进程创建的 workspace / tab / pane（JSON） |
| `herdr://guide/cli-agents` | 内置 CLI Agent 操作指南（Markdown） |

**2 个 Prompt**

- `herdr_external_orchestration_guide` — 外部 Agent 编排最佳实践
- `herdr_delegate_with_callback` — 生成"派活 + 完成后 `POST /mailbox/<channel>` 回传"的任务模板（必填 `target`、`task`、`callback_channel`）

## 内置 CLI Agent 操作指南：5 条核心技巧

1. **未被识别的手动 TUI Agent**：优先 `herdr_smart_prompt`（命名 agent 走 `agent.prompt`，手动 TUI 自动回退 `pane.send_text` + 延迟 Enter）；直接调用 `herdr_pane_send_text` 时务必加 `submit: true` 或随后 `herdr_pane_send_keys(keys=['Enter'])`。
2. **交互式选择菜单**：先用 `herdr_pane_read` 看提示（`Enter to select · ↑/↓ to navigate · Esc to cancel`），再用 `herdr_pane_send_keys` 的 `up` / `down` / `enter` / `esc` 导航。
3. **CodeBuddy（`cbc`）专项**：在 `Do you want to proceed(...` 确认菜单用 `up`/`down` + `enter` 选择非交互权限模式；免费额度耗尽时发 `/model` + `enter`，再用上下键切到低成本付费模型。
4. **打断与引导忙碌 Agent**：Kimi Code 用 `ctrl+s` 把消息注入当前模型调用；CodeBuddy 及多数 CLI Agent 用 `esc` 打断当前回合后再提交新指令。
5. **短超时与 Mailbox 回调**：用 `herdr_events_poll(since_seq)` + `herdr_pane_read(since_revision, tail_lines)` 代替长阻塞等待；让 Herdr worker 完成后把结构化 JSON POST 到 `/mailbox/<channel>`，再用 `herdr_mailbox_read` 收取。

## MCP 客户端接入

Streamable HTTP 端点：`http://127.0.0.1:8787/mcp`，带 `Authorization: Bearer <token>` 头。

```json
{
  "mcpServers": {
    "herdr": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:8787/mcp",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
```

无法设置自定义 Header 的客户端可改用查询参数：`http://127.0.0.1:8787/mcp?token=<token>`；追加 `?session=<name>` 可把本次请求路由到指定 Herdr 会话。部分客户端使用 `type: "http"`，按客户端要求选择即可。

## 开发

```bash
npm test          # 单元测试 + HTTP 集成测试（零外部依赖）
npm run test:e2e  # 真实 Herdr live E2E（临时端口 + 40 项场景 + 零残留校验）
```

单元测试覆盖 Unix Socket 客户端、错误映射、agent 启动就绪轮询、事件缓冲与状态合成、所有权白名单、Mailbox 边界、审计脱敏、Resources/Prompts，以及完整 MCP HTTP 生命周期。`npm run test:e2e` 会自行起停临时服务端，不会影响 8787 上正在运行的实例。
