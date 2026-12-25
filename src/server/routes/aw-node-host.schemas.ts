/** aw-node 宿主形态端点的请求体校验（aw-node-host.ts 与用例共用口径） */
import { z } from "zod";
import { hostedBackendSchema } from "./backend-schema.js";

export const hostedEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text_delta"), text: z.string().max(200_000) }),
  z.object({ kind: z.literal("reasoning_delta"), text: z.string().max(200_000) }),
  z.object({
    kind: z.literal("tool_call_start"),
    call_id: z.string().min(1).max(256),
    name: z.string().min(1).max(256),
  }),
  z.object({
    kind: z.literal("tool_call_args"),
    call_id: z.string().min(1).max(256),
    delta: z.string().max(200_000),
  }),
  z.object({
    kind: z.literal("tool_call_end"),
    call_id: z.string().min(1).max(256),
  }),
  z.object({
    kind: z.literal("tool_result"),
    call_id: z.string().min(1).max(256),
    content: z.string().max(400_000),
    is_error: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("approval_request"),
    request_id: z.string().min(1).max(256),
    title: z.string().max(2000),
    detail: z.string().max(20_000).optional(),
    call_id: z.string().max(256).optional(),
  }),
  z.object({
    kind: z.literal("turn_outcome"),
    outcome: z.enum(["success", "cancelled", "error"]),
    error: z.string().max(2000).optional(),
  }),
]);

export const hostedEventsSchema = z.object({
  agent_id: z.string().min(1).max(128),
  stream_key: z.string().min(1).max(256),
  frames: z
    .array(
      z.object({
        run_id: z.string().min(1).max(128),
        reply_ctx: z.string().max(256),
        seq: z.number().int().min(0),
        event: hostedEventSchema,
        raw: z.unknown().optional(),
      }),
    )
    .max(500),
});

export const hostedAckSchema = z.object({
  id: z.number().int().min(1),
  ok: z.boolean(),
  error: z.string().max(500).optional(),
});

export const hostedStatusSchema = z.object({
  agent_id: z.string().min(1).max(128),
  stream_key: z.string().min(1).max(256),
  backend_session_id: z.string().max(256),
  instance_id: z.string().max(128),
});

export const hostedAbortSchema = z.object({
  agent_id: z.string().min(1).max(128),
  stream_key: z.string().min(1).max(256),
  run_ids: z.array(z.string().min(1).max(128)).min(1).max(100),
});

const hostedCatalogEntrySchema = z.object({
  session_id: z.string().min(1).max(256),
  title: z.string().max(200),
  cwd: z.string().max(512),
  updated_at: z.number().finite().nonnegative(),
});

export const hostedCatalogReportSchema = z.object({
  request_id: z.string().min(1).max(128),
  backend: hostedBackendSchema,
  entries: z.array(hostedCatalogEntrySchema).max(200),
  error: z.string().max(500).optional(),
});
