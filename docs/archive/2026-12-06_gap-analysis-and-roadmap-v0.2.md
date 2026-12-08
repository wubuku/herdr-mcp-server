> **[ARCHIVED / 历史文档]** 本文档为 v0.2.0 规划快照（基线 `14ec86a`），对应功能已实施完毕。部分早期草案参数（如 `cursor`）在实现时已演进；最新契约请以 [`docs/API-REFERENCE.md`](../API-REFERENCE.md) 与 `src/` 为准。

# GAP-ANALYSIS-AND-ROADMAP — herdr-mcp-server

> **状态**：`live`（规划中，与 `src/` 并行开发隔离；本文档不包含实现）
> **基线**：`14ec86a` — `feat: add workspace/tab creation, rename, process_info, snapshot, and notification tools (28 tools total)`
> **目标**：在 28 工具基础上新增 11 个工具，达到 **39 工具**
> **依据**：真实 `herdr.sock`（Herdr v0.9.3 / protocol 22）冒烟 + MCP 客户端实测反馈
> **约束**：零外部依赖；不修改现有 28 工具的名称与既有语义；不触碰用户自己创建的资源

---

## 0. 范围与读法

- 本文档只定义**缺口事实 → 合同 → 验收 → 回滚**的链路，不规定实现细节。
- 「工具」指 MCP `tools/list` 暴露的条目；「非工具能力」指 HTTP 层或工具内部语义的改动，不计入 11 个新增工具。
- P0 / P1 / P2 表示交付优先级，**不表示可以破坏前置合同**：P0 未验收前不进入 P1。

---

## 1. 六类实测缺口

### G1 — 5s 客户端超时与无事件感知

- **现象**：多数 MCP 客户端对单次 `tools/call` 有约 5s 超时；`herdr_agent_wait` / `herdr_pane_wait_output` / `wait=true` 的 prompt 在长任务下触发客户端超时，尽管服务端仍在执行。
- **根因**：服务端只提供同步请求/响应，没有可轮询的事件游标，也没有在预算内提前返回的降级路径。客户端既拿不到「进行中」状态，也无法观察状态变化。
- **影响**：长任务被误判为失败；调用方只能盲等或重复发起请求。
- **目标能力**：提供游标式事件轮询工具，并在短超时预算内返回可继续轮询的部分结果。

### G2 — 手动 TUI 与命名 Agent 割裂

- **现象**：用户在 Herdr 里手动打开的 TUI agent（`agent` 字段有值，但无 `name`）与通过 `herdr_agent_start` 启动的命名 agent 分属两套调用路径。调用方必须先判断该目标是「命名 agent」还是「普通 pane」，再分别选 `agent.*` 或 `pane.*` 工具。
- **根因**：`agent.*` 工具以名称/唯一名为入口，`pane.*` 工具以 pane_id 为入口；缺少统一的解析层。
- **影响**：自动化编排脆弱；选错工具会得到 `agent_not_found` 或把文本发到错误 pane。
- **目标能力**：单个入口自动解析目标类型，统一完成提交、等待与回读。

### G3 — 重复读取浪费 token

- **现象**：为判断 agent 是否推进，调用方反复执行 `herdr_pane_read` / `herdr_agent_read`，每次返回完整最近窗口，大量输出被重复送入上下文。
- **根因**：读接口只有「读最近 N 行」，没有基于 revision / 位移的增量游标。
- **影响**：token 消耗随轮询次数线性增长；上下文被历史输出淹没。
- **目标能力**：支持 `since_revision` / `tail_lines`，只返回新增片段和新游标。

### G4 — 临时资源无法安全清理

- **现象**：`herdr_pane_split` / `herdr_worktree_create` 创建的临时 pane / worktree 没有对应的关闭工具；服务端刻意不暴露 `pane.close` / `tab.close` / `workspace.close`，导致临时资源越积越多。
- **根因**：安全边界采用了「全部禁止」而非「按所有权放行」。
- **影响**：长会话布局被污染，无法做资源回收。
- **目标能力**：引入所有权白名单——仅允许关闭由本 MCP Server 创建且仍被其持有的资源。

### G5 — 缺 worktree 与诊断/聚焦能力

- **现象**：工具集没有 worktree 的 list/create/open；agent 卡住时缺少解释型诊断（`agent.explain`）；无法主动把 pane / workspace 切到前台，只能靠用户手动点击。
- **根因**：首期 28 工具聚焦编排主链路，未覆盖多工作树与 UI 协同场景。
- **影响**：跨 worktree 任务无法自动化；诊断靠猜；多 workspace 下上下文错位。
- **目标能力**：补齐 worktree 三工具、诊断一工具、聚焦两工具。

### G6 — 本机无鉴权模式缺 Host/Origin 校验与 `?token=` / `?session=`

- **现象**：`HERDR_MCP_TOKEN` 留空时任何来源都能访问 `http://127.0.0.1:8787/mcp`；同时部分客户端无法设置自定义 Header，只能把凭证放在 URL 上。
- **根因**：鉴权只判断 Bearer Token，空 token 即全放行；没有 Host / Origin 校验；没有查询参数入口。
- **影响**：本机无鉴权模式存在 DNS rebinding / 跨站请求风险；部分客户端无法接入。
- **目标能力**：即使无 token 也校验 Loopback Host/Origin；支持 `?token=` 与 `?session=`，且凭证不入日志。

---

## 2. 目标合同（P0–P2）

### 2.1 新增工具总览（11 个，28 → 39）

| # | 工具 | 优先级 | 对应缺口 | Herdr 方法 | 类型 |
| --- | --- | --- | --- | --- | --- |
| 1 | `herdr_events_poll` | P0 | G1 | `events.subscribe` + `events.wait`（基于 `pane.updated` 合成） | 新增 |
| 2 | `herdr_smart_prompt` | P0 | G2 | `agent.get` / `agent.prompt` / `pane.*` | 新增 |
| 3 | `herdr_pane_close` | P1 | G4 | `pane.close` | 新增（白名单） |
| 4 | `herdr_tab_close` | P1 | G4 | `tab.close` | 新增（白名单） |
| 5 | `herdr_workspace_close` | P1 | G4 | `workspace.close` | 新增（白名单） |
| 6 | `herdr_worktree_list` | P1 | G5 | `worktree.list` | 新增 |
| 7 | `herdr_worktree_create` | P1 | G5 | `worktree.create` | 新增 |
| 8 | `herdr_worktree_open` | P1 | G5 | `worktree.open` | 新增 |
| 9 | `herdr_agent_explain` | P2 | G5 | `agent.explain` | 新增 |
| 10 | `herdr_pane_focus` | P2 | G5 | `pane.focus` | 新增 |
| 11 | `herdr_workspace_focus` | P2 | G5 | `workspace.focus` | 新增 |

**非工具能力（不计入 39）**：增量 `since_revision` / `tail_lines` 与 3500ms 优雅降级；Loopback Host/Origin 防护 + `?token=` + `?session=`。

---

### 2.2 P0 合同

#### P0-1 `herdr_events_poll`

- **输入**：`cursor?`（上次返回的游标）、`pane_ids?`（过滤）、`timeout_ms?`（默认 3000，受 `HERDR_MCP_MAX_WAIT_MS` 约束）、`since_revision?`。
- **输出**：`{ cursor, events: [{ type, pane_id, agent_name?, from?, to?, revision, at }], has_more }`。
- **语义**：
  - 基于 `pane.updated` 事件流，对比相邻快照中的 agent 状态，合成 `agent.status_changed` 事件（含 `from` / `to`）。
  - 游标必须幂等：同一 cursor 重复调用不重复投递同一事件；`has_more=true` 表示应立即再轮询。
  - 事件只反映状态变化，不携带完整输出正文（输出走 `herdr_pane_read` 增量读取）。
- **超时**：在 3500ms 预算内返回，即使没有事件也返回当前 cursor 与 `has_more=false`，不报错。

#### P0-2 `herdr_smart_prompt`

- **输入**：`target`（agent 名 / pane_id / 可解析的模糊目标）、`text`、`wait?`、`timeout_ms?`、`tail_lines?`。
- **输出**：`{ resolved: { kind: "named_agent" | "tui_pane", pane_id, agent_name? }, accepted: boolean, status, read? }`。
- **语义**：
  - 先用 `agent.get` 按名称解析；失败则回退到 pane 维度解析（含手动 TUI agent），不得把文本发到与 target 无关的 pane。
  - 解析歧义（多个候选）时返回可操作的候选列表，禁止猜测。
  - 默认异步 `wait=false`；`wait=true` 时遵守 3500ms 预算并给出游标。
  - 返回时附带一次增量读取结果（受 `tail_lines` 约束）。

#### P0-3 增量读取与 3500ms 优雅降级（非工具）

- `herdr_pane_read` / `herdr_agent_read` 增加 `since_revision?` 与 `tail_lines?`：
  - `since_revision` 只返回 revision 大于该值的输出片段；响应带回新 `revision` 作为下一次游标。
  - `tail_lines` 限制返回行数，默认沿用现有行为，不改变现有调用方结果。
- 所有可能阻塞的工具遵循统一预算：**内部 3500ms 截止**，在到达客户端 5s 超时前返回结构化降级结果（含 `timed_out: true`、当前状态与继续用的游标），而不是让 HTTP 请求超时或悬挂。

#### P0-4 Loopback 防护与查询参数（非工具）

- 无 token 模式下仍校验：`Host` 必须在 `127.0.0.1` / `localhost` / `[::1]` 白名单内（含端口）；`Origin` 不存在或为 Loopback 来源，否则拒绝。
- `?token=` 作为 `Authorization: Bearer` 的替代入口；两者都存在时以 Header 为准。比较沿用 timing-safe 方式。
- `?session=` 作为本次请求的会话选择器，映射到受限的 socket 路径；session 名需白名单校验，禁止路径穿越。
- 凭证与 session 不得写入日志、错误信息或 `structuredContent`。

---

### 2.3 P1 合同

#### P1-1 所有权白名单关闭工具

- `herdr_pane_close`：`{ pane_id }`；`herdr_tab_close`：`{ tab_id }`；`herdr_workspace_close`：`{ workspace_id }`。
- **白名单规则**：仅当目标由本 MCP Server 在**同一进程生命周期内**创建（通过 `herdr_pane_split` / `herdr_worktree_create` / 创建型工具）且未被清理时允许关闭；其他目标一律返回明确的 `ownership_denied`，并提示用户自行在 Herdr 中操作。
- 关闭成功后立即从所有权表移除；重复关闭返回幂等成功或明确的 `not_found`，不得误伤后来复用的 ID。

#### P1-2 Worktree 三工具

- `herdr_worktree_list`：无必填参数，返回 worktree 列表（repo / path / 关联 workspace）。
- `herdr_worktree_create`：`{ repo, name?, base_ref? }`，返回新 worktree 信息；成功后登记所有权。
- `herdr_worktree_open`：`{ worktree_id | path }`，在 Herdr 中打开；不自动关闭用户已有 workspace。

---

### 2.4 P2 合同

- `herdr_agent_explain`：`{ target }` → 返回 agent 检测来源、状态判定依据、会话信息、是否可接收 prompt，用于诊断「为什么不响应」。
- `herdr_pane_focus`：`{ pane_id }`；`herdr_workspace_focus`：`{ workspace_id }`。仅改变 UI 焦点，不改变布局内容；调用需带显式 ID，不接受隐式「当前」。

---

## 3. Non-Goals（明确不做）

1. **不暴露 `server.stop`** —— 禁止通过 MCP 关闭 Herdr 服务端。
2. **不暴露 `worktree.remove`** —— worktree 删除涉及磁盘数据，保留在 Herdr 侧手动执行。
3. **保持零外部依赖** —— 不引入 npm 包、SDK 或额外运行时；仅使用 Node 内置模块。
4. 不引入长连接 SSE 流式通道；事件感知通过可轮询工具实现。
5. 不默认监听非 Loopback 地址；`HERDR_MCP_HOST` 仍建议保持 `127.0.0.1`。
6. 不自动清理用户创建的 pane / tab / workspace；所有权白名单之外一律拒绝。
7. 不修改现有 28 工具的名称与既有语义（只做向后兼容的参数扩展）。
8. 不把凭证、session 或 socket 绝对路径写入日志与响应正文。

---

## 4. 验收策略

### 4.1 通用门禁（每个阶段都必须通过）

- `npm test` 全绿；新增工具必须有对应的 Mock Unix Socket 单测与 HTTP MCP 集成测试。
- `tools/list` 返回数量与阶段目标一致：P0 后 ≥ 30、P1 后 ≥ 35、P2 后 **= 39**。
- 真实 `herdr.sock` 冒烟：health 返回 `herdr.protocol: 22`；只读工具 `herdr_ping` / `herdr_agent_list` / `herdr_workspace_list` 正常返回。
- 临时进程在冒烟结束后确认端口无残留监听。

### 4.2 分阶段专项验收

| 阶段 | 验收重点 |
| --- | --- |
| P0 | 1) 游标重复调用不重复投递；2) `smart_prompt` 对命名 agent 与手动 TUI 各自命中正确 pane，歧义时返回候选；3) 增量读取只返回新增片段且 token 不随轮询线性增长；4) 人为制造 >5s 等待时，客户端在 5s 前收到结构化降级响应；5) 伪造 Host/Origin 被拒；6) `?token=` / `?session=` 正常接入且日志无泄露。 |
| P1 | 1) 白名单内资源可关闭，白名单外返回 `ownership_denied`；2) 关闭后所有权表正确回收；3) worktree 三工具对真实 Herdr 返回结构与 `src/api/schema/` 一致。 |
| P2 | 1) `agent.explain` 对 idle/working/blocked 均给出可解释依据；2) focus 工具只改焦点、不改布局内容。 |

### 4.3 回归与不变量

- 现有 28 工具的调用结果在默认参数下与基线一致。
- 不出现任何 `server.stop` / `worktree.remove` 的工具条目。
- 依赖清单保持为空（`package.json` 无 `dependencies`）。

---

## 5. 回滚策略

1. **按阶段原子提交**：P0 / P1 / P2 各自独立 commit，便于 `git revert <hash>` 单阶段回退；不在同一 commit 混合工具与 HTTP 层改动。
2. **能力开关**：新增工具与 HTTP 防护可通过环境变量独立关闭；关闭后 `tools/list` 与行为回到基线语义，无需改代码。
3. **无持久化迁移**：所有权表、事件游标、会话映射均为进程内状态；回滚不需要数据迁移，重启即回到干净状态。
4. **资源安全**：回滚前由白名单机制回收本进程创建的临时资源；不触碰用户资源。若进程异常退出，遗留资源由用户在 Herdr 中手动处理，服务端不猜测归属。
5. **回滚后验证**：`git revert` 后重跑 `npm test` 与 `tools/list` 计数（应回到 28），并确认 `/health` 与真实 socket 连通。
6. **禁止事项**：不使用 `git reset --hard` / force push 作为回滚手段；远端 `origin/main` 只通过新提交或 revert 前进。

---

## 6. 依赖顺序

```
G6 安全加固（可独立先发）
   ↓
G1 events_poll + 3500ms 降级  ──→  G3 增量读取  ──→  G2 smart_prompt
                                      ↓
                              G4 所有权白名单关闭  ──→  G5 worktree / 诊断 / 聚焦
```

- G2 依赖 G3 提供增量读取，依赖 G1 提供等待与游标。
- G4 依赖 G1/P0 的阶段验收，确保清理动作不破坏在途事件。
- G6 可与任意阶段并行，但必须独立验收。
