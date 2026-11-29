# src/session - 人机会话总线

## 职责

- 控制台作为**人机会话总线**的服务端实现：与 cc-connect 之间的 CWIP 传输（`cwip/`）、
  AG-UI 事件契约与事件库（`bus/`）、双面扇出（`fanout/`，M3.13-4）、
  会话键映射（`keys/`）。
- 协议事实源：**docs/arch/08 人机会话总线设计**（钉 cc-connect commit `61a3391d`）。
  本文只记工程约定，方案与裁决一律回写 arch。

## 当前模块

- `cwip/` - cc-connect `cloud_web` 平台的网关侧：帧契约（`protocol.ts`）、
  纯函数编解码（`codec.ts`）、入站事件（`events.ts`）、网关状态机（`gateway.ts`）。
- `bus/` - AG-UI 事件总线：映射（`map.ts`）、待批模型（`interrupts.ts`）、
  总线（`service.ts`）、组帧契约（`wire.ts`）。

## 依赖方向

`src/server/` → `src/session/` → `src/store/` + `src/domain/`（只用密钥校验等既有能力）

- 本层是**传输适配**，允许用 `node:http` / `ws` 类型；**不得依赖 Fastify**
  （接线在 `src/server/session/`）。
- `cwip/` 只产出中立的入站事件，**不引入 AG-UI 类型**；AG-UI 映射在 `bus/`。
- 本层**不认识前端**：任何 assistant-ui / AG-UI 的类型不出现在这里。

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
- `RUN_STARTED` / `RUN_FINISHED` **必带 `threadId`**（= 会话流键）与 `runId`。
- 事件**一帧一个**，`seq` 放 `metadata.aw`（事件顶层是封闭对象，不能塞未知成员）；
  `rawEvent` 存原帧且**一份原帧只挂一个事件**。
- 落库顺序必须与上游帧顺序一致：总线内部串行化，不并发追加。
- 线程上有未决 interrupt 时，新一轮的 `resume[]` 必须**全部覆盖**，否则拒绝开轮。
