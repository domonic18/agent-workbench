// 对外暴露的窄接口：供其它插件经 ctx.get("awAgents") 使用，不泄漏 store / 驱动细节。
export function createAgentsService(getManager) {
  async function manager() {
    const value = await getManager();
    if (value === undefined) throw new Error("aw-plugin-agents 存储未就绪");
    return value;
  }

  return {
    async listWorkspaces() {
      return (await manager()).listWorkspaces();
    },
    async listConversations(workspaceId) {
      return (await manager()).listConversations(workspaceId);
    },
    async createConversation(input) {
      return (await manager()).createConversation(input);
    },
    async prompt(conversationId, text) {
      return (await manager()).prompt(conversationId, text);
    },
    async cancel(conversationId) {
      return (await manager()).cancel(conversationId);
    },
    async snapshot(conversationId) {
      return (await manager()).snapshot(conversationId);
    },
    async subscribe(conversationId, listener) {
      return (await manager()).subscribe(conversationId, listener);
    },
  };
}
