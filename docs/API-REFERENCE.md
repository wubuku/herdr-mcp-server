# API、工具与配置参考 — herdr-mcp-server

> **Purpose**: `herdr-mcp-server v0.3.0` 的权威接口参考手册。
> **Source of Truth**: `src/config.ts`, `src/mcp-server.ts`, `src/tools.ts`, `src/mcp-resources.ts`。

## 1. HTTP 端点

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` | 无（受 Loopback Host/Origin 保护） | 返回服务版本、Herdr `version`/`protocol`、`events.connected`、所有权摘要与 mailbox 频道数 |
| `POST /mcp` | `Bearer <token>` 或 `?token=` | MCP Streamable HTTP JSON-RPC 2.0 入口；支持 `?session=<name>` 路由到指定 Herdr 会话 |
| `DELETE /mcp` | 同上 | 无状态会话清理，返回 `204` |
| `GET /mcp` | 同上 | 不启用 SSE 长连接，返回 `405` |
| `POST /mailbox/:channel` | 同上 | 投递结构化消息 `{"payload": <any JSON>, "meta"?: {...}}`，返回 `{ok, channel, seq, created_at}` |
| `GET /mailbox/:channel` | 同上 | 读取消息，支持 `?since_seq=<int>&limit=<1..100>&consume=<true|false>` |

- 频道名与 `?session=` 均须匹配 `^[A-Za-z0-9._-]{1,64}$`（拒绝 `.` / `..`）；非法频道返回 `400 invalid_channel`，频道数满返回 `429 channel_limit`。

## 2. 环境变量（15 项）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HERDR_MCP_HOST` | `127.0.0.1` | HTTP 监听地址，强烈建议保持回环 |
| `HERDR_MCP_PORT` | `8787` | HTTP 监听端口 |
| `HERDR_MCP_TOKEN` | 空 | 访问 Token；留空关闭鉴权但保留 Loopback 防护 |
| `HERDR_SESSION` | `default` | 默认 Herdr 会话名（`~/.config/herdr/sessions/<name>/herdr.sock`） |
| `HERDR_SOCKET_PATH` | 自动 | 显式 Unix Socket 路径，优先级高于 `HERDR_SESSION` |
| `HERDR_MCP_MAX_WAIT_MS` | `120000` | 阻塞类调用等待上限（ms） |
| `HERDR_MCP_REQUEST_TIMEOUT_MS` | `15000` | 非阻塞 socket 请求超时（ms） |
| `HERDR_MCP_ENABLE_EVENTS` | `1` | 是否启用后台 `events.subscribe` 环形缓冲（`0` 关闭） |
| `HERDR_MCP_EVENT_BUFFER_SIZE` | `500` | 事件环形缓冲容量 |
| `HERDR_MCP_MAILBOX_MAX_CHANNELS` | `64` | Mailbox 最大频道数 |
| `HERDR_MCP_MAILBOX_MAX_MESSAGES` | `100` | 单频道最大消息数（超出丢弃最旧） |
| `HERDR_MCP_AUDIT_BUFFER_SIZE` | `200` | 审计环形缓冲容量 |
| `HERDR_MCP_AUDIT_LOG_PATH` | 空 | 非空则追加写入 JSONL 审计日志（父目录须已存在） |
| `HERDR_MCP_ALLOW_UNOWNED_CLOSE` | `0` | `0` 仅允许关闭本进程创建的资源；`1` 放宽（不推荐） |
| `HERDR_MCP_ALLOW_REMOTE_ORIGIN` | `0` | 仅在可信反向代理后设为 `1` 放宽 Loopback Origin 校验 |

## 3. MCP 工具清单（46 个，全部 `destructiveHint: false`）

### 连通性、发现与事件（11）
- `herdr_ping` — 检查 Herdr 连通性、版本、protocol 与 capabilities
- `herdr_session_snapshot` — 获取全量会话快照（workspace / tab / pane / agent）
- `herdr_agents_digest` — 低 token Agent 摘要（支持 `workspace_id` / `include_idle` / `limit`）
- `herdr_events_poll` — 非阻塞轮询事件与合成的 `agent.status_changed`（`since_seq` / `limit` / `types` / `pane_id` / `workspace_id`）
- `herdr_notification_show` — 在 Herdr 前台显示系统通知（`title` / `body` / `sound`）
- `herdr_workspace_list` / `herdr_tab_list` / `herdr_pane_list` — 列出工作区 / 标签页 / 窗格
- `herdr_agent_list` / `herdr_agent_get` / `herdr_agent_explain` — Agent 列表、详情与状态检测诊断

### Workspace 与 Git Worktree（7）
- `herdr_workspace_create` / `herdr_workspace_rename` / `herdr_workspace_focus` / `herdr_workspace_close`（所有权白名单）
- `herdr_worktree_list` / `herdr_worktree_create` / `herdr_worktree_open`（默认 `focus=false`）

### Tab 与 Pane（15）
- `herdr_tab_create` / `herdr_tab_rename` / `herdr_tab_close`（所有权白名单）
- `herdr_pane_get` / `herdr_pane_layout` / `herdr_pane_process_info` / `herdr_pane_rename` / `herdr_pane_focus` / `herdr_pane_close`（所有权白名单）
- `herdr_pane_read`（支持 `source` / `lines` / `tail_lines` / `since_revision` / `format`）
- `herdr_pane_split`（`target_pane_id` / `direction` / `ratio` / `cwd` / `focus` / `env`）
- `herdr_pane_run`（发送命令并原子回车）
- `herdr_pane_send_text`（`submit=true` 可按 `submit_delay_ms` 自动补发 `Enter`）
- `herdr_pane_send_keys`（发送逻辑按键如 `Enter`/`esc`/`ctrl+s`/`up`/`down`）
- `herdr_pane_wait_output`（默认 `3500ms`，超时优雅返回最新输出）

### Agent 生命周期与高阶编排（9）
- `herdr_agent_start` — 在空闲 shell pane 启动命名 Agent 并等待就绪
- `herdr_smart_prompt` — 智能派活：先检 `blocked`，命名走 `agent.prompt`，无名 TUI 回退 `pane.send_text` + 延迟 `Enter`
- `herdr_spawn_worker` — 一键创建 workspace / tab / split pane、登记所有权并可选启动命名 Agent 或执行自定义命令（如 `cbc`）
- `herdr_fanout_prompt` — 并发向 1–20 个目标派活（最大并发 8，单目标失败隔离）
- `herdr_agent_prompt` / `herdr_agent_wait` / `herdr_agent_read` / `herdr_agent_send_keys` / `herdr_agent_rename`

### 双向 Mailbox 与审计（4）
- `herdr_mailbox_post` / `herdr_mailbox_read` / `herdr_mailbox_clear`
- `herdr_audit_tail` — 读取最近脱敏审计日志（`since_seq` / `limit`）

## 4. MCP Resources（5 个）与 Prompts（2 个）

| Resource URI | MIME Type | 内容 |
| --- | --- | --- |
| `herdr://agents/digest` | `application/json` | 精简在线 Agent 摘要 |
| `herdr://events/recent` | `application/json` | 最近 50 条缓冲事件 |
| `herdr://mailbox/channels` | `application/json` | 活跃频道元数据（不含正文） |
| `herdr://ownership/summary` | `application/json` | 本进程持有的资源清单 |
| `herdr://guide/cli-agents` | `text/markdown` | 内置 CLI Agent 操作指南（5 条实操技巧） |

| Prompt 名称 | 必填参数 | 用途 |
| --- | --- | --- |
| `herdr_external_orchestration_guide` | 无 | 输出完整外部 Agent 编排最佳实践 |
| `herdr_delegate_with_callback` | `target`, `task`, `callback_channel` | 生成带 `/mailbox/<channel>` 回调指令的派活模板 |
