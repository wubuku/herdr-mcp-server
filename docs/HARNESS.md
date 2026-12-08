# 验证管线与验收标准 — herdr-mcp-server

> **Purpose**: 明确“如何证明改动正确、用户体验闭环有效且零残留”的标准执行序列。

## 1. 标准验证顺序

```text
1. unit & mock integration  →  npm test
2. live UX E2E acceptance   →  npm run test:e2e
3. doc & hygiene check      →  行数 / 链接 / 依赖 / 8787 存活核验
```

## 2. 分步命令与通过标准

| 步骤 | 命令 | 通过标准 |
| --- | --- | --- |
| 单元测试 + Mock HTTP 集成 | `npm test` | 全部 suites / tests 绿灯，退出码 0；断言 `46` 工具全 `destructiveHint=false`、Mailbox 边界、Audit 脱敏、Resources/Prompts、Ownership 白名单 |
| 真实 Herdr 端到端验收 | `npm run test:e2e` | 全部 live 检查通过，退出码 0；日志输出 `no residual HERDR_E2E workspaces` 且临时服务进程已停止 |
| 零依赖核查 | `node -e 'const p=require("./package.json"); if(p.dependencies && Object.keys(p.dependencies).length) process.exit(1)'` | 退出码 0（无任何 `dependencies`） |
| 8787 在线服务保护 | `lsof -ti tcp:8787` | 测试前后 PID 保持不变，绝不误杀用户在线 MCP 服务 |

## 3. 端到端用户体验级（UX-Level）验收覆盖

`test/e2e-live.ts` 在**真实本机 Herdr**（`~/.config/herdr/herdr.sock`）与**独立临时 HTTP 端口**上从最前端 `fetch()` 发起真实 HTTP 请求，覆盖以下端到端用户旅程：

1. **接入与安全门禁**：`/health`、`Bearer` 与 `?token=` 鉴权、401 拒绝、跨站 Origin 403、畸形 JSON `-32700`、非法 `?session=../escape` `-32602`、HTTP 方法约束（`GET /mcp -> 405`、`DELETE /mcp -> 204`）、JSON-RPC 批处理与通知（202）。
2. **开箱即用的内置指南**：`initialize` 返回 `capabilities`（`tools`/`resources`/`prompts`）与 `instructions`；`resources/list`（5 项）与 `resources/read`（`herdr://guide/cli-agents` 含 5 条 CLI 技巧、`herdr://agents/digest`）；`prompts/list`（2 项）与 `prompts/get`（`herdr_delegate_with_callback`）。
3. **拓扑编排与增量观察**：创建 workspace → tab → split pane → rename → `pane_run` → `pane_wait_output` → `pane_read(tail_lines, since_revision)` → `pane_send_text(submit:true)` → `pane_send_keys` → 短超时优雅降级 → `events_poll` 捕获真实事件。
4. **用户体验级闭环（Worker → Mailbox 回调 + `smart_prompt` 实操）**：
   - 使用 `herdr_spawn_worker` 在真实 Herdr PTY 中拉起 worker 并自动登记所有权；
   - 通过 `herdr_smart_prompt` 向无名交互窗格发送命令并验证终端真实执行与输出；
   - 让真实 PTY 内的 worker 像真实编码 Agent 一样通过 `curl -X POST /mailbox/<ch>` 回传结构化 JSON，外部客户端用 `herdr_mailbox_read(consume:true)` 收取并核验 `herdr://mailbox/channels`；
   - `herdr_fanout_prompt` 验证单目标失败不中断整批；
   - `herdr_audit_tail` 校验所有记录均 `redacted: true`，token 与 prompt 正文零泄露。
5. **所有权安全回收与零残留**：禁止关闭用户已有 pane（`ownership_denied`）；按 `pane → tab → workspace` 回收本次测试创建的全部资源，结束前核验无任何 `HERDR_E2E` 残留工作区。

## 4. 变更前后检查清单

- [ ] 修改 `src/` 后，先跑 `npm test` 确认全部单测通过。
- [ ] 在宿主机运行 `npm run test:e2e`，确认零失败、零残留且未影响 8787 实例。
- [ ] 若工具数、环境变量、Resources/Prompts 或模块结构变化，已按 [`.agents/skills/project-docs/SKILL.md`](../.agents/skills/project-docs/SKILL.md) 同步更新 `README.md`、`AGENTS.md`、`docs/API-REFERENCE.md`、`.env.example` 与 `CHANGELOG.md`。
