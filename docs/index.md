# 文档导航中心 — herdr-mcp-server

> **Purpose**: 全仓库文档的统一导航与阅读决策树。
> **Updated by**: 随代码/文档变更同步维护（遵循 [`.agents/skills/project-docs/SKILL.md`](../.agents/skills/project-docs/SKILL.md)）。

## 我应该先看哪份文档？

```mermaid
graph TD
    Start["进入 herdr-mcp-server"] --> Role{"你的角色/任务？"}
    Role -->|"首次安装与使用"| R1["README.md"]
    Role -->|"AI Agent 开始改代码"| R2["AGENTS.md"]
    Role -->|"查工具/HTTP/环境变量"| R3["docs/API-REFERENCE.md"]
    Role -->|"理解架构与模块边界"| R4["docs/ARCHITECTURE.md & LAYERS.md"]
    Role -->|"运行测试与验收"| R5["docs/HARNESS.md"]
    Role -->|"报错/超时/权限排障"| R6["docs/TROUBLESHOOTING.md"]
    Role -->|"查历史设计与演进"| R7["docs/archive/README.md"]
```

## 文档清单

| 优先级 | 文档 | 受众 | 内容摘要 |
| --- | --- | --- | --- |
| P0 | [`README.md`](../README.md) / [`README.zh-CN.md`](../README.zh-CN.md) | 人类用户 | 快速启动、客户端接入、常见工作流、CLI Agent 5 条核心技巧 |
| P0 | [`AGENTS.md`](../AGENTS.md) | AI Agent | 仓库地图、模块职责、常用命令与安全硬约束（`CLAUDE.md` 软链指向它） |
| P1 | [`CHANGELOG.md`](../CHANGELOG.md) | 全体 | v0.1.0 → v0.3.0 发布变更记录 |
| P1 | [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) | 开发者 / Agent | 系统上下文、模块拓扑、请求数据流与核心设计决策 |
| P1 | [`docs/LAYERS.md`](LAYERS.md) | 开发者 / Agent | L0–L4 分层定义与严格依赖矩阵 |
| P1 | [`docs/QUALITY.md`](QUALITY.md) | 开发者 / Agent | 命名规范、零依赖约束、安全与审计脱敏标准 |
| P1 | [`docs/HARNESS.md`](HARNESS.md) | 开发者 / Agent | `npm test` + `npm run test:e2e` 验证管线与用户体验级验收清单 |
| P2 | [`docs/API-REFERENCE.md`](API-REFERENCE.md) | 用户 / 集成方 | HTTP 端点、全部 46 工具、5 Resources、2 Prompts 与 15 个环境变量 |
| P2 | [`docs/TROUBLESHOOTING.md`](TROUBLESHOOTING.md) | 用户 / 运维 | 401/403、5s 超时、所有权拒绝、缓存刷新、CodeBuddy/Kimi 实操排障 |
| P3 | [`docs/archive/README.md`](archive/README.md) | 历史追溯 | 已落地规划快照（只读归档） |
