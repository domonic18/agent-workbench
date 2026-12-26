import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { normalizeWorkspacePath } from "./store-records.js";

const MAX_DIRS = 500;

export function listDirectories(inputPath) {
  const path = normalizeWorkspacePath(inputPath);
  if (path === undefined) return { ok: false, error: "路径须为绝对路径" };
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return { ok: false, error: "路径不存在或无法访问" };
  }
  if (!stat.isDirectory()) return { ok: false, error: "路径不是目录" };
  let entries;
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    return { ok: false, error: "无法读取目录" };
  }
  const names = [];
  for (const entry of entries) {
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = statSync(join(path, entry.name)).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (isDir) names.push(entry.name);
  }
  names.sort((a, b) => a.localeCompare(b));
  const dirs = names.slice(0, MAX_DIRS).map((name) => ({ name, path: join(path, name) }));
  const parent = path === "/" ? undefined : dirname(path);
  return { ok: true, path, ...(parent !== undefined ? { parent } : {}), dirs };
}

export function createFsProbe(env = process.env) {
  function fileExists(path) {
    if (typeof path !== "string" || path.length === 0) return false;
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  }

  function executable(path) {
    try {
      if (!statSync(path).isFile()) return false;
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  function commandExists(command) {
    if (typeof command !== "string" || command.length === 0) return false;
    if (command.includes("/")) return isAbsolute(command) ? executable(command) : false;
    const dirs = String(env.PATH ?? "")
      .split(delimiter)
      .filter((part) => part.length > 0);
    return dirs.some((dir) => executable(join(dir, command)));
  }

  return { fileExists, commandExists };
}

export function homeDirectory() {
  return homedir();
}
