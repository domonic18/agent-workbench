# aw-plugin-agents-ui

外部 Agent 专用对话页（阶段 4b）：客户端页插件，在宿主 web 侧栏加「外部 Agent」入口，基于 `aw-plugin-agents` 的 HTTP/SSE 接口提供工作区管理、新建/续聊对话、流式文本与推理、工具卡、审批卡、提问卡、取消、模型与权限模式配置。

宿主半边 `index.js` 无操作；页面产物是手写的单文件 `client.js`（`window.__ModuleLoader__.load` 注册 lazy-CJS 工厂 + `meta().stylesheets` 内联样式），由宿主 `dsh-client-modules` 按 `package.json` 的 `dsh.client` 下发。只 `require("react")`，不引用任何 `@deepseek-ai/dsh-client-ui-*` 包；控件自写，颜色/圆角/字体走 `--dsw-alias-*` token。

## 装载

```sh
sh scripts/dev-dsh.sh
```

隔离 web profile 联调需同时装宿主桥：

```sh
DSH_HOME=$(mktemp -d)
dsh --profile aw-web --from-default-profile web --dump-config >/dev/null
dsh plugin --profile aw-web add -w link:<repo>/plugins/aw-plugin-agents link:<repo>/plugins/aw-plugin-agents-ui
dsh --profile aw-web --no-open --host 127.0.0.1 --port 0
```

不声明 `immediately`（该字段保留给宿主 stage-one 包）；`dsh.client.inject` 只声明加载顺序边（locale / layout / sidebar）。

## 页面能力

- **工作区**：添加（路径输入 + 目录浏览，调 `/fs/list`、`/workspace/add`）、切换、移除（两步确认）；不动宿主自己的工作区。
- **新对话**：列出 Agent 目录（不可用的置灰并注明）；调 `/conversation/create` 建对话记录，不拉起进程。
- **对话区**：每个对话开一条 `EventSource`（`/events`），先收 `snapshot` 重建时间线，再增量应用 `event` / `delta` / `status` / `notice`；断线自动重连并重新取快照。
  - 用户气泡、助手流式文本（未完成显示「正在思考…」）、推理折叠块、工具卡（输入/输出）、通知与错误条。
  - 审批卡按条目给选项按钮（`allow_*` 高亮为主按钮，其余为危险按钮），点选后 `/conversation/respond` 回 `{ optionId }`。
  - 提问卡按问题给选项按钮或自由文本，全部作答后才能提交，回 `{ answers: { qid: "text" } }`。
- **头部**：Agent 名与状态徽标、对话标题（行内改名，Enter 保存 / Esc 取消，IME 组合输入不误触）、删除（两步确认）。
- **配置**：模型输入（留空 = 跟随 Agent 默认，如 cc-switch）、权限模式下拉（取目录的 `permissionModes`），「应用配置」调 `/conversation/configure`（运行中禁用）；显示 `resolvedModel` 与凭据提示。
- **输入框**：Enter 发送、Shift+Enter 换行（IME 组合输入不发送）；运行中禁用发送并显示取消按钮（`/conversation/cancel`）。
- 切换对话或卸载页面时关闭 `EventSource`；对话状态经回调回写父级列表（标题/状态圆点）。

## 约束

- 本页不保存任何凭据；凭据与默认模型沿用各 Agent 自身配置（如 cc-switch）。
- 不注册路由、不注册工具、不写存储域；全部数据经 `aw-plugin-agents` 的 `/api/aw-agents/*` 落 `aw_agents` 域。
- `client.js` 是宿主客户端模块系统要求的单文件产物，不受「单文件 ≤350 行」约束（当前约 860 行，含内联双语词条与样式）。

## 文件

| 路径 | 作用 |
| --- | --- |
| `package.json` | 双清单之一：`exports["./client"]`、`dsh.client`（platform/inject）、`dsh.bundle.patch`、`engines.dsh` |
| `dsh-plugin.json` | 社区清单：`com.agentworkbench.aw-plugin-agents-ui`、`manifestVersion 0.15`、`facets.host` |
| `cordis.patch.yml` | Loader 行（`dsh-client-modules` 据此发现本包） |
| `index.js` | 宿主半边无操作 |
| `client.js` | 浏览器单文件产物：词典、API 封装、时间线投影、组件、`apply(ctx)`、内联 CSS |
| `locale/{en,zh}.json` | 宿主侧插件元数据（zh 覆盖 en） |
| `README.md` | 本文件 |
