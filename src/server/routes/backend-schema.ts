import { z } from "zod";
import { parseHostedBackend, type HostedBackend } from "../../shared/hosted-backends.js";

/** 宿主形态后端标识（claude / codex / acp:<preset>），控制台各路由共用 */
export const hostedBackendSchema = z.string().transform((raw, ctx): HostedBackend => {
  const parsed = parseHostedBackend(raw);
  if (parsed === undefined) {
    ctx.addIssue({
      code: "custom",
      message: "后端标识只支持 claude / codex / acp:<preset>",
    });
    return z.NEVER;
  }
  return parsed;
});
