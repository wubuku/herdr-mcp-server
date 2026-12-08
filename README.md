# herdr-mcp-server

> 零外部依赖的 Streamable HTTP MCP Server，让 Claude、Codex、Gemini 等外部 Agent 通过本机 HTTP 安全编排 [Herdr](https://github.com/wubuku/herdr) 中的终端与 CLI Coding Agents。

**当前版本：`v0.3.0`** · **Node.js `>= 22.18`**（原生运行 `.ts`） · **46 个安全工具** · **5 个 Resources** · **2 个 Prompts** · **双向 HTTP Mailbox** · **脱敏审计日志**

## 核心特性

- **统一派活**：`herdr_smart_prompt` 自动区分 Herdr 命名 Agent 与手动启动的 TUI Agent（如 `cbc`），先检 `blocked` 并自动补发回车。
- **高阶编排**：`herdr_agents_digest` 低 token 发现、`herdr_spawn_worker` 一键拉起 worker 并登记所有权、`herdr_fanout_prompt` 并发派发与失败隔离。
- **双向回调通道**：`POST/GET /mailbox/:channel` + `herdr_mailbox_*` 工具，支持 Herdr 内 worker 完成后主动回传结构化 JSON。
- **内置 CLI Agent 指南**：`initialize.instructions` 与 `herdr://guide/cli-agents` 自动教会外部 Agent 处理 TUI 回车、交互菜单、CodeBuddy 权限/切换 `/model`、Kimi `ctrl+s` 注入与 `esc` 打断。
- **本机安全防线**：默认绑定 `127.0.0.1`、强制 Loopback Host/Origin 防护、所有权白名单关闭保护、脱敏审计日志，刻意不暴露 `server.stop` 与 `worktree.remove`。

## 快速开始（面向用户）

### 1. 前置条件

1. 本机已安装 **Node.js `>= 22.18`**（`node -v` 检查）。
2. 本机已启动 **Herdr**，且 socket `~/.config/herdr/herdr.sock` 可访问。

### 2. 启动与连通性检查

```bash
# 推荐：设置本机访问 Token 启动
HERDR_MCP_TOKEN="<your-token>" npm start
```

默认端点：`http://127.0.0.1:8787/mcp`（MCP）、`/health`（健康检查）、`/mailbox/<channel>`（双向消息）。访问 `GET http://127.0.0.1:8787/health` 返回 `"ok": true` 与 `"events": { "connected": true }` 即表示已连通 Herdr。

> 如需指向其他 Herdr 会话，可传 `HERDR_SESSION=work` 或 `HERDR_SOCKET_PATH=/path/to/herdr.sock`。完整配置见 [`.env.example`](.env.example) 与 [`docs/API-REFERENCE.md`](docs/API-REFERENCE.md)。

### 3. 接入 MCP 客户端

支持自定义 Header 的客户端（Claude / Codex / Cursor 等）：

```json
{
  "mcpServers": {
    "herdr": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:8787/mcp",
      "headers": {
        "Authorization": "Bearer <your-token>"
      }
    }
  }
}
```

不支持自定义 Header 的客户端可改用查询参数（可同时附加 `?session=<name>` 切换 Herdr 会话）：

```text
http://127.0.0.1:8787/mcp?token=<your-token>
```

> 升级重启服务端后，若客户端（如 Gemini App）仍显示旧工具数，在客户端 MCP 设置中**移除并重新添加**即可刷新到全部 46 个工具。

## 常见用户场景

### 场景 A：低 Token 发现与统一派活

1. 调用 `herdr_agents_digest` 查看当前在线 Agent（省去全量快照的大段上下文）。
2. 调用 `herdr_smart_prompt(target="<name或pane_id>", text="...")` 派活；若目标正卡在权限菜单，工具会拒绝误输入并返回当前屏幕尾部。
3. 使用 `herdr_events_poll` + `herdr_pane_read(since_revision, tail_lines)` 增量跟踪进度，避开 5 秒客户端超时。

### 场景 B：一键拉起 Worker + Mailbox 回调闭环

1. 调用 `herdr_spawn_worker(cwd="/path/to/repo", label="worker-1", command="cbc")` 创建隔离工作区/窗格并自动登记所有权。
2. 用 `herdr_delegate_with_callback` Prompt 生成带回传指令的任务，worker 完成后向 `POST http://127.0.0.1:8787/mailbox/<channel>` 提交 JSON 摘要（`{"payload":{"status":"done","summary":"..."}}`）。
3. 外部 Agent 调用 `herdr_mailbox_read(channel="<channel>", consume=true)` 收取结果，最后用 `herdr_workspace_close` 安全回收临时资源。

### 场景 C：内置 CLI Agent 5 条核心技巧（自动下发给客户端）

1. **手动 TUI 提交**：优先 `herdr_smart_prompt`；直接用 `herdr_pane_send_text` 务必加 `submit: true` 或补发 `herdr_pane_send_keys(["Enter"])`。
2. **交互式菜单**：观察 `Enter to select · ↑/↓ to navigate · Esc to cancel`，用 `up`/`down`/`enter`/`esc` 导航。
3. **CodeBuddy 权限与额度**：`Do you want to proceed(...` 用上下键 + 回车确认；免费额度耗尽发 `/model` + 回车切换低价付费模型。
4. **打断与引导忙碌 Agent**：Kimi Code 发 `ctrl+s` 直接注入上下文；CodeBuddy 及多数 Agent 发 `esc` 打断当前回合。
5. **短超时与回调**：用 `herdr_events_poll` + 增量读取替代长阻塞等待。

## 测试与验收

```bash
npm test          # 单元测试 + Mock HTTP 集成测试（零外部依赖）
npm run test:e2e  # 真实 Herdr 端到端用户体验级验收测试（临时端口，零残留，不影响 8787）
```

## 文档导航

- **文档导航中心 & 决策树**：[`docs/index.md`](docs/index.md)
- **完整 API / 46 工具 / Resources / 环境变量**：[`docs/API-REFERENCE.md`](docs/API-REFERENCE.md)
- **系统架构与设计决策**：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **分层约束与依赖矩阵**：[`docs/LAYERS.md`](docs/LAYERS.md)
- **质量与安全规范**：[`docs/QUALITY.md`](docs/QUALITY.md)
- **验证管线与验收标准**：[`docs/HARNESS.md`](docs/HARNESS.md)
- **常见问题与排障**：[`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md)
- **AI Agent 导航入口**：[`AGENTS.md`](AGENTS.md) · **版本记录**：[`CHANGELOG.md`](CHANGELOG.md)
