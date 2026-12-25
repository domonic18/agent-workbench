# collector - aw-node 执行面

## 职责

每台运行 Agent 的机器**只跑一个 `aw-node`**（launchd 常驻），承担三件事：

- **采集**：读本机 Claude Code 会话文件，增量推 `/api/ingest`（单向、事后观测通道）。
- **调度**：按控制台派工起一次性 `claude -p` 会话，过 G1–G4 闸门链。
- **会话宿主与镜像**：宿主形态（hosted）拉起后端 CLI 并归一化事件；镜像形态只读轮询本机
  cc-connect 与飞书群消息后推增量。

协议事实源：**docs/arch/04（aw-node 执行面）** 与 **docs/arch/08（人机会话总线，§12 镜像、§13 宿主）**。
本文只记工程约定，方案与裁决一律回写 arch。

## 当前模块

- `main.ts` / `cli.ts` / `daemon.ts` - 入口、命令与各周期（采集 / 心跳 / 发现 / 配置同步 / 派发 / 宿主 / 镜像）的装配。
- `scan.ts` / `tailer.ts` / `mapper.ts` / `state.ts` / `spool.ts` / `push.ts` - 采集链路：扫会话文件、
  断点续读、事件映射、状态与缓冲、推送。
- `attribution.ts` - 活引用归因注册表：aw-node 自起的会话 spawn 前预登记，否则采集侧按 04 §4 档 3 不推送。
- `dispatch*.ts` / `dispatch-gates.ts` / `dispatch-session.ts` - 派发链路：闸门、提示词、会话起停与状态上报。
- `session-mirror*.ts` / `session-inject.ts` / `feishu-*.ts` - 镜像形态：只读轮询本机 cc-connect 管理 API
  与飞书群消息、代发消息走 cc-connect webhook、附件下载。
- `agent-host/` - 宿主形态：`backend.ts`（适配器窄接口）、`claude-backend.ts` / `codex-backend.ts` /
  `acp-backend.ts`（各自协议见 `*-protocol.ts` / `*-events.ts`）、`acp-catalog.ts`（`session/list` 只读列举）、
  `registry.ts`（本机后端路径解析与启动器装配）、`host.ts`（会话实例表、交接与空闲回收）、`stdio.ts` / `text.ts` / `outbox.ts`。
- `agent-host-sync.ts` - 宿主同步轮次：拉 `/api/aw-node/host/pull` → 对齐实例 → 执行并回执 → 上报帧批、
  截断与原生会话目录回传。
- `config.ts` / `http.ts` / `log.ts` / `lock.ts` / `enroll.ts` / `launchd.ts` / `plist.ts` - 配置、控制台客户端、
  日志、单实例锁、接入与安装。

## 依赖方向

`collector/src` → `src/shared`（只引协议类型、错误码、常量，**不复制**）；不依赖 `src/server` / `src/session` 的实现。
产物：`pnpm --filter @aw/collector run build`（esbuild bundle 成 `dist/aw-node.cjs`）与 bun 编译的二进制。

## 硬约束（写进实现，不是建议）

### 采集

- **遥测必须有界**：断点按**文件物理路径**记（state v2），同一会话 uuid 的多份副本共用流 id
  `claude-session:<uuid>`，内容重叠由服务端按 (流, seq) 去重。**任何情况下不得因轮转/副本自造新流 id
  重推整个文件**（2026-11-14~17 事故：一周积 1.09 亿重复事件）。
- 采集只经 `/api/ingest` **单向推送**，控制台不反查执行机；推送失败进 spool 缓冲重试，不丢不重。

### 调度

- spawn 前过闸门链 G1–G4（同 Agent 已有会话在跑 / cwd 有活跃 Claude Code 会话在写（按会话文件 mtime
  双采样，不取 `streams.updatedAt`）/ cwd 工作区脏 / 全机活跃会话数达上限）。**挡下 ≠ 取消**：只挂起并
  播报一次，条件消失后下一轮自动放行。
- **自起的会话必须能被归因**：spawn 前预生成 session uuid（`claude --session-id`）并登记进活引用归因注册表。

### 宿主形态

- **后端标识与预设只在 `src/shared/hosted-backends.ts`**：内置 `claude` / `codex` + `acp:<preset>`；
  本机可用 `AW_HOST_CLAUDE` / `AW_HOST_CODEX` / `AW_HOST_ACP`（JSON 数组 `[{key,label?,command,args?}]`，
  格式非法直接报错）覆盖或扩展，只有解析到可执行路径的后端才可启动。
- **归一化到 `HostedEvent` 一套口径**（`src/shared/hosted-wire.ts`）：文本 / 推理增量、工具调用 start/args/end、
  工具结果、`approval_request`、`turn_outcome`；帧带 `run_id` / `reply_ctx` / 轮内递增 `seq`，原帧进 `raw`。
- **待批不默认放行**：后端权限请求挂起为 `approval_request`，等控制台的回注处置；未获明确批准不得应答 allow。
- **轮次无终态就宣判截断**：后端异常退出或注入失败时调 `/host/abort`，控制台不补 `RUN_FINISHED`。
- **交接只按控制台下发的 `backend_session_id`**：`ref` 变化且实例在跑时杀旧实例、截断在途轮，下轮按新 id 恢复；
  空串不算变化（不杀实例）。
- **目录列举只读**：按 `request_id` 起临时后端进程 `session/list`，不恢复、不改会话；上报失败按 `request_id`
  缓存重投，不重复列举。

### 凭据与公开仓库

- 后端 CLI 自己的凭据、cc-connect 配置里的飞书凭据**只在本机使用，永不上报控制台**。
- 测试用**假 CLI / 临时目录 / 假控制台客户端**，不写真实路径、域名、主机名与密钥；单元测试就近放在被测文件旁。
- 单文件不超过 350 行，超限即拆分；默认不写注释，只在「为什么」非显然时写一行。
