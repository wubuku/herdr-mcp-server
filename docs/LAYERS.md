# 分层模型与依赖矩阵 — herdr-mcp-server

> **Purpose**: 明确 `src/` 内部各层职责与单向依赖规则，防止循环依赖与职责穿透。
> **Source of Truth**: `src/*.ts` 实际导入关系。

## 1. 分层定义

| 层级 | 职责 | 对应文件 |
| --- | --- | --- |
| **L0: Config** | 环境变量解析、路径校验、纯配置类型 | `src/config.ts` |
| **L1: State & Telemetry** | 进程内纯状态存储与脱敏审计（不依赖 HTTP 与 MCP 协议） | `src/ownership.ts`, `src/mailbox.ts`, `src/audit.ts` |
| **L2: Herdr Transport** | Unix Socket 客户端与后台 `events.subscribe` 缓冲 | `src/herdr-client.ts`, `src/event-buffer.ts` |
| **L3: MCP Domain** | 工具定义与执行器、Resources、Prompts、`instructions` | `src/mcp-resources.ts`, `src/tools.ts` |
| **L4: HTTP / Entry** | HTTP 服务器、路由、鉴权、JSON-RPC 分发、进程入口 | `src/mcp-server.ts`, `src/index.ts` |

## 2. 依赖规则

- 允许高层向低层单向依赖：**L4 → L3 → L2 / L1 → L0**。
- 禁止逆向依赖（例如 `src/mailbox.ts`、`src/audit.ts`、`src/ownership.ts` 不得导入 `src/tools.ts` 或 `src/mcp-server.ts`）。
- L3 内部仅允许 `src/tools.ts` 复用 `src/mcp-resources.ts` 的纯摘要构造器（`buildAgentsDigest`），禁止反向导入。

## 3. 依赖矩阵

| From \ To | L0 Config | L1 State | L2 Transport | L3 Domain | L4 Server/Entry |
| --- | :---: | :---: | :---: | :---: | :---: |
| **L0 Config** | — | ❌ | ❌ | ❌ | ❌ |
| **L1 State** | ❌ | — | ❌ | ❌ | ❌ |
| **L2 Transport** | ❌ | ❌ | ⚠️（仅同层类型） | ❌ | ❌ |
| **L3 Domain** | ❌ | ✅ | ✅ | ⚠️（`tools` → `mcp-resources`） | ❌ |
| **L4 Server/Entry** | ✅ | ✅ | ✅ | ✅ | ⚠️（`index` → `mcp-server`） |

## 4. 快速核查命令

```bash
grep -rn '^import ' src/
```

核查输出中不应出现任何 L0/L1/L2 文件导入 `tools.ts` 或 `mcp-server.ts`。
