import { describe, expect, it } from "vitest";
import { decide } from "./policy.js";

describe("decide", () => {
  it("无规则时用 defaultDecision", () => {
    expect(decide({ defaultDecision: "allow", rules: [] }, "aw_hello")).toEqual({
      verdict: "allow",
      rule: undefined,
      ruleIndex: null,
      reason: undefined,
    });
    expect(decide({ defaultDecision: "deny", rules: [] }, "aw_hello").verdict).toBe("deny");
  });

  it("按顺序首个命中生效", () => {
    const policy = {
      defaultDecision: "deny",
      rules: [
        { tool: "aw_hello", decision: "allow", reason: "first" },
        { tool: "aw_hello", decision: "deny", reason: "second" },
      ],
    };
    expect(decide(policy, "aw_hello")).toEqual({
      verdict: "allow",
      rule: "aw_hello",
      ruleIndex: 0,
      reason: "first",
    });
  });

  it("精确匹配工具名,* 匹配全部", () => {
    const policy = {
      defaultDecision: "allow",
      rules: [
        { tool: "aw_audit_tail", decision: "allow" },
        { tool: "*", decision: "deny", reason: "all denied" },
      ],
    };
    expect(decide(policy, "aw_audit_tail")).toMatchObject({ verdict: "allow", rule: "aw_audit_tail", ruleIndex: 0 });
    expect(decide(policy, "aw_hello")).toEqual({
      verdict: "deny",
      rule: "*",
      ruleIndex: 1,
      reason: "all denied",
    });
  });

  it("* 排在前面时先命中", () => {
    const policy = {
      defaultDecision: "allow",
      rules: [
        { tool: "*", decision: "deny" },
        { tool: "aw_hello", decision: "allow" },
      ],
    };
    expect(decide(policy, "aw_hello")).toMatchObject({ verdict: "deny", rule: "*", ruleIndex: 0 });
  });
});
