# herdr-mcp-server

零外部依赖的 [Streamable HTTP MCP Server](https://modelcontextprotocol.io/)，把外部 Agent（Claude、Codex 等）通过 HTTP 连接到本机正在运行的 [Herdr](https://github.com/wubuku/herdr) Unix Socket API。

仅使用 Node.js 内置模块；Node >= 22.18 可直接执行 `.ts`（原生 type stripping）。当前版本暴露 **39 个工具**。

## 架构

```
External Agent (Claude / Codex / ...)
        │  POST /mcp  · JSON-RPC 2.0  · Bearer <token> 或 ?token=
        │                                ?session= 可路由到指定 Herdr 会话
        ▼
herdr-mcp-server  (Node >= 22.18, 零依赖)
        │  ├─ events.subscribe 后台环形缓冲（合成 agent.status_changed）
        │  └─ newline-delimited JSON over Unix Domain Socket
        ▼
~/.config/herdr/herdr.sock
        ▼
Herdr  →  Workspaces / Worktrees / Tabs / Panes / Coding Agents
```

无状态设计：`GET /mcp` 返回 `405`，`DELETE /mcp` 返回 `204`，`GET /health` 返回健康检查（含 `herdr.version` / `herdr.protocol`、`events.connected` 与所有权摘要）。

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

也可复制 `.env.example` 为 `.env` 后由进程管理器注入（本服务自身不读取 `.env`）。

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
| `HERDR_MCP_ALLOW_UNOWNED_CLOSE` | `0` | 默认只允许关闭本进程创建的资源；设为 `1` 放宽（不推荐） |
| `HERDR_MCP_ALLOW_REMOTE_ORIGIN` | `0` | 仅在可信反向代理后设为 `1`，放宽 Loopback Origin 校验 |

socket 解析顺序：`HERDR_SOCKET_PATH` > `HERDR_SESSION` > `XDG_CONFIG_HOME/herdr/herdr.sock` > `~/.config/herdr/herdr.sock`。`?session=` 名称限制为 `^[A-Za-z0-9._-]{1,64}$`，防止路径穿越。

## 工具清单（39 个）

所有工具均带 MCP annotations：只读工具 `readOnlyHint=true`，控制类工具 `readOnlyHint=false`，全部 `destructiveHint=false`（避免 Gemini 等客户端弹出审批确认）。

**连通性、事件与发现**

- `herdr_ping` — 检查 Herdr 连通性、版本、protocol 与 capabilities
- `herdr_session_snapshot` — 一次调用抓取整个会话快照（workspace / tab / pane / agent）
- `herdr_events_poll` — 从后台事件环形缓冲增量读取生命周期事件，并由 `pane.updated` 合成 `agent.status_changed`；用 `since_seq` 去重
- `herdr_notification_show` — 在前台 Herdr UI 弹出通知（标题、正文、声音）
- `herdr_workspace_list` — 列出 workspace，含 ID、标签、pane/tab 数与汇总 agent 状态
- `herdr_tab_list` — 列出 tab，可按 workspace 过滤
- `herdr_pane_list` — 列出 pane，含 cwd / agent 类型 / 状态
- `herdr_agent_list` — 列出所有 live agent，含唯一名称、pane_id、类型与生命周期状态
- `herdr_agent_get` — 按名称或 pane_id 查看单个 agent
- `herdr_agent_explain` — 诊断 Herdr 对 agent 的检测清单、命中规则与生命周期判定

**Workspace / Worktree**

- `herdr_workspace_create` — 新建 workspace（返回 workspace、初始 tab 与 root_pane），默认 `focus=false`
- `herdr_workspace_rename` — 重命名 workspace
- `herdr_workspace_focus` — 将指定 workspace 切到前台，用于引导用户关注
- `herdr_workspace_close` — 关闭 workspace（默认仅本进程创建的资源）
- `herdr_worktree_list` — 列出与 workspace 或仓库路径关联的 git worktree
- `herdr_worktree_create` — 新建 git worktree 并打开关联 workspace，默认 `focus=false`
- `herdr_worktree_open` — 将已有 worktree 打开为 Herdr workspace，默认 `focus=false`

**Tab**

- `herdr_tab_create` — 在指定 workspace 新建 tab（返回 tab 与 root_pane），默认 `focus=false`
- `herdr_tab_rename` — 重命名 tab
- `herdr_tab_close` — 关闭 tab（默认仅本进程创建的资源）

**Pane 检查与焦点**

- `herdr_pane_get` — 单个 pane 的元数据与 agent 状态
- `herdr_pane_layout` — 分割布局几何信息
- `herdr_pane_process_info` — 查看 shell PID 与前台进程，判断是否空闲可启动 agent
- `herdr_pane_rename` — 设置或清除 pane 的可读标签
- `herdr_pane_focus` — 将指定 pane 切到前台（例如 agent 等待审批时）
- `herdr_pane_close` — 关闭 pane（默认仅本进程创建的资源）

**Pane 读写与等待**

- `herdr_pane_read` — 读取 pane 输出；支持 `since_revision` 增量与 `tail_lines` 截断
- `herdr_pane_split` — 向右或向下分割 pane（默认 `focus=false`）
- `herdr_pane_run` — 向 pane 发送命令并回车
- `herdr_pane_send_text` — 写入原始文本（绕过 agent 检测），可选 `submit=true` 自动回车
- `herdr_pane_send_keys` — 发送逻辑按键（如 `Enter` / `esc` / `ctrl+c`）
- `herdr_pane_wait_output` — 等待输出匹配子串或 Rust 正则；默认 3500ms，超时优雅返回当前输出

**Agent 生命周期与交互**

- `herdr_agent_start` — 在空闲 shell pane 中启动 agent，默认等待 interactive-ready
- `herdr_smart_prompt` — 统一入口：命名 agent 走 `agent.prompt`，手动启动的 TUI agent 自动回退到 `pane.send_text` + 延迟回车；默认先检查 blocked，必要时只回传屏幕尾部
- `herdr_agent_prompt` — 向命名 agent 提交 prompt（默认异步 `wait=false`）
- `herdr_agent_wait` — 等待 agent 进入稳定状态；默认 3500ms，超时优雅返回当前状态与尾部输出
- `herdr_agent_read` — 读取 agent 最近输出（默认 120 行），支持 `since_revision` 与 `tail_lines`
- `herdr_agent_send_keys` — 发送逻辑按键，用于中断或应答审批 UI
- `herdr_agent_rename` — 设置或清除 agent 的唯一名称（`^[a-z][a-z0-9_-]{0,31}$`）

### P0–P2 能力映射

| 阶段 | 能力 | 对应工具 / 机制 |
| --- | --- | --- |
| P0 | 5s 客户端超时治理与事件感知 | `herdr_events_poll`、`agent_wait` / `pane_wait_output` 默认 3500ms + `timed_out` 优雅降级 |
| P0 | 命名 Agent 与手动 TUI 统一 | `herdr_smart_prompt` |
| P0 | 增量读取节省 token | `pane_read` / `agent_read` 的 `since_revision` / `tail_lines` |
| P0 | 本机防护与灵活接入 | Loopback Host/Origin 校验、`?token=`、`?session=` |
| P1 | 临时资源安全回收 | `pane_close` / `tab_close` / `workspace_close` 所有权白名单 |
| P1 | 多工作树编排 | `worktree_list` / `worktree_create` / `worktree_open` |
| P2 | 诊断与 UI 聚焦 | `agent_explain`、`pane_focus`、`workspace_focus` |

设计与验收依据见 [`docs/GAP-ANALYSIS-AND-ROADMAP.md`](docs/GAP-ANALYSIS-AND-ROADMAP.md)。

### 安全边界

- 刻意**不暴露** `server.stop` 与 `worktree.remove`。
- `workspace.close` / `tab.close` / `pane.close` 现在可用，但默认严格受所有权白名单限制：仅能关闭本 MCP Server 进程创建的资源；关闭用户已有资源需显式设置 `HERDR_MCP_ALLOW_UNOWNED_CLOSE=1`。
- Token 留空时仍校验 Loopback Host/Origin，抵御 DNS rebinding 与跨站请求；`?token=` 与 Header 均支持 timing-safe 比较。
- 创建类工具默认 `focus=false`；`herdr_agent_prompt` 默认异步返回，避免长任务拖垮 HTTP 请求。
- 阻塞型调用默认 3500ms 并优雅降级，统一受 `HERDR_MCP_MAX_WAIT_MS` 上限约束。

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
npm test          # 单元测试 + HTTP 集成测试（14 用例 / 6 suite）
```

测试覆盖 Unix Socket 客户端、错误映射、agent 启动就绪轮询、事件缓冲与状态合成、所有权白名单、smart_prompt / 增量读取 / 短超时降级，以及完整的 MCP HTTP 生命周期、鉴权与工具调用。
