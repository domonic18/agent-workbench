import { decide } from "./policy.js";
import { hashArguments } from "./audit-record.js";

const DENIED_ERROR_NAME = "AuditDeniedError";
const DENIED_ERROR_CODE = "AUDIT_DENIED";
const ABORTED = Symbol("aborted");
const VALID_KINDS = new Set(["allow", "deny", "ask", "cancel"]);

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function race(signal, promise) {
  if (signal === undefined) return promise;
  if (signal.aborted) {
    promise.then(() => undefined, () => undefined);
    return Promise.resolve(ABORTED);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(ABORTED);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function denied(reason, detail) {
  return {
    kind: "deny",
    reason,
    info: {
      name: DENIED_ERROR_NAME,
      code: DENIED_ERROR_CODE,
      ...(detail === undefined ? {} : { reason: detail }),
    },
  };
}

// 审批门:策略 deny 不调 next;策略 allow 透传 next 的决策(不覆盖下游 deny/ask/cancel)。
// 审计写不进去就不放行(无审计不授权):ready 失败、append 失败都改判 deny。
export function createGate({ policy, ready }) {
  async function writeAudit(exec, decision, ignoreAbort = false) {
    // cancel 记录要落盘:此时 exec.signal 已中止,不能再被中止竞争掐掉
    const signal = ignoreAbort ? undefined : exec.signal;
    try {
      const log = await race(signal, ready.then((store) => store.log));
      if (log === ABORTED) return ABORTED;
      const written = await race(
        signal,
        log.append({
          callId: exec.callId,
          tool: exec.name,
          verdict: decision.verdict,
          source: decision.source,
          rule: decision.rule,
          reason: decision.reason,
          sessionId: exec.agent?.id,
          argsHash: hashArguments(exec.arguments),
        }),
      );
      return written === ABORTED ? ABORTED : "ok";
    } catch (error) {
      return { failed: errorMessage(error) };
    }
  }

  const auditWriteFailed = () => denied("审计写入失败，已按无审计不放行拒绝执行该工具", "audit-write-failed");

  return async function auditGate(exec, next) {
    if (exec.signal !== undefined && exec.signal.aborted) return { kind: "cancel" };

    const verdict = decide(policy, exec.name);

    if (verdict.verdict === "deny") {
      const recorded = await writeAudit(exec, {
        verdict: "deny",
        source: "policy",
        rule: verdict.rule,
        reason: verdict.reason,
      });
      if (recorded === ABORTED) return { kind: "cancel" };
      if (recorded !== "ok") return auditWriteFailed();
      return denied(verdict.reason ?? `审计策略拒绝了工具调用 ${exec.name}`, verdict.reason);
    }

    let downstream;
    try {
      downstream = await race(exec.signal, next());
    } catch (error) {
      const message = errorMessage(error);
      await writeAudit(exec, { verdict: "deny", source: "downstream", rule: verdict.rule, reason: message });
      return denied(`工具审批下游失败，已拒绝执行 ${exec.name}:${message}`, "downstream-failed");
    }
    if (downstream === ABORTED) {
      await writeAudit(exec, { verdict: "cancel", source: "downstream", rule: verdict.rule }, true);
      return { kind: "cancel" };
    }

    const kind = downstream !== null && typeof downstream === "object" ? downstream.kind : undefined;
    if (!VALID_KINDS.has(kind)) {
      const message = "工具审批下游返回了无效决策";
      await writeAudit(exec, { verdict: "deny", source: "downstream", rule: verdict.rule, reason: message });
      return denied(message, "invalid-downstream");
    }

    if (kind === "cancel" || (kind === "allow" && exec.signal?.aborted)) {
      await writeAudit(exec, { verdict: "cancel", source: "downstream", rule: verdict.rule }, true);
      return { kind: "cancel" };
    }

    const recorded = await writeAudit(exec, {
      verdict: kind,
      source: kind === "allow" ? "policy" : "downstream",
      rule: verdict.rule,
      reason: kind === "allow" ? verdict.reason : (downstream.reason ?? verdict.reason),
    });
    if (recorded === ABORTED) return { kind: "cancel" };
    if (recorded !== "ok") return auditWriteFailed();
    return downstream;
  };
}
