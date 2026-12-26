export const MAX_MODEL = 120;

export function describeExit(info) {
  if (info.error !== undefined) {
    const message = info.error?.message ?? String(info.error);
    return `进程启动失败：${message}`;
  }
  if (info.signal) return `Agent 进程终止（signal=${info.signal}）`;
  return `Agent 进程退出（code=${String(info.code)}）`;
}

export function parseModel(model) {
  if (model === undefined || model === null) return { skip: true };
  const trimmed = typeof model === "string" ? model.trim() : "";
  if (trimmed.length > MAX_MODEL) return { error: "模型名过长" };
  return { value: trimmed };
}

export function parsePermissionMode(resolved, permissionMode) {
  if (permissionMode === undefined || permissionMode === null) return { skip: true };
  if (permissionMode === "") return { value: "" };
  if (!resolved.item.permissionModes.includes(permissionMode)) return { error: "无效的权限模式" };
  return { value: permissionMode };
}
