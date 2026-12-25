/**
 * 宿主（hosted）形态的后端注册表：内置 `claude` / `codex` + 扩展 `acp:<preset>`。
 *
 * 标识、校验与原生 CLI 接管命令都在这一处定义；服务端校验 `agent_conversation.backend`、
 * aw-node 启动器与 Web 下拉共用，不在各层各写一份。
 */
export const HOSTED_BACKENDS = ["claude", "codex"] as const;
export type BuiltinHostedBackend = (typeof HOSTED_BACKENDS)[number];

export const HOSTED_ACP_PREFIX = "acp:";
export type HostedBackend = BuiltinHostedBackend | `acp:${string}`;

/** 单次发现上报的后端列表上限（服务端校验与落库归一化共用） */
export const HOSTED_BACKENDS_MAX = 50;

/** ACP preset 标识：小写字母数字起头，可含 `._-`，最长 64 */
const ACP_PRESET_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function parseHostedBackend(raw: string): HostedBackend | undefined {
  const value = raw.trim();
  for (const builtin of HOSTED_BACKENDS) {
    if (value === builtin) {
      return builtin;
    }
  }
  if (!value.startsWith(HOSTED_ACP_PREFIX)) {
    return undefined;
  }
  const preset = value.slice(HOSTED_ACP_PREFIX.length);
  return ACP_PRESET_PATTERN.test(preset) ? `${HOSTED_ACP_PREFIX}${preset}` : undefined;
}

export function isHostedBackend(raw: string): raw is HostedBackend {
  return parseHostedBackend(raw) !== undefined;
}

/** 过滤非法项、去重并按上限截断（发现上报落库与读取共用同一口径） */
export function normalizeHostedBackends(raw: unknown): HostedBackend[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: HostedBackend[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const parsed = parseHostedBackend(item);
    if (parsed === undefined || result.includes(parsed)) {
      continue;
    }
    result.push(parsed);
    if (result.length >= HOSTED_BACKENDS_MAX) {
      break;
    }
  }
  return result;
}

export function hostedAcpPreset(backend: HostedBackend): string | undefined {
  return parseHostedBackend(backend)?.startsWith(HOSTED_ACP_PREFIX) === true
    ? backend.slice(HOSTED_ACP_PREFIX.length)
    : undefined;
}

/** ACP 预设规格：`key` 是 `acp:` 后缀，命令行与参数由本机探测/拉起共用 */
export interface HostedAcpPresetSpec {
  readonly key: string;
  readonly label: string;
  readonly command: string;
  readonly args: readonly string[];
}

/** 内置 ACP 预设目录（命令名与 ACP 启动参数固定；可被 `AW_HOST_ACP` 覆盖/扩展） */
export const HOSTED_ACP_PRESETS: readonly HostedAcpPresetSpec[] = [
  { key: "gemini", label: "Gemini CLI", command: "gemini", args: ["--experimental-acp"] },
  { key: "qwen", label: "Qwen Code", command: "qwen", args: ["--experimental-acp"] },
  { key: "opencode", label: "OpenCode", command: "opencode", args: ["acp"] },
  { key: "pi", label: "Pi", command: "pi-acp", args: [] },
  { key: "agy", label: "Antigravity", command: "agy", args: ["acp"] },
];

export function hostedAcpPresetSpec(preset: string): HostedAcpPresetSpec | undefined {
  return HOSTED_ACP_PRESETS.find((spec) => spec.key === preset);
}

const HOSTED_ACP_ARGS_MAX = 32;

/** 可拼进终端命令展示的原生会话 id：字母数字与 `._:-`，最长 256 */
const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/;

/** 解析自定义/覆盖的 ACP 预设表（JSON 数组 [{key,label?,command,args?}]）；非法项跳过，同 key 后者胜 */
export function parseHostedAcpPresetSpecs(raw: unknown): HostedAcpPresetSpec[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const byKey = new Map<string, HostedAcpPresetSpec>();
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const key = typeof record.key === "string" ? record.key.trim() : "";
    if (!ACP_PRESET_PATTERN.test(key)) {
      continue;
    }
    const command = typeof record.command === "string" ? record.command.trim() : "";
    if (command === "" || command.length > 512) {
      continue;
    }
    const rawArgs = Array.isArray(record.args) ? record.args.slice(0, HOSTED_ACP_ARGS_MAX) : [];
    if (rawArgs.some((arg) => typeof arg !== "string")) {
      continue;
    }
    const label =
      typeof record.label === "string" && record.label.trim() !== ""
        ? record.label.trim().slice(0, 64)
        : `${key} (ACP)`;
    byKey.set(key, {
      key,
      label,
      command,
      args: (rawArgs as string[]).map((arg) => arg.slice(0, 256)),
    });
  }
  return [...byKey.values()];
}

/**
 * 原生 CLI 接管命令（只读展示，控制台不代执行）：在终端直接续接该后端会话。
 * 没有已知命令、尚无原生会话 id 或 id 带 shell 元字符时返回 null——
 * 该字符串会被入复制粘贴进终端，不放行任何需要转义的字符。
 */
export function hostedResumeCommand(
  backend: HostedBackend,
  backendSessionId: string,
): string | null {
  const id = backendSessionId.trim();
  if (!SESSION_ID_PATTERN.test(id)) {
    return null;
  }
  if (backend === "claude") {
    return `claude --resume ${id}`;
  }
  if (backend === "codex") {
    return `codex resume ${id}`;
  }
  return null;
}
