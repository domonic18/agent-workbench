# web/src/components/session - 会话屏前端

## 职责

控制台的人机交互面（arch/03 §4.11）：会话清单、会话流、过程行、状态行、
待批卡片、输入框、连接状态。

## 模块

| 文件 | 职责 |
|------|------|
| `protocol.ts` | **帧契约**：一帧一个 AG-UI 事件对象（arch/08 §4.5），只放帧的形状与读法 |
| `history.ts` | **历史归约**：AG-UI 帧 → assistant-ui 的线程消息（导入用），并圈出该回放的最后一轮 |
| `transport.ts` | 自写 **AG-UI over WebSocket**：连 `GET /api/sessions/:key/stream?after=<seq>`，按 `seq` 去重，断线退避重连 |
| `agent.ts` | 自写 `AbstractAgent` 子类：把事件流接进 assistant-ui 运行时（一轮 = 一条通道 = 一个 run） |
| `runtime.tsx` | 运行时接线：拉历史 → 起 runtime → 接传输 → 暴露 `useSession()` 上下文 |
| `SessionThread.tsx` | 对话面：状态行 + 消息流 + 待批卡片 + 输入框（assistant-ui 无样式原语 + 本项目皮肤） |
| `testkit.tsx` | 测试共用夹具（假 WebSocket、历史事件、渲染容器） |

## 硬约束（实测，不是建议）

- **运行时吃全量帧**：过程行走 `REASONING_*`、正文走 `TEXT_MESSAGE_*`，
  两者一起交给运行时归约——**过程行落成助手消息里的推理段，正文落成正文，
  同属一条消息**，过程行因此可折叠。这条的前提是**服务端守 AG-UI 契约**：
  推理段的外层跨度与内层消息都要收尾（`REASONING_END` +
  `REASONING_MESSAGE_END`），收轮前把还开着的段逐个收掉。少收一个，
  客户端校验整轮判错（`Cannot send 'RUN_FINISHED' while reasoning spans
  are still active`），表现是助手消息只剩一个空壳。
- **运行时不认 user 角色的历史**：它的事件解析丢掉 `RUN_STARTED` 的 `input`。
  所以历史里的用户消息由 `history.ts` 转成线程消息导入，本轮发送的消息在
  `runtime.tsx` 里本地追加（`thread.append`）。
- **历史自己归约，规则与运行时一致**：正文消息 id 变了就另起一条消息，
  紧跟其前的推理段跟过去（AG-UI 的 run-aggregator 语义）。否则刷新前后的
  消息形状会不一致。
- **一轮 = 一条通道 = 一个 run**：runtime 同一时刻只认一条通道；`RUN_FINISHED` 之后
  runtime **等这条通道结束**（drain）才允许下一轮。通道不收 → 待批应答与
  resume 全部阻塞。
- **run 在该轮的帧到达时才开（2026-11-30 真机实测）**：runtime 开 run 的那一刻
  记下当时的**线程头**，该轮的助手消息挂在它下面。故**不能**在页面加载时就开
  一条空通道挂着——那条 run 的线程头停在旧处，Web 本地追加的用户消息落在它
  后面，答复就排到用户消息**前面**去了（实测复现）。正解是**一轮一个 run**：
  帧到了先攒着并请运行时开轮（`onNeedRun`），此时线程头已是那条用户消息。
  连带两条：**空通道立刻收掉**（没有帧可接就别占着 run）、**攒着的帧按轮切分**
  （一条通道只接一轮，到 `RUN_FINISHED` 为止，下一轮另开）。
- **开轮要等宏任务**：运行时的事件是**异步落账**的（一条事件一个微任务）。
  帧到了若当场开轮，运行时会认为上一轮还在跑（`supersedeActiveRun`）并中止
  它——**后续事件全丢，助手消息只剩空壳**（状态 `incomplete/cancelled`）。
  故开轮推到 `setTimeout(0)`。
- **通道的第一帧必须是 `RUN_STARTED`**：客户端校验「首个事件必须是
  RUN_STARTED」，因此通道先攒着、等 `RUN_STARTED` 到了再投。
- **残缺的一轮不参与回放**：客户端校验「轮次未结束时不得再来 RUN_STARTED」，
  回放只有 `RUN_STARTED` 的残缺轮会把线上的下一轮真帧挡掉。回放只取**完整**的
  最后一轮（`RUN_STARTED` + `RUN_FINISHED`）；残缺的一轮整段导入成消息。
- **历史回放只做一次**：回放会让通道以 `RUN_FINISHED` 收尾；再回放又收尾——
  自转不止（React 会报「Maximum update depth exceeded」）。首条通道回放，
  后续只接攒着的那一轮。
- **待批未处置时不开新轮**：runtime 会拒（`cannot start a new run while
  interrupts are pending`），开了也是白开。也正因如此，**待批挂起期间没有
  被动通道**——处置才不会被 drain 挡住。
- **待批对象不自造**：用 `useAgUiInterrupts` / `useAgUiSubmitInterruptResponses`；
  处置决定装在 `input.resume[].payload`，由 `agent.run()` 回注上游。
- **输入框自绘**：assistant-ui 的 composer 会经 `agent.run()` 起轮，绕过控制台的
  判定链（arch/08 §6.1「Web 不是后门」）。所以发送走控制台自己的接口，
  **本地追加用户消息后再请求上游**（追加要等它落进线程：答复的父节点是开轮
  那一刻的线程头，追加没落进去答复就排到前面去了）。上一轮还在跑时输入框禁用
  ——两轮并发会把帧交错，客户端校验直接判错。
- **runtime / 事件解码 / WS 连接不出本目录**（arch/03 §6 纪律 7）：
  `pages/` 不出现 assistant-ui 类型。
- **样式只走项目 Tailwind v3 令牌**：不引 assistant-ui 自带主题，
  不产生第二套 token 体系。

## 镜像会话（非托管形态，2026-12-01）

- **镜像帧与托管帧同构**：同一套 AG-UI 契约（`TEXT_MESSAGE_*` + 附件
  `ACTIVITY_SNAPSHOT`），传输 / 运行时 / 历史归约**不区分形态**——服务端装配时
  已把两态折成同一帧形。差别只有两个：镜像帧没有 `rawEvent`、镜像轮没有
  过程行（`REASONING_*`）与待批 interrupt。
- **附件渲染按 data part 名认**：`ACTIVITY_SNAPSHOT`（`activityType='attachment'`）
  在历史归约与运行时里都映射成 `agui-activity/attachment` data part，
  `SessionThread.tsx` 按名注册渲染器：image → 可点开原图的 `<img>`，
  其余 → 文件卡片（图标 + 文件名 + 大小 + 下载）。附件 URL 是控制台代理
  `/api/sessions/:key/attachments/:id`，不走飞书原始地址。
- **镜像态识别只看 `session.surface === 'mirror'`**（服务端按 `agent_conversation`
  形态推导，随会话清单与详情下发）：状态行加「镜像会话」徽标，提示「权限待批请在
  飞书里处理」；待批卡片逻辑不动（镜像会话没有 interrupt，自然不出现）。飞书起源
  的托管 / 宿主会话不是镜像（`surface` 为 `managed` / `hosted`），照常显示待批
  卡片、可两面批同一条待批。
- **镜像会话不新建**：会话由飞书侧自然产生，清单页只在发现后可发言；
  输入框照用（判定链在服务端），答复要等轮询带回（无逐字流式，整轮一次出现）。
