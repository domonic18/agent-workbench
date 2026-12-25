# ADR 0001：基座改为 DSH 插件化（减法 + 框架骨架）

- 状态：**已采纳**（2026-12-25）
- 分支：`feat/dsh-plugin-framework`（从 `main` 切出，**长期不合入 `main`**）
- 回退锚点：tag `pre-dsh-subtraction`（已推送）

## 背景

旧形态是**中心化**的：一台控制台（Fastify + PostgreSQL）持有全部真相——会话事件、注入、任务、A2A、派工、知识、遥测、身份；每台机器的 aw-node 只做单向推拉，控制台到客户端没有反向通道。

这套结构不利于推广：每个新用户都要先有一台服务器。

## 裁决

以下已定，不再讨论：

1. 控制台瘦身为「账号 + 设备注册 + 加密中继」，能力全部下沉客户端；
2. 组网：客户端只发出站连接、端到端加密、中继只见密文；公共中继 + 可自建；
3. 客户端形态：桌面客户端；
4. **基座改为 DSH 插件化**——不 fork DSH 运行时，把差异化能力重写成 DSH 插件，跑在 DSH 桌面端里；跨设备组网用 `liguobao/ds-harness-remote`（MIT）；
5. 本轮**只做减法**：工程精简为「基于 DSH 的插件开发框架」，旧功能全砍，在新分支实施；`main` 与生产零改动。

## 被推翻的旧断言

| 旧断言 | 现状 |
|---|---|
| 零安装（一个控制台服务所有人） | 推翻：每用户装自己的客户端，能力在客户端 |
| 单租户（唯一管理员 + 部署机） | 推翻：多用户各自桌面端，公共中继 + 可自建 |
| 单一事实源在控制台 PostgreSQL | 推翻：真相随能力下沉到客户端与 DSH 持久化 |
| 控制台持有会话句柄、飞书与 Web 双面扇出 | 推翻：会话归 DSH 宿主；飞书入口后续作为插件接入 |
| 每机一个 aw-node 采集器上报 | 推翻：DSH 桌面端 + 插件取代采集/调度壳 |
| 派工、闸门、A2A、知识都落控制台库 | 推翻：改为插件，按 [00 §6](../arch/00-总体架构设计.md) 顺序重写 |

旧文档保留为历史（`docs/arch/01-后端服务设计.md` ~ `08-人机会话总线设计.md`），写插件时查旧裁决；旧代码用 `git show pre-dsh-subtraction:<path>` 取。

## 影响

- 工作树删除 `src/ web/ collector/ e2e/ docker/`、除 `scripts/backup.sh` 外的 `scripts/`、`.github/workflows/release-collector.yml`、`.dockerignore`、`.env.example`、`tsconfig.build.json` 等（规模约 880 个跟踪文件）；不建 `archive/` 目录，避免两套代码共存。
- `make check` 不再需要 PostgreSQL，迁移守卫随服务端一并删除。
- 仓库根 `CLAUDE.md` / `README.md` / `docs/arch/00` 按新框架重写。
- **生产零改动**：本轮不部署、不发迁移、不动容器与在跑的采集器；`main` 冻结为维护模式。

## 风险与兜底

| 风险 | 兜底 |
|---|---|
| 删了约 880 个文件 | tag `pre-dsh-subtraction` 已推送；`main` 完整保留；本分支不合 `main` |
| DSH 破坏性变更 / `apiVersion v1alpha1` | 钉 `0.3.0-rc.4`；易变 API 收敛到 `plugins/*/src/dsh-compat.*`；升级单独 PR + 装载冒烟 |
| 双清单漂移（launcher vs 社区 schema） | `scripts/check-plugin-manifest.ts` 守卫 |
| 商标 | 包名 `aw-plugin-*`、不用其名称与 logo |
| client 半边缺产物会装载失败 | 本轮骨架只做 host 侧；守卫拦截「声明 `dsh.client` 却无 `./client` 产物」 |

## 回退

```sh
git checkout main                     # 生产形态不变
git show pre-dsh-subtraction:<path>   # 取任意旧实现
```

本分支废弃时直接删分支即可，`main` 与生产未受任何影响。
