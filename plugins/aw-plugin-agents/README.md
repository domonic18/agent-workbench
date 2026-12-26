# aw-plugin-agents

外部 Agent 宿主桥（阶段 4a）：把本机的 Claude Code、Codex、WorkBuddy 与通用 ACP CLI 桥接成宿主 HTTP/SSE 接口，配上 `aw-plugin-agents-ui` 的专用对话页即可在宿主 web 里选择 Agent、对话、审批、取消。每个对话按需拉起一个独立子进程，规范事件落 `aw_agents` 存储域；**不动宿主 agent-loop / AgentFactory**，外部 Agent 用量也不进 `aw_usage`。

兼容 DSH 插件 API（`apiVersion: v1alpha1`，钉 `dsh 0.3.0-rc.4`）；`inject: ["connection", "storageDomain"]`。

## 装载

```sh
sh scripts/dev-dsh.sh
```

在真实 profile 里用 `dsh plugin --profile <p> add -w link:<本目录>`。不注册工具、不改宿主审批门，独立于其它插件装载。

## Config

在 profile 的 `cordis.patch.yml` 里按行 id 覆盖（整段 `config` 重述）：

```yaml
- id: aw-plugin-agents
  config:
    agents:
      - id: my-workbuddy
        kind: workbuddy
        label: WorkBuddy (dev)
        command: node
        args: ["/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs"]
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `agents[].id` | 字符串，必填 | 覆盖内置项或新增自定义项的唯一 id |
| `agents[].kind` | `claude-code` \| `codex` \| `workbuddy` \| `acp`，必填 | 驱动协议族 |
| `agents[].label` | 字符串，可选 | 页面显示名，缺省用 `id` |
| `agents[].command` | 字符串，可选 | 可执行文件名或绝对路径，缺省按 kind 取 `claude` / `codex` / `node` |
| `agents[].args` | 字符串数组，可选 | 加在协议参数之前的额外参数 |

内置目录：

| id | kind | 启动命令 | 说明 |
| --- | --- | --- | --- |
| `claude-code` | `claude-code` | `claude` | 始终显示；`available` 取决于 PATH 中是否存在 |
| `codex` | `codex` | `codex` | 始终显示；未安装则 `available: false` |
| `workbuddy` | `workbuddy` | `node /Applications/WorkBuddy.app/.../codebuddy-lite-wb.mjs` | 始终显示；App 路径文件缺失则不可用 |
| `acp-gemini` | `acp` | `gemini --experimental-acp` | 预设，命令不存在时从目录隐藏 |
| `acp-opencode` | `acp` | `opencode acp` | 预设，命令不存在时从目录隐藏 |

用户自定义的 `acp` 项就是「自定义 ACP」：与预设走同一个 ACP 驱动，只是多了页面可见的目录项。**不提供 env 字段**——子进程原样继承宿主 `process.env` 与 `HOME`，cc-switch 对 `~/.claude/settings.json` 的代理配置因此自动生效；插件不读取也不改写 cc-switch 或任何 Agent 自己的配置。

## 驱动语义

| kind | 启动参数 | 续接 | 取消 | 审批 | 权限模式 |
| --- | --- | --- | --- | --- | --- |
| `claude-code` | `claude -p --verbose --input-format stream-json --output-format stream-json --include-partial-messages --permission-prompt-tool stdio [--model m] [--permission-mode p]` | 记录 `session_id`，下次拉起带 `--resume <id>`（须同 cwd） | 向 stdin 写 `control_request` `interrupt` | `control_request` `can_use_tool` → 审批卡（allow / deny） | `default` / `acceptEdits` / `plan` / `bypassPermissions` |
| `workbuddy` | `node <codebuddy-lite-wb.mjs> -p --verbose --input-format stream-json --output-format stream-json --include-partial-messages`（不带 `--permission-prompt-tool`） | 同 claude-stream 语义 | 同 claude-stream | 同 claude-stream（若 WorkBuddy 不发起 `can_use_tool` 则无审批卡，用权限模式预选） | 同 `claude-code` |
| `codex` | `codex app-server`，`initialize {capabilities:{experimentalApi:true}}` → `initialized` → `thread/start`/`thread/resume` → `turn/start` | 记录 `threadId`，下次 `thread/resume {threadId}` | `turn/interrupt {threadId}`（每回合最多一次） | 服务端请求 `item/commandExecution|fileChange|permissions/requestApproval` → 审批卡（accept / acceptForSession / decline / cancel）；`item/tool/requestUserInput` → 提问卡 | `read-only` → `approvalPolicy: never` + `sandbox: read-only`；`auto` → `on-request` + `workspace-write`；`full-access` → `never` + `danger-full-access` |
| `acp` | `initialize {protocolVersion:1, clientCapabilities:{fs:{readTextFile:false,writeTextFile:false}, terminal:false}}` → `session/new {cwd}` | 记录 `sessionId`，下次 `session/resume`，失败回退 `session/load` | `session/cancel` | `session/request_permission` → 审批卡（选项由 Agent 给出）；无选项自动 `cancelled` | `session/set_mode`（若会话配置了权限模式且 ACP 目录给出可选值） |

- 子进程 `spawn(command, args, { cwd: 工作区路径, env: process.env, stdio: ["pipe","pipe","pipe"] })`：**不拼 shell、不改写 env/HOME**。
- 每个对话最多一个子进程，首次发送消息时才拉起（建对话不 spawn）；宿主重启后对话仍在，下一次发送按续接参数重新拉起；续接失败落 `error` 条目提示新建对话。
- 非规范的 stderr 收尾截尾 4000 字符，进程异常退出/启动失败落 `error` 条目并以 `turn-end status: error` 收口；取消后 5 秒进程仍未响应则由管理器终止并记 `cancelled`。
- 坏 JSON 行、未知通知、未知服务端请求（回 `-32601`）一律不崩。

## HTTP 路由

全部在 `ctx.connection.fetch.register` 注册，路径以 `/api/aw-agents/` 开头，仅宿主 owner 可达；请求体为 JSON 对象，坏请求回 400，`notFound` 404，`conflict` 409。

| 方法 | 路由 | 请求 | 响应 |
| --- | --- | --- | --- |
| GET | `/catalog` | — | `{ agents }`（含 `available`、`permissionModes`） |
| GET | `/state` | — | `{ workspaces, conversations, agents, home }`，`home` 为首屏主目录列表 |
| POST | `/fs/list` | `{ path }` | `{ ok, path, parent?, dirs }`（只列子目录，最多 500 项） |
| POST | `/workspace/add` | `{ path }` | `{ ok, workspace, existing }`（须是已存在目录，按规范化路径幂等） |
| POST | `/workspace/remove` | `{ id }` | `{ ok }`，连带删除其下对话并杀进程 |
| GET | `/conversations?workspaceId=` | — | `{ conversations }`（`updatedAt` 降序） |
| POST | `/conversation/create` | `{ workspaceId, agentId, model?, permissionMode? }` | `{ ok, conversation }` |
| GET | `/conversation?conversationId=` | — | `{ conversation, events, timeline, lastSeq }` |
| POST | `/conversation/prompt` | `{ conversationId, text }` | `{ ok }` |
| POST | `/conversation/configure` | `{ conversationId, model?, permissionMode? }` | `{ ok, conversation }`（非运行中才可改；改后杀旧进程，下次发送按新参数拉起） |
| POST | `/conversation/cancel` | `{ conversationId }` | `{ ok }` |
| POST | `/conversation/respond` | `{ conversationId, requestId, decision }` | `{ ok }`（decision 按协议透传，如 `{ optionId }`、`{ answers }`） |
| POST | `/conversation/rename` | `{ conversationId, title }` | `{ ok, conversation }` |
| POST | `/conversation/delete` | `{ conversationId }` | `{ ok }` |
| GET | `/events?conversationId=&since=` | — | `text/event-stream`：先一帧 `snapshot`，再实时 `event` / `delta` / `status` / `notice`，15s 心跳 |

SSE 帧（`data: {json}\n\n`）：

- `{ kind: "snapshot", conversation, events, timeline, lastSeq }`——`since` 为数字时只回 `seq > since` 的事件；
- `{ kind: "event", seq, at, event }`——已落库的规范事件；
- `{ kind: "delta", itemId, field, delta }`——流式增量，**不落库**；与同对话的事件走同一条串行链，保证晚于其 `item-start` 到达；
- `{ kind: "status", conversation }`——对话状态/配置/会话引用变化；
- `{ kind: "notice", text }`——写入失败、进程被强杀等提示。

## 持久化

存储域 `aw_agents`（`version: 1`、`layout: per-record`、`invalidRecords: backup-and-skip`），三张表：

- `workspaces`：`{ id(sha256 规范化路径), path, name, addedAt }`；
- `conversations`：`{ id, workspaceId, agentId, kind, title, createdAt, updatedAt, status: idle|running|error, agentSessionRef?, model?, permissionMode?, resolvedModel? }`；
- `transcript`：键 `sha256("aw-agents\n" + conversationId + "\n" + seq)`，记录 `{ conversationId, seq, at, event }`，`event` 为规范事件（`user-message` / `turn-start` / `turn-end` / `item-start` / `item-update` / `item-final`）。

写前在纯代码里校验记录形状（`put` 不校验，而 `open` 遇坏记录会让整域失败）；每个对话的事件写入按进程内串行链保序，写失败广播 `notice` 不崩宿主；全表读取 O(n)，无跨进程锁（同 `DSH_HOME` 多进程会撞号，与既有插件同限制）。启动时把遗留 `running` 的对话修回 `idle`。

时间线与重载：流式 delta 只走 SSE 不落库；刷新页面后按已落库事件重建（未 final 的条目标为中断）。

## 对其它插件暴露的窄服务（阶段 5 起）

`apply` 里经 `ctx.provide("awAgents", …)`（`src/service.js`）提供，供其它插件用 `ctx.get("awAgents")` 按需读取；不暴露 store、驱动或进程内部对象，消费方插件加载顺序无关。

| 方法 | 返回 |
| --- | --- |
| `listWorkspaces()` | 工作区数组 |
| `listConversations(workspaceId?)` | 对话数组（传 `workspaceId` 则只该工作区） |
| `createConversation({ workspaceId, agentId, model?, permissionMode? })` | `{ ok, conversation }` 或 `{ ok:false, error }` |
| `prompt(conversationId, text)` | `{ ok }` 或 `{ ok:false, error }` |
| `cancel(conversationId)` | `{ ok }` 或 `{ ok:false, error }` |
| `snapshot(conversationId, since?)` | `{ conversation, events, timeline, lastSeq }` 或 `undefined` |
| `subscribe(conversationId, listener)` | `unsubscribe()`；每条事件/增量/状态/通知调用一次 `listener(payload)` |

每次调用会先 await 存储就绪；未就绪时 reject `aw-plugin-agents 存储未就绪`。当前消费方是 `plugins/aw-plugin-dispatch`。

## 限制（本阶段不做）

- 无 steer / 排队、无附件与图片、无斜杠命令面板、无逐对话终端；
- 外部 Agent 的用量不入 `aw_usage` 台账、不经过 `aw-plugin-audit` 审批门（审批卡即本页的审批面）；
- 实测状态（隔离 `dsh web`）：Claude Code 全链路可用——stream-json 流式文本与推理、工具卡、`can_use_tool` 审批卡、取消（`control_request` interrupt，工具进程被杀后落 `Exit code 137` 并回 `idle`）、宿主重启后 `--resume` 续接上下文、子进程继承 cc-switch 的 `~/.claude/settings.json` env；WorkBuddy 的 stream-json 握手与 `session_id` 可通，但未登录账号时 CLI 回 `Authentication required. Please use /login`（作为助手文本 + `turn-end error` 落库）；Codex 本机未安装（目录 `available: false`），驱动以协议夹具单测为准。

## 目录

| 路径 | 作用 |
| --- | --- |
| `src/index.js` | 插件模块：`name` / `inject` / `apply`，组装目录、存储、管理器与路由 |
| `src/dsh-compat.js` | 唯一直接调用 DSH API 的文件：schemastery `Config`、zod 记录 schema 与 `defineDomain`、`ctx.connection.fetch.register`、`ctx.storageDomain.open`、`ctx.effect` |
| `src/config.js` | 内置 Agent 目录、kind 与权限模式清单、归一化与查找 |
| `src/catalog.js` | 目录项构造与命令可用性探测 |
| `src/fs-list.js` | 只读目录浏览、文件/命令存在性探测、主目录 |
| `src/args.js` | 按 kind 组装子进程参数 |
| `src/line-buffer.js` | stdout 按行切分 |
| `src/driver.js` | 子进程生命周期：spawn、行分发、stderr 截尾、dispose 终止 |
| `src/protocol/*` | 三种协议的纯编解码：`claude-stream`（+ `claude-content`）、`codex-app-server`（+ `codex-helpers` / `codex-items`）、`acp`（+ `acp-content`）、`jsonrpc` |
| `src/conversation.js` | 规范事件 → 时间线投影 |
| `src/manager.js` | 运行时：会话→进程 Map、工作区/对话操作、prompt/cancel/respond、取消宽限 |
| `src/manager-input.js` | 模型名与权限模式校验、退出原因描述 |
| `src/manager-fixture.js` | 管理器测试夹具：内存表、假驱动与 `resolveAgent` |
| `src/event-log.js` | 事件串行落库、广播、seq 计数、元信息与回合收口的状态回写 |
| `src/store.js` | `workspaces`/`conversations`/`transcript` 三表读写与写前校验 |
| `src/store-records.js` | 记录形状校验、键生成、事件类型清单 |
| `src/routes.js` | HTTP 路由处理与 SSE 组装 |
| `src/service.js` | 对外窄服务 `awAgents`：委托 manager，每次调用 await 存储就绪 |
| `src/sse.js` | SSE 帧、snapshot 合并去重、心跳与中止清理 |
| `src/text.js` | 文本摘要/截断/首行 |
| `src/*.test.js` | 纯模块单测（不 import `dsh-compat.js`、宿主包、`zod` 或 `child_process`） |

## 约束

- 直接调用 DSH API 的代码只允许出现在 `src/dsh-compat.*`，宿主升级只改那里。
- 子进程原样继承宿主环境，不读取、不改写 cc-switch 与各 Agent 自身配置。
- 不在插件内改宿主 agent-loop / AgentFactory，不写宿主 session，不进 `aw_usage`。
- 对外只暴露 `awAgents` 窄服务（`ctx.provide`），不向其它插件泄漏 store / 驱动细节。
