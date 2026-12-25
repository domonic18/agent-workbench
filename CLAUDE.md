# agent-workbench - Claude Code AI 上下文文件

## 1. 项目概览

- **愿景**: 把散落在飞书群、黑板表格、本地脚本里的多 Agent 协作，收进一个可看、可控、可计量的工作台——人能看清 Agent 在干什么，系统能拦住它不该干的事，账上能算清花了多少。
- **架构（2026-12-25 改判）**: 三段——**DSH 桌面端**（执行与 UI，宿主 `dsh 0.3.0-rc.4`）/ **我们的插件集**（`plugins/aw-plugin-*`，差异化能力）/ **自建中继**（账号 + 设备注册 + E2E 转发）。详见 [docs/arch/00-总体架构设计.md](docs/arch/00-总体架构设计.md)。
- **关键约束**:
  - 本分支 `feat/dsh-plugin-framework` **长期不合入 `main`**；`main` 冻结为维护模式（只修生产故障、不发新迁移）。回退锚点是 tag `pre-dsh-subtraction`，旧实现一律 `git show pre-dsh-subtraction:<path>` 取用，**不重新发明**。
  - **生产零改动**：不部署、不发迁移、不动容器与在跑的采集器；本轮任何验证都在隔离环境里做。
  - **不 fork DSH 运行时、不 vendor 第三方运行时**（含 `ds-harness-remote`，其 patch 链带 react-native / werift）；dsh-Go 是 AGPL-3.0，只取机制与协议事实，不复制代码。
  - DSH 是 MIT、开发者预览（会 breaking change），`DeepSeek Harness` 是注册商标：包名 `aw-plugin-*`，不用其名称与 logo。
  - 宿主包（`@deepseek-ai/cordis`、`@deepseek-ai/dsh-tools` 等）在插件里只写 `peerDependencies`，由 DSH 运行时解析供给；根 `.npmrc` 关掉 `auto-install-peers`，避免仓库里出现第二套 cordis 实例。
  - `apiVersion v1alpha1` 是易变面：**对 DSH API 的直接调用只允许出现在 `plugins/*/src/dsh-compat.*`**；升级宿主是单独 PR + 装载冒烟。
  - **仓库是公开的**：文档与示例不写真实 IP、域名、主机名、端口与密钥；密钥只走 env，不入库、不进命令行与日志。

## 2. 工程结构

**⚠️ 执行任何任务前先读本文件；写插件前读 [docs/arch/01-插件开发约定.md](docs/arch/01-插件开发约定.md)。**

- `plugins/aw-plugin-*/` 插件：双清单（`package.json` 的 `dsh.bundle.patch` + 根 `dsh-plugin.json`）、`cordis.patch.yml`、`index.js`、`src/`（业务）、`src/dsh-compat.*`（唯一直接调 DSH API）、`locale/{en,zh}.json`、`README.md`
- `scripts/` 清单守卫 `check-plugin-manifest.ts`（+ 就近单测）、装载冒烟 `dev-dsh.sh`、备份 `backup.sh`
- `docs/` 现行文档（`arch/00`、`arch/01-插件开发约定`、`adr/0001`）+ 旧中心化方案的历史记录；`docs/plan/` 是本机过渡性文档，不入库
- 工程入口：pnpm workspace（根包 + `plugins/*`）、TypeScript、ESLint、Vitest；命令统一走 `Makefile`，**`make check` 是唯一质量闸门**（typecheck + lint + test + 清单守卫 + DSH 装载冒烟，**不需要 PostgreSQL**）

## 3. 通用编码规范与 AI 指令

- 你最重要的工作是管理自己的上下文。规划变更前，务必先阅读相关文件。
- KISS、YAGNI、DRY；单文件不超过 350 行，超限即拆分。
- 未经用户批准不要提交到 git。不要主动创建 *.md / README（计划里点名的文档除外）。
- 永远不要模拟、不要占位符、不要省略代码；对想法的好坏坦率诚实。
- 默认不写注释：只在 WHY 不显然时写一行（隐藏约束、易踩的坑、 surprising 行为）。
- 安全：外部输入边界校验；不引入命令注入、XSS、SQL 注入等 OWASP 风险。
- 插件约定（细则见 docs/arch/01-插件开发约定.md）：双清单一致、`exports` 导出 `.` / `./package.json` / `./locale/*.json`、中英文 locale 齐且中文覆盖英文字段、`engines.dsh` 与根一致、包名以 `aw-plugin-` 开头且不含 `deepseek`；**声明 `dsh.client` 却无 `./client` 产物会被守卫判失败**（本轮不做 client 半边）。
- 冒烟回路必须用**独立 `DSH_HOME`**（默认 `<repo>/.dsh-smoke`），**不碰本机 `~/.dsh`，也不用 `desktop` profile**；在 profile 里 `dsh plugin … add` **必须带 `-w`**（否则 pnpm 以 `ERR_PNPM_ADDING_TO_ROOT` 拒跑）；`--dump-config-schema` 在有 transform 回调时恒以 1 退出，**别拿它的退出码当判据**，要看条目 `status` 是否为 `error`。
- 单元测试就近放在被测文件旁；测试不连数据库、不依赖网络。

### CodeReview（每轮迭代完成后必须执行）

除静态检查与单元测试外，每轮迭代收尾前按以下三维度 Review 并优化，问题清零后方可收尾：

1. **代码规范性**：目录组织、文件/类/函数命名、无硬编码、常量按分层统一管理
2. **代码封装性**：职责单一、模块边界清晰、不泄漏内部实现、重复逻辑合理收敛
3. **代码架构合理性**：依赖方向与分层符合 docs/arch/00 约定，无越层访问、无循环依赖

Review 中发现的规范缺口回写本文件（事故驱动沉淀）。

## 4. 任务完成后协议

1. 运行 `make check`（类型检查 + lint + 测试 + 清单守卫 + 装载冒烟）
2. 每轮迭代完成后进行 CodeReview（按 §3），问题清零后收尾
3. 行为变更同步本文件与 docs 对应章节
4. 里程碑进展写入本机 `docs/plan/development-plan.md`（不入库）

# 重要指令提醒

按要求做；不多不少。
