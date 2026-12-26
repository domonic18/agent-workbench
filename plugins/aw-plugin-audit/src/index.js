import { createConfig, openAuditStore, registerAuditGate, registerAuditTail } from "./dsh-compat.js";
import { createGate } from "./gate.js";

export const name = "aw-plugin-audit";

export const inject = ["tools", "storageDomain"];

export const Config = createConfig();

export function apply(ctx, config) {
  const ready = openAuditStore(ctx);
  registerAuditGate(ctx, createGate({ policy: config, ready }));
  registerAuditTail(ctx, ready);
}
