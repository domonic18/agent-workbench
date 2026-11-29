# web/src/components/session - 会话屏前端

## 职责

控制台的人机交互面（arch/03 §4.11）：会话清单、会话流、过程行、状态行、
待批卡片、输入框、连接状态。

## 模块

| 文件 | 职责 |
|------|------|
| `protocol.ts` | **显示事实源**：AG-UI 帧 → 会话视图模型的纯归约（正文 / 过程行 / 用户消息 / 快照撤除 / 乐观消息） |
| `transport.ts` | 自写 **AG-UI over WebSocket**：连 `GET /api/sessions/:key/stream?after=<seq>`，按 `seq` 去重，断线退避重连 |
| `agent.ts` | 自写 `AbstractAgent` 子类：把事件流接进 assistant-ui 运行时（一轮 = 一条通道） |
| `runtime.tsx` | 运行时接线：拉历史 → 起 runtime → 接传输 → 暴露 `useSession()` 上下文 |
| `SessionThread.tsx` | 对话面：状态行 + 消息流 + 待批卡片 + 输入框 |

## 硬约束（实测，不是建议）

- **assistant-ui 的 runtime 只吃轮次级事件**（`RUN_STARTED` / `RUN_FINISHED`）。
  `@ag-ui/client` 的 `verifyEvents` 会在 `RUN_FINISHED` 时检查「还有没有未收尾的
  文本消息 / 工具调用」，有就整轮判错。上游的预览消息天然「开了不关」，
  直接喂给 runtime 会炸。**正文与过程行由 `protocol.ts` 自己归约**——
  assistant-ui 的消息层不认 user 角色、快照不删消息、拿不到原帧类型，
  本来就当不了显示事实源。
- **一轮 = 一条通道**：runtime 同一时刻只认一条通道；`RUN_FINISHED` 之后
  runtime **等这条通道结束**（drain）才允许下一轮。通道不收 → 待批应答与
  resume 全部阻塞。
- **通道的第一帧必须是 `RUN_STARTED`**：客户端校验「首个事件必须是
  RUN_STARTED」，因此通道先攒着、等 `RUN_STARTED` 到了再投。
- **残缺的一轮不能回放**：客户端校验「轮次未结束时不得再来 RUN_STARTED」，
  回放只有 `RUN_STARTED` 的残缺轮会把线上的下一轮真帧挡掉。回放只取**完整**的
  最后一轮（`RUN_STARTED` + `RUN_FINISHED`）。
- **历史回放只做一次**：回放会让通道以 `RUN_FINISHED` 收尾，runtime 随即
  重开通道；再回放又收尾——自转不止（React 会报「Maximum update depth
  exceeded」）。首条通道回放，后续只开空通道等线上的下一轮。
- **待批未处置时不开新轮**：runtime 会拒（`cannot start a new run while
  interrupts are pending`），开了也是白开。也正因如此，**待批挂起期间没有
  被动通道**——处置才不会被 drain 挡住。
- **待批对象不自造**：用 `useAgUiInterrupts` / `useAgUiSubmitInterruptResponses`；
  处置决定装在 `input.resume[].payload`，由 `agent.run()` 回注上游。
- **正文与过程行靠原帧类型分**：`rawEvent.type === "reply"` 才是正文，
  其余（`preview_start` / `update_message`）是过程行。
- **runtime / 事件解码 / WS 连接不出本目录**（arch/03 §6 纪律 7）：
  `pages/` 不出现 assistant-ui 类型。
- **样式只走项目 Tailwind v3 令牌**：不引 assistant-ui 自带主题，
  不产生第二套 token 体系。
