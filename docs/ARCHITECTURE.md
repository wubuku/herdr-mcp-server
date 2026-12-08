# 系统架构设计 — herdr-mcp-server

> **Purpose**: 说明系统上下文、模块职责、核心数据流与关键设计决策，帮助开发者和 AI Agent 评估改动影响范围。
> **Source of Truth**: `src/`（当前版本 `v0.3.0`）。

## 1. 系统上下文

`herdr-mcp-server` 是本机运行的轻量级 Streamable HTTP MCP 网关，位于**外部 AI Agent（MCP 客户端）**与**本机 Herdr 守护进程**之间：

- **上游调用方**：Claude Code、Codex、Gemini App、Cursor 等支持 Streamable HTTP（或兼容 HTTP JSON-RPC）的 MCP 客户端，以及 Herdr 内部通过 `POST /mailbox/:channel` 回传结果的 CLI worker。
- **下游依赖**：本机运行的 Herdr Unix Domain Socket（默认 `~/.config/herdr/herdr.sock`，协议版本 22，newline-delimited JSON）。

## 2. 数据流

```mermaid
graph LR
    Client["External MCP Client"] -->|"POST /mcp (JSON-RPC 2.0)"| HTTP["src/mcp-server.ts"]
    Worker["Herdr CLI Worker"] -->|"POST /mailbox/:ch"| HTTP
    HTTP --> Guard["Loopback Host/Origin + Bearer/?token="]
    Guard --> Tools["src/tools.ts (46 tools)"]
    Guard --> Res["src/mcp-resources.ts (5 resources, 2 prompts)"]
    Guard --> MB["src/mailbox.ts (64ch x 100)"]
    HTTP --> Audit["src/audit.ts (200 ring + JSONL)"]
    Tools --> Own["src/ownership.ts"]
    Tools --> Evt["src/event-buffer.ts"]
    Tools --> Sock["src/herdr-client.ts"]
    Evt -->|"events.subscribe"| Herdr[("~/.config/herdr/herdr.sock")]
    Sock -->|"NDJSON RPC"| Herdr
```

## 3. 模块职责

| 模块 | 文件 | 核心职责 |
| --- | --- | --- |
| 入口 | `src/index.ts` | 解析配置、启动 HTTP 服务、注册 `SIGINT`/`SIGTERM` 优雅关闭 |
| 配置 | `src/config.ts` | 环境变量解析、默认值、socket 路径优先级与 `?session=` 白名单校验 |
| Socket 客户端 | `src/herdr-client.ts` | Unix Socket 连接、NDJSON 编解码、错误映射与 `agent.start` 就绪轮询 |
| 事件缓冲 | `src/event-buffer.ts` | 维持 `events.subscribe` 后台长连接、环形缓冲并合成 `agent.status_changed` |
| 所有权表 | `src/ownership.ts` | 记录本进程创建的 `workspace_id`/`tab_id`/`pane_id`，门禁关闭操作 |
| 双向 Mailbox | `src/mailbox.ts` | 进程内有界频道消息存储（单调 `seq`、`since_seq`、`consume`、`clear`） |
| 审计日志 | `src/audit.ts` | 进程内 200 条脱敏环形缓冲 + 可选 JSONL 追加写入 |
| Resources & Prompts | `src/mcp-resources.ts` | `HERDR_SERVER_INSTRUCTIONS`、5 个 Resource、2 个 Prompt、共享 `buildAgentsDigest` |
| 工具层 | `src/tools.ts` | 46 个工具 Schema 与执行器（含 `deliverSmartPrompt`、`herdr_spawn_worker`、`herdr_fanout_prompt`） |
| HTTP/MCP 服务端 | `src/mcp-server.ts` | HTTP 路由、鉴权、Loopback 防护、JSON-RPC 分发与批处理、运行时组装 |

## 4. 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 运行时与依赖 | Node `>= 22.18` 原生 TS，零 npm 依赖 | 安装零成本、供应链风险为零、冷启动毫秒级 |
| 5 秒客户端超时治理 | 阻塞类工具默认 3500ms 并在超时时返回 `timed_out: true` + 最新状态，配合 `herdr_events_poll` | 避免 MCP 客户端 5s 硬超时误判任务失败 |
| 安全关闭策略 | 默认仅允许关闭本进程创建的资源（`OwnershipRegistry`），拒绝暴露 `server.stop` 与 `worktree.remove` | 防止外部 Agent 误关用户工作区或删除磁盘 worktree |
| 统一派活 | `herdr_smart_prompt` 先检 `blocked`，命名 agent 走 `agent.prompt`，手动 TUI 自动回退 `pane.send_text` + 延迟 `Enter` | 消除命名 Agent 与手动 `cbc`/TUI 的操作割裂 |
| 知识前置注入 | `initialize.instructions` + `herdr://guide/cli-agents` 内置 5 条 CLI Agent 实操技巧 | 避免每次对话重复提醒回车提交、菜单导航、CodeBuddy `/model`、Kimi `ctrl+s` 等细节 |
| 审计 fail-closed | 仅记录动作/安全参数键名/状态/耗时，敏感键与正则脱敏，异常时静默丢弃 | 确保 token、Authorization、prompt 正文绝不落盘或泄露 |
