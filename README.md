# herdr-mcp-server

零外部依赖的 [Streamable HTTP MCP Server](https://modelcontextprotocol.io/)，把外部 Agent（Claude、Codex 等）通过 HTTP 连接到本机正在运行的 [Herdr](https://github.com/wubuku/herdr) Unix Socket API。

仅使用 Node.js 内置模块；Node >= 22.18 可直接执行 `.ts`（原生 type stripping）。

## 架构

```
External Agent (Claude / Codex / ...)
        │  POST /mcp  · JSON-RPC 2.0  · Authorization: Bearer <token>
        ▼
herdr-mcp-server  (Node >= 22.18, 零依赖)
        │  newline-delimited JSON over Unix Domain Socket
        ▼
~/.config/herdr/herdr.sock
        ▼
Herdr  →  Workspaces / Tabs / Panes / Coding Agents
```

无状态设计：`GET /mcp` 返回 `405`，`DELETE /mcp` 返回 `204`，`GET /health` 用于健康检查。

## 启动

```bash
npm start
```

默认监听 `http://127.0.0.1:8787/mcp`，健康检查 `http://127.0.0.1:8787/health`。

建议始终设置 Bearer Token（不设则关闭鉴权，仅限本机开发）：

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
| `HERDR_MCP_TOKEN` | 空 | Bearer Token；留空则关闭鉴权（仅本地开发） |
| `HERDR_SESSION` | `default` | Herdr 会话名，解析为 `~/.config/herdr/sessions/<name>/herdr.sock` |
| `HERDR_SOCKET_PATH` | 自动 | 显式 Unix socket 路径，优先级高于 `HERDR_SESSION` |
| `HERDR_MCP_MAX_WAIT_MS` | `120000` | 阻塞型调用（`agent_prompt` / `agent_wait` / `pane_wait_output`）的最大等待时间 |
| `HERDR_MCP_REQUEST_TIMEOUT_MS` | `15000` | 非阻塞 socket 请求超时 |

socket 解析顺序：`HERDR_SOCKET_PATH` > `HERDR_SESSION` > `XDG_CONFIG_HOME/herdr/herdr.sock` > `~/.config/herdr/herdr.sock`。

## 工具清单（18 个）

**连通性与发现**

- `herdr_ping` — 检查 Herdr 连通性、版本、protocol 与 capabilities
- `herdr_workspace_list` — 列出所有 workspace
- `herdr_tab_list` — 列出 tab，可按 workspace 过滤
- `herdr_pane_list` — 列出 pane，含 cwd / agent 类型 / 状态

**Pane 检查**

- `herdr_pane_get` — 单个 pane 的元数据与 agent 状态
- `herdr_pane_layout` — 分割布局几何信息
- `herdr_pane_read` — 读取 pane 输出（默认 `recent_unwrapped` / `text`）

**Pane 操作**

- `herdr_pane_split` — 向右或向下分割 pane（默认 `focus=false`）
- `herdr_pane_run` — 向 pane 发送命令并回车
- `herdr_pane_wait_output` — 等待输出匹配子串或正则

**Agent 生命周期与交互**

- `herdr_agent_list` — 列出所有 live agent
- `herdr_agent_get` — 按名称或 pane_id 查看单个 agent
- `herdr_agent_start` — 在空闲 shell pane 中启动 agent，默认等待 interactive-ready
- `herdr_agent_prompt` — 提交 prompt（默认异步 `wait=false`）
- `herdr_agent_wait` — 等待 agent 进入稳定状态
- `herdr_agent_read` — 读取 agent 最近输出
- `herdr_agent_send_keys` — 发送逻辑按键（如 `esc` / `ctrl+c` / `enter`）
- `herdr_agent_rename` — 设置或清除 agent 的唯一名称

### 安全边界

刻意**不暴露**以下会破坏用户当前布局的 Herdr 方法：

- `server.stop`
- `workspace.close`
- `tab.close`
- `pane.close`

此外：`herdr_pane_split` 默认不抢焦点（`focus=false`）；`herdr_agent_prompt` 默认异步返回，避免长任务拖垮 HTTP 请求。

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

部分客户端使用 `type: "http"`，按客户端要求选择即可。

## 开发

```bash
npm test          # 单元测试 + HTTP 集成测试
```

测试覆盖 Unix Socket 客户端、错误映射、agent 启动就绪轮询，以及完整的 MCP HTTP 生命周期与工具调用。
