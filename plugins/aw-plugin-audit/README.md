# aw-plugin-audit

审计与授权插件（阶段 2）：在宿主的工具审批门（`tools/pre-execute`）上按规则判定放行/拒绝，并把每次判定持久化到 DSH 存储域；另注册一个只读审计工具 `aw_audit_tail`。

兼容 DSH 插件 API（`apiVersion: v1alpha1`，钉 `dsh 0.3.0-rc.4`）；`inject: ["tools", "storageDomain"]`。

## 装载

```sh
sh scripts/dev-dsh.sh
```

脚本用独立 `DSH_HOME` 建 `aw-smoke` profile，自动发现并 link 挂载全部 `plugins/aw-plugin-*`。在真实 profile 里同样用 `dsh plugin --profile <p> add -w link:<本目录>`。

## Config

在 profile 的 `cordis.patch.yml` 里按行 id 覆盖（整段 `config` 重述）：

```yaml
- id: aw-plugin-audit
  config:
    defaultDecision: allow
    rules:
      - tool: aw_hello
        decision: deny
        reason: stage2-acceptance
```

| 字段 | 类型 | 缺省 | 说明 |
| --- | --- | --- | --- |
| `defaultDecision` | `allow` \| `deny` | `allow` | 没有任何规则命中时的判定 |
| `rules[].tool` | 字符串，必填 | — | `*` 匹配全部工具；其余按工具名精确匹配 |
| `rules[].decision` | `allow` \| `deny`，必填 | — | 命中后的判定 |
| `rules[].reason` | 字符串，可选 | — | 拒绝时作为错误原因（同时写进审计记录） |

判定顺序：`rules` 从上到下**首个命中生效**；无命中用 `defaultDecision`。

## 判定与 fail-closed 语义

- **策略 `deny`**：不调用下游 `next()`（工具本体不会执行），先写审计（`verdict: deny`、`source: policy`、`rule`、`reason`），返回 `{kind: deny, reason, info: {name: "AuditDeniedError", code: "AUDIT_DENIED", reason}}`。规则没给 `reason` 时用兜底文案。
- **策略 `allow`**：调用 `next()` 并原样透传下游决策（下游 `deny` / `ask` / `cancel` 不被覆盖），按下游结果写审计：
  - 下游 `allow` 记 `verdict: allow`、`source: policy`；
  - 下游 `deny` / `ask` 记同 verdict、`source: downstream`（`ask` 随后由宿主的 `ctx.approval` 二次裁决，本插件只如实记 `ask`，不声称最终结果）；
  - 调用被中止（`exec.signal`）记 `verdict: cancel`、返回 `{kind: cancel}`。
- **无审计不放行（fail-closed）**：审计写入失败（存储域打开失败、记录校验失败、`put` 失败）时改判拒绝（`code: AUDIT_DENIED`），不返回下游 `allow`。
- 下游 `next()` 抛错或返回非法决策时拒绝并记 `deny/downstream`。

## 审计持久化

存储域 `aw_audit`（`version: 1`、`layout: per-record`、`invalidRecords: backup-and-skip`），表 `decisions`。落盘位置：

```
$DSH_HOME/storages/aw_audit/decisions/<12 位零填充 seq>.json
```

内容为 `{"version": 1, "record": { ... }}`，记录字段：

| 字段 | 说明 |
| --- | --- |
| `seq` | 从 1 递增；启动时按已有数值键的最大值续号，键无序；失败的写会留洞 |
| `at` | 判定时刻，ISO 毫秒（`YYYY-MM-DDTHH:mm:ss.sssZ`） |
| `callId` | 工具调用 id |
| `tool` | 工具名 |
| `verdict` | `allow` / `deny` / `ask` / `cancel` |
| `source` | `policy`（策略判定）或 `downstream`（下游决策/错误） |
| `rule` | 命中的规则 `tool`（可选，未命中规则时不写） |
| `reason` | 原因（可选） |
| `sessionId` | 调用方 agent id（可选；独立调用无 agent 时不写） |
| `argsHash` | 调用参数的 sha256 hex（键序无关），**只存哈希不存原文参数** |

`invalidRecords: backup-and-skip` 不可去掉：`open` 会校验存量记录，一条坏记录会让整个域打开失败。

限制（已知，不在本阶段处理）：

- 无保留策略，记录会持续增长；
- 无跨进程锁：串行写只在同一进程内成立，同一 `DSH_HOME` 多进程同时写可能撞号。

## `aw_audit_tail`

参数 `limit`（1–100，缺省 20），返回最新在前的审计记录 JSON 数组（文本）。该工具调用自身也经过审批门并被审计，所以返回结果里会含它自己的 `allow` 记录。若规则把 `*` 设为 `deny`，需在它之前放一条允许 `aw_audit_tail` 的规则，否则连它也会被拒。

## 目录

| 路径 | 作用 |
| --- | --- |
| `src/index.js` | 插件模块：`name` / `inject` / `apply`，组装审批门与存储 |
| `src/dsh-compat.js` | 唯一直接调用 DSH API 的文件：schemastery `Config`、zod 记录 schema 与 `defineDomain`、`defineTool`、`ctx.on("tools/pre-execute")`、`ctx.storageDomain.open`、`ctx.tools.register` |
| `src/policy.js` | 纯函数 `decide(policy, toolName)` |
| `src/audit-record.js` | 记录构造/形状校验/`hashArguments`/`recordKey`/`maxSeq` |
| `src/audit-log.js` | 串行 append、续号、`recent(limit)`、`clampTailLimit` |
| `src/gate.js` | 纯函数 `createGate({policy, ready})`：审批门全部判定分支 |
| `src/*.test.js` | 纯模块单测（不 import `dsh-compat.js`，不依赖 `zod`/宿主包） |

## 约束

- 直接调用 DSH API 的代码只允许出现在 `src/dsh-compat.*`，宿主升级只改那里。
- 插件单测在 `plugins/*/src/**/*.test.js`；根 `node_modules` 没有 `@deepseek-ai/*` 与 `zod`，单测只测纯模块。
- `Config` 校验失败或 `inject` 服务缺失时插件不会 `apply`，审批门与存储都不会就位——这是宿主装载期的静默缺席，必须靠冒烟断言 `--dump-config-schema` 条目 `status` 非 `error` 与真机验收守护。
