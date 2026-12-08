# Changelog

> **Purpose**: 记录 `herdr-mcp-server` 各版本面向用户与开发者的主要变更。

## [0.3.0] — 2026-12-06

### Added
- **双向结构化 Mailbox**：新增 `POST/GET /mailbox/:channel` HTTP 端点与 `herdr_mailbox_post` / `herdr_mailbox_read` / `herdr_mailbox_clear` 工具（默认 64 频道 × 100 条/频道）。
- **高阶编排原语**：新增 `herdr_agents_digest`（低 token 摘要）、`herdr_spawn_worker`（一键拉起并登记所有权）、`herdr_fanout_prompt`（并发上限 8、单目标失败隔离）。
- **脱敏结构化审计日志**：新增 `src/audit.ts`（200 条环形缓冲 + 可选 `HERDR_MCP_AUDIT_LOG_PATH` JSONL 追加写入，fail-closed 脱敏）与 `herdr_audit_tail` 工具。
- **MCP Resources / Prompts 与内置 CLI Agent 指南**：
  - `initialize` 返回 `resources` / `prompts` 能力与 `instructions`（内置 5 条 CLI Agent 实操技巧）。
  - 新增 5 个只读 Resource（含 `herdr://guide/cli-agents`）与 2 个 Prompt 模板。
- **端到端验收测试扩展**：`npm run test:e2e` 扩展至覆盖全部 v0.3.0 能力与用户体验级回调闭环。
- **文档体系升级**：移植 `.agents/skills/project-docs/`，建立 `AGENTS.md` + `docs/` 分层文档体系并归档历史规划。

### Changed
- MCP 工具总数从 39 增至 **46**（全部 `destructiveHint: false`）。

## [0.2.0] — 2026-12-05

### Added
- 后台 `events.subscribe` 环形缓冲与 `herdr_events_poll`（合成 `agent.status_changed`）。
- `herdr_smart_prompt`（统一命名 Agent 与手动 TUI Agent，内置 `blocked` 保护）。
- `herdr_pane_read` / `herdr_agent_read` 支持 `since_revision` 与 `tail_lines` 增量读取。
- 所有权白名单关闭保护（`herdr_workspace_close` / `herdr_tab_close` / `herdr_pane_close`）。
- Git Worktree 工具（`herdr_worktree_list` / `create` / `open`）、`herdr_agent_explain`、UI 聚焦工具。
- Loopback Host/Origin 防护、`?token=` 与 `?session=` 路由。
- 真实 Herdr 端到端 HTTP 测试套件（`test/e2e-live.ts`）。

## [0.1.0] — 2026-12-05

### Added
- 零外部依赖 Streamable HTTP MCP Server 初始实现（18 → 28 个工具），通过 Unix Domain Socket 桥接 Herdr API。
