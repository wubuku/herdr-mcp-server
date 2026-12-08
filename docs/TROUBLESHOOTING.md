# 常见问题与排障手册 — herdr-mcp-server

> **Purpose**: 汇总接入、运行、权限与 CLI Agent 交互中的高频问题及标准解法。

## 1. 服务启动与鉴权

### Q: `GET /health` 返回 `503` 或连接不到 `herdr.sock`
- **原因**：本机 Herdr 未启动，或 `HERDR_SESSION` / `HERDR_SOCKET_PATH` 指向了不存在的 socket。
- **解法**：确认 Herdr 已打开并检查 `ls -la ~/.config/herdr/herdr.sock`；多会话场景确认 `HERDR_SESSION` 名称与 Herdr 会话一致。

### Q: 调用 `/mcp` 或 `/mailbox/:channel` 返回 `401 Unauthorized`
- **原因**：服务端设置了 `HERDR_MCP_TOKEN`，但客户端未传 `Authorization: Bearer <token>` 或 `?token=<token>`，或 Token 拼写不一致。
- **解法**：核对客户端 Header / URL 查询参数中的 Token；若客户端不支持自定义 Header，改用 `http://127.0.0.1:8787/mcp?token=<token>`。如果仅在本机使用且客户端对 Token 支持不佳，也可以直接留空 `HERDR_MCP_TOKEN`（仍受 Loopback Host/Origin 防护）。

### Q: 返回 `403 Forbidden`（Host / Origin 拒绝）
- **原因**：即使未设 Token，回环服务默认拒绝非回环 `Host` 或跨站 `Origin`（防 DNS rebinding / CSRF）。
- **解法**：仅从本机回环地址访问；如确需经过可信反向代理，再显式设置 `HERDR_MCP_ALLOW_REMOTE_ORIGIN=1` 并务必启用 `HERDR_MCP_TOKEN`。

## 2. MCP 客户端缓存与超时

### Q: 升级重启 `herdr-mcp-server` 后，客户端仍只看到旧工具数量
- **原因**：部分客户端（如 Gemini App）会持久化缓存首次连接时的 `tools/list` 快照，仅重启服务端或点击重连不会刷新工具定义。
- **解法**：在客户端 MCP 设置中**移除并重新添加**该 MCP server（添加后即可看到全部 46 个工具与最新 `instructions`）。

### Q: 等待 Agent 完成时触发客户端 5 秒超时
- **原因**：多数 MCP 客户端对单次 `tools/call` 有约 5 秒硬超时。
- **解法**：不要把 `timeout_ms` 设得超过 4 秒；改用默认的 `3500ms` 短等待 + `herdr_events_poll(since_seq)` + `herdr_pane_read(since_revision, tail_lines)` 轮询，或让 worker 完成后直接向 `/mailbox/<channel>` 回调。

## 3. 资源关闭与安全边界

### Q: `herdr_pane_close` / `herdr_workspace_close` 返回 `ownership_denied`
- **原因**：出于保护用户工作区的安全设计，默认只允许关闭**本 MCP Server 进程生命周期内**创建的资源。
- **解法**：仅关闭由本服务创建的临时资源；如确需放宽（不推荐），启动时设置 `HERDR_MCP_ALLOW_UNOWNED_CLOSE=1`。

## 4. Herdr 内 CLI Agent 交互技巧

### Q: 给手动启动的 TUI Agent（如 `cbc`）发提示后文本停在输入框没执行
- **解法**：优先使用 `herdr_smart_prompt`；若直接调用 `herdr_pane_send_text`，务必设置 `submit: true`（或紧接着调用 `herdr_pane_send_keys(keys=["Enter"])`）。

### Q: Agent 卡在交互式菜单或 CodeBuddy 权限确认弹窗
- **解法**：先用 `herdr_pane_read` 观察终端输出：
  - 遇到 `Enter to select · ↑/↓ to navigate · Esc to cancel` 或 `Do you want to proceed(...` 时，通过 `herdr_pane_send_keys` 发送 `up` / `down` 与 `enter` 选中对应项。
  - CodeBuddy 免费模型额度耗尽时，发送 `/model` + `enter`，再用 `up`/`down` + `enter` 切到低价付费模型。

### Q: Agent 正在忙碌，新消息被排队无法立即生效
- **解法**：观察终端底部提示——**Kimi Code** 可发送 `ctrl+s` 将排队消息直接注入当前模型上下文；**CodeBuddy** 及多数 CLI Agent 可发送 `esc` 打断当前回合后再提交新指令。
