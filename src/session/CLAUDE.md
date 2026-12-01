# src/session - 人机会话总线

## 职责

- 控制台作为**人机会话总线**的服务端实现：与 cc-connect 之间的 CWIP 传输（`cwip/`）、
  AG-UI 事件契约与事件库（`bus/`）、双面扇出（`fanout/`，M3.13-4）、
  托管 Agent 的飞书入口（`feishu/`，M3.13-4b）、
  **非托管的飞书会话镜像**（`mirror/`，2026-12-01）、
  会话键映射（`keys/`）。
- 协议事实源：**docs/arch/08 人机会话总线设计**（钉 cc-connect commit `61a3391d`）。
  本文只记工程约定，方案与裁决一律回写 arch。

## 当前模块

- `cwip/` - cc-connect `cloud_web` 平台的网关侧：帧契约（`protocol.ts`）、
  纯函数编解码（`codec.ts`）、入站事件（`events.ts`）、网关状态机（`gateway.ts`）。
- `bus/` - AG-UI 事件总线：映射状态（`map-state.ts`）、映射（`map.ts`）、待批模型（`interrupts.ts`）、
  轮次归属（`run.ts`）、去重键（`frame-key.ts`）、订阅扇出（`subscribers.ts`）、总线（`service.ts`）、组帧契约（`wire.ts`）。
- `keys/` - 会话键（`{platform}:{scope}:{user_id}`）的构造与解析。
- `input/` - 输入路径：判定链 → 开轮 → 注入上游；待批处置 → resume → 回注。
  契约（窄接口 / 错误码 / 常量）在 `contracts.ts`，判定链本体在 `service.ts`。
  注入落点按会话形态分两路：托管走 CWIP 网关，镜像落 `session_injection`
  （由 aw-node 拉取后调本机 cc-connect webhook）。
- `fanout/` - 扇出：会话事件 → 飞书消息（`render.ts`）→ 既有发件箱（`feishu.ts`）。
- `feishu/` - 托管 Agent 的飞书入口：长连接对齐（`managed.ts`）、飞书消息与待批回调
  汇入会话输入的**同一条判定链**。飞书 SDK 在 `src/adapters/feishu/`，本层只认窄接口。
- `mirror/` - 飞书会话镜像（**非托管**形态）：轮次装配状态机（`assemble.ts`）、
  aw-node 上报的消费入口（`service.ts`）。aw-node 只读轮询本机 cc-connect 管理 API
  与飞书群消息后推增量，控制台不碰飞书凭据。

## 依赖方向

`src/server/` → `src/session/` → `src/store/` + `src/domain/`（只用密钥校验等既有能力）
+ `src/reliability/`（扇出投递走既有发件箱；它只依赖 store，无环）

- 本层是**传输适配**，允许用 `node:http` / `ws` 类型；**不得依赖 Fastify**
  （接线在 `src/server/session/`）。
- `cwip/` 只产出中立的入站事件，**不引入 AG-UI 类型**；AG-UI 映射在 `bus/`。
- 本层**不认识前端**：任何 assistant-ui / AG-UI 的类型不出现在这里。
  （`bus/` 用的是 **AG-UI 协议类型** `@ag-ui/core`，不是前端组件类型。）
- `input/` 只依赖 `SessionUpstream` **窄接口**（注入/回注/在线判定）与
  `SessionInputMirror` 窄接口（登记注入轮），不直接依赖 CWIP 网关与镜像服务——
  测试用假实现，网关与镜像服务满足接口即可。契约集中在 `input/contracts.ts`。

## 硬约束（写进实现，不是建议）

### CWIP 侧（`cwip/`）

- `register_ack` 必须是连接后的**第一条回帧**；否则上游 90s 读超时判连通性失败。
- 能力集**必须显式列出**（空数组在上游语义里等于「全都要」）：`text` / `buttons` /
  `preview` / `update_message` / `typing` / `delete_message`；`card` 与
  `reconstruct_reply` 不声明。
- `preview_ack` 必须在 **10s** 内回，否则上游降级为普通回复。
- `session_key` **原样透传**，网关不加工、不加前缀。
- 帧**没有类型标记**区分权限待批，只能靠按钮 `Data` 的 `perm:` 前缀判定。
- **每次注入都要自生成 `reply_ctx`**：上游不附时拿 `session_key` 顶替，
  同一会话多次注入就分不出是哪一次。

### 事件总线侧（`bus/`）

- **映射只认实际信号源**：wire 上没有的信号不写进映射（arch/08 §4.2）。
  映射是**纯函数**：入参状态 + 一个入站事件，出参新状态 + 事件列表。
- **一轮 = 一次注入**；轮次与上游帧靠 `reply_ctx` 对齐。
- **收尾信号只有两个**：`buttons` 带 `perm:` 前缀（interrupt 结局）与 `typing_stop`
  （success 结局）。`reply` **不是**收尾信号——长答复会被上游切成多个分片。
- **截断流不补终态**：上游断开且该轮没有终态时，不落 `RUN_FINISHED`。
- **消息必须先收尾再收轮**：AG-UI 客户端校验 `RUN_FINISHED` 时不得有未收尾的
  文本消息 / 工具调用 / **推理段**。预览（过程行）天然「开了不关」，映射层用
  `MapState.openReasoning` 记着还开着哪些，**撤预览时收掉该段的推理消息与推理跨度**
  （`REASONING_MESSAGE_END` + `REASONING_END`）、**收轮前把开着的逐个收掉**。
  少收一个，客户端整轮判错——前端表现为助手消息只剩一个空壳。
- **不落开了不收的工具调用**：上游给不出工具结果，`buttons` 的非权限分支只落
  `ACTIVITY_SNAPSHOT`。
- `RUN_STARTED` / `RUN_FINISHED` **必带 `threadId`**（= 会话流键）与 `runId`。
- 事件**一帧一个**，`seq` 放 `metadata.aw`（事件顶层是封闭对象，不能塞未知成员）；
  `rawEvent` 存原帧且**一份原帧只挂一个事件**。
- 落库顺序必须与上游帧顺序一致：总线内部串行化，不并发追加。
- 线程上有未决 interrupt 时，新一轮的 `resume[]` 必须**全部覆盖**，否则拒绝开轮。
- 镜像装配的写入口是**受控公开面** `appendFrames` / `closeRun`（去重键跳重）；
  除此之外不绕过总线直写事件表。

### 输入与扇出侧（`input/` / `fanout/`）

- **Web 不是后门**：Web 输入与飞书输入走**同一条判定链**（arch/08 §6.1 的八项）。
- **形态准入**：控制台输入要求 `mode === 'managed'` 或 `mirrorEnabled === true`；
  在线判定按形态分两路——托管看网关连接，镜像看 Agent 所在机器的 aw-node 心跳
  （`MACHINE_HEARTBEAT.timeoutMs`）。镜像形态不新建会话（会话由飞书侧自然产生）。
- **流键第一段恒为该 Agent 的平台实例名**（`agent_conversation.cc_platform_name`，缺省 `console`），
  且必须等于 cc-connect 里 cloud_web 平台实例的 `name`——不一致时上游按会话键反查平台会失败
  （定时消息发不出去）。**不是全局常量**：多 Agent 可各有一个平台实例名。
  镜像会话例外：流键就是 cc-connect 的飞书会话键本身（`feishu:<chatID>:<userID>`）。
- **注入的 `msg_id` 必须稳定**（上游据此去重）：用轮次 id，一轮一个。
- **答复沿用原轮的 `reply_ctx`**：上游按它把答复送回同一轮（§3.5 第 13 条）。
- **待批处置幂等**：同一 `interruptId` 只接受一次处置，重复调用返回既有结果。
- **审计就是事件流**：`RUN_STARTED.input` 回显输入，`metadata.aw` 带 `origin` / `actor`，不另建审计表。
- **扇出只投两种信号**：正文收尾与待批；预览过程行不进飞书（上游会撤预览再重发全文）。
- **正文与过程行靠原帧类型分**：`reply` 原帧才是正文，`preview_start` / `update_message` 是过程行；
  上游改写预览正文时会补 `TEXT_MESSAGE_END`，按事件类型判会把半截过程行投进飞书。
- **扇出失败不回滚事件**：进既有发件箱重试；幂等键 `session:{streamKey}:{seq}`。

### 托管入口侧（`feishu/`）

- **只有「已托管 + 有凭据」才建长连接**；凭据轮换要重连（旧的 secret 已作废），
  退出托管要断连——托管开关或凭据一变就重新对齐一次。
- **群里须 @ 到本 bot 才处理**（`@所有人` 也算）；**机器人发的消息不进会话**——
  Agent 之间在飞书里的往来不算人对 Agent 说话。
- **飞书消息与待批回调都走同一条判定链**：不在这里另写一套准入规则。
- **待批回调核归属**：卡片里的流键不属于该 Agent 时一律拒绝——
  一个 bot 的卡片不该动别人的会话。
- **卡片回调要回 toast**：不回的话飞书按钮一直停在加载态（与控制台自己那条长连接同口径）。
- **事件去重与控制台自己的飞书入口共用 `feishu_event` 表**，同一 event_id 只处理一次。
- **凭据只写不读**：密钥只在 `system_config`（动态键）与连接器之间流转，
  不进日志、不进 API 响应。

### 镜像侧（`mirror/`，非托管形态）

- **镜像帧没有 `rawEvent`**：没有 CWIP 原帧，扇出按原帧类型判定天然跳过，
  另有显式闸（`mirror_enabled` 的会话一律不扇出到飞书）双保险防回声。
- **整轮到达后一次落库**：开轮（user 条目）→ 收轮（assistant 条目 + 附件 + `RUN_FINISHED`）
  一次写齐，不做逐字流式；「轮次未结束不得再来 RUN_STARTED」由装配状态机保证。
- **控制台注入的轮只开一次**：判定链先 `beginInjectedTurn` 登记，装配器见到
  该 user 条目不再开轮，只等 assistant 条目续写。
- **附件晚到有宽限窗口**：assistant 条目到了而附件未到，等宽限（默认 8s）再收轮；
  超时才收。附件以 `ACTIVITY_SNAPSHOT`（`activityType='attachment'`）补在收轮前。
- **注入无答复按截断收口**：注入后超时（默认 60s）仍无 assistant 条目，
  `markTruncated` 收口（cc-connect 会话忙时 webhook 静默丢弃，这就是「无答复」）。
- **去重键 = 内容指纹**：文本按 `mirror:<流>:<角色>:<内容>:<时间戳>` 哈希、
  附件按 `mirror:att:<messageId>`——aw-node 丢游标全量重推也不会重复。
- **清单上报与对账回填**：aw-node 每轮对每个会话都上报（无增量也报清单，
  带 `history_count` = 上游窗口内 user/assistant 条数），首次见到即建绑定；
  控制台对账口径 = 无 `#` 后缀的 mirror 头键数 + 注入轮数（`countMirroredEntries`），
  缺头部 → 应答 `backfill` → aw-node 只重置历史游标（附件游标保留）→
  下轮整窗重推。**纯清单上报不触达 `updated_at`**（免得清单排序被顶乱）。
- **注入回显要跳过**：回填整窗重推会带回报了的历史里那条注入 user 条目，
  装配前按「同内容 + `origin='web'` 的 RUN_STARTED」跳过——不跳会重开一轮
  （同一提问出现两次）且对账永远短一笔（回填循环不断）。
- **控制台不碰飞书凭据**：飞书 app 凭据只在 aw-node 本机使用（读本机 cc-connect 配置），
  永不上报；控制台只收 aw-node 推来的增量。
- **富媒体字节**：aw-node 下载飞书资源（≤8MB）随上报带 base64，控制台落盘
  `workspace/session-attachments/` 并经 `/api/sessions/:key/attachments/:id` 代理。
