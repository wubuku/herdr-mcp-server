# 质量与安全规范 — herdr-mcp-server

> **Purpose**: 定义可验证的编码约束、安全红线与文档同步标准。

## 1. 运行时与依赖约束

- **零外部依赖**：`package.json` 不允许引入 `dependencies`（仅允许 Node.js 内置 `node:*` 模块）。
- **原生 TypeScript 兼容**：所有源码必须能在 Node `>= 22.18` 下以原生 type stripping 直接运行（导入使用显式 `.ts` 扩展名，不使用非擦除型 TS 特性如 `enum` 或 parameter properties）。
- **模块化与可读性**：单文件聚焦单一职责；公共方法使用清晰 TypeScript 接口约束输入输出。

## 2. MCP 工具契约规范

- **统一 `destructiveHint: false`**：全部暴露给客户端的工具必须显式声明 `annotations.destructiveHint = false`（只读工具另标 `readOnlyHint: true, idempotentHint: true`），避免客户端审批卡顿。
- **永不暴露高危管理面**：严禁暴露 `server.stop` 与 `worktree.remove`。
- **所有权白名单**：任何关闭类工具（`workspace_close` / `tab_close` / `pane_close`）默认必须经 `OwnershipRegistry.canClose()` 校验，仅允许回收本进程创建的资源。
- **5 秒超时友好**：阻塞型操作默认超时 `3500ms`，超时返回结构化 `timed_out: true` 降级数据而非抛错悬挂。
- **创建类不抢焦点**：`workspace_create` / `tab_create` / `pane_split` / `worktree_*` / `herdr_spawn_worker` 默认 `focus = false`。

## 3. 安全与审计红线

- **Loopback 防护**：监听回环地址时，即使 `HERDR_MCP_TOKEN` 为空也必须校验 `Host` 与 `Origin` 属于回环主机，抵御 DNS rebinding 与跨站请求。
- **Timing-safe Token 校验**：Header（`Authorization: Bearer`）与 `?token=` 均须使用 `crypto.timingSafeEqual`。
- **路径穿越防护**：`?session=` 与 mailbox `:channel` 均须通过 `^[A-Za-z0-9._-]{1,64}$` 校验并拒绝 `.` / `..`。
- **审计日志 fail-closed 脱敏**：`AuditLogger` 仅记录安全参数键名（过滤 `text`/`prompt`/`payload`/`body`/`message`/`args`/`token`/`authorization`/`secret`/`password`/`api_key`/`cookie`），对字符串擦除 `Bearer` 与 `token=`，任何异常静默降级不泄露原始数据。

## 4. 文档同步标准

- 任何涉及工具数、环境变量、Resources/Prompts 或模块结构的改动，必须在同一提交内同步更新 `README.md`、`AGENTS.md`、`docs/API-REFERENCE.md` 及 `.env.example`。
- 禁止在 `docs/` 根目录保留已过时的 `draft` 规划文档；完成后统一移入 `docs/archive/`。
