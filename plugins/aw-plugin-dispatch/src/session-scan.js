import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function defaultSessionRoots(home = homedir()) {
  return [join(home, ".claude", "projects")];
}

// 单轮采样：<root>/<项目目录>/<uuid>.jsonl → mtime 毫秒；键为 "<项目目录>/<文件名>"。
export function sampleSessionFiles(roots) {
  const sample = new Map();
  for (const root of roots) {
    let dirs;
    try {
      dirs = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      continue;
    }
    for (const dir of dirs) {
      let names;
      try {
        names = readdirSync(join(root, dir));
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith(".jsonl")) continue;
        const sessionId = name.slice(0, -".jsonl".length);
        if (!UUID.test(sessionId)) continue;
        try {
          sample.set(`${dir}/${name}`, statSync(join(root, dir, name)).mtimeMs);
        } catch {
          /* 枚举与 stat 之间被删：跳过 */
        }
      }
    }
  }
  return sample;
}
