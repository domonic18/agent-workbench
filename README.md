# agent-workbench

> 基于 DSH（DeepSeek Harness）的插件开发框架：把「可看、可控、可计量」的多 Agent 协作能力写成 DSH 插件。

## 现状

- 集成分支 `develop` 已交付**阶段 0（框架骨架 + 骨架插件 `plugins/aw-plugin-hello`）**、**阶段 1（自建中继：账号 + 设备注册 + 加密中继）**、**阶段 2（审计/授权：`plugins/aw-plugin-audit`，工具审批门 + 审计落 DSH 持久化，无审计不放行）**、**阶段 3（用量记账：`plugins/aw-plugin-usage`，四维 token 台账 + 插件价表派生成本，fail-open）**、**阶段 4（本地客户端：`plugins/aw-plugin-agents` 外部 Agent 宿主桥 + `plugins/aw-plugin-agents-ui` 专用对话页，在宿主 web 里选 Claude Code / Codex / WorkBuddy / ACP 对话与审批）**与**阶段 5（派工与闸门：`plugins/aw-plugin-dispatch`，待派工工作项过 G1–G4 闸门、被挡挂起并按 Agent 退避、放行后经 `aw-plugin-agents` 对话执行）**；各阶段短分支 PR 回 `develop`，长期不合入 `main`（`main` 冻结为维护模式，回退锚点 tag `pre-dsh-subtraction`）。
- 后续 A2A 委派、飞书双面入口、知识（本地检索）等能力插件按 [docs/arch/00 §6](docs/arch/00-总体架构设计.md) 的顺序逐个重写。
- 改判与回退方式见 [docs/adr/0001-dsh-plugin-rebase.md](docs/adr/0001-dsh-plugin-rebase.md)。

## 快速开始

需要 Node 24、pnpm 9.15.9、宿主 `dsh 0.3.0-rc.4`（`npm install -g @deepseek-ai/dsh@0.3.0-rc.4`）；自建中继另需 Docker。

```sh
pnpm install
make check              # typecheck + lint + test + 清单守卫 + DSH 装载冒烟(不需要 PostgreSQL/Docker)
sh scripts/dev-dsh.sh   # 只跑装载冒烟(独立 DSH_HOME,不碰本机 ~/.dsh)

# 自建中继(阶段 1):完整说明见 relay/README.md
make relay-smoke        # 隔离冒烟(临时项目/端口/口令/卷)
cp relay/.env.example relay/.env && make relay-up
```

## 目录结构

```
plugins/aw-plugin-*/   插件(双清单 + host 侧 src/ + locale/；客户端页插件另有单文件 client.js)
relay/                 自建中继部署脚手架(compose、env 示例、overlay 示例、运行手册)
scripts/               清单守卫、装载冒烟、中继冒烟、备份脚本
docs/                  现行文档(arch/00、arch/01-插件开发约定、adr/0001)与历史方案
Makefile               唯一质量闸门 make check(另有 relay-* 目标)
```

## 文档

索引见 [docs/README.md](docs/README.md)：

- [docs/arch/00-总体架构设计.md](docs/arch/00-总体架构设计.md)：DSH 桌面端 / 我们的插件集 / 自建中继
- [docs/arch/01-插件开发约定.md](docs/arch/01-插件开发约定.md)：双清单、命名、locale、易变 API 收敛、冒烟回路
- [docs/adr/0001-dsh-plugin-rebase.md](docs/adr/0001-dsh-plugin-rebase.md)：本次减法的裁决与回退

其余 `docs/` 文档是旧中心化方案的历史记录，只供插件改写时查旧裁决。
