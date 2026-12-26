export function parseJsonLine(line) {
  if (typeof line !== "string") return undefined;
  const trimmed = line.trim();
  if (trimmed.length === 0) return undefined;
  try {
    const value = JSON.parse(trimmed);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function classifyMessage(message) {
  if (message === null || typeof message !== "object") return { kind: "other" };
  const hasId = Object.prototype.hasOwnProperty.call(message, "id") && message.id !== null && message.id !== undefined;
  if (typeof message.method === "string") {
    return hasId
      ? { kind: "request", id: message.id, method: message.method, params: message.params }
      : { kind: "notification", method: message.method, params: message.params };
  }
  if (hasId && (Object.prototype.hasOwnProperty.call(message, "result") || message.error !== undefined)) {
    return { kind: "response", id: message.id, result: message.result, error: message.error };
  }
  return { kind: "other" };
}

export function request(id, method, params) {
  const message = { jsonrpc: "2.0", id, method };
  if (params !== undefined) message.params = params;
  return JSON.stringify(message);
}

export function notification(method, params) {
  const message = { jsonrpc: "2.0", method };
  if (params !== undefined) message.params = params;
  return JSON.stringify(message);
}

export function successResponse(id, result) {
  return JSON.stringify({ jsonrpc: "2.0", id, result: result ?? {} });
}

export function errorResponse(id, code, message) {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

export function rpcErrorMessage(error) {
  if (error === null || typeof error !== "object") return "未知错误";
  const message = typeof error.message === "string" && error.message.length > 0 ? error.message : "未知错误";
  const code = typeof error.code === "number" ? ` (code=${String(error.code)})` : "";
  return `${message}${code}`;
}
