# agent-workbench - Claude Code AI 上下文文件

## 1. 项目概览

- **愿景**: 把散落在飞书群、黑板表格、本地脚本里的多 Agent 协作，收进一个可看、可控、可计量的工作台——人能看清 Agent 在干什么，系统能拦住它不该干的事，账上能算清花了多少。
- **架构**: Node.js + TypeScript + PostgreSQL（同机 Docker Compose，`pg_trgm` + `pgvector`）；控制台容器内监听 `0.0.0.0:8787`、宿主机仅 `127.0.0.1:8787` 暴露（公网入口属部署环境，项目栈不含隧道）；五屏：总览 / 任务 / **会话** / 授权 / 知识（会话屏 `/sessions` 为唯一人机交互面，2026-11-29 新增），外加「接入」组两屏——协作接入（`/agent-access`：两种接入方式对照、接入参数、执行机面板（已上线机器、版本/可升级徽标、待登记项目一键登记，复用 `onboarding/OnlineMachines`——发现到但未注册的项目不再只藏在 `/setup`）、Agent 名册、轮换密钥、签发一次性接入令牌后**弹窗给出「接入包」**（控制台地址+令牌+三步命令一段文本，人整段粘给 Agent）、各客户端就绪配置片段——**明文版**（Claude Code / 通用 MCP / WorkBuddy）与 **env 版**（凭据写成 `${AW_AGENT_SECRET}`，给支持变量展开的客户端，配置文件可进仓库））与 Agent 手册（`/agent-guide`：A2A 协作规范正文、工作区提示词、`SKILL.md` 下载；页头提示 Agent 自己拉的是 `/api/agent-kit/guide` 接口而非网页）
- **关键约束**:
  - 产品形态是「控制台 + 飞书」双面并存（**2026-11-29 改判：控制台成为人机会话总线**）：控制台管状态与权力，**并承载与 Agent 的直接会话**（发消息、看执行过程、在流里批准/拒绝）；飞书仍是随手入口。**同一条会话在飞书与 Web 是两个面**：飞书发起时飞书回显、Web 同步出现同一执行过程；Web 发起时飞书同步出现。**对托管 Agent，控制台接管其飞书入口**（cc-connect 项目把 `platforms` 从 `feishu` 换成 `cloud_web` 指向控制台网关；控制台持有该 Agent 的飞书应用凭据，存 `system_config` 动态键、**只写不读**，会话回复由该 Agent 自己的 bot 投递）；**经典形态 Agent 的飞书链路完全不变**，托管按 Agent 逐个开关。**会话内容不经采集器上报**——控制台直接持有会话句柄并主动推送，采集器仍是事后观测通道，两条链路互不冒充。**一条会话只跑一次**，不得为补齐 Web 侧过程而并行重跑 Agent。**Web 不是后门**：Web 输入与飞书输入走同一条判定链。**不做通用 IM**：不接 20+ 渠道、不做长文协作编辑、不做跨组织账号。详见 docs/arch/08、docs/requirement/01 US-16
  - 事实源在控制台 PostgreSQL（work_item / work_trigger / worker_inbox / task / a2a_message / capability / agent_run）；WorkItem 的 Mandate 与 Task/Run 分离，Assignment/Input/Handback 不冒充 A2A；**不使用飞书黑板，不做投影**
  - 控制台容器内监听 `0.0.0.0:8787`，宿主机仅通过 `127.0.0.1:8787` 发布，不自己处理 TLS；提供 `/healthz`；**公网入口由部署环境自备**（2026-11-09 裁决：项目面向开源、不假设用户用 frp，compose 只起 console + postgres 两件套；当前实例经部署机上独立运维的 frpc + nginx 暴露，与仓库无关）
  - 会话 Cookie 的 `Secure` 标记**按请求逐次判断**（控制台自身走 http，一刀切加 `Secure` 会让明文链路的登录被浏览器拒收、静默失效）：`AW_TRUST_PROXY=1` 才采信可信代理（回环 / 私网网段）的 `X-Forwarded-Proto`；基础安全响应头（`nosniff` / `X-Frame-Options` / `Referrer-Policy` / `Permissions-Policy`）由应用统一下发，**HSTS 归 TLS 终结点**。公网入口的 nginx 已终止 TLS，但**尚未下发 `X-Forwarded-Proto`**，补上 `proxy_set_header X-Forwarded-Proto $scheme;` 后 `Secure` 自动生效（控制台侧不用再改）
  - **飞书免登复用 bot 指令白名单（2026-11-26 裁决）**：登录页探测 `GET /api/auth/feishu/status`，免登 `POST /api/auth/feishu/login`（code 换 open_id → 校验 `FEISHU_ALLOWED_OPEN_IDS` → 发会话，与口令登录同权）。**不建绑定表、不加迁移**——单管理员下「能对机器人下指令的飞书身份 = 可免登控制台的管理员」，信任域等同、白名单只进 env；免登失败一律回落口令表单，敏感操作（改口令等）仍走口令二次确认
  - **认证状态机与登录防弹跳（2026-12-25）**：认证真相只在 `web/src/stores/auth.ts`（`unknown / unauthenticated / authenticated` + 跃迁代次），路由层用 `RequireAuth` / `LoginRoute` 声明式裁决，登录/登出只改状态机不再命令式 `navigate`；启动探测恒 200 的 `GET /api/auth/session`（bootstrap mode 放行）。`api/client.ts` 只认当前代次的 401（旧代次与重复 401 忽略），401/403 不重试、认证跃迁清 QueryClient 缓存。飞书自动免登单飞 + 失败 30s 冷却（`sessionStorage`）+ 登出抑制（手动点击可重试），组件卸载不丢登录结果。SSE 失效按 scope 200ms 窗口合并，`onerror` 先清旧定时器，连续 3 次断流探测一次会话
  - **Teleport 占位（2026-11-09 裁决）**：暂不开工，优先优化 Agent 协作机制；原案的公网入口（`tp.example.com:8443 → 443` 独立 tcp，避开 frps HTTPS vhost 占用的 443）属部署环境细节，项目已不交付任何 frpc 配置
  - 跨机：每台运行 Agent 的机器只跑一个 `aw-node`（采集 + Claude Code 调度），launchd 常驻，采集模块只经 `/api/ingest` 单向推送；无 aw-node 的外部运行时（WorkBuddy/Codex/DeepSeek harness）拿 Agent Bearer 直接打 `/mcp`、用官方 automations 轮询，首版 Run/对话/Token 显示「未接入 / —」；**`agent.machine_id` 语义是「宿主机器」**（外部运行时可绑可解绑，只登记归属）；**有没有过程数据看两个条件：`runtime='claude_code'` 且 `machine_id` 非空**，不是单看机器绑定；Teleport node agent 装目标机
  - 授权：SSH / 数据库访问走 Teleport CE + tbot 的 15 分钟短时证书，不自研证书签发；身份按 Agent 建 bot、任务以 trait `aw_task_id` 携带，证书扩展用 `external.*` 插值（`internal.*` 不插值）；Teleport CE 为 AGPL-3.0，独立容器运行，只经 API 调用
  - **派发协调（2026-11-09 M3.10）**：唤醒不是「有活就起会话」。aw-node 在 spawn 前过闸门链 G1–G4——同一 Agent 已有会话在跑 / cwd 有活跃 Claude Code 会话在写（按会话文件 mtime 双采样判定，**不取 `streams.updatedAt`**，它每轮扫描必刷新恒为活跃）/ cwd 工作区脏 / 全机活跃会话数达上限（默认 2）。**挡下 ≠ 取消**：挂起只写 `worker_inbox.reason` 并在首跳向协作群播报一次，条件消失后下一轮自动放行；连续被挡达轮数退避 5min。派发交付按批次：单批 ≤8 件、同批单分支分 commit、**一个 PR（body 逐行 Fixes #N）**、单件修不了 handback 不卡整批。控制台后台作业 `src/server/jobs/zombie-reclaim.ts` 兜底：running 超 2h 转 blocked、无存活 task 的已 acked assignment 重置 pending 重排（同事项 ≤2 次，超限标 stalled 留人）、pending 超 24h 升级播报。**aw-node 自起的会话必须能被归因**——spawn 前预生成 session uuid（`claude --session-id`）并登记进采集器本地**活引用**归因注册表，否则按 04 §4 档 3 不推送，控制台侧 `agent_run` 零行（11-08 事故实测）。**派发链路自愈与可观测（2026-11-11 M3.12）**：cwd 每轮实时解析自 cc-connect 配置（不缓存）、受管 MCP 条目跟随 cwd 自迁移、派发挂起状态随心跳上报（总览徽标 + 协作群首跳播报）、探视连续 3 轮 401 判 auth_stale 自动清回执轮换重发（10min 冷却）、rotate 联动清 config_ack_at
  - **三平面**：展示面（浏览器 B/S，不做任何约束判定）/ 控制面（策略、判定、审计、确定性 Router）/ 执行面（每台机一个 `aw-node`）。控制台经同一 HTTP 服务提供远程 Streamable HTTP MCP，只含 `task / a2a / kb / work` 控制工具，以 Agent Bearer 鉴权并由服务端校验归属，**不引入 run_token**；**本机第三方 MCP、Claude Code 原生工具与终端直跑均不在项目管控边界内**（2026-11-03 裁决）；一期不做 OS 级沙箱、托盘与进程急停。**Agent 接入套件**（`src/mcp/agent-kit/`）：A2A 协作规范正文、工作区提示词与工具速查表由**同一套工具注册表**在服务端渲染（`GET /api/agent-kit/guide`、`/api/agent-kit/skill`，**控制台会话或 Agent Bearer 均可读**），另注册只读工具 `a2a_guide` 让 Agent 自助拉规范；改工具不用改规范
  - **遥测必须有界,采集端身份按物理文件**（2026-11-17 事故沉淀）：采集器断点按文件物理路径记（state v2）,同一会话 uuid 的多份副本（换工作区/跨目录续接/拷贝产生）共用流 id `claude-session:<uuid>`,内容重叠由服务端按 (流, seq) 去重;**任何情况下不得因轮转/副本自造新流 id 重推整个文件**——2026-11-14~17 曾因此一周积 1.09 亿重复事件、库膨胀至 124GB。服务端 `telemetry-retention` 作业滚动清理:timeline_event 按 `ingested_at` 保留 30 天,token_usage 明细 30 天聚合进 `token_usage_daily` 后删除,长期读口径走冷热视图 `token_usage_all`
  - **接入通道：REST 为主、MCP 可选**（2026-11-07 裁决）。协作不必先配 MCP：Bearer 直调的 REST 面已覆盖建任务、发消息、拉收件箱、回执，`kb_*` / `work_*` 无 REST 写面、只能走 MCP。人替 Agent 接入的完整路径：控制台签发**一次性接入令牌** → 只把令牌交给 Agent → Agent 自助兑换密钥（兑换才轮换旧密钥，签发不影响在跑的 Agent）→ 凭 Bearer 拉规范（`GET /api/agent-kit/guide`）与查可达目标（`GET /api/agent/peers`，白名单属发起方）→ 按规范委派；**人全程不改 Agent 客户端配置**。规范正文明确「不要用 IM 代替委派」：控制台只认 A2A 消息
  - 不重写 Agent 运行时（Claude Code / cc-connect 是资产）；Source Agent 只整理事实，业务路由只查 Thread owner 与 Git 版本化 RouteRule，未知或冲突交人，**一期不做在线 Slow Router**
  - 首个业务闭环使用真实 Bug：PR 关联且当前提交 CI 通过后进入待验收，**PR 合并（merged=true）即自动验收收口**（2026-11-09 裁决，不看 CI/attention/stage）；退回到同一 WorkItem 返工，人工兜底接受/退回经原 Bug 机器人 `work_decide`；A2A ACK 只代表上游 Task 验收，生产发布始终单独确认
  - **发布模型（2026-11-09 裁决，单栈一体）**：短期分支 + PR 合入 `main` 即自动发布——PR 三查（类型与 lint / 单元测试 / 迁移守卫 `scripts/check-migrations.ts`）全绿才可合并；合入后自托管 runner 构建并推送 TCR 不可变 tag（`main-<sha7>`，不推 latest），再部署到**专用部署目录**（仓库变量 `DEPLOY_PATH`，非 git 工作副本，compose 项目名 `agent-workbench` 延用旧栈数据卷）；部署唯一入口 `scripts/deploy.sh`（预检 → `.env` 轮转 → 换容器 → `.deploy-state` → 失败自动回滚 previous tag → 退出兜底镜像回收，保留最近 3 个 tag）。迁移 SQL 内嵌镜像、应用启动自跑（forward-only + checksum 锁），**回滚不回滚数据库**，新 DDL 必须旧代码可容忍；**已应用迁移文件连注释都不可改写**——生产 PG 经 `127.0.0.1:5433` 供本机开发/单测直连，工作树里的迁移可能在部署前就已打进生产库（2026-11-12 事故：0019 注释里里程碑号改名致 checksum 拒启、部署静默回滚，生产停旧版一整天）。部署失败的根因在回滚前转储的 console 日志里（deploy.sh rollback 会打最近 80 行），先看日志再猜。自托管 job（build/deploy/image-gc）**绝不跑 PR**。本地操作生产栈须 `make <target> DEPLOY_PATH=...`，**不要用仓库 compose 现场构建**（同项目名会把 CI 镜像换成本地构建）；详见 docs/deployment-runbook.md
  - **首次使用必须自动装配**：无凭据仅开放 bootstrap mode，以一次性 bootstrap token 设置管理员口令；`/setup` 四步引导 + enroll token + aw-node 上报 cc-connect 发现 + `POST /api/aw-node/config` 轮换签发 secret（ACK 前重试可轮换，ACK 后不明文返回）+ 默认 `bug_fix` + 分项预检。用户只做必要授权、一次安装执行和一次确认，不要求手工编辑 RouteRule、Mandate、plist 或数据库配置；预检失败不就绪且不创建空 Assignment

## 2. 项目结构

**⚠️ 执行任何任务前,先读本文件;涉及哪一层,再读 docs/ 对应 arch 文档(按需,勿全量加载)。**

- `src/` 服务端源码(server / application / domain / reliability / store / adapters / session / mcp / config / shared);技术选型定稿后各一级目录建专属 CLAUDE.md,在该目录工作前先读;`src/mcp/` 是控制台远程 MCP 协议层,判定仍取 `src/domain/capability/`，不含执行机 proxy;`src/session/` 是人机会话总线(CWIP 网关 / AG-UI 事件总线 / 双面扇出 / 托管飞书入口 / 会话键),见 docs/arch/08
- `web/` React SPA 源码(pages / components / api / stores / shared),产物 `dist/` 由后端同源托管
- `collector/` aw-node 采集模块源码；与调度模块共同构建每机单一 aw-node 产物，与 `src/shared` 共享协议类型
- `scripts/` 运维与工具脚本(备份等)
- `e2e/` 端到端与冒烟测试;单元测试就近放在被测文件旁,不另设顶层单测目录
- `docker/` 容器化(Dockerfile.console / docker-compose.yml 本地模板 / docker-compose.prod.yml 生产镜像化)
- `workspace/` 宿主机持久化数据（PostgreSQL 数据与备份、采集缓冲），gitignore 不入库；新基线从空库与空知识目录开始，旧 SQLite 与旧知识文件只归档、不导入

工程入口:pnpm workspace(根包 + `web/` + `collector/`)、TypeScript、ESLint、Vitest;命令统一走 `Makefile`,`make check` 是唯一质量闸门。
- 文档:requirement/(需求基准) arch/(终态方案) arch/diagrams/(架构图与流程图) plan/development-plan.md(状态真相源) + plan/tasks/(M0~M4 任务清单，含 M3.8/M3.9/M3.10/M3.12，只描述任务与依赖，不记进度) reference/(外部文档快照，不参与需求裁决)。**plan/ 只放计划安排**：方案与裁决回写 arch，图示回写 arch/diagrams。**plan/ 是过渡性文档，只留本机不入库**（2026-11-29 裁决，.gitignore 收口 docs/plan/）——终态结论必须落 arch/ 与 requirement/ 才算数

**共享边界**:`src/shared` 只放服务端与 aw-node 共用的协议类型、错误码、常量(web 以路径别名引用,不复制);`web/src/shared` 只放纯前端的展示映射与格式化。禁止两侧各维护一份业务枚举。

| 主题 | 文档 |
| ---- | ---- |
| 项目定位与范围 | docs/requirement/01 |
| 总体架构（部署 / 选型 / 目录 / 数据流） | docs/arch/00 |
| 后端服务（API / 远程控制类 MCP / A2A / 发件箱 / SSE / 确定性 Router） | docs/arch/01 |
| 数据服务（PostgreSQL 表设计 / 事件日志 / 迁移 / 备份） | docs/arch/02 |
| 前端（五屏 / 路由 / 实时订阅 / 移动适配 / 会话屏） | docs/arch/03 |
| aw-node 执行面（采集断点续读 / 推送 / 缓冲 / 调度 / 部署） | docs/arch/04 |
| 授权与闸门（能力模型 / Teleport / 审批 / 自有控制工具策略） | docs/arch/05 |
| 架构评审（历史缺口与裁决；旧方案可能已被新裁决 supersede） | docs/arch/06 |
| 工程目录与维护约定 | docs/arch/07 |
| **人机会话总线（经典/托管形态 / CWIP 网关 / AG-UI 事件契约 / 双面扇出）** | **docs/arch/08** |
| 架构图与流程图（自包含 HTML；用 archify skill 出图，交付物放此目录） | docs/arch/diagrams/ |
| 发布与回滚手册（流水线 / deploy.sh / 回滚 / 排障） | docs/deployment-runbook.md |
| 里程碑任务清单（开工前看对应 Mx；**本机文件，不入库**） | docs/plan/tasks/ |

## 3. 通用编码规范与 AI 指令

- 你最重要的工作是管理自己的上下文。规划变更前,务必先阅读相关文件。
- KISS、YAGNI、DRY;单文件不超过 350 行,超限即拆分。
- 未经用户批准不要提交到 git。不要主动创建 *.md/README。
- 永远不要模拟、不要占位符、不要省略代码;对想法的好坏坦率诚实。
- 安全:外部输入边界校验;**启动层密钥(POSTGRES_PASSWORD、FRP_AUTH_TOKEN、采集器 secret)仍仅存 env(.env 不入库)**;**控制台运行时凭据(飞书 app secret、嵌入 API key、GitHub webhook secret 等)入 `system_config`**(2026-11-26 裁决:库内明文、API 对密钥只写不读、日志不记值、备份含凭据属已知取舍)。Agent / 采集器密钥库中只存哈希,永不硬编码;日志记事件不记敏感值,**命令行参数与 shell history 同样不得出现明文密钥,部署示例一律用占位符并采用隐藏输入/stdin/env 注入**。**仓库是公开的**:文档与示例不写真实 IP、域名、主机名、SSH 路径与内网端口,真实值只放 gitignored 的 `docs/plan/*.local.md`。
- e2e/联测脚本:无 body 的 POST 不要带 `content-type: application/json`——Fastify 以 400 拒空 body,失败响应形状错位会伪装成下游故障(s9 曾把坏 Bearer 掩护成假 401);依赖响应字段前先断言 HTTP 状态码。**联测脚本自建的 Agent 必须跑完即删**(用 `e2e/lib/cleanup.mjs`),否则库里攒测试垃圾淹没总览与路由注册表。
- **单元测试库会残留**:每个测试文件自建 `aw_test_*` 随机库,正常由 `createTestDatabase` 的 close() 销毁;文件中途失败或 worker 被回收时删不掉,残留越积越多会把 PG 目录撑大、`CREATE DATABASE` 变慢、跑批超时——2026-11-09 曾积到 3405 个残留库,`make check` 直接假红。`vitest.config.ts` 的 globalSetup（`src/store/test-db-gc.ts`）每跑批前回收**早于 1 小时**的残留库;看到 `[test-db-gc] 回收陈旧测试库 N 个` 是正常自愈,不必手工处理。
- 前端:样式统一走 **Tailwind CSS v3**(2026-11-26 裁决,CSS Modules 已清零):设计令牌仍是 `web/src/global.css` 的 CSS 变量,经 `web/tailwind.config.ts` 映射成工具类;类拼接用 `web/src/lib/utils.ts` 的 `cn()`;跨组件复用的样式常量收敛成 TS 模块(如 `task/shared.ts`、`markdown/markdown.ts`)。不写死颜色/间距/字号,不在组件里新造按钮与表格 class;基元不得 import `api/` 层。详见 docs/arch/03 §10。
- 会话屏(2026-11-29):用 `@assistant-ui/react` 的**无样式原语**,皮肤用本项目 Tailwind v3 令牌自绘,**不引其自带主题、不产生第二套 token 体系**;assistant-ui 的 runtime adapter / AG-UI 事件解码 / WS 连接**只允许出现在 `web/src/components/session/`**,`pages/` 不出现 assistant-ui 类型。传输自写 **AG-UI over WebSocket**(官方 `@ag-ui/client` 只有 SSE、无续传),runtime 用 `useAgUiRuntime` + **自写 `AbstractAgent` 子类**(`AbstractAgent` 只有一个抽象方法 `run(input): Observable<BaseEvent>`,是官方支持的扩展点)。**待批按 AG-UI interrupt / resume 建模**(用 `useAgUiInterrupts` / `useAgUiSubmitInterruptResponses`,不自造待批对象)。传输绑定契约:**一帧一个 AG-UI 事件对象**、续传游标 `seq` 放事件 `metadata`、原始 CWIP 帧放 `rawEvent`、**断流不补终态**(见 docs/arch/03 §4.11、docs/arch/08 §4.5)。**运行时吃全量事件**(2026-11-30 改):客户端校验 `RUN_FINISHED` 时不得有未收尾的文本消息/工具调用/**推理段**,故服务端把契约补齐(过程行走 `REASONING_*`、收轮前收掉开着的段),客户端再把全量帧交给运行时归约——过程行落成助手消息里的推理段,正文落成正文,同属一条消息;**运行时不认 user 角色的历史**(事件解析丢掉 `RUN_STARTED` 的 `input`),故历史里的用户消息由 `components/session/history.ts` 转成线程消息导入;**一轮 = 一条通道 = 一个 run**,通道不收则 drain 不关、待批应答与 resume 全被阻塞;**run 在该轮的帧到达时才开**(2026-11-30 真机实测:页面加载时就开空通道挂着,那条 run 的线程头停在旧处,Web 本地追加的用户消息落在它后面,答复就排到用户消息前面去了——故一轮一个 run,空通道立刻收掉,攒着的帧按轮切分);**开轮要等宏任务**(运行时事件异步落账,微任务里开轮会被中止上一轮,助手消息只剩空壳);**历史回放只做一次且只回放完整的一轮**(回放会让通道收尾,再回放即自转;残缺轮整段导入成消息,否则客户端会拒掉线上的下一轮真帧)(见 `web/src/components/session/CLAUDE.md`)。
- **会话层的保真上限按上游实际能力写**(2026-11-29 复核):托管通道用 cc-connect `cloud_web` 平台,**该平台没有富卡片**——工具与思考是**过程文本行**,不承诺结构化工具调用卡、token 级逐字增量与入参原文展开;结构化信号走上游 PR 路径(复用其既有 `BuildProgressCardPayloadV2` 载荷机制),网关解码器两态兼容,落地后前端不改即升级。**协议事实源钉上游 commit**(该平台在上游 CHANGELOG 仍属 Unreleased),升级 cc-connect 必须重新核对 arch/08 §3 的事实表。
- 状态只更新 plan/development-plan.md,不回填过程。

### CodeReview(每轮迭代完成后必须执行)

除静态检查与单元测试外,每轮迭代收尾前按以下三维度 Review 并优化,问题清零后方可收尾:

1. **代码规范性**:目录组织、文件/类/函数命名、无硬编码、常量按分层统一管理
2. **代码封装性**:职责单一、模块边界清晰、不泄漏内部实现、重复逻辑合理收敛
3. **代码架构合理性**:依赖方向与分层符合 docs/arch/00 约定,无越层访问、无循环依赖

Review 中发现的规范缺口回写对应 CLAUDE.md(事故驱动沉淀)。

## 4. 任务完成后协议

1. 运行 `make check`(类型检查 + lint + 测试)
2. 每轮迭代完成后进行 CodeReview(按 §3 CodeReview 规范),问题清零后收尾
3. 行为变更同步 CLAUDE.md / docs 对应章节
4. 里程碑进展写入 docs/plan/development-plan.md

# 重要指令提醒

按要求做;不多不少。
