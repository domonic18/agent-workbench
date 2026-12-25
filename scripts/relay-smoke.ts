import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";

const CLIENT_VERSION = "0.6.12";
const HEALTH_TIMEOUT_MS = 90_000;

interface Reply {
  status: number;
  text: string;
}

interface LoginResult {
  token: string;
}

interface MeResult {
  account: string;
}

interface TokenPair {
  accessToken: string;
}

interface DeviceItem {
  deviceId: string;
  role: string;
}

interface DeviceList {
  items: DeviceItem[];
}

interface AccountDeviceList {
  items: DeviceItem[];
}

interface Presence {
  deviceId: string;
  online: boolean;
  lastSeenAt: number;
}

interface RevokeResult {
  status: string;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`缺环境变量 ${name}`);
  return value;
}

async function send(url: URL, init?: RequestInit): Promise<Reply> {
  const response = await fetch(url, init);
  return { status: response.status, text: await response.text() };
}

function expectJson<T>(reply: Reply, label: string): T {
  if (reply.status < 200 || reply.status >= 300) {
    throw new Error(`${label} 失败:HTTP ${reply.status} ${reply.text.slice(0, 200)}`);
  }
  try {
    return JSON.parse(reply.text) as T;
  } catch {
    throw new Error(`${label} 返回非 JSON:${reply.text.slice(0, 200)}`);
  }
}

async function call<T>(baseUrl: string, path: string, init: RequestInit, label: string): Promise<T> {
  return expectJson<T>(await send(new URL(path, baseUrl), init), label);
}

function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

function identityKey(): string {
  const { publicKey } = generateKeyPairSync("x25519");
  return publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64url");
}

async function waitForHealth(baseUrl: string): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let last = "尚未请求";
  while (Date.now() < deadline) {
    try {
      const reply = await send(new URL("/healthz", baseUrl));
      if (reply.status === 200) {
        const body = JSON.parse(reply.text) as { status?: string };
        if (body.status === "ok") return;
        last = `status=${String(body.status)}`;
      } else {
        last = `HTTP ${reply.status}`;
      }
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`/healthz 未在 ${HEALTH_TIMEOUT_MS}ms 内就绪:${last}`);
}

async function registerDevice(
  baseUrl: string,
  accountToken: string,
  role: "host" | "client",
): Promise<{ deviceId: string; accessToken: string }> {
  const deviceId = randomUUID();
  const body = {
    v: 1,
    device: {
      deviceId,
      identityKey: identityKey(),
      name: `aw-relay-smoke-${role}-${randomBytes(3).toString("hex")}`,
      role,
      platform: process.platform,
      clientVersion: CLIENT_VERSION,
    },
  };
  const tokens = await call<TokenPair>(
    baseUrl,
    "/api/v1/devices/register",
    { method: "POST", headers: authHeaders(accountToken), body: JSON.stringify(body) },
    `注册 ${role} 设备`,
  );
  if (!tokens.accessToken) throw new Error(`注册 ${role} 设备未返回 accessToken`);
  return { deviceId, accessToken: tokens.accessToken };
}

async function listAccountDevices(baseUrl: string, accountToken: string, label: string): Promise<AccountDeviceList> {
  return call<AccountDeviceList>(baseUrl, "/api/v1/account/devices", { headers: authHeaders(accountToken) }, label);
}

async function main(): Promise<void> {
  const baseUrl = requireEnv("RELAY_SMOKE_URL");
  const account = requireEnv("RELAY_SMOKE_ACCOUNT");
  const password = requireEnv("RELAY_SMOKE_PASSWORD");

  await waitForHealth(baseUrl);
  console.log("ok    /healthz 就绪");

  const login = await call<LoginResult>(
    baseUrl,
    "/api/v1/auth/login",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: account, password }) },
    "账号登录",
  );
  if (!login.token) throw new Error("账号登录未返回 token");

  const me = await call<MeResult>(
    baseUrl,
    "/api/v1/auth/me",
    { headers: { authorization: `Bearer ${login.token}` } },
    "读取 /auth/me",
  );
  if (me.account !== account) throw new Error(`/auth/me 账号不符:${me.account}`);
  console.log("ok    账号登录与 /auth/me");

  const host = await registerDevice(baseUrl, login.token, "host");
  const client = await registerDevice(baseUrl, login.token, "client");
  console.log("ok    注册 host 与 client 设备");

  const visible = await call<DeviceList>(
    baseUrl,
    "/api/v1/devices",
    { headers: authHeaders(client.accessToken) },
    "client 设备列设备",
  );
  if (!visible.items.some((item) => item.deviceId === host.deviceId && item.role === "host")) {
    throw new Error("client 设备看不到同账号 host 设备");
  }
  console.log("ok    client 设备可见同账号 host");

  const presence = await call<Presence>(
    baseUrl,
    `/api/v1/devices/${host.deviceId}/presence`,
    { headers: authHeaders(client.accessToken) },
    "host presence",
  );
  if (
    presence.deviceId !== host.deviceId ||
    typeof presence.online !== "boolean" ||
    typeof presence.lastSeenAt !== "number"
  ) {
    throw new Error(`presence 形状不符:${JSON.stringify(presence)}`);
  }
  console.log("ok    host presence 形状");

  const owned = await listAccountDevices(baseUrl, login.token, "列出账号设备");
  for (const deviceId of [host.deviceId, client.deviceId]) {
    if (!owned.items.some((item) => item.deviceId === deviceId)) {
      throw new Error(`账号设备列表缺 ${deviceId}`);
    }
  }
  console.log("ok    账号设备列表含两台设备");

  const revoked = await call<RevokeResult>(
    baseUrl,
    `/api/v1/account/devices/${client.deviceId}`,
    { method: "DELETE", headers: authHeaders(login.token) },
    "撤销 client 设备",
  );
  if (revoked.status !== "revoked") throw new Error(`撤销响应不符:${JSON.stringify(revoked)}`);

  const remaining = await listAccountDevices(baseUrl, login.token, "撤销后列出账号设备");
  if (remaining.items.some((item) => item.deviceId === client.deviceId)) {
    throw new Error("撤销后 client 仍在账号设备列表");
  }
  if (!remaining.items.some((item) => item.deviceId === host.deviceId)) {
    throw new Error("撤销 client 误伤了 host");
  }

  const denied = await send(new URL("/api/v1/devices", baseUrl), {
    headers: { authorization: `Bearer ${client.accessToken}` },
  });
  if (denied.status !== 401) throw new Error(`撤销后 client token 未失效:HTTP ${denied.status}`);
  console.log("ok    撤销 client 后 token 失效且设备移除");

  console.log("ok    relay-smoke 全部通过");
}

main().catch((error: unknown) => {
  console.error(`fail  relay-smoke:${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
