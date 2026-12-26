    const CSS = `
.aw-root{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;height:100%;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family);font-size:13px;line-height:20px}
.aw-banner{border-radius:0}
.aw-page{display:flex;flex:1;min-width:0;min-height:0}
.aw-side{display:flex;flex-direction:column;gap:14px;flex:none;width:260px;padding:12px;overflow-y:auto;border-right:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);box-sizing:border-box}
.aw-section{display:flex;flex-direction:column;gap:6px;min-width:0}
.aw-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.aw-section-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.aw-main{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.aw-empty{display:flex;flex:1;align-items:center;justify-content:center;padding:24px;color:var(--dsw-alias-label-tertiary);font-size:14px;text-align:center}
.aw-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.aw-item{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:4px 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}
.aw-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.aw-item-active{background:var(--dsw-alias-interactive-bg-active)}
.aw-conv-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.aw-ws{display:flex;align-items:center;gap:4px;min-width:0}
.aw-ws .aw-item{flex:1;min-width:0;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.aw-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}
.aw-dot-running{background:var(--dsw-alias-state-business-primary)}
.aw-dot-error{background:var(--dsw-alias-state-error-primary)}
.aw-btn{flex:none;appearance:none;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:3px 10px;font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.aw-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.aw-btn:disabled{opacity:.5;cursor:default}
.aw-btn-primary{background:var(--dsw-alias-button-primary-fill);border-color:transparent;color:var(--dsw-alias-label-primary-inverted)}
.aw-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.aw-btn-danger{color:var(--dsw-alias-state-error-primary)}
.aw-input{min-width:0;flex:1;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:4px 8px;font:inherit;font-size:12px}
.aw-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.aw-browser,.aw-picker{display:flex;flex-direction:column;gap:6px;padding:8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2)}
.aw-browser-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:12px}
.aw-dirs{display:flex;flex-direction:column;gap:2px;max-height:180px;overflow-y:auto}
.aw-dir{border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);padding:3px 6px;font:inherit;font-size:12px;text-align:left;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.aw-dir:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.aw-dir:disabled{opacity:.5}
.aw-agent-option{display:flex;align-items:center;justify-content:space-between;gap:8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:4px 8px;font:inherit;font-size:12px;text-align:left;cursor:pointer}
.aw-agent-option:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.aw-agent-option:disabled{opacity:.5;cursor:default}
.aw-conv{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.aw-header{display:flex;flex-direction:column;gap:6px;flex:none;padding:10px 16px;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.aw-header-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-width:0}
.aw-title-block{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.aw-agent-line{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px}
.aw-title{font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.aw-header-actions{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap;justify-content:flex-end}
.aw-badge{flex:none;padding:1px 6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}
.aw-badge-running,.aw-badge-pending{color:var(--dsw-alias-state-business-primary)}
.aw-badge-error,.aw-badge-failed{color:var(--dsw-alias-state-error-primary)}
.aw-badge-done,.aw-badge-resolved,.aw-badge-answered{color:var(--dsw-alias-state-success-primary)}
.aw-config{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.aw-field{display:flex;align-items:center;gap:4px;min-width:0;flex:1}
.aw-field>span{flex:none;color:var(--dsw-alias-label-secondary);font-size:12px}
.aw-muted{color:var(--dsw-alias-label-tertiary);font-size:12px}
.aw-hint{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.aw-stream{display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;overflow-y:auto;padding:16px}
.aw-empty-inline{color:var(--dsw-alias-label-tertiary);text-align:center;padding:24px 0}
.aw-msg{display:flex}
.aw-msg-user{justify-content:flex-end}
.aw-bubble{max-width:78%;padding:8px 12px;border-radius:var(--dsw-radius-lg);white-space:pre-wrap;overflow-wrap:anywhere}
.aw-bubble-user{background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l1)}
.aw-bubble-assistant{background:transparent;padding:0;max-width:100%;line-height:22px}
.aw-reasoning{border-left:2px solid var(--dsw-alias-border-l2);padding-left:10px;color:var(--dsw-alias-label-secondary);font-size:12px}
.aw-reasoning summary{cursor:pointer;user-select:none}
.aw-reasoning-text{margin:6px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;color:var(--dsw-alias-label-tertiary)}
.aw-card{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}
.aw-card-approval{border-color:var(--dsw-alias-state-warn-primary)}
.aw-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.aw-card-title{font-weight:600;overflow-wrap:anywhere}
.aw-detail{color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}
.aw-label{color:var(--dsw-alias-label-tertiary);font-size:11px}
.aw-pre{margin:0;max-height:220px;overflow:auto;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere}
.aw-question{display:flex;flex-direction:column;gap:4px}
.aw-question-title{font-weight:500;overflow-wrap:anywhere}
.aw-question-input{display:flex;flex-direction:column;gap:6px}
.aw-notice{padding:6px 10px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
.aw-error{padding:6px 10px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-error-primary);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
.aw-warn{color:var(--dsw-alias-state-warn-label);font-size:12px}
.aw-composer{display:flex;flex-direction:column;gap:6px;flex:none;padding:10px 16px 12px;border-top:.5px solid var(--dsw-alias-border-l3)}
.aw-textarea{box-sizing:border-box;width:100%;min-height:44px;max-height:160px;resize:vertical;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:8px 10px;font:inherit;font-size:13px;line-height:20px}
.aw-textarea:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.aw-composer-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}
`;

window.__ModuleLoader__.load({
  id: "aw-plugin-agents-ui",
  factory: (require) => {
    const React = require("react");
    const { useCallback, useEffect, useMemo, useRef, useState } = React;
    const h = React.createElement;

    const NS = "aw-plugin-agents-ui";
    const PANEL_ID = "aw-agents";
    const BASE = "/api/aw-agents";

    const zh = {
      panel: "外部 Agent", loading: "加载中…", failed: "请求失败",
      workspaces: "工作区", addWorkspace: "添加工作区", removeWorkspace: "移除", confirmRemove: "确认移除",
      noWorkspaces: "还没有工作区", pathPlaceholder: "输入绝对路径", browse: "浏览", up: "上级目录",
      emptyDirs: "没有子目录", add: "添加", cancel: "取消",
      conversations: "对话", newConversation: "新对话", untitled: "（未命名）", noConversations: "还没有对话",
      chooseAgent: "选择 Agent 新建对话", unavailable: "不可用",
      noWorkspace: "添加或选择一个工作区开始", noConversation: "选择或新建一个对话",
      emptyConversation: "发送一条消息开始对话",
      rename: "改名", save: "保存", delete: "删除", confirmDelete: "删除该对话？",
      model: "模型", modelPlaceholder: "跟随 Agent 默认（cc-switch）", resolvedModel: "实际模型",
      permissionMode: "权限模式", modeDefault: "默认", apply: "应用配置",
      credentialsHint: "凭据与默认模型沿用各 Agent 自身配置（如 cc-switch），本页不保存密钥。",
      promptPlaceholder: "输入消息，Enter 发送，Shift+Enter 换行", send: "发送", stop: "取消运行",
      runningIndicator: "Agent 正在运行…", connectionLost: "连接中断，正在自动重连…",
      reasoning: "推理", toolInput: "输入", toolOutput: "输出", approval: "审批", question: "提问",
      answers: "回答", answerPlaceholder: "输入回答", submitAnswers: "提交回答", decision: "决定",
      thinking: "正在思考…",
      statusIdle: "空闲", statusRunning: "运行中", statusError: "出错",
      statusPending: "等待响应", statusDone: "已完成", statusFailed: "失败",
      statusResolved: "已处理", statusAnswered: "已回答", statusCancelled: "已取消", statusInterrupted: "已中断",
    };

    const en = {
      panel: "Agents", loading: "Loading…", failed: "Request failed",
      workspaces: "Workspaces", addWorkspace: "Add workspace", removeWorkspace: "Remove", confirmRemove: "Confirm remove",
      noWorkspaces: "No workspaces yet", pathPlaceholder: "Enter an absolute path", browse: "Browse", up: "Parent directory",
      emptyDirs: "No subdirectories", add: "Add", cancel: "Cancel",
      conversations: "Conversations", newConversation: "New conversation", untitled: "(untitled)", noConversations: "No conversations yet",
      chooseAgent: "Choose an agent for a new conversation", unavailable: "unavailable",
      noWorkspace: "Add or select a workspace to start", noConversation: "Select or create a conversation",
      emptyConversation: "Send a message to start the conversation",
      rename: "Rename", save: "Save", delete: "Delete", confirmDelete: "Delete this conversation?",
      model: "Model", modelPlaceholder: "Agent default (cc-switch)", resolvedModel: "Resolved model",
      permissionMode: "Permission mode", modeDefault: "Default", apply: "Apply config",
      credentialsHint: "Credentials and default models come from each agent's own config (e.g. cc-switch); this page stores no secrets.",
      promptPlaceholder: "Type a message; Enter sends, Shift+Enter adds a newline", send: "Send", stop: "Stop",
      runningIndicator: "Agent is working…", connectionLost: "Connection lost, reconnecting…",
      reasoning: "Reasoning", toolInput: "Input", toolOutput: "Output", approval: "Approval", question: "Question",
      answers: "Answers", answerPlaceholder: "Type an answer", submitAnswers: "Submit answers", decision: "Decision",
      thinking: "Thinking…",
      statusIdle: "Idle", statusRunning: "Running", statusError: "Error",
      statusPending: "Waiting", statusDone: "Done", statusFailed: "Failed",
      statusResolved: "Resolved", statusAnswered: "Answered", statusCancelled: "Cancelled", statusInterrupted: "Interrupted",
    };

    const STATUS_KEYS = {
      idle: "statusIdle", running: "statusRunning", error: "statusError",
      pending: "statusPending", done: "statusDone", failed: "statusFailed",
      resolved: "statusResolved", answered: "statusAnswered", cancelled: "statusCancelled", interrupted: "statusInterrupted",
    };

    function statusLabel(t, status) {
      const key = STATUS_KEYS[status];
      return key === undefined ? String(status ?? "") : t(key);
    }

    async function request(path, body) {
      try {
        const response = await fetch(BASE + path, {
          method: body === undefined ? "GET" : "POST",
          credentials: "same-origin",
          cache: "no-store",
          ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        });
        const payload = await response.json();
        if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return { ok: false, error: "" };
        if (payload.ok === false) return { ok: false, error: typeof payload.error === "string" ? payload.error : "" };
        return payload;
      } catch {
        return { ok: false, error: "" };
      }
    }

    // 以下时间线投影镜像宿主桥 src/conversation.js：条目按 itemId 归并到最近一条（进程重启后 itemId 会重复）。
    const META_KEYS = [
      "text", "title", "detail", "toolName", "input", "requestId", "options", "questions",
      "status", "output", "decision", "answers", "exitCode",
    ];

    function normalizeStatus(status) {
      return typeof status === "string" && status.length > 0 ? status : "running";
    }

    function findItemIndex(entries, itemId) {
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (entry.type === "item" && entry.item.itemId === itemId) return index;
      }
      return -1;
    }

    function patchItem(item, patch) {
      if (patch === null || typeof patch !== "object") return item;
      const next = { ...item };
      for (const key of META_KEYS) {
        if (patch[key] !== undefined) next[key] = patch[key];
      }
      if (patch.status !== undefined) next.status = normalizeStatus(patch.status);
      return next;
    }

    function appendDelta(item, field, delta) {
      const name = field === "input" ? "input" : "text";
      return { ...item, [name]: (typeof item[name] === "string" ? item[name] : "") + delta };
    }

    function replaceItem(timeline, itemId, change) {
      const index = findItemIndex(timeline.entries, itemId);
      if (index < 0) return timeline;
      const entries = timeline.entries.slice();
      entries[index] = { ...entries[index], item: change(entries[index].item) };
      return { ...timeline, entries };
    }

    function applyEvent(timeline, event) {
      if (event === null || typeof event !== "object" || typeof event.type !== "string") return timeline;
      const { entries, turn } = timeline;
      switch (event.type) {
        case "user-message":
          return { entries: entries.concat([{ type: "user", text: typeof event.text === "string" ? event.text : "" }]), turn };
        case "turn-start":
          return { entries, turn: "running" };
        case "turn-end":
          return { entries, turn: "idle" };
        case "item-start": {
          if (typeof event.itemId !== "string" || event.itemId.length === 0) return timeline;
          const kind = typeof event.kind === "string" ? event.kind : "notice";
          const item = { itemId: event.itemId, kind, status: normalizeStatus(event.status) };
          for (const key of META_KEYS) {
            if (key !== "status" && event[key] !== undefined) item[key] = event[key];
          }
          if (kind === "assistant" || kind === "reasoning") item.text = typeof item.text === "string" ? item.text : "";
          if (kind === "notice" || kind === "error") {
            item.text = typeof item.text === "string" ? item.text : "";
            item.finished = true;
          }
          return { entries: entries.concat([{ type: "item", item }]), turn };
        }
        case "item-update":
          return replaceItem(timeline, event.itemId, (item) => patchItem(item, event.patch));
        case "item-final": {
          const patch = event.patch !== null && typeof event.patch === "object" ? event.patch : {};
          return replaceItem(timeline, event.itemId, (item) => ({
            ...patchItem(item, { ...patch, status: patch.status ?? "done" }),
            finished: true,
          }));
        }
        case "item-delta": {
          const delta = typeof event.delta === "string" ? event.delta : "";
          return replaceItem(timeline, event.itemId, (item) => appendDelta(item, event.field, delta));
        }
        default:
          return timeline;
      }
    }

    function PanelIcon({ size }) {
      const edge = size ?? 16;
      return h("svg", {
        width: edge, height: edge, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
        strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true",
      },
        h("path", { key: "box", d: "M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" }),
        h("path", { key: "stem", d: "M12 12v9" }),
        h("path", { key: "left", d: "M12 12L4 7.5" }),
        h("path", { key: "right", d: "M12 12l8-4.5" }));
    }

    function WorkspaceBrowser({ t, home, onAdded, onClose }) {
      const initial = home !== null && home.ok === true ? home : null;
      const [listing, setListing] = useState(initial);
      const [pathInput, setPathInput] = useState(initial === null ? "" : initial.path);
      const [error, setError] = useState("");
      const [busy, setBusy] = useState(false);

      async function openPath(target) {
        const value = String(target ?? "").trim();
        if (value.length === 0) {
          setError(t("pathPlaceholder"));
          return;
        }
        setBusy(true);
        const result = await request("/fs/list", { path: value });
        setBusy(false);
        if (result.ok === false) {
          setError(result.error || t("failed"));
          return;
        }
        setError("");
        setListing(result);
        setPathInput(result.path);
      }

      async function confirmAdd() {
        if (listing === null) return;
        setBusy(true);
        const result = await request("/workspace/add", { path: listing.path });
        setBusy(false);
        if (result.ok === false) {
          setError(result.error || t("failed"));
          return;
        }
        onAdded(result.workspace);
      }

      const dirs = listing === null || !Array.isArray(listing.dirs) ? [] : listing.dirs;
      return h("div", { className: "aw-browser" },
        h("div", { className: "aw-row" },
          h("input", {
            className: "aw-input",
            value: pathInput,
            placeholder: t("pathPlaceholder"),
            onChange: (event) => setPathInput(event.target.value),
            onKeyDown: (event) => { if (event.key === "Enter" && !event.nativeEvent?.isComposing) openPath(pathInput); },
          }),
          h("button", { className: "aw-btn", disabled: busy, onClick: () => openPath(pathInput) }, t("browse"))),
        error.length > 0 ? h("div", { className: "aw-error" }, error) : null,
        listing === null ? null : h("div", { className: "aw-dirs" },
          h("div", { className: "aw-browser-path", title: listing.path }, listing.path),
          typeof listing.parent === "string"
            ? h("button", { key: "..", className: "aw-dir", disabled: busy, onClick: () => openPath(listing.parent) }, ".. " + t("up"))
            : null,
          dirs.length === 0 ? h("div", { className: "aw-muted" }, t("emptyDirs")) : null,
          dirs.map((dir) => h("button", {
            key: dir.path, className: "aw-dir", title: dir.path, disabled: busy,
            onClick: () => openPath(dir.path),
          }, dir.name))),
        h("div", { className: "aw-row" },
          h("button", { className: "aw-btn aw-btn-primary", disabled: busy || listing === null, onClick: confirmAdd }, t("add")),
          h("button", { className: "aw-btn", disabled: busy, onClick: onClose }, t("cancel"))));
    }

    function ApprovalCard({ t, item, onRespond }) {
      const [pending, setPending] = useState(false);
      const [error, setError] = useState("");
      const options = Array.isArray(item.options) ? item.options : [];
      const open = item.status === "pending" && item.finished !== true;

      async function choose(optionId) {
        setPending(true);
        setError("");
        const result = await onRespond(item.requestId, { optionId });
        setPending(false);
        if (result.ok === false) setError(result.error || t("failed"));
      }

      const decision = item.decision !== null && typeof item.decision === "object" ? item.decision : null;
      return h("div", { className: "aw-card aw-card-approval" },
        h("div", { className: "aw-card-head" },
          h("span", { className: "aw-card-title" }, item.title || t("approval")),
          h("span", { className: "aw-badge aw-badge-" + item.status }, statusLabel(t, item.status))),
        typeof item.detail === "string" && item.detail.length > 0 ? h("div", { className: "aw-detail" }, item.detail) : null,
        typeof item.input === "string" && item.input.length > 0 ? h("pre", { className: "aw-pre" }, item.input) : null,
        decision !== null && (decision.label || decision.optionId)
          ? h("div", { className: "aw-muted" }, t("decision") + ": " + (decision.label || decision.optionId))
          : null,
        open ? h("div", { className: "aw-row" }, options.map((option) => h("button", {
          key: option.id,
          className: "aw-btn " + (option.kind === "allow_once" || option.kind === "allow_always" ? "aw-btn-primary" : "aw-btn-danger"),
          disabled: pending,
          onClick: () => choose(option.id),
        }, option.label))) : null,
        error.length > 0 ? h("div", { className: "aw-error" }, error) : null);
    }

    function QuestionCard({ t, item, onRespond }) {
      const questions = Array.isArray(item.questions) ? item.questions : [];
      const [answers, setAnswers] = useState({});
      const [pending, setPending] = useState(false);
      const [error, setError] = useState("");
      const open = item.status === "pending" && item.finished !== true;
      const complete = questions.length > 0
        && questions.every((question) => typeof answers[question.id] === "string" && answers[question.id].trim().length > 0);
      const answered = item.answers !== null && typeof item.answers === "object" ? item.answers : null;

      async function submit() {
        if (!complete) return;
        setPending(true);
        setError("");
        const result = await onRespond(item.requestId, { answers });
        setPending(false);
        if (result.ok === false) setError(result.error || t("failed"));
      }

      return h("div", { className: "aw-card aw-card-question" },
        h("div", { className: "aw-card-head" },
          h("span", { className: "aw-card-title" }, t("question")),
          h("span", { className: "aw-badge aw-badge-" + item.status }, statusLabel(t, item.status))),
        questions.map((question) => {
          const options = Array.isArray(question.options) ? question.options : [];
          const current = typeof answers[question.id] === "string" ? answers[question.id] : "";
          const saved = answered !== null && answered[question.id] && Array.isArray(answered[question.id].answers)
            ? answered[question.id].answers.join(", ")
            : "";
          return h("div", { key: question.id, className: "aw-question" },
            h("div", { className: "aw-question-title" }, question.header ? question.header + "：" + question.question : question.question),
            open
              ? h("div", { className: "aw-question-input" },
                options.length > 0 ? h("div", { className: "aw-row" }, options.map((option) => h("button", {
                  key: option.label,
                  className: "aw-btn" + (current === option.label ? " aw-btn-primary" : ""),
                  title: option.description,
                  disabled: pending,
                  onClick: () => setAnswers((previous) => ({ ...previous, [question.id]: option.label })),
                }, option.label))) : null,
                h("input", {
                  className: "aw-input",
                  value: current,
                  placeholder: t("answerPlaceholder"),
                  disabled: pending,
                  onChange: (event) => setAnswers((previous) => ({ ...previous, [question.id]: event.target.value })),
                }))
              : saved.length > 0 ? h("div", { className: "aw-muted" }, t("answers") + ": " + saved) : null);
        }),
        open ? h("div", { className: "aw-row" },
          h("button", { className: "aw-btn aw-btn-primary", disabled: pending || !complete, onClick: submit }, t("submitAnswers"))) : null,
        error.length > 0 ? h("div", { className: "aw-error" }, error) : null);
    }

    function ItemView({ t, item, onRespond }) {
      if (item.kind === "assistant") {
        const text = typeof item.text === "string" ? item.text : "";
        const failed = item.finished === true && item.status !== "done" && item.status !== "running";
        return h("div", { className: "aw-msg aw-msg-assistant" },
          h("div", { className: "aw-bubble aw-bubble-assistant" },
            text.length > 0 ? text : (item.finished === true ? "" : t("thinking")),
            failed ? h("span", { className: "aw-badge aw-badge-" + item.status }, statusLabel(t, item.status)) : null));
      }
      if (item.kind === "reasoning") {
        return h("details", { className: "aw-reasoning" },
          h("summary", null, t("reasoning") + (item.finished === true ? "" : " …")),
          h("pre", { className: "aw-reasoning-text" }, typeof item.text === "string" ? item.text : ""));
      }
      if (item.kind === "tool") {
        const input = typeof item.input === "string" ? item.input : "";
        const output = typeof item.output === "string" ? item.output : "";
        return h("div", { className: "aw-card aw-card-tool" },
          h("div", { className: "aw-card-head" },
            h("span", { className: "aw-card-title" }, item.title || item.toolName || "tool"),
            h("span", { className: "aw-badge aw-badge-" + item.status }, statusLabel(t, item.status))),
          input.length > 0 ? h("div", { className: "aw-field-block" },
            h("div", { className: "aw-label" }, t("toolInput")), h("pre", { className: "aw-pre" }, input)) : null,
          output.length > 0 ? h("div", { className: "aw-field-block" },
            h("div", { className: "aw-label" }, t("toolOutput")), h("pre", { className: "aw-pre" }, output)) : null);
      }
      if (item.kind === "approval") return h(ApprovalCard, { t, item, onRespond });
      if (item.kind === "question") return h(QuestionCard, { t, item, onRespond });
      if (item.kind === "error") return h("div", { className: "aw-error" }, typeof item.text === "string" ? item.text : "");
      if (item.kind === "notice") return h("div", { className: "aw-notice" }, typeof item.text === "string" ? item.text : "");
      return h("div", { className: "aw-muted" }, typeof item.text === "string" && item.text.length > 0 ? item.text : String(item.kind ?? ""));
    }

    function ConversationPane({ t, conversationId, initialConversation, agents, onConversation, onDeleted }) {
      const [conv, setConv] = useState(initialConversation);
      const [timeline, setTimeline] = useState({ entries: [], turn: "idle" });
      const [notices, setNotices] = useState([]);
      const [connected, setConnected] = useState(true);
      const [actionError, setActionError] = useState("");
      const [input, setInput] = useState("");
      const [busy, setBusy] = useState(false);
      const [renaming, setRenaming] = useState(null);
      const [modelInput, setModelInput] = useState(initialConversation.model ?? "");
      const [modeInput, setModeInput] = useState(initialConversation.permissionMode ?? "");
      const [confirmDelete, setConfirmDelete] = useState(false);
      const lastSeq = useRef(0);
      const scrollRef = useRef(null);

      const adopt = useCallback((updated) => {
        setConv(updated);
        onConversation(updated);
      }, [onConversation]);

      useEffect(() => {
        lastSeq.current = 0;
        setTimeline({ entries: [], turn: "idle" });
        setNotices([]);
        setActionError("");
        let source;
        try {
          source = new EventSource(BASE + "/events?conversationId=" + encodeURIComponent(conversationId));
        } catch {
          setConnected(false);
          return undefined;
        }
        setConnected(true);
        source.onopen = () => setConnected(true);
        source.onerror = () => setConnected(false);
        source.onmessage = (message) => {
          let frame;
          try {
            frame = JSON.parse(message.data);
          } catch {
            return;
          }
          if (frame === null || typeof frame !== "object") return;
          if (frame.kind === "snapshot") {
            if (frame.conversation !== null && typeof frame.conversation === "object") adopt(frame.conversation);
            const entries = Array.isArray(frame.timeline?.entries) ? frame.timeline.entries : [];
            setTimeline({ entries, turn: typeof frame.timeline?.turn === "string" ? frame.timeline.turn : "idle" });
            lastSeq.current = typeof frame.lastSeq === "number" ? frame.lastSeq : 0;
            setConnected(true);
          } else if (frame.kind === "event") {
            if (typeof frame.seq === "number") {
              if (frame.seq <= lastSeq.current) return;
              lastSeq.current = frame.seq;
            }
            setTimeline((current) => applyEvent(current, frame.event));
          } else if (frame.kind === "delta") {
            const delta = typeof frame.delta === "string" ? frame.delta : "";
            setTimeline((current) => replaceItem(current, frame.itemId, (item) => appendDelta(item, frame.field, delta)));
          } else if (frame.kind === "status") {
            if (frame.conversation !== null && typeof frame.conversation === "object") adopt(frame.conversation);
          } else if (frame.kind === "notice") {
            setNotices((current) => current.concat([typeof frame.text === "string" ? frame.text : ""]));
          }
        };
        return () => { source.close(); };
      }, [conversationId, adopt]);

      useEffect(() => {
        const node = scrollRef.current;
        if (node !== null) node.scrollTop = node.scrollHeight;
      }, [timeline.entries]);

      const agent = agents.find((entry) => entry.id === conv.agentId);
      const running = conv.status === "running";
      const modes = useMemo(() => {
        const list = Array.isArray(agent?.permissionModes) ? agent.permissionModes.slice() : [];
        if (typeof conv.permissionMode === "string" && conv.permissionMode.length > 0 && !list.includes(conv.permissionMode)) {
          list.push(conv.permissionMode);
        }
        return list;
      }, [agent, conv.permissionMode]);

      const respond = useCallback((requestId, decision) =>
        request("/conversation/respond", { conversationId, requestId, decision }), [conversationId]);

      async function send() {
        const text = input.trim();
        if (text.length === 0 || busy) return;
        setBusy(true);
        const result = await request("/conversation/prompt", { conversationId, text });
        setBusy(false);
        if (result.ok === false) {
          setActionError(result.error || t("failed"));
          return;
        }
        setActionError("");
        setInput("");
        adopt({ ...conv, status: "running" });
      }

      async function cancelTurn() {
        setBusy(true);
        const result = await request("/conversation/cancel", { conversationId });
        setBusy(false);
        if (result.ok === false) setActionError(result.error || t("failed"));
      }

      async function saveTitle() {
        const title = typeof renaming === "string" ? renaming.trim() : "";
        if (title.length === 0) return;
        const result = await request("/conversation/rename", { conversationId, title });
        if (result.ok === false) {
          setActionError(result.error || t("failed"));
          return;
        }
        setRenaming(null);
        setActionError("");
        adopt(result.conversation);
      }

      async function applyConfig() {
        setBusy(true);
        const result = await request("/conversation/configure", {
          conversationId,
          model: modelInput.trim(),
          permissionMode: modeInput,
        });
        setBusy(false);
        if (result.ok === false) {
          setActionError(result.error || t("failed"));
          return;
        }
        setActionError("");
        adopt(result.conversation);
        setModelInput(result.conversation.model ?? "");
        setModeInput(result.conversation.permissionMode ?? "");
      }

      async function removeConversation() {
        setBusy(true);
        const result = await request("/conversation/delete", { conversationId });
        setBusy(false);
        if (result.ok === false) {
          setActionError(result.error || t("failed"));
          return;
        }
        onDeleted(conversationId);
      }

      const entries = timeline.entries;
      return h("div", { className: "aw-conv" },
        h("header", { className: "aw-header" },
          h("div", { className: "aw-header-top" },
            h("div", { className: "aw-title-block" },
              h("div", { className: "aw-agent-line" },
                h("span", null, (agent?.label ?? conv.agentId) + " · " + (agent?.kind ?? conv.kind)),
                h("span", { className: "aw-badge aw-badge-" + conv.status }, statusLabel(t, conv.status))),
              renaming === null
                ? h("div", { className: "aw-title", title: conv.title }, conv.title || t("untitled"))
                : h("div", { className: "aw-row" },
                  h("input", {
                    className: "aw-input", value: renaming,
                    onChange: (event) => setRenaming(event.target.value),
                    onKeyDown: (event) => {
                      if (event.nativeEvent?.isComposing) return;
                      if (event.key === "Enter") saveTitle();
                      if (event.key === "Escape") setRenaming(null);
                    },
                  }),
                  h("button", { className: "aw-btn aw-btn-primary", disabled: renaming.trim().length === 0, onClick: saveTitle }, t("save")),
                  h("button", { className: "aw-btn", onClick: () => setRenaming(null) }, t("cancel")))),
            h("div", { className: "aw-header-actions" },
              renaming === null ? h("button", { className: "aw-btn", onClick: () => setRenaming(conv.title || "") }, t("rename")) : null,
              confirmDelete
                ? h("span", { className: "aw-row" },
                  h("span", { className: "aw-warn" }, t("confirmDelete")),
                  h("button", { className: "aw-btn aw-btn-danger", disabled: busy, onClick: removeConversation }, t("delete")),
                  h("button", { className: "aw-btn", onClick: () => setConfirmDelete(false) }, t("cancel")))
                : h("button", { className: "aw-btn", onClick: () => setConfirmDelete(true) }, t("delete")))),
          h("div", { className: "aw-config" },
            h("label", { className: "aw-field" },
              h("span", null, t("model")),
              h("input", {
                className: "aw-input", value: modelInput, placeholder: t("modelPlaceholder"), disabled: running,
                onChange: (event) => setModelInput(event.target.value),
              })),
            h("label", { className: "aw-field" },
              h("span", null, t("permissionMode")),
              h("select", {
                className: "aw-input", value: modeInput, disabled: running,
                onChange: (event) => setModeInput(event.target.value),
              },
                h("option", { key: "", value: "" }, t("modeDefault")),
                modes.map((mode) => h("option", { key: mode, value: mode }, mode)))),
            h("button", { className: "aw-btn", disabled: busy || running, onClick: applyConfig }, t("apply"))),
          typeof conv.resolvedModel === "string" && conv.resolvedModel.length > 0
            ? h("div", { className: "aw-muted" }, t("resolvedModel") + ": " + conv.resolvedModel)
            : null,
          h("div", { className: "aw-hint" }, t("credentialsHint")),
          actionError.length > 0 ? h("div", { className: "aw-error" }, actionError) : null,
          connected ? null : h("div", { className: "aw-warn" }, t("connectionLost")),
          notices.map((text, index) => h("div", { key: index, className: "aw-notice" }, text))),
        h("div", { className: "aw-stream", ref: scrollRef },
          entries.length === 0 ? h("div", { className: "aw-empty-inline" }, t("emptyConversation")) : null,
          entries.map((entry, index) => (entry.type === "user"
            ? h("div", { key: index, className: "aw-msg aw-msg-user" },
              h("div", { className: "aw-bubble aw-bubble-user" }, entry.text))
            : h(ItemView, { key: index, t, item: entry.item, onRespond: respond })))),
        h("div", { className: "aw-composer" },
          running ? h("div", { className: "aw-muted" }, t("runningIndicator")) : null,
          h("textarea", {
            className: "aw-textarea", rows: 2, value: input, placeholder: t("promptPlaceholder"), disabled: busy,
            onChange: (event) => setInput(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent?.isComposing) {
                event.preventDefault();
                send();
              }
            },
          }),
          h("div", { className: "aw-composer-actions" },
            running ? h("button", { className: "aw-btn aw-btn-danger", disabled: busy, onClick: cancelTurn }, t("stop")) : null,
            h("button", {
              className: "aw-btn aw-btn-primary", disabled: busy || running || input.trim().length === 0, onClick: send,
            }, t("send")))));
    }

    function AgentsPage({ t }) {
      const [state, setState] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState("");
      const [wsId, setWsId] = useState("");
      const [convId, setConvId] = useState("");
      const [adding, setAdding] = useState(false);
      const [picking, setPicking] = useState(false);
      const [wsRemove, setWsRemove] = useState("");
      const [busy, setBusy] = useState(false);

      const load = useCallback(async (preferredWsId) => {
        const result = await request("/state");
        if (result.ok === false) {
          setError(result.error || t("failed"));
          setLoading(false);
          return;
        }
        setError("");
        setState(result);
        setLoading(false);
        setWsId((current) => {
          const want = preferredWsId ?? current;
          return result.workspaces.some((workspace) => workspace.id === want) ? want : (result.workspaces[0]?.id ?? "");
        });
      }, [t]);

      useEffect(() => { load(); }, [load]);

      const updateConversation = useCallback((updated) => {
        setState((current) => (current === null
          ? current
          : { ...current, conversations: current.conversations.map((item) => (item.id === updated.id ? updated : item)) }));
      }, []);

      const handleDeleted = useCallback((id) => {
        setState((current) => (current === null
          ? current
          : { ...current, conversations: current.conversations.filter((item) => item.id !== id) }));
        setConvId((current) => (current === id ? "" : current));
      }, []);

      const handleAdded = useCallback(async (workspace) => {
        setAdding(false);
        await load(workspace.id);
        setConvId("");
        setPicking(false);
      }, [load]);

      const agents = state?.agents ?? [];
      const workspaces = state?.workspaces ?? [];
      const workspace = workspaces.find((item) => item.id === wsId) ?? null;
      const conversations = useMemo(() => (state?.conversations ?? [])
        .filter((item) => item.workspaceId === wsId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [state, wsId]);
      const conversation = conversations.find((item) => item.id === convId) ?? null;

      function selectWorkspace(id) {
        setWsId(id);
        setConvId("");
        setPicking(false);
        setAdding(false);
        setWsRemove("");
        setError("");
      }

      async function removeWorkspace(id) {
        setBusy(true);
        const result = await request("/workspace/remove", { id });
        setBusy(false);
        if (result.ok === false) {
          setError(result.error || t("failed"));
          return;
        }
        setWsRemove("");
        setConvId((current) => {
          const owned = (state?.conversations ?? []).find((item) => item.id === current);
          return owned !== undefined && owned.workspaceId === id ? "" : current;
        });
        await load();
      }

      async function createConversation(agentId) {
        if (workspace === null) return;
        setBusy(true);
        const result = await request("/conversation/create", { workspaceId: workspace.id, agentId });
        setBusy(false);
        if (result.ok === false) {
          setError(result.error || t("failed"));
          return;
        }
        setError("");
        setPicking(false);
        setState((current) => ({ ...current, conversations: [result.conversation, ...current.conversations] }));
        setConvId(result.conversation.id);
      }

      let main;
      if (loading && state === null) main = h("div", { className: "aw-empty" }, t("loading"));
      else if (workspace === null) main = h("div", { className: "aw-empty" }, t("noWorkspace"));
      else if (conversation === null) main = h("div", { className: "aw-empty" }, t("noConversation"));
      else {
        main = h(ConversationPane, {
          key: conversation.id, t, conversationId: conversation.id, initialConversation: conversation,
          agents, onConversation: updateConversation, onDeleted: handleDeleted,
        });
      }

      return h("div", { className: "aw-root" },
        error.length > 0 ? h("div", { className: "aw-error aw-banner" }, error) : null,
        h("div", { className: "aw-page" },
          h("aside", { className: "aw-side" },
            h("div", { className: "aw-section" },
              h("div", { className: "aw-section-head" },
                h("span", { className: "aw-section-title" }, t("workspaces")),
                h("button", {
                  className: "aw-btn", onClick: () => { setAdding((value) => !value); setError(""); },
                }, adding ? t("cancel") : t("addWorkspace"))),
              workspaces.length === 0 && !loading ? h("div", { className: "aw-muted" }, t("noWorkspaces")) : null,
              workspaces.map((item) => h("div", { key: item.id, className: "aw-ws" },
                h("button", {
                  className: "aw-item" + (item.id === wsId ? " aw-item-active" : ""), title: item.path,
                  onClick: () => selectWorkspace(item.id),
                }, item.name),
                item.id === wsId
                  ? (wsRemove === item.id
                    ? h("span", { className: "aw-row" },
                      h("button", { className: "aw-btn aw-btn-danger", disabled: busy, onClick: () => removeWorkspace(item.id) }, t("confirmRemove")),
                      h("button", { className: "aw-btn", onClick: () => setWsRemove("") }, t("cancel")))
                    : h("button", { className: "aw-btn", onClick: () => setWsRemove(item.id) }, t("removeWorkspace")))
                  : null)),
              adding ? h(WorkspaceBrowser, {
                t, home: state?.home ?? null, onAdded: handleAdded, onClose: () => setAdding(false),
              }) : null),
            h("div", { className: "aw-section" },
              h("div", { className: "aw-section-head" },
                h("span", { className: "aw-section-title" }, t("conversations")),
                h("button", {
                  className: "aw-btn aw-btn-primary", disabled: workspace === null,
                  onClick: () => setPicking((value) => !value),
                }, picking ? t("cancel") : t("newConversation"))),
              picking ? h("div", { className: "aw-picker" },
                h("div", { className: "aw-muted" }, t("chooseAgent")),
                agents.map((agent) => h("button", {
                  key: agent.id, className: "aw-agent-option", disabled: busy || agent.available !== true,
                  onClick: () => createConversation(agent.id),
                },
                  h("span", null, agent.label),
                  h("span", { className: "aw-muted" }, agent.available === true ? agent.kind : agent.kind + " · " + t("unavailable"))))) : null,
              conversations.length === 0 ? h("div", { className: "aw-muted" }, t("noConversations")) : null,
              conversations.map((item) => h("button", {
                key: item.id, className: "aw-item aw-conv-item" + (item.id === convId ? " aw-item-active" : ""),
                title: item.title, onClick: () => setConvId(item.id),
              },
                h("span", { className: "aw-conv-title" }, item.title || t("untitled")),
                h("span", { className: "aw-dot aw-dot-" + item.status, title: statusLabel(t, item.status) }))))),
          h("section", { className: "aw-main" }, main)));
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), "aw-plugin-agents-ui: dictionaries");
      const t = ctx.locale.bind(NS);
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
        name: "sidebar.panellist", id: PANEL_ID, order: 50, label: () => t("panel"), locale: NS,
      }, PanelIcon));
      ctx.slots.inject("main", () => ctx.slots.register({
        name: "main", key: PANEL_ID, locale: NS,
      }, AgentsPage));
    }

    return { inject: ["slots", "locale"], apply };
  },
  meta: () => ({ stylesheets: { "client.css": { text: () => CSS } } }),
});
