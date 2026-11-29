# src/adapters - 外部系统适配层

## 职责

把外部系统（飞书、GitHub、Teleport、嵌入服务）的协议与 SDK 关在这里，
对上只暴露**窄接口**。业务规则不在这一层判定——判定在 `src/domain/` 与
`src/session/`。

## 依赖方向

`src/server/` → `src/session/` → `src/adapters/`（实现会话层定义的端口）→
`src/store/`（读凭据）

- 适配器**实现**会话层/领域层给的窄接口（如 `ManagedFeishuConnector`、
  `FeishuIdentityResolver`），不反过来让会话层认识飞书 SDK。
- 适配器可以读 `src/store/`（凭据、绑定），但**不写业务状态**：
  写库走会话层或领域层的方法。
- 飞书 SDK 只出现在 `src/adapters/feishu/`。

## 当前模块

- `feishu/` - 飞书：长连接入站（`client.ts` / `inbound.ts`）、卡片与文本投递
  （`card.ts`）、投递身份池（`client-pool.ts`）、托管 Agent 的长连接
  （`agent-connection.ts`）、免登换 open_id（`oauth.ts`）、指令白名单
  （`command-handler.ts`）。
- `teleport/` - Teleport CE：工单签发与审计日志读取。
- `github/` - GitHub Webhook 验签。
- `embedding/` - 嵌入服务客户端（OpenAI 兼容）。

## 硬约束

- **密钥不落日志**：app secret、token 只在调用点与 `system_config` 之间流转。
- **外部输入边界校验**：飞书事件先过时间窗与幂等认领，再进业务判定。
- **投递身份按需解析**：取不到凭据时明确失败，不静默换成别的身份发出去
  （一个 bot 的名义不能替另一个 bot 说话）。
