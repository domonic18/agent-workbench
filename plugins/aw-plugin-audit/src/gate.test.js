import { describe, expect, it } from "vitest";
import { createGate } from "./gate.js";

const ALLOW_POLICY = { defaultDecision: "allow", rules: [] };

function makeSignal() {
  const listeners = new Set();
  return {
    aborted: false,
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    abort() {
      this.aborted = true;
      for (const listener of [...listeners]) listener();
    },
  };
}

function makeExec(overrides = {}) {
  return {
    callId: "call-1",
    name: "aw_hello",
    arguments: { name: "probe" },
    signal: makeSignal(),
    agent: { id: "session-1" },
    ...overrides,
  };
}

function makeHarness(options = {}) {
  const appended = [];
  const ready =
    options.readyError !== undefined
      ? Promise.reject(options.readyError)
      : Promise.resolve({
          log: {
            append: async (fields) => {
              if (options.appendError !== undefined) throw options.appendError;
              appended.push(fields);
              return { seq: appended.length, ...fields };
            },
          },
        });
  const gate = createGate({ policy: options.policy ?? ALLOW_POLICY, ready });
  return { gate, appended };
}

describe("createGate 放行路径", () => {
  it("默认 allow:透传下游 allow 并记 allow/policy,只存参数哈希", async () => {
    const { gate, appended } = makeHarness();
    const downstream = { kind: "allow" };
    const decision = await gate(makeExec(), async () => downstream);
    expect(decision).toBe(downstream);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      callId: "call-1",
      tool: "aw_hello",
      verdict: "allow",
      source: "policy",
      sessionId: "session-1",
    });
    expect(appended[0].argsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(appended[0])).not.toContain("probe");
    expect(appended[0].rule).toBeUndefined();
  });

  it("下游 deny 原样透传并如实记账", async () => {
    const { gate, appended } = makeHarness();
    const downstream = { kind: "deny", reason: "blocked downstream" };
    const decision = await gate(makeExec(), async () => downstream);
    expect(decision).toBe(downstream);
    expect(appended[0]).toMatchObject({ verdict: "deny", source: "downstream", reason: "blocked downstream" });
  });

  it("下游 ask 原样透传,只记 ask", async () => {
    const { gate, appended } = makeHarness();
    const downstream = { kind: "ask", reason: "needs approval" };
    const decision = await gate(makeExec(), async () => downstream);
    expect(decision).toBe(downstream);
    expect(appended[0]).toMatchObject({ verdict: "ask", source: "downstream", reason: "needs approval" });
  });

  it("无 agent 时不写 sessionId", async () => {
    const { gate, appended } = makeHarness();
    await gate(makeExec({ agent: undefined }), async () => ({ kind: "allow" }));
    expect(appended[0].sessionId).toBeUndefined();
  });
});

describe("createGate 拒绝路径", () => {
  it("策略 deny 不调下游,记 deny/policy 并返回带 info 的拒绝", async () => {
    const policy = {
      defaultDecision: "allow",
      rules: [{ tool: "aw_hello", decision: "deny", reason: "no hello" }],
    };
    const { gate, appended } = makeHarness({ policy });
    let called = false;
    const decision = await gate(makeExec(), async () => {
      called = true;
      return { kind: "allow" };
    });
    expect(called).toBe(false);
    expect(decision.kind).toBe("deny");
    expect(decision.reason).toBe("no hello");
    expect(decision.info).toEqual({ name: "AuditDeniedError", code: "AUDIT_DENIED", reason: "no hello" });
    expect(appended[0]).toMatchObject({
      verdict: "deny",
      source: "policy",
      rule: "aw_hello",
      reason: "no hello",
    });
  });

  it("规则没给 reason 时用兜底文案且 info 不带 reason", async () => {
    const policy = { defaultDecision: "allow", rules: [{ tool: "*", decision: "deny" }] };
    const { gate } = makeHarness({ policy });
    const decision = await gate(makeExec(), async () => ({ kind: "allow" }));
    expect(decision.kind).toBe("deny");
    expect(decision.reason).toContain("aw_hello");
    expect(decision.info).toEqual({ name: "AuditDeniedError", code: "AUDIT_DENIED" });
  });

  it("审计写入失败 → 拒绝执行(fail-closed)", async () => {
    const { gate } = makeHarness({ appendError: new Error("disk full") });
    const decision = await gate(makeExec(), async () => ({ kind: "allow" }));
    expect(decision.kind).toBe("deny");
    expect(decision.info.code).toBe("AUDIT_DENIED");
    expect(decision.reason).toContain("审计写入失败");
  });

  it("存储域打开失败 → 拒绝执行(fail-closed)", async () => {
    const { gate } = makeHarness({ readyError: new Error("backend down") });
    const decision = await gate(makeExec(), async () => ({ kind: "allow" }));
    expect(decision.kind).toBe("deny");
    expect(decision.info.code).toBe("AUDIT_DENIED");
  });

  it("下游抛错 → 拒绝并记 deny/downstream", async () => {
    const { gate, appended } = makeHarness();
    const decision = await gate(makeExec(), async () => {
      throw new Error("boom");
    });
    expect(decision.kind).toBe("deny");
    expect(decision.info.code).toBe("AUDIT_DENIED");
    expect(appended[0]).toMatchObject({ verdict: "deny", source: "downstream", reason: "boom" });
  });

  it("下游返回非法决策 → 拒绝并记 deny/downstream", async () => {
    const { gate, appended } = makeHarness();
    const decision = await gate(makeExec(), async () => undefined);
    expect(decision.kind).toBe("deny");
    expect(appended[0]).toMatchObject({ verdict: "deny", source: "downstream" });
  });
});

describe("createGate 中止", () => {
  it("已中止 → cancel,不调下游也不记账", async () => {
    const { gate, appended } = makeHarness();
    const signal = makeSignal();
    signal.abort();
    let called = false;
    const decision = await gate(makeExec({ signal }), async () => {
      called = true;
      return { kind: "allow" };
    });
    expect(decision).toEqual({ kind: "cancel" });
    expect(called).toBe(false);
    expect(appended).toHaveLength(0);
  });

  it("下游未决时中止 → cancel 并记 cancel", async () => {
    const { gate, appended } = makeHarness();
    const exec = makeExec();
    const pending = gate(exec, () => new Promise(() => {}));
    exec.signal.abort();
    expect(await pending).toEqual({ kind: "cancel" });
    expect(appended[0]).toMatchObject({ verdict: "cancel", source: "downstream" });
  });

  it("下游 allow 但调用已中止 → cancel 并记 cancel", async () => {
    const { gate, appended } = makeHarness();
    const exec = makeExec();
    const decision = await gate(exec, async () => {
      exec.signal.abort();
      return { kind: "allow" };
    });
    expect(decision).toEqual({ kind: "cancel" });
    expect(appended[0]).toMatchObject({ verdict: "cancel", source: "downstream" });
  });
});
