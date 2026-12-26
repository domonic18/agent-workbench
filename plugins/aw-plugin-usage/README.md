# aw-plugin-usage

用量记账插件（阶段 3）：监听宿主的会话事件（`session/event`），把每次模型尝试上报的 token 用量记成四维台账并持久化到 DSH 存储域；成本按插件配置的价表在查询时派生（宿主没有价表）。另注册两个只读工具：`aw_usage_report`（聚合报表）与 `aw_usage_tail`（最近条目）。

兼容 DSH 插件 API（`apiVersion: v1alpha1`，钉 `dsh 0.3.0-rc.4`）；`inject: ["tools", "storageDomain"]`。

## 装载

```sh
sh scripts/dev-dsh.sh
```

脚本用独立 `DSH_HOME` 建 `aw-smoke` profile，自动发现并 link 挂载全部 `plugins/aw-plugin-*`。在真实 profile 里同样用 `dsh plugin --profile <p> add -w link:<本目录>`。本插件不依赖 `aw-plugin-audit`，两者可独立装载。

## Config

在 profile 的 `cordis.patch.yml` 里按行 id 覆盖（整段 `config` 重述）：

```yaml
- id: aw-plugin-usage
  config:
    pricing:
      - provider: probe
        model: probe-model
        input: 1
        output: 2
        cacheRead: 0.1
        cacheWrite: 0.5
```

| 字段 | 类型 | 缺省 | 说明 |
| --- | --- | --- | --- |
| `pricing[].provider` | 字符串，可选 | 任意 | 仅匹配该 provider |
| `pricing[].model` | 字符串，必填 | — | 精确模型名，或 `*` 通配 |
| `pricing[].input` | 数字 ≥ 0，必填 | — | 非缓存输入单价，USD / 1M tokens |
| `pricing[].output` | 数字 ≥ 0，必填 | — | 输出单价，USD / 1M tokens |
| `pricing[].cacheRead` | 数字 ≥ 0，必填 | — | 缓存读单价，USD / 1M tokens |
| `pricing[].cacheWrite` | 数字 ≥ 0，必填 | — | 缓存写单价，USD / 1M tokens |

- 四条单价都必需（不给缓存价留默认 0，避免漏配被静默低估）。
- 匹配：`pricing` 从上到下**首个命中生效**（`provider` 省略＝任意；`model` 精确或 `*`）。
- 未命中价表、或记录没有 provider/model 时计入 `unpricedRequests` / `unpricedTokens`，不计成本。
- **成本不落库**：每次查询按当前价表从 token 重算，改价表即重算历史成本。

## 记账口径

只处理两种会话事件，其余忽略：

- `assistant/message`：usage 取 `data.usage`，缺省时回落 `data.stream` 里最后一个 `{type:"chunk", chunk:{type:"usage"}}`；provider/model 取 `data.message.source`；`data.interrupted === true` 时记录 `interrupted: true`。
- `assistant/attempt`（失败/重试/取消、未落表面消息的模型尝试）：usage 只来自流里的 usage chunk；事件不带 route，记录**无 provider/model**（合计数入账、不参与计价）。

忽略：没有 usage 的事件、`model === "<synthetic>"` 的事件（沿用旧裁决：宿主合成消息不计费）。

四维 token 与宿主 `TokenUsage` 一致且**互斥**：`inputTokens` 仅非缓存输入；缓存输入另计 `cacheReadTokens` / `cacheWriteTokens`（缺省补 0）；`reasoningTokens` 是 `outputTokens` 的子集，有值才记、不重复计入总量。`totalTokens = 四维之和`。usage 不合法（负值、非安全整数、`reasoningTokens > outputTokens` 等）或事件时间戳无效时记 `invalid` 而不落库。

## 持久化

存储域 `aw_usage`（`version: 1`、`layout: per-record`、`invalidRecords: backup-and-skip`），表 `entries`。落盘位置：

```
$DSH_HOME/storages/aw_usage/entries/<64 位 hex 键>.json
```

键为 `sha256("aw-usage\n" + sessionId + "\n" + event.seq)`（确定性键＝幂等：同一事件重放只落一条）。内容为 `{"version": 1, "record": { ... }}`，记录字段：

| 字段 | 说明 |
| --- | --- |
| `at` | 事件时间，ISO 毫秒（由 `event.time` 转换） |
| `sessionId` | 会话 id |
| `seq` | 事件在会话日志里的序号 |
| `turn` / `step` | 轮次与步骤 |
| `provider` / `model` | 模型路由（可选，成对出现；`assistant/attempt` 无） |
| `inputTokens` | 非缓存输入 token |
| `outputTokens` | 输出 token |
| `cacheReadTokens` / `cacheWriteTokens` | 缓存读/写 token（缺省 0） |
| `reasoningTokens` | 推理 token（可选，output 子集） |
| `totalTokens` | 四维之和 |
| `interrupted` | 仅被中断的 `assistant/message` 记 `true` |

`invalidRecords: backup-and-skip` 不可去掉：`open` 会校验存量记录，一条坏记录会让整个域打开失败；因此写前先用纯校验拒绝坏记录。写者同进程内串行，`put` 落盘才完成。

**fail-open**：记账不是授权。`session/event` 监听器同步返回不抛错；异步写失败（域打开失败、`put` 失败）只计 `stats.errors`，不重试、不阻断会话或工具调用。

限制（已知，不在本阶段处理）：

- 无保留策略，记录会持续增长；报表为全表扫描 O(n)，无日/月汇总与索引；
- 只记插件装载后实时收到的 `session/event`，**不回填**历史会话日志；
- 无跨进程锁：同一 `DSH_HOME` 多进程同时写可能互相覆盖（由确定性键部分兜底）。

## `aw_usage_report`

参数（全部可选，毫秒闭区间与精确匹配）：

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `sinceMs` / `untilMs` | number | 只统计 `at` 落在区间内的条目 |
| `sessionId` | string | 只统计该会话 |
| `provider` / `model` | string | 只统计该路由（无 route 条目会被 provider 筛选排除） |

返回 JSON 文本：

```json
{
  "filter": { "sinceMs": 0, "sessionId": "…" },
  "totals": {
    "requests": 3, "inputTokens": 145, "outputTokens": 26,
    "cacheReadTokens": 32, "cacheWriteTokens": 10, "totalTokens": 213,
    "costUsd": 0.0001982, "unpricedRequests": 1, "unpricedTokens": 6
  },
  "byModel": [{ "provider": "probe", "model": "probe-model", "requests": 2, "…": "同上维度", "unpricedRequests": 0, "unpricedTokens": 0 }],
  "bySession": [{ "sessionId": "probe-session", "…": "同上维度" }],
  "byDay": [{ "day": "2026-12-26", "…": "同上维度" }],
  "stats": { "stored": 3, "duplicates": 0, "invalid": 0, "errors": 0 }
}
```

- `costUsd` 只累加**已计价**条目的美元成本（浮点近似，不四舍五入）；未计价条目的请求数与 token 数单列在 `unpricedRequests` / `unpricedTokens`。
- 分组排序：`byModel`、`bySession` 按总 token 降序（同值按名称升序，无 route 的组 `provider`/`model` 为 `null`）；`byDay` 按 UTC 日升序。
- `stats` 是当前进程生命周期内的计数（`stored` 落库、`duplicates` 幂等跳过、`invalid` 记录不合法、`errors` 写入/域打开失败），重启归零；持久数据以存储域为准。

## `aw_usage_tail`

参数 `limit`（1–100，缺省 20），返回最近条目 JSON 数组（按 `at` 降序，同 `at` 再按 `sessionId`、`seq` 降序）。

两个查询工具自身也经过审批门，装载 `aw-plugin-audit` 时会被审计；若审计规则把 `*` 设为 `deny`，需在它之前放行 `aw_usage_report` / `aw_usage_tail`。

## 目录

| 路径 | 作用 |
| --- | --- |
| `src/index.js` | 插件模块：`name` / `inject` / `apply`，组装监听器、存储与工具 |
| `src/dsh-compat.js` | 唯一直接调用 DSH API 的文件：schemastery `Config`、zod 记录 schema 与 `defineDomain`、`defineTool`、`ctx.on("session/event")`、`ctx.storageDomain.open`、`ctx.tools.register` |
| `src/usage-record.js` | 记录构造/形状校验/`entryKey`/`clampTailLimit` |
| `src/usage-source.js` | 纯函数 `classifyEvent(sessionId, event)`：事件 → 忽略 / invalid / 记录草案 |
| `src/usage-ledger.js` | 串行幂等台账：`createUsageLedger(table, stats)`、`append/list/recent/stats` |
| `src/pricing.js` | 价表匹配与四维成本公式 |
| `src/usage-report.js` | 纯函数 `buildReport`：筛选、聚合、分组与统计 |
| `src/*.test.js` | 纯模块单测（不 import `dsh-compat.js`，不依赖 `zod`/宿主包） |

## 约束

- 直接调用 DSH API 的代码只允许出现在 `src/dsh-compat.*`，宿主升级只改那里。
- 插件单测在 `plugins/*/src/**/*.test.js`；根 `node_modules` 没有 `@deepseek-ai/*` 与 `zod`，单测只测纯模块。
- `Config` 校验失败或 `inject` 服务缺失时插件不会 `apply`，记账静默缺席（fail-open）；靠冒烟断言 `--dump-config-schema` 条目 `status` 非 `error` 与真机验收守护。
