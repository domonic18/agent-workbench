import { describe, expect, it } from "vitest";
import {
  STREAM,
  agentInfo,
  decisionItem,
  makeHost,
  messageItem,
} from "./host.harness.js";

describe("宿主会话管理器", () => {
  it("新消息起后端实例,落归因与身份登记;处理中拒收下一条", () => {
    const h = makeHost();
    expect(h.host.handleItem(messageItem(1))).toEqual({ ok: false, error: "本机未持有该宿主会话" });
    h.host.handleAgents([agentInfo()]);

    expect(h.host.handleItem(messageItem(1, { content: "   " }))).toEqual({
      ok: false,
      error: "注入消息为空",
    });
    expect(h.host.handleItem(messageItem(1))).toEqual({ ok: true });
    expect(h.spawned).toHaveLength(1);
    const backend = h.spawned[0]!;
    expect(backend.options).toMatchObject({
      backend: "claude",
      cwd: "/work/proj",
      resumeSessionId: "",
    });
    expect(backend.options.sessionId).not.toBe("");
    expect(backend.sent).toEqual(["你好"]);
    expect(h.attributed).toEqual([{ sessionId: backend.options.sessionId, project: "proj" }]);
    expect(h.statuses).toHaveLength(1);
    expect(h.statuses[0]).toMatchObject({
      agentId: "ag_1",
      streamKey: STREAM,
      backendSessionId: backend.options.sessionId,
    });

    backend.busyFlag = true;
    expect(h.host.handleItem(messageItem(2, { run_id: "run_2", content: "第二条" }))).toEqual({
      ok: false,
      error: "宿主后端正在处理上一轮",
    });
    expect(backend.sent).toEqual(["你好"]);
  });

  it("取不到后端/目录或启动抛错:失败项返回错误,不建实例", () => {
    const noStarter = makeHost({ starters: false });
    noStarter.host.handleAgents([agentInfo()]);
    expect(noStarter.host.handleItem(messageItem(1))).toEqual({
      ok: false,
      error: "本机未配置后端 claude",
    });

    const noCwd = makeHost({ cwd: null });
    noCwd.host.handleAgents([agentInfo()]);
    expect(noCwd.host.handleItem(messageItem(1))).toEqual({
      ok: false,
      error: "无法解析项目 proj 的本机工作目录",
    });

    const broken = makeHost({ startError: "spawn ENOENT" });
    broken.host.handleAgents([agentInfo()]);
    expect(broken.host.handleItem(messageItem(1))).toEqual({ ok: false, error: "spawn ENOENT" });
  });

  it("帧归属当前轮:seq 递增、raw 透传;终态清轮后无归属事件丢弃;下一轮 seq 归零", async () => {
    const h = makeHost();
    h.host.handleAgents([agentInfo()]);
    h.host.handleItem(messageItem(1));
    const backend = h.spawned[0]!;
    backend.emit({ kind: "text_delta", text: "你" }, { type: "assistant", n: 1 });
    backend.emit({ kind: "text_delta", text: "好" });
    backend.emit({ kind: "turn_outcome", outcome: "success" }, { type: "result" });
    backend.emit({ kind: "text_delta", text: "多余" });
    await h.host.tick();

    expect(h.batches).toHaveLength(1);
    const frames = h.batches[0]!.frames;
    expect(frames.map((f) => [f.run_id, f.reply_ctx, f.seq, f.event.kind])).toEqual([
      ["run_1", "rc_1", 0, "text_delta"],
      ["run_1", "rc_1", 1, "text_delta"],
      ["run_1", "rc_1", 2, "turn_outcome"],
    ]);
    expect(frames[0]!.raw).toEqual({ type: "assistant", n: 1 });
    expect(frames[1]!.raw).toBeUndefined();
    expect(frames[2]!.raw).toEqual({ type: "result" });

    expect(h.host.handleItem(messageItem(2, { run_id: "run_2", reply_ctx: "rc_2" }))).toEqual({
      ok: true,
    });
    backend.emit({ kind: "turn_outcome", outcome: "success" });
    await h.host.tick();
    expect(h.batches[1]!.frames[0]).toMatchObject({
      run_id: "run_2",
      reply_ctx: "rc_2",
      seq: 0,
    });
  });

  it("approval_request 收掉当前轮;decision 开新轮并按 interrupt_id 解析 request_id", async () => {
    const h = makeHost();
    h.host.handleAgents([agentInfo()]);
    h.host.handleItem(messageItem(1));
    const backend = h.spawned[0]!;
    backend.emit(
      { kind: "approval_request", request_id: "req_9", title: "Bash 需要授权" },
      { type: "control_request" },
    );
    // 待批会收掉该轮:同轮后续帧丢弃
    backend.emit({ kind: "text_delta", text: "不应归到 run_1" });

    expect(h.host.handleItem(decisionItem(2, "run_1:req_9", "allow"))).toEqual({ ok: true });
    expect(backend.approvals).toEqual([{ requestId: "req_9", decision: "allow" }]);
    backend.emit({ kind: "text_delta", text: "处置后" });
    backend.emit({ kind: "turn_outcome", outcome: "success" });
    await h.host.tick();

    expect(h.batches[0]!.frames.map((f) => [f.run_id, f.seq, f.event.kind])).toEqual([
      ["run_1", 0, "approval_request"],
      ["run_2", 0, "text_delta"],
      ["run_2", 1, "turn_outcome"],
    ]);
  });

  it("decision 失败分支:非法 interrupt_id / 空决定 / 无实例 / 后端不认该待批", () => {
    const h = makeHost();
    h.host.handleAgents([agentInfo()]);
    expect(h.host.handleItem(decisionItem(1, "no-colon", "allow"))).toEqual({
      ok: false,
      error: "待批回注缺少 request_id 或处置决定",
    });
    expect(h.host.handleItem(decisionItem(1, "run_1:req_1", ""))).toEqual({
      ok: false,
      error: "待批回注缺少 request_id 或处置决定",
    });
    expect(h.host.handleItem(decisionItem(1, "run_1:req_1", "allow"))).toEqual({
      ok: false,
      error: "宿主后端实例已不存在,无法应答待批",
    });

    h.host.handleItem(messageItem(2));
    const backend = h.spawned[0]!;
    backend.acceptApproval = false;
    expect(h.host.handleItem(decisionItem(3, "run_1:req_missing", "deny"))).toEqual({
      ok: false,
      error: "后端没有这个待批请求",
    });
  });

  it("后端异常退出且无终态:登记截断并上报 onAbort;下一轮按原生会话 id resume", async () => {
    const h = makeHost();
    h.host.handleAgents([agentInfo()]);
    h.host.handleItem(messageItem(1));
    const first = h.spawned[0]!;
    first.emit({ kind: "text_delta", text: "半截" });
    await h.host.tick();
    h.batches.length = 0;

    first.emitSessionId("sess-native");
    expect(h.attributed.at(-1)).toEqual({ sessionId: "sess-native", project: "proj" });
    expect(h.statuses.at(-1)).toMatchObject({ backendSessionId: "sess-native" });

    first.exit(1);
    await h.host.tick();
    expect(h.aborts).toEqual([{ agentId: "ag_1", streamKey: STREAM, runIds: ["run_1"] }]);

    expect(h.host.handleItem(messageItem(2, { run_id: "run_2" }))).toEqual({ ok: true });
    expect(h.spawned).toHaveLength(2);
    const second = h.spawned[1]!;
    expect(second.options).toMatchObject({
      sessionId: "sess-native",
      resumeSessionId: "sess-native",
    });
    // 已带终态的轮退出不再登记截断
    second.emit({ kind: "turn_outcome", outcome: "success" });
    second.exit(0);
    await h.host.tick();
    expect(h.aborts).toHaveLength(1);
  });

  it("帧批上报失败:整批留缓冲下轮重试,seq 与顺序不变", async () => {
    const h = makeHost();
    h.host.handleAgents([agentInfo()]);
    h.host.handleItem(messageItem(1));
    const backend = h.spawned[0]!;
    backend.emit({ kind: "text_delta", text: "一" });
    backend.emit({ kind: "text_delta", text: "二" });
    h.failEvents.value = true;
    await h.host.tick();
    expect(h.batches).toHaveLength(0);

    h.failEvents.value = false;
    await h.host.tick();
    expect(h.batches).toHaveLength(1);
    expect(h.batches[0]!.frames.map((f) => [f.seq, f.event.kind])).toEqual([
      [0, "text_delta"],
      [1, "text_delta"],
    ]);
  });

  it("handleAgents 对齐:采纳控制台原生会话 id;不在清单的会话关进程并移除", () => {
    const h = makeHost();
    h.host.handleAgents([agentInfo("")]);
    h.host.handleAgents([agentInfo("sess-2")]);
    h.host.handleItem(messageItem(1));
    expect(h.spawned[0]!.options).toMatchObject({
      sessionId: "sess-2",
      resumeSessionId: "sess-2",
    });

    h.host.handleAgents([]);
    expect(h.spawned[0]!.killed).toBe(true);
    expect(h.host.handleItem(messageItem(2))).toEqual({
      ok: false,
      error: "本机未持有该宿主会话",
    });
  });

  it("空闲回收:轮次在跑或后端忙时不回收;回收只 detach,kill 后下轮 resume 新实例", async () => {
    const h = makeHost({ idleMs: 1_000 });
    h.host.handleAgents([agentInfo()]);
    h.host.handleItem(messageItem(1));
    const first = h.spawned[0]!;
    h.clock.value += 5_000;
    await h.host.tick();
    expect(first.killed).toBe(false);

    first.emit({ kind: "turn_outcome", outcome: "success" });
    first.busyFlag = true;
    h.clock.value += 5_000;
    await h.host.tick();
    expect(first.killed).toBe(false);

    first.busyFlag = false;
    await h.host.tick();
    expect(first.killed).toBe(true);
    expect(h.host.handleItem(messageItem(2, { run_id: "run_2" }))).toEqual({ ok: true });
    expect(h.spawned).toHaveLength(2);
    expect(h.spawned[1]!.options.resumeSessionId).toBe(first.options.sessionId);
  });

  it("stop 杀掉全部后端实例", () => {
    const h = makeHost();
    h.host.handleAgents([agentInfo()]);
    h.host.handleItem(messageItem(1));
    h.host.stop();
    expect(h.spawned[0]!.killed).toBe(true);
  });

  it("原生会话交接:控制台改 backend_session_id 杀旧实例、截断在途轮,下轮按新 id 恢复", async () => {
    const h = makeHost();
    h.host.handleAgents([agentInfo("sess-old")]);
    h.host.handleItem(messageItem(1));
    const first = h.spawned[0]!;
    expect(first.options).toMatchObject({ resumeSessionId: "sess-old" });

    h.host.handleAgents([agentInfo("sess-new")]);
    expect(first.killed).toBe(true);
    await h.host.tick();
    expect(h.aborts).toEqual([{ agentId: "ag_1", streamKey: STREAM, runIds: ["run_1"] }]);

    expect(h.host.handleItem(messageItem(2, { run_id: "run_2" }))).toEqual({ ok: true });
    expect(h.spawned).toHaveLength(2);
    expect(h.spawned[1]!.options).toMatchObject({
      sessionId: "sess-new",
      resumeSessionId: "sess-new",
    });

    // 控制台回空值不触发交接，不误杀在跑实例
    h.host.handleAgents([agentInfo("")]);
    expect(h.spawned[1]!.killed).toBe(false);
  });

  it("后端切换:旧实例被杀、在途轮判截断,下轮按新后端新会话 id 起实例", async () => {
    const h = makeHost();
    h.host.handleAgents([agentInfo("sess-claude", "claude")]);
    h.host.handleItem(messageItem(1));
    const claude = h.spawned[0]!;
    expect(claude.options).toMatchObject({ backend: "claude", resumeSessionId: "sess-claude" });

    // 控制台切后端时已清空原生会话 id 并截断轮次
    h.host.handleAgents([agentInfo("", "codex")]);
    expect(claude.killed).toBe(true);
    await h.host.tick();
    expect(h.aborts).toEqual([{ agentId: "ag_1", streamKey: STREAM, runIds: ["run_1"] }]);

    expect(h.host.handleItem(messageItem(2, { run_id: "run_2" }))).toEqual({ ok: true });
    expect(h.spawned).toHaveLength(2);
    const codex = h.spawned[1]!;
    expect(codex.options).toMatchObject({ backend: "codex", resumeSessionId: "" });
    expect(codex.options.sessionId).not.toBe("");
    // codex 的原生会话 id 由后端建线程后回传，spawn 时不用预生成 uuid 登记
    expect(h.attributed).toHaveLength(1);
    expect(h.statuses).toHaveLength(1);
    codex.emitSessionId("thr_codex");
    expect(h.attributed.at(-1)).toEqual({ sessionId: "thr_codex", project: "proj" });
    expect(h.statuses.at(-1)).toMatchObject({ backendSessionId: "thr_codex" });
  });
});
