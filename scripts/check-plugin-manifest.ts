import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");
const LOCALES = ["en", "zh"] as const;
const REQUIRED_EXPORTS = [".", "./package.json", "./locale/*.json"] as const;

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function nonEmpty(value: unknown): string | undefined {
  const text = asString(value);
  return text && text.trim() !== "" ? text : undefined;
}

function exportTargetExists(pluginDir: string, target: string): boolean {
  const star = target.indexOf("*");
  if (star < 0) return existsSync(join(pluginDir, target));
  const dir = join(pluginDir, target.slice(0, star));
  const suffix = target.slice(star + 1);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return false;
  return readdirSync(dir).some((name) => name.endsWith(suffix));
}

function missingKeys(base: unknown, target: unknown, path = ""): string[] {
  const baseObj = asRecord(base);
  if (!baseObj) return [];
  const targetObj = asRecord(target);
  const missing: string[] = [];
  for (const [key, value] of Object.entries(baseObj)) {
    const at = path ? `${path}.${key}` : key;
    const child = targetObj?.[key];
    if (child === undefined) {
      missing.push(at);
      continue;
    }
    if (asRecord(value)) {
      missing.push(...missingKeys(value, child, at));
    } else if (typeof value === "string" && !nonEmpty(child)) {
      missing.push(at);
    }
  }
  return missing;
}

export function findPluginDirs(root = ROOT): string[] {
  const pluginsDir = join(root, "plugins");
  if (!existsSync(pluginsDir)) return [];
  return readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(pluginsDir, entry.name, "package.json")))
    .map((entry) => join(pluginsDir, entry.name))
    .sort();
}

export function checkPlugin(pluginDir: string, expectedDshVersion?: string): string[] {
  const problems: string[] = [];
  const pkg = readJson(join(pluginDir, "package.json"));
  const name = asString(pkg.name);

  if (!name) {
    problems.push("package.json 缺 name");
  } else {
    if (!name.startsWith("aw-plugin-")) problems.push(`包名 ${name} 必须以 aw-plugin- 开头`);
    if (/deepseek/i.test(name)) problems.push(`包名 ${name} 含上游商标词`);
  }

  const dshVersion = asString(asRecord(pkg.engines)?.dsh);
  if (!dshVersion) {
    problems.push("package.json 缺 engines.dsh（钉宿主版本）");
  } else if (expectedDshVersion && dshVersion !== expectedDshVersion) {
    problems.push(`engines.dsh=${dshVersion} 与根 package.json 的 ${expectedDshVersion} 不一致`);
  }

  const dsh = asRecord(pkg.dsh);
  const patch = asRecord(dsh?.bundle)?.patch;
  const patches =
    typeof patch === "string"
      ? [patch]
      : Array.isArray(patch)
        ? patch.filter((entry): entry is string => typeof entry === "string")
        : [];
  if (patches.length === 0) problems.push("package.json 缺 dsh.bundle.patch");
  for (const file of patches) {
    if (!existsSync(join(pluginDir, file))) problems.push(`dsh.bundle.patch 指向的文件不存在：${file}`);
  }

  const exportsMap = asRecord(pkg.exports);
  for (const key of REQUIRED_EXPORTS) {
    const target = asString(exportsMap?.[key]);
    if (!target) {
      problems.push(`exports 缺 ${key}`);
      continue;
    }
    if (!exportTargetExists(pluginDir, target)) problems.push(`exports ${key} 指向的文件不存在：${target}`);
  }

  if (dsh?.client !== undefined) {
    const target = asString(exportsMap?.["./client"]);
    if (!target || !exportTargetExists(pluginDir, target)) {
      problems.push("声明了 dsh.client 却没有可用的 ./client 产物，宿主装载会直接失败");
    }
  }

  const manifestPath = join(pluginDir, "dsh-plugin.json");
  if (!existsSync(manifestPath)) {
    problems.push("缺 dsh-plugin.json（社区清单，与 package.json 双写）");
  } else {
    const manifest = readJson(manifestPath);
    const host = asRecord(asRecord(manifest.facets)?.host);
    if (asString(manifest.name) !== name) {
      problems.push(`dsh-plugin.json name=${asString(manifest.name) ?? "（缺）"} 与 package.json ${name ?? "（缺）"} 不一致`);
    }
    if (asString(manifest.version) !== asString(pkg.version)) {
      problems.push(`dsh-plugin.json version=${asString(manifest.version) ?? "（缺）"} 与 package.json ${asString(pkg.version) ?? "（缺）"} 不一致`);
    }
    if (asString(manifest.license) !== asString(pkg.license)) {
      problems.push(`dsh-plugin.json license=${asString(manifest.license) ?? "（缺）"} 与 package.json ${asString(pkg.license) ?? "（缺）"} 不一致`);
    }
    if (manifest.manifestVersion !== "0.15") {
      problems.push(`dsh-plugin.json manifestVersion=${asString(manifest.manifestVersion) ?? "（缺）"}，应为 0.15`);
    }
    const entry = asString(host?.entry);
    if (!entry) {
      problems.push("dsh-plugin.json 缺 facets.host.entry");
    } else if (!existsSync(join(pluginDir, entry))) {
      problems.push(`facets.host.entry 指向的文件不存在：${entry}`);
    }
    if (asString(host?.apiVersion) !== "v1alpha1") {
      problems.push(`facets.host.apiVersion=${asString(host?.apiVersion) ?? "（缺）"}，应为 v1alpha1`);
    }
    if (!nonEmpty(asRecord(manifest.source)?.repository)) {
      problems.push("dsh-plugin.json 缺 source.repository");
    }
  }

  const metas = new Map<string, unknown>();
  for (const locale of LOCALES) {
    const path = join(pluginDir, "locale", `${locale}.json`);
    if (!existsSync(path)) {
      problems.push(`缺 locale/${locale}.json`);
      continue;
    }
    const meta = asRecord(readJson(path).meta);
    metas.set(locale, meta);
    if (!nonEmpty(meta?.title)) problems.push(`locale/${locale}.json 缺 meta.title`);
    if (!nonEmpty(meta?.description)) problems.push(`locale/${locale}.json 缺 meta.description`);
  }
  const en = metas.get("en");
  if (en !== undefined && metas.has("zh")) {
    for (const key of missingKeys(en, metas.get("zh"), "meta")) {
      problems.push(`locale/zh.json 缺 ${key}`);
    }
  }

  return problems;
}

export function main(): number {
  const expectedDshVersion = asString(asRecord(readJson(join(ROOT, "package.json")).engines)?.dsh);
  const dirs = findPluginDirs();
  if (dirs.length === 0) {
    console.error("plugins/ 下没有插件");
    return 1;
  }
  let failed = 0;
  for (const dir of dirs) {
    const problems = checkPlugin(dir, expectedDshVersion);
    const label = relative(ROOT, dir);
    if (problems.length === 0) {
      console.log(`ok    ${label}`);
      continue;
    }
    failed += 1;
    console.error(`fail  ${label}`);
    for (const problem of problems) console.error(`  - ${problem}`);
  }
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
