---
name: project-docs
description: Create and maintain a systematic, AI-agent-friendly documentation system for herdr-mcp-server. Triggers on "create documentation", "build documentation system", "文档体系建设", "创建文档", "完善文档", "整理文档", "set up docs", "document this project". Adapted for zero-dependency Node >= 22.18 TypeScript MCP servers.
---

# Project Documentation System — herdr-mcp-server

为 `herdr-mcp-server` 维护一套**文档即一等公民、面向 AI Agent 与人类双友好**的文档体系，确保任何外部 Agent 或开发者都能在 2 分钟内看懂架构、安全边界、验证管线与用户用法。

## Core Philosophy

1. **仓库是唯一事实来源（Single Source of Truth）**：所有契约、工具数、环境变量与安全边界都以代码（`src/`）和仓库文档为准，不在脑子里或外部 Wiki 留暗知识。
2. **先面向 AI Agent 导航，再兼顾人类落地**：入口文件做“地图”而非大部头手册，采用 **Hub → Guides → Reference** 三层渐进式披露。
3. **生命周期清晰**：活文档（live）、活跃草案（`docs/drafts/`）、历史快照（`docs/archive/`）严格分家，绝不把过时草案留在 `docs/` 根目录误导人。
4. **中文为主（Chinese-primary）**：本项目文档以简体中文为权威源，标识符、命令、工具名、URI 与配置项保持英文原样。

## Skill Package Self-Containment

- 本目录（`.agents/skills/project-docs/`）为完整可移植技能包，不依赖任何外部目录或本机私密路径。
- 创建新文档骨架时阅读相对路径 [`references/templates.md`](references/templates.md)。
- 审计或校验文档体系时阅读相对路径 [`references/checklist.md`](references/checklist.md)。
- 外部前置依赖：Node.js `>= 22.18`（原生执行 `.ts`）、正在运行的本机 Herdr（`~/.config/herdr/herdr.sock`，仅 `npm run test:e2e` 需要）。

## Documentation System Structure

```
herdr-mcp-server/
├── AGENTS.md                         # P0: AI Agent 导航总入口（≤120 行）
├── CLAUDE.md -> AGENTS.md            # P0: 兼容软链，禁止维护重复副本
├── README.md                         # P0: 人类首页 + 简明用户使用说明（≤200 行）
├── CHANGELOG.md                      # P1: 版本发布历史
├── docs/
│   ├── index.md                      # P1: 文档导航中心 + Mermaid 决策树
│   ├── ARCHITECTURE.md               # P1: 系统架构、数据流与核心设计决策
│   ├── LAYERS.md                     # P1: 分层模型与依赖矩阵（L0→L4）
│   ├── QUALITY.md                    # P1: 编码规范、安全与零依赖约束
│   ├── HARNESS.md                    # P1: 验证管线（npm test + live E2E + 文档审计）
│   ├── API-REFERENCE.md              # P2: 完整 HTTP / 46 工具 / 5 Resources / 2 Prompts / 环境变量参考
│   ├── TROUBLESHOOTING.md            # P2: 高频问题与排障手册
│   ├── drafts/                       # 活跃设计草案（按 <topic>-<type>.md 命名）
│   └── archive/                      # 历史只读快照
│       └── README.md                 # 归档索引
└── .agents/
    └── skills/
        └── project-docs/             # 本技能包（SKILL.md + references/）
```

## Root Directory Allowlist

仓库根目录仅允许存在以下文档类文件，其他设计/规划/手册必须放入 `docs/`：

| 文件 | 状态 | 说明 |
| --- | --- | --- |
| `README.md` | 必填 | 人类落地页 + 简明面向用户使用说明（≤200 行） |
| `AGENTS.md` | 必填 | AI Agent 导航总入口（≤120 行） |
| `CLAUDE.md` | 兼容 | 指向 `AGENTS.md` 的相对软链，禁止独立复制 |
| `CHANGELOG.md` | 必填 | 版本发布记录 |
| `.env.example` | 必填 | 环境变量示例，与 `src/config.ts` 一一对应 |
| `.agents/skills/` | 可选 | 工具无关的仓库内置技能 |

## Lifecycle Management

| 类型 | 位置 | 规则 |
| --- | --- | --- |
| **Live（活文档）** | 根目录 / `docs/` | 必须带 Purpose / Source of Truth 头；改代码时同步更新 |
| **Draft（草案）** | `docs/drafts/<topic>-<type>.md` | 实施中迭代；落地稳定后必须归档 |
| **Archive（历史快照）** | `docs/archive/YYYY-MM-DD_<name>.md` | 顶部加 `[ARCHIVED]` 横幅，登记到 `docs/archive/README.md`，删除原路径并修正引用 |

## Code-Doc Sync Rules (herdr-mcp-server Specific)

修改以下源码时，必须在同一提交中同步对应文档：

| 源码变更 | 必同步文档 |
| --- | --- |
| 新增/修改工具（`src/tools.ts`） | `README.md`（工具总数）、`docs/API-REFERENCE.md`、`AGENTS.md` |
| 新增/修改环境变量（`src/config.ts`） | `.env.example`、`docs/API-REFERENCE.md` |
| 新增/修改 Resources / Prompts / `instructions`（`src/mcp-resources.ts`） | `docs/API-REFERENCE.md`、`README.md` |
| 改变模块分层或新增核心模块（`src/*.ts`） | `AGENTS.md`、`docs/ARCHITECTURE.md`、`docs/LAYERS.md` |
| 新增验证步骤或 E2E 场景（`test/`） | `docs/HARNESS.md` |
| 版本发布 | `package.json`、`src/mcp-server.ts`（`SERVER_VERSION`）、`CHANGELOG.md` |

## Workflow: Audit & Maintain Docs

1. **清点现状**：列出所有 `.md` 文件，核对工具数、版本、环境变量、模块路径是否与 `src/` 一致。
2. **清理过时文档**：已落地或过时的规划文档移入 `docs/archive/YYYY-MM-DD_<name>.md` 并更新 `docs/archive/README.md`。
3. **检查硬门槛**：
   - `AGENTS.md` ≤ 120 行且 `CLAUDE.md` 为指向它的软链；
   - `README.md` ≤ 200 行且包含面向用户的快速上手、客户端接入、日常用法与链接；
   - 所有相对链接有效，无死链；
   - 依据 `docs/HARNESS.md` 运行 `npm test` 与 `npm run test:e2e`（不触碰 8787 线上实例）。
