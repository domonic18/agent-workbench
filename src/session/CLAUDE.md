# src/session - 人机会话总线

## 职责

- 控制台作为**人机会话总线**的服务端实现：与 cc-connect 之间的 CWIP 传输（`cwip/`）、
  AG-UI 事件契约与事件库（`bus/`，M3.13-3）、双面扇出（`fanout/`，M3.13-4）、
  会话键映射（`keys/`）。
- 协议事实源：**docs/arch/08 人机会话总线设计**（钉 cc-connect commit `61a3391d`）。
  本文只记工程约定，方案与裁决一律回写 arch。

## 当前模块

- `cwip/` - cc-connect `cloud_web` 平台的网关侧：帧契约（`protocol.ts`）、
  纯函数编解码（`codec.ts`）、入站事件（`events.ts`）、网关状态机（`gateway.ts`）。

## 依赖方向

`src/server/` → `src/session/` → `src/store/` + `src/domain/`（只用密钥校验等既有能力）

- 本层是**传输适配**，允许用 `node:http` / `ws` 类型；**不得依赖 Fastify**
  （接线在 `src/server/session/cwip.ts`）。
- 本层**不引入 AG-UI 类型**：`cwip/` 只产出中立的入站事件，AG-UI 映射在 `bus/`（M3.13-3）。
- 本层**不认识前端**：任何 assistant-ui / AG-UI 的类型不出现在这里。

## 硬约束（写进实现，不是建议）

- `register_ack` 必须是连接后的**第一条回帧**；否则上游 90s 读超时判连通性失败。
- 能力集**必须显式列出**（空数组在上游语义里等于「全都要」）：`text` / `buttons` /
  `preview` / `update_message` / `typing` / `delete_message`；`card` 与
  `reconstruct_reply` 不声明。
- `preview_ack` 必须在 **10s** 内回，否则上游降级为普通回复。
- `session_key` **原样透传**，网关不加工、不加前缀。
- 帧**没有类型标记**区分权限待批，只能靠按钮 `Data` 的 `perm:` 前缀判定。
