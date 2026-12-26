# agent-workbench - Claude Code AI 上下文文件

## 1. 项目概览

- **愿景**: 把散落在飞书群、黑板表格、本地脚本里的多 Agent 协作，收进一个可看、可控、可计量的工作台——人能看清 Agent 在干什么，系统能拦住它不该干的事，账上能算清花了多少。
- **架构（2026-12-25 改判）**: 三段——**DSH 桌面端**（执行与 UI，宿主 `dsh 0.3.0-rc.4`）/ **我们的插件集**（`plugins/aw-plugin-*`，差异化能力）/ **自建中继**（账号 + 设备注册 + E2E 转发）。详见 [docs/arch/00-总体架构设计.md](docs/arch/00-总体架构设计.md)。
- **关键约束**:
  - 集成分支是 `develop`，各阶段短分支 PR 回 `develop`，**长期不合入 `main`**；`main` 冻结为维护模式（只修生产故障、不发新迁移）。回退锚点是 tag `pre-dsh-subtraction`，旧实现一律 `git show pre-dsh-subtraction:<path>` 取用，**不重新发明**。
  - **生产零改动**：不部署、不发迁移、不动容器与在跑的采集器；任何验证都在隔离环境里做。
  - **不 fork DSH 运行时、不 vendor 第三方运行时**（含 `ds-harness-remote`，其 patch 链带 react-native / werift）；dsh-Go 是 AGPL-3.0，只取机制与协议事实，不复制代码。
  - DSH 是 MIT、开发者预览（会 breaking change），`DeepSeek Harness` 是注册商标：包名 `aw-plugin-*`，不用其名称与 logo。
  - 宿主包（`@deepseek-ai/cordis`、`@deepseek-ai/dsh-tools` 等）在插件里只写 `peerDependencies`，由 DSH 运行时解析供给；根 `.npmrc` 关掉 `auto-install-peers`，避免仓库里出现第二套 cordis 实例。
  - `apiVersion v1alpha1` 是易变面：**对 DSH API 的直接调用只允许出现在 `plugins/*/src/dsh-compat.*`**；升级宿主是单独 PR + 装载冒烟。
  - **仓库是公开的**：文档与示例不写真实 IP、域名、主机名、端口与密钥；密钥只走 env，不入库、不进命令行与日志。
  - 自建中继（`relay/`）用 `ghcr.io/liguobao/ds-harness-remote/server` 镜像 + npm 插件 `ds-harness-remote`，两者与 `scripts/relay-smoke.ts` 的 `CLIENT_VERSION` **统一钉 `0.6.12`**，升级单独 PR + 冒烟；`relay/.env` 不入库；改 `relay/` 或 `scripts/relay-smoke.*` 须跑 `make relay-smoke`（需要 Docker，不在 `make check` 内）。
  - 审计与授权（阶段 2，`plugins/aw-plugin-audit`）：审批门**fail-closed（无审计不放行）**——审计写入失败或存储域未就绪一律拒绝；审计只落参数 sha256（`argsHash`，键序无关），**不落原文参数**；存储域 `aw_audit` 必须 `invalidRecords:'backup-and-skip'`（`put` 不校验，`open` 遇一条坏记录会让整个域打开失败，所以写前自校验记录形状）；`keys()` 无序、无跨进程锁（同 `DSH_HOME` 多进程会撞号），seq 按已有数值键最大值续号、进程内串行写。
  - 用量记账（阶段 3，`plugins/aw-plugin-usage`）：**fail-open**（记账不是授权）——`session/event` 监听器同步返回不抛、异步写失败只计 `stats.errors` 不阻断会话（`append` 永不 reject）；只记 `assistant/message` 与 `assistant/attempt`，四维 token 互斥（非缓存输入 / 输出 / 缓存读 / 缓存写，缓存缺省补 0，`totalTokens = 四维之和`），`reasoningTokens` 是 output 子集不另计；确定性键 `sha256("aw-usage\n"+sessionId+"\n"+seq)` 幂等重放；`<synthetic>` 不入账；无 usage 忽略、usage 非法记 `invalid` 不落库。存储域 `aw_usage` 同样 `invalidRecords:'backup-and-skip'` + 写前纯校验；写者进程内串行、`put` 成功才计 `stored`。**成本不落库**：宿主无价表，按插件 Config `pricing`（USD / 1M tokens，四条单价必需，按序首个命中）在查询时派生，无 route / 未命中的计入 `unpricedRequests` / `unpricedTokens`。只记插件装载后实时 `session/event`，**不回填**历史日志；无保留策略、报表全表扫描 O(n)。
  - 外部 Agent 本地客户端（阶段 4，`plugins/aw-plugin-agents` 宿主桥 + `plugins/aw-plugin-agents-ui` 客户端页）：**不动宿主 agent-loop / AgentFactory**，不写宿主 session，不进 `aw_usage`，不经 `aw-plugin-audit` 审批门（审批卡 / 提问卡在对话页）。`aw-plugin-agents` 只通过 `ctx.connection.fetch.register` 暴露 `/api/aw-agents/*`（含 `/events` SSE）并把规范事件落存储域 `aw_agents`（`per-record`、`backup-and-skip`、写前纯校验；delta 只走 SSE 不落库，且与事件同一条每对话串行链保序——`itemId` 跨回合复用，绕过链会乱序贴到旧条目）。**子进程 `spawn(command, args, {cwd, env: process.env})` 原样继承环境/HOME，不拼 shell、不改 env、不读不写 cc-switch**（cc-switch 对 `~/.claude/settings.json` 的代理配置因此生效）。每个对话最多一个子进程，首次发消息才拉起，删除 / 配置变更 / 宿主卸载 / 取消宽限到期即杀。`aw-plugin-agents-ui` 是 `dsh.client` 客户端插件：`exports["./client"]` 的单文件手写 lazy-CJS `client.js`（`window.__ModuleLoader__.load`，只 `require("react")`，不得 require `@deepseek-ai/dsh-client-ui-*`，`meta().stylesheets` 的 CSS 在顶层；侧栏 `sidebar.panellist` + keyed `main` 页）；不保存凭据、不注册路由 / 工具 / 不写存储域。验收用隔离 `DSH_HOME` + `--from-default-profile web` 建 `aw-web` profile，不碰 `~/.dsh` 与 `desktop` profile。
  - 派工与闸门（阶段 5，`plugins/aw-plugin-dispatch`）：跨插件接口只有 `aw-plugin-agents` 经 `ctx.provide("awAgents", …)` 暴露的窄服务（`listWorkspaces` / `listConversations` / `createConversation` / `prompt` / `cancel` / `snapshot` / `subscribe`，不暴露 store / 驱动），dispatch 每次 `ctx.get("awAgents")` 按需读取，缺服务时轮次 / 路由 / 工具返回明确错误，加载顺序无关。记录落存储域 `aw_dispatch`（`per-record`、`backup-and-skip`、写前纯校验，表 `items`）。闸门 G1→G2→G3→G4 串行短路：G1 同 Agent 运行中对话 → 跳过；G2 同工作区运行中对话或 cwd 会话文件 mtime 推进（`~/.claude/projects` 双采样，首轮按窗口兜底）→ 挂起 `cwd_session_active`；G3 `git status --porcelain` 非空 → 挂起 `dirty_worktree`，探测失败 WARN 放行；G4 机级活跃会话按 `agentSessionRef` 去重 ≥ `maxMachineSessions` → 软挡 `machine_limit`（不落原因）。挂起幂等；连续 `backoffRounds` 轮被挡冷却 `backoffMs`；每 `tickMs` 轮询 + 立即首轮、单轮互斥、每 Agent 每轮至多派 1 项；放行经 `awAgents` 建对话发消息，`turn-end` `ok` → `done`，否则 `failed`（`回合结束：<status>`）。入口 `/api/aw-dispatch/items|item/add|item/cancel|run` 与工具 `aw_dispatch_add` / `aw_dispatch_list` / `aw_dispatch_cancel`。限制：无僵尸回收 / 重排 / 批量投递、无跨进程锁、全表 O(n) 且每轮同步扫描会话目录、无独立 UI 页。

## 2. 工程结构

**⚠️ 执行任何任务前先读本文件；写插件前读 [docs/arch/01-插件开发约定.md](docs/arch/01-插件开发约定.md)。**

- `plugins/aw-plugin-*/` 插件：双清单（`package.json` 的 `dsh.bundle.patch` + 根 `dsh-plugin.json`）、`cordis.patch.yml`、`index.js`、`src/`（业务）、`src/dsh-compat.*`（唯一直接调 DSH API）、`locale/{en,zh}.json`、`README.md`。现有：`aw-plugin-hello`（骨架，`aw_hello` 工具）、`aw-plugin-audit`（审批门 `tools/pre-execute` + 审计持久化 `ctx.storageDomain` + `aw_audit_tail`）、`aw-plugin-usage`（监听 `session/event` 四维 token 台账 + 按 Config 价表派生成本 + `aw_usage_report` / `aw_usage_tail`）、`aw-plugin-agents`（外部 Agent 宿主桥：目录 / 三协议驱动 / 存储域 `aw_agents` / `/api/aw-agents/*` 路由与 SSE）、`aw-plugin-agents-ui`（客户端插件：`client.js` 单文件产物 + 侧栏「外部 Agent」专用对话页）、`aw-plugin-dispatch`（派工与闸门：G1–G4 闸门 / 挂起与退避 / 放行后经 `aw-agents` 对话执行；存储域 `aw_dispatch` + `/api/aw-dispatch/*` + 工具）
- `relay/` 自建中继部署脚手架：`compose.yaml`（镜像钉版本、白名单 env、命名卷 `relay-data` → `/data/state.json`、宿主绑定 `RELAY_BIND_HOST`/`RELAY_PORT`）、`.env.example`、`dsh-remote.patch.yml`（DSH overlay 示例：按 id 覆盖整段 `config`，须重述字段）、`README.md`（运行手册）
- `scripts/` 清单守卫 `check-plugin-manifest.ts`（+ 就近单测）、装载冒烟 `dev-dsh.sh`、中继冒烟 `relay-smoke.sh` + `relay-smoke.ts`（只用 Node 内置 fetch/crypto；凭据只走 env）、备份 `backup.sh`
- `docs/` 现行文档（`arch/00`、`arch/01-插件开发约定`、`adr/0001`）+ 旧中心化方案的历史记录；`docs/plan/` 是本机过渡性文档，不入库
- 工程入口：pnpm workspace（根包 + `plugins/*`）、TypeScript、ESLint、Vitest；命令统一走 `Makefile`，**`make check` 是唯一质量闸门**（typecheck + lint + test + 清单守卫 + DSH 装载冒烟，**不需要 PostgreSQL / Docker**）；自建中继另有 `make relay-up` / `relay-down` / `relay-logs` / `relay-smoke`（CI 有独立 `relay-smoke` job）。

## 3. 通用编码规范与 AI 指令

- 你最重要的工作是管理自己的上下文。规划变更前，务必先阅读相关文件。
- KISS、YAGNI、DRY；单文件不超过 350 行，超限即拆分（例外：客户端插件 `plugins/*/client.js` 是宿主 `dsh-client-modules` 要求的单文件产物，不受此限，保持精简即可）。
- 未经用户批准不要提交到 git。不要主动创建 *.md / README（计划里点名的文档除外）。
- 永远不要模拟、不要占位符、不要省略代码；对想法的好坏坦率诚实。
- 默认不写注释：只在 WHY 不显然时写一行（隐藏约束、易踩的坑、 surprising 行为）。
- 安全：外部输入边界校验；不引入命令注入、XSS、SQL 注入等 OWASP 风险。
- 插件约定（细则见 docs/arch/01-插件开发约定.md）：双清单一致、`exports` 导出 `.` / `./package.json` / `./locale/*.json`、中英文 locale 齐且中文覆盖英文字段、`engines.dsh` 与根一致、包名以 `aw-plugin-` 开头且不含 `deepseek`；**声明 `dsh.client` 必须有 `exports["./client"]` 且文件存在**（守卫会查），客户端插件不得 require 任何 `@deepseek-ai/dsh-client-ui-*`、不声明 `immediately`。
- 冒烟回路必须用**独立 `DSH_HOME`**（默认 `<repo>/.dsh-smoke`），**不碰本机 `~/.dsh`，也不用 `desktop` profile**；脚本自动发现全部 `plugins/aw-plugin-*` 逐一 `add -w link:`（幂等）；在 profile 里 `dsh plugin … add` **必须带 `-w`**（否则 pnpm 以 `ERR_PNPM_ADDING_TO_ROOT` 拒跑）；`--dump-config-schema` 在有 transform 回调时恒以 1 退出，**别拿它的退出码当判据**，要看条目 `status` 是否为 `error`。
- 自建中继：容器内 `DSH_SERVER_HOST` 保持镜像默认 `0.0.0.0:8080`（**不要**写成 `127.0.0.1`，否则端口映射不可达），宿主绑定只走 `RELAY_BIND_HOST`/`RELAY_PORT`；`DSH_SERVER_PUBLIC_URL` 须与浏览器 origin 一致；数据是单进程状态文件（卷 `/data`），升级前停服备份；`relay-smoke` 用临时 compose 项目名/端口/口令/卷，不碰 `relay/.env` 与本机已跑项目。
- 单元测试就近放在被测文件旁（`scripts/*.test.ts`、`plugins/*/src/**/*.test.js`）；插件单测**不得 import `src/dsh-compat.*` 或依赖宿主包/`zod` 的模块**（根 `node_modules` 没有它们），只测纯逻辑；测试不连数据库、不依赖网络。

### CodeReview（每轮迭代完成后必须执行）

除静态检查与单元测试外，每轮迭代收尾前按以下三维度 Review 并优化，问题清零后方可收尾：

1. **代码规范性**：目录组织、文件/类/函数命名、无硬编码、常量按分层统一管理
2. **代码封装性**：职责单一、模块边界清晰、不泄漏内部实现、重复逻辑合理收敛
3. **代码架构合理性**：依赖方向与分层符合 docs/arch/00 约定，无越层访问、无循环依赖

Review 中发现的规范缺口回写本文件（事故驱动沉淀）。

## 4. 任务完成后协议

1. 运行 `make check`（类型检查 + lint + 测试 + 清单守卫 + 装载冒烟）；改动 `relay/` 或 `scripts/relay-smoke.*` 时另跑 `make relay-smoke`
2. 每轮迭代完成后进行 CodeReview（按 §3），问题清零后收尾
3. 行为变更同步本文件与 docs 对应章节
4. 里程碑进展写入本机 `docs/plan/development-plan.md`（不入库）

# 重要指令提醒

按要求做；不多不少。
