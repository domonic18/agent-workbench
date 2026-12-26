# aw-plugin-dispatch

派工与闸门（阶段 5）：待派工工作项每轮按 G1→G2→G3→G4 串行短路判定，被挡则挂起并按 Agent 退避，放行后经 `aw-plugin-agents` 的 `awAgents` 窄服务建对话、发消息并执行，回合结束结算为 `done` / `failed`。记录落 `aw_dispatch` 存储域；不碰宿主 session、不进 `aw_usage`。

兼容 DSH 插件 API（`apiVersion: v1alpha1`，钉 `dsh 0.3.0-rc.4`）；`inject: ["tools", "storageDomain", "connection"]`。

## 装载

```sh
sh scripts/dev-dsh.sh
```

在真实 profile 里用 `dsh plugin --profile <p> add -w link:<本目录>`。消费 `ctx.get("awAgents")`（由 `aw-plugin-agents` 提供，加载顺序无关；缺服务时轮次 / 路由 / 工具返回明确错误）。

## Config

在 profile 的 `cordis.patch.yml` 里按行 id 覆盖（整段 `config` 重述）：

```yaml
- id: aw-plugin-dispatch
  config:
    tickMs: 15000
    maxMachineSessions: 2
    sessionRoots: []
```

| 字段 | 默认 | 约束 | 说明 |
| --- | --- | --- | --- |
| `tickMs` | `15000` | ≥ 1000 | 派工轮询间隔（毫秒） |
| `maxMachineSessions` | `2` | ≥ 1 | G4 机级活跃会话上限（运行中对话 + 活跃会话文件按会话 id 去重） |
| `busySessionWindowMs` | `900000` | ≥ 1000 | 首轮无基线时会话文件按窗口内新出现判活跃（毫秒） |
| `backoffRounds` | `5` | ≥ 1 | 同一 Agent 连续被挡多少轮触发退避 |
| `backoffMs` | `300000` | ≥ 1000 | 退避时长（毫秒） |
| `gitTimeoutMs` | `10000` | ≥ 100 | G3 `git status` 探测超时（毫秒）；实际取值封顶 10s |
| `sessionRoots` | `[]` | 字符串数组 | 会话文件根目录（每个根下按 `<项目目录>/<uuid>.jsonl` 采样）；空 = `~/.claude/projects` |

## 闸门 G1–G4

对每条 `pending` 工作项按序判定，命中即短路：

| 闸门 | 条件 | 结果 |
| --- | --- | --- |
| G1 | 同 Agent 已有运行中对话（任何来源） | `busy`：本轮跳过，不挂起、不落原因 |
| G2 | 同工作区已有运行中对话，或该 cwd 的 Claude 会话文件 mtime 推进 | 挂起 `cwd_session_active` |
| G3 | `git -C <cwd> status --porcelain` 输出非空 | 挂起 `dirty_worktree`；探测失败 / 非 git 目录 / 超时 → `unknown`，WARN「脏工作区探测失败，本轮放行」后继续 |
| G4 | 机级活跃会话数 ≥ `maxMachineSessions` | 软挡 `machine_limit`（不落原因）；计数 = 运行中对话（`agentSessionRef`，缺省 `conversation:<id>`）∪ 活跃会话文件 uuid，按会话 id 去重 |

- 会话活跃双采样：默认根 `~/.claude/projects`，模式 `<root>/<项目目录>/<uuid>.jsonl`，键 `<项目目录>/<文件名>` → mtime。本轮 mtime > 上轮基线即活跃；首轮无基线按 `busySessionWindowMs` 窗口兜底。`<项目目录>` = cwd 非字母数字一律替换 `-`（macOS `/tmp` 是符号链接，Claude 实际写到 `-private-tmp-…`，工作区路径应取目录浏览给出的真实路径）。
- 每轮同步扫描会话目录，无基线时会把窗口内所有活跃会话计入 G4（本机默认 `2` 容易触发，隔离验收可调高）。
- 挂起幂等：同 reason 且已有 `heldAt` 时不重写。

## 退避与调度

- 被挡（挂起或 `machine_limit`）按 Agent 计数，连续 `backoffRounds` 轮被挡后冷却 `backoffMs` 内不再处理该 Agent 的待派工项。
- 循环内无该 Agent 待派工项或任一放行轮清零 streak；冷却时刻不受清零影响。
- `start()`：打开存储后立即跑一轮，再每 `tickMs` 一轮（定时器 `unref`）；`runRound` 单轮互斥（并发调用复用同一 promise）；每 Agent 每轮至多派 1 项。
- 放行 → `awAgents.createConversation({ workspaceId, agentId })` → 存 `running`（记 `conversationId`、清 hold 字段）→ `subscribe` 监听 `turn-end` → `prompt`。
  - `turn-end` `status === "ok"` → `done`；否则（含 `cancelled`）→ `failed`，`error = 回合结束：<status>`。
  - `createConversation` / `subscribe` / `prompt` 失败 → `failed`；工作区已不存在 → `failed`。
- `cancelItem`：对 `pending` / `running` 有效（`cancelled` 幂等返回 ok，已结束项报 `工作项已结束`）；`running` 项同时调 `awAgents.cancel`。
- 宿主卸载 `dispose`：停定时器并释放全部订阅。

## HTTP 路由

在 `ctx.connection.fetch.register` 下注册，前缀 `/api/aw-dispatch/`，仅宿主 owner 可达；请求体须为 JSON 对象，坏请求 400，`notFound` 404，manager 未就绪 503。

| 方法 | 路由 | 请求 | 响应 |
| --- | --- | --- | --- |
| GET | `/items` | — | `{ items }` |
| POST | `/item/add` | `{ prompt, agentId, workspaceId, title? }` | `{ ok, item }` |
| POST | `/item/cancel` | `{ id }` | `{ ok }` |
| POST | `/run` | — | `{ ok, dispatched, held, failed, skipped }` 或 503 `{ ok:false, error }` |

## 工具

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `aw_dispatch_add` | `prompt`（必填）、`agentId`、`workspaceId`、`title?` | JSON `{ ok, item }` 或 `{ ok:false, error }` |
| `aw_dispatch_list` | — | 工作项 JSON 数组（含被挂起的 `pending`、`running` 的 `conversationId` 与已结束项） |
| `aw_dispatch_cancel` | `id` | JSON `{ ok }` 或 `{ ok:false, error }` |

## 持久化

存储域 `aw_dispatch`（`version: 1`、`layout: per-record`、`invalidRecords: backup-and-skip`），单表 `items`：

`{ id, title(1-200), prompt(1-20000), agentId, workspaceId, state: pending|running|done|failed|cancelled, holdReason?: cwd_session_active|dirty_worktree, heldAt?: ISO, conversationId?, error?(≤500), createdAt, updatedAt }`

写前纯校验记录形状（`put` 不校验，坏记录会让 `open` 整域失败）；全表读取 O(n)，无跨进程锁（同 `DSH_HOME` 多进程会撞号，与既有插件同限制）。

## 目录

| 路径 | 作用 |
| --- | --- |
| `src/index.js` | 插件模块：`name` / `inject` / `Config` / `apply`，组装配置、存储、manager、路由与工具 |
| `src/dsh-compat.js` | 唯一直接调用 DSH API 的文件：schemastery `Config`、zod 记录 schema 与 `defineDomain`、`ctx.connection.fetch.register`、`ctx.storageDomain.open`、`ctx.tools.register`、`ctx.get`、`ctx.effect` |
| `src/config.js` | 配置默认值（`DISPATCH_DEFAULTS`）与归一化 |
| `src/gates.js` | G1–G4 判定与机级活跃会话计数（纯） |
| `src/session-scan.js` | 会话目录同步扫描：`<root>/<dir>/<uuid>.jsonl` → `dir/filename` 的 mtime |
| `src/session-activity.js` | 双采样活跃判定：`cwdActive(cwd)` 与活跃会话 id 集合 |
| `src/worktree.js` | G3 脏工作区探测（`execFile` 跑 `git -C <cwd> status --porcelain`，带超时，PATH 补候选目录） |
| `src/backoff.js` | 按 Agent 的连续被挡计数与冷却 |
| `src/prompt.js` | 输入归一化（标题缺省取提示词首行 60 字符）、错误截断 500 |
| `src/store-records.js` | 记录常量（`ITEM_STATES` / `HOLD_REASONS` / 长度上限）与写前校验 |
| `src/store.js` | `items` 表读写包装 |
| `src/manager.js` | 运行时：派工轮、闸门执行、挂起/退避、建对话/订阅/发消息、取消、结算 |
| `src/manager-fixture.js` | manager 测试夹具：内存表与假 `awAgents` |
| `src/routes.js` | HTTP 路由处理：JSON 校验与状态码 |
| `src/*.test.js` | 纯模块单测（不 import `dsh-compat.js`、宿主包、`zod` 或 `child_process`） |

## 实测状态（隔离 `dsh web`）

`DSH_HOME=$(mktemp -d)` + `aw-web` profile（`--from-default-profile web`）：

- G3：临时工作区脏 → `held: 1`，项落 `holdReason: dirty_worktree`；
- G4：默认 `maxMachineSessions: 2` 时本机 3 个活跃会话 jsons 触发 `machine_limit`（软挡不落原因）；调高到 5 后放行；
- 放行：真实 Claude Code 经 `awAgents` 派发（继承 cc-switch env，模型名解析），工具卡 + 最终文本 + `turn-end ok` → 项 `done`；
- G2：同工作区先开 WorkBuddy 对话，再派 claude-code 项 → `held: 1`，`cwd_session_active`；
- 取消：运行中取消 → 项 `failed`，`回合结束：cancelled`；`/conversation/respond` 审批回复可通；
- WorkBuddy 在本机未登录账号，CLI 回 `Authentication required. Please use /login`（对话 `turn-end error`，项 `failed`）。

## 限制

- 无僵尸会话回收 / 重排、无批量投递语义；无跨进程锁；全表读取 O(n) 且每轮同步扫描会话目录；无独立 UI 页（入口是 HTTP 路由与工具）。
- 外部 Agent 会话不进宿主 session、不进 `aw_usage`、不经 `aw-plugin-audit` 审批门。

## 约束

- 直接调用 DSH API 的代码只允许出现在 `src/dsh-compat.*`，宿主升级只改那里。
- 跨插件依赖只经 `ctx.get("awAgents")` 的窄接口，不触碰 `aw-plugin-agents` 的 store / 驱动。
- 子进程由 `aw-plugin-agents` 拉起，本插件不直接 spawn。
