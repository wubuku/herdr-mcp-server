# herdr-mcp-server — Agent Navigation

> **Purpose**: AI Agent 唯一导航入口（地图而非手册）。修改代码或文档前先读本文件。
> **Source of Truth**: `src/` 与 `docs/`；`CLAUDE.md` 为指向本文件的相对软链。

## 1. Project Overview

- **Type**: 零外部依赖 Streamable HTTP MCP Server（桥接外部 Agent 与本机 Herdr Unix Socket API）
- **Version / Surface**: `v0.3.0` — **46 个工具**（全 `destructiveHint: false`）、**5 个 Resources**、**2 个 Prompts**、双向 HTTP Mailbox、脱敏审计日志
- **Runtime**: Node.js `>= 22.18`（原生执行 `.ts`，零 npm 运行时依赖）
- **Default Endpoint**: `http://127.0.0.1:8787/mcp` · `/health` · `/mailbox/:channel`

## 2. Documentation Index

- **人类首页 & 用户指南**: [README.md](README.md) (EN) · [README.zh-CN.md](README.zh-CN.md) (中文) · [LICENSE](LICENSE)
- **文档总导航（含决策树）**: [docs/index.md](docs/index.md)
- **系统架构与设计决策**: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **分层模型与依赖矩阵**: [docs/LAYERS.md](docs/LAYERS.md)
- **编码规范与安全红线**: [docs/QUALITY.md](docs/QUALITY.md)
- **验证管线（单测 + Live E2E）**: [docs/HARNESS.md](docs/HARNESS.md)
- **完整 API / 工具 / 环境变量参考**: [docs/API-REFERENCE.md](docs/API-REFERENCE.md)
- **常见问题与排障**: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)
- **版本记录**: [CHANGELOG.md](CHANGELOG.md)
- **历史规划归档**: [docs/archive/README.md](docs/archive/README.md)

## 3. Quick Commands

```bash
npm start          # 启动服务（默认 127.0.0.1:8787）
npm test           # 单元测试 + HTTP Mock 集成测试（零外部依赖）
npm run test:e2e   # 真实 Herdr 端到端 HTTP 验收测试（临时端口，不影响 8787）
```

## 4. Module Overview

| Module | Path | Responsibility |
| --- | --- | --- |
| Entry | `src/index.ts` | 进程入口、配置加载与优雅退出 |
| Config | `src/config.ts` | 环境变量解析、socket 路径与 `?session=` 白名单校验 |
| Client | `src/herdr-client.ts` | Herdr Unix Socket NDJSON 客户端与 `agent.start` 就绪轮询 |
| Events | `src/event-buffer.ts` | `events.subscribe` 后台环形缓冲与 `agent.status_changed` 合成 |
| Ownership | `src/ownership.ts` | 进程内创建资源所有权白名单（防误关用户工作区） |
| Mailbox | `src/mailbox.ts` | 有界内存双向消息通道（64 频道 × 100 条） |
| Audit | `src/audit.ts` | 脱敏环形审计缓冲（200 条）+ 可选 JSONL 落盘 |
| Resources | `src/mcp-resources.ts` | `initialize.instructions`、5 Resources、2 Prompts、摘要构造 |
| Tools | `src/tools.ts` | 46 个 MCP 工具定义与统一执行器 |
| Server | `src/mcp-server.ts` | HTTP 路由、鉴权、Loopback CSRF 防护、JSON-RPC 分发 |

## 5. Hard Agent Constraints

- **DO NOT** 引入外部 npm 依赖（`package.json` 保持零 `dependencies`）。
- **DO NOT** 暴露 `server.stop` 或 `worktree.remove`，也不要将任何工具设为 `destructiveHint: true`。
- **DO NOT** 在测试或操作中停止 `127.0.0.1:8787` 上正在运行的用户常驻服务；测试一律使用临时端口 `0`。
- **DO NOT** 把 token、Authorization、query 参数或 prompt/payload 正文写入任何日志或审计条目。
- **ALWAYS** 变更代码后运行 `npm test`（以及涉及运行时/协议改动时运行 `npm run test:e2e`）并同步 `docs/`。

## 6. Maintenance

- 新增模块或核心文档时同步更新本文件；详细规范见 [`.agents/skills/project-docs/SKILL.md`](.agents/skills/project-docs/SKILL.md)。
