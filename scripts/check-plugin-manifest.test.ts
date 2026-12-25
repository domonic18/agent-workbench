import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkPlugin, findPluginDirs } from "./check-plugin-manifest.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Overrides {
  pkg?: Record<string, unknown>;
  manifest?: Record<string, unknown> | null;
  locales?: Record<string, unknown>;
}

function makePlugin(overrides: Overrides = {}): string {
  const root = mkdtempSync(join(tmpdir(), "aw-manifest-"));
  roots.push(root);
  const dir = join(root, "plugins", "aw-plugin-fixture");
  mkdirSync(join(dir, "locale"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "aw-plugin-fixture",
      version: "0.1.0",
      license: "MIT",
      main: "index.js",
      exports: {
        ".": "./index.js",
        "./package.json": "./package.json",
        "./locale/*.json": "./locale/*.json",
      },
      engines: { dsh: "0.3.0-rc.4" },
      dsh: { bundle: { patch: "./cordis.patch.yml" } },
      ...overrides.pkg,
    }),
  );
  writeFileSync(join(dir, "index.js"), "export const name = \"aw-plugin-fixture\";\n");
  writeFileSync(join(dir, "cordis.patch.yml"), "- insert: []\n");

  const manifest =
    overrides.manifest === undefined
      ? {
          id: "com.agentworkbench.aw-plugin-fixture",
          name: "aw-plugin-fixture",
          version: "0.1.0",
          manifestVersion: "0.15",
          facets: { host: { entry: "index.js", apiVersion: "v1alpha1" } },
          subscriptions: [],
          license: "MIT",
          source: { repository: "https://github.com/domonic18/agent-workbench" },
        }
      : overrides.manifest;
  if (manifest) writeFileSync(join(dir, "dsh-plugin.json"), JSON.stringify(manifest));

  const locales = overrides.locales ?? {
    en: { meta: { title: "Fixture", description: "Fixture plugin." } },
    zh: { meta: { title: "样例", description: "样例插件。" } },
  };
  for (const [locale, content] of Object.entries(locales)) {
    writeFileSync(join(dir, "locale", `${locale}.json`), JSON.stringify(content));
  }
  return dir;
}

describe("checkPlugin", () => {
  it("合规插件零问题", () => {
    expect(checkPlugin(makePlugin(), "0.3.0-rc.4")).toEqual([]);
  });

  it("缺社区清单", () => {
    expect(checkPlugin(makePlugin({ manifest: null }))).toContain("缺 dsh-plugin.json（社区清单，与 package.json 双写）");
  });

  it("双清单版本漂移", () => {
    const dir = makePlugin({ pkg: { version: "0.2.0" } });
    const problems = checkPlugin(dir);
    expect(problems.some((problem) => problem.includes("version=0.1.0") && problem.includes("0.2.0"))).toBe(true);
  });

  it("包名不合规", () => {
    const problems = checkPlugin(makePlugin({ pkg: { name: "deepseek-hello" } }));
    expect(problems).toContain("包名 deepseek-hello 必须以 aw-plugin- 开头");
    expect(problems).toContain("包名 deepseek-hello 含上游商标词");
  });

  it("exports 缺 locale", () => {
    const problems = checkPlugin(makePlugin({ pkg: { exports: { ".": "./index.js" } } }));
    expect(problems).toContain("exports 缺 ./package.json");
    expect(problems).toContain("exports 缺 ./locale/*.json");
  });

  it("exports 指向的文件不存在", () => {
    const problems = checkPlugin(makePlugin({ pkg: { exports: { ".": "./missing.js" } } }));
    expect(problems).toContain("exports . 指向的文件不存在：./missing.js");
  });

  it("中文 locale 缺字段", () => {
    const problems = checkPlugin(
      makePlugin({ locales: { en: { meta: { title: "Fixture", description: "Fixture plugin." } }, zh: { meta: { title: "样例" } } } }),
    );
    expect(problems).toContain("locale/zh.json 缺 meta.description");
  });

  it("缺中文 locale", () => {
    expect(checkPlugin(makePlugin({ locales: { en: { meta: { title: "Fixture", description: "Fixture plugin." } } } }))).toContain(
      "缺 locale/zh.json",
    );
  });

  it("宿主版本与根不一致", () => {
    const problems = checkPlugin(makePlugin(), "0.4.0");
    expect(problems).toContain("engines.dsh=0.3.0-rc.4 与根 package.json 的 0.4.0 不一致");
  });

  it("缺 bundle 补丁", () => {
    expect(checkPlugin(makePlugin({ pkg: { dsh: {} } }))).toContain("package.json 缺 dsh.bundle.patch");
  });

  it("声明 client 半边却无产物", () => {
    const problems = checkPlugin(makePlugin({ pkg: { dsh: { bundle: { patch: "./cordis.patch.yml" }, client: { platform: "web" } } } }));
    expect(problems).toContain("声明了 dsh.client 却没有可用的 ./client 产物，宿主装载会直接失败");
  });
});

describe("findPluginDirs", () => {
  it("只列含 package.json 的目录", () => {
    const dir = makePlugin();
    const root = join(dir, "..", "..");
    mkdirSync(join(root, "plugins", "not-a-plugin"), { recursive: true });
    expect(findPluginDirs(root).map((path) => path.split("/").pop())).toEqual(["aw-plugin-fixture"]);
  });
});
