# agent-workbench

> 基于 DSH（DeepSeek Harness）的插件开发框架：把「可看、可控、可计量」的多 Agent 协作能力写成 DSH 插件。

## 现状

- 当前分支 `feat/dsh-plugin-framework` 是**新框架**：`main` 上的中心化控制台已从工作树删除（回退锚点 tag `pre-dsh-subtraction`），本分支长期不合入 `main`，`main` 冻结为维护模式。
- 本轮只交付**框架骨架 + 骨架插件** `plugins/aw-plugin-hello`；审计/授权、用量、知识、派工、A2A、飞书入口等能力插件按 [docs/arch/00 §6](docs/arch/00-总体架构设计.md) 的顺序逐个重写。
- 改判与回退方式见 [docs/adr/0001-dsh-plugin-rebase.md](docs/adr/0001-dsh-plugin-rebase.md)。

## 快速开始

需要 Node 24、pnpm 9.15.9、宿主 `dsh 0.3.0-rc.4`（`npm install -g @deepseek-ai/dsh@0.3.0-rc.4`）。

```sh
pnpm install
make check              # typecheck + lint + test + 清单守卫 + DSH 装载冒烟(不需要 PostgreSQL)
sh scripts/dev-dsh.sh   # 只跑装载冒烟(独立 DSH_HOME,不碰本机 ~/.dsh)
```

## 目录结构

```
plugins/aw-plugin-*/   插件(双清单 + host 侧 src/ + locale/)
scripts/               清单守卫、装载冒烟、备份脚本
docs/                  现行文档(arch/00、arch/01-插件开发约定、adr/0001)与历史方案
Makefile               唯一质量闸门 make check
```

## 文档

索引见 [docs/README.md](docs/README.md)：

- [docs/arch/00-总体架构设计.md](docs/arch/00-总体架构设计.md)：DSH 桌面端 / 我们的插件集 / 自建中继
- [docs/arch/01-插件开发约定.md](docs/arch/01-插件开发约定.md)：双清单、命名、locale、易变 API 收敛、冒烟回路
- [docs/adr/0001-dsh-plugin-rebase.md](docs/adr/0001-dsh-plugin-rebase.md)：本次减法的裁决与回退

其余 `docs/` 文档是旧中心化方案的历史记录，只供插件改写时查旧裁决。
