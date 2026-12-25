// 对 DSH API 的直接调用只出现在这一层:apiVersion v1alpha1 是易变面,升级宿主时只改这里。
import { defineTool } from "@deepseek-ai/dsh-tools";

export function createHelloTool() {
  return defineTool({
    name: "aw_hello",
    description: "Return a greeting for the given name. Used to verify that this plugin is loaded.",
    parameters: {
      name: { type: "string", required: true, description: "Name to greet" },
    },
    output: {
      schema: { type: "string" },
      render: (_args, value) => [{ type: "text", text: value }],
    },
    async execute(args) {
      return `hello ${args.name}`;
    },
  });
}
