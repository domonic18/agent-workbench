import { createHelloTool } from "./dsh-compat.js";

export const name = "aw-plugin-hello";

export const inject = ["tools"];

export function apply(ctx) {
  ctx.tools.register(createHelloTool());
}
