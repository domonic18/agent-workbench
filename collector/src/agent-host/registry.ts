/**
 * 宿主后端注册表（collector 侧）：探测本机可用后端并装配启动器。
 *
 * 内置 `claude` / `codex` 各有适配器；`acp:<preset>` 按内置预设目录（可被
 * `AW_HOST_ACP` 覆盖/扩展）解析命令。只有解析到可执行路径的后端才可启动。
 */
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  HOSTED_ACP_PREFIX,
  HOSTED_ACP_PRESETS,
  HOSTED_BACKENDS,
  hostedAcpPreset,
  type BuiltinHostedBackend,
  type HostedAcpPresetSpec,
  type HostedBackend,
} from "../../../src/shared/hosted-backends.js";
import {
  resolveClaudePath,
  resolveCliPath,
  resolveCodexPath,
} from "../dispatch-session.js";
import { listAcpSessions } from "./acp-catalog.js";
import { spawnAcpBackend } from "./acp-backend.js";
import type { HostCatalogLister, HostedBackendStarter } from "./backend.js";
import { spawnClaudeBackend } from "./claude-backend.js";
import { spawnCodexBackend } from "./codex-backend.js";

export interface HostedAcpBinding {
  /** 解析后的 ACP 后端可执行文件绝对路径 */
  command: string;
  args: readonly string[];
}

export interface HostedBackendPaths extends Partial<Record<BuiltinHostedBackend, string>> {
  /** 解析到可执行路径的 ACP 预设（key 为预设名） */
  acp?: Record<string, HostedAcpBinding>;
}

export interface ResolveHostBackendPathsInput {
  /** claude 显式路径（AW_HOST_CLAUDE 或 dispatchClaude）；null 走自动探测 */
  claudeHint: string | null;
  /** codex 显式路径（AW_HOST_CODEX）；null 走自动探测 */
  codexHint: string | null;
  /** AW_HOST_ACP 解析出的自定义/覆盖预设；空走内置预设目录 */
  acpPresets?: readonly HostedAcpPresetSpec[];
  pathEnv?: string;
}

/** 内置 ACP 预设 + `AW_HOST_ACP` 覆盖/扩展（同 key 后者胜） */
export function resolveAcpPresets(
  overrides: readonly HostedAcpPresetSpec[] = [],
): HostedAcpPresetSpec[] {
  const byKey = new Map<string, HostedAcpPresetSpec>();
  for (const spec of HOSTED_ACP_PRESETS) {
    byKey.set(spec.key, spec);
  }
  for (const spec of overrides) {
    byKey.set(spec.key, spec);
  }
  return [...byKey.values()];
}

function resolveAcpCommand(command: string, pathEnv: string | undefined): string | undefined {
  if (isAbsolute(command)) {
    return existsSync(command) ? command : undefined;
  }
  return resolveCliPath(command, null, pathEnv);
}

export function resolveHostBackendPaths(input: ResolveHostBackendPathsInput): HostedBackendPaths {
  const claude = resolveClaudePath(input.claudeHint, input.pathEnv);
  const codex = resolveCodexPath(input.codexHint, input.pathEnv);
  const acp: Record<string, HostedAcpBinding> = {};
  for (const spec of resolveAcpPresets(input.acpPresets)) {
    const command = resolveAcpCommand(spec.command, input.pathEnv);
    if (command !== undefined) {
      acp[spec.key] = { command, args: spec.args };
    }
  }
  return {
    ...(claude === undefined ? {} : { claude }),
    ...(codex === undefined ? {} : { codex }),
    ...(Object.keys(acp).length === 0 ? {} : { acp }),
  };
}

export function availableHostedBackends(paths: HostedBackendPaths): HostedBackend[] {
  const builtin: HostedBackend[] = HOSTED_BACKENDS.filter(
    (backend) => paths[backend] !== undefined,
  );
  const acp = Object.keys(paths.acp ?? {}).map(
    (key): HostedBackend => `${HOSTED_ACP_PREFIX}${key}`,
  );
  return [...builtin, ...acp];
}

export function createHostBackendStarters(
  paths: HostedBackendPaths,
): Partial<Record<HostedBackend, HostedBackendStarter>> {
  const starters: Partial<Record<HostedBackend, HostedBackendStarter>> = {};
  const claudePath = paths.claude;
  if (claudePath !== undefined) {
    starters.claude = (options) => spawnClaudeBackend({ ...options, claudePath });
  }
  const codexPath = paths.codex;
  if (codexPath !== undefined) {
    starters.codex = (options) => spawnCodexBackend({ ...options, codexPath });
  }
  for (const [key, binding] of Object.entries(paths.acp ?? {})) {
    const backend: HostedBackend = `${HOSTED_ACP_PREFIX}${key}`;
    starters[backend] = (options) =>
      spawnAcpBackend({ ...options, command: binding.command, args: binding.args });
  }
  return starters;
}

/** 原生会话目录列举：只支持 ACP 预设，起临时后端进程读 `session/list` */
export function createHostCatalogLister(paths: HostedBackendPaths): HostCatalogLister {
  return async (request, cwd) => {
    const preset = hostedAcpPreset(request.backend);
    if (preset === undefined) {
      throw new Error("该后端不支持列出原生会话");
    }
    const binding = paths.acp?.[preset];
    if (binding === undefined) {
      throw new Error(`本机未配置后端 ${request.backend}`);
    }
    return listAcpSessions({ command: binding.command, args: binding.args, cwd });
  };
}
