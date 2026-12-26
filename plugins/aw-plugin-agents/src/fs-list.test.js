import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFsProbe, homeDirectory, listDirectories } from "./fs-list.js";

const roots = [];

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "aw-fs-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop(), { recursive: true, force: true });
});

describe("listDirectories", () => {
  it("rejects relative and missing paths and plain files", () => {
    expect(listDirectories("relative")).toEqual({ ok: false, error: "路径须为绝对路径" });
    expect(listDirectories(join(tempRoot(), "missing"))).toEqual({ ok: false, error: "路径不存在或无法访问" });
    const root = tempRoot();
    const file = join(root, "file.txt");
    writeFileSync(file, "x");
    expect(listDirectories(file)).toEqual({ ok: false, error: "路径不是目录" });
  });

  it("lists subdirectories sorted with parent, following symlinks", () => {
    const root = tempRoot();
    mkdirSync(join(root, "b"));
    mkdirSync(join(root, "a"));
    writeFileSync(join(root, "note.txt"), "x");
    const linked = tempRoot();
    symlinkSync(linked, join(root, "link"));
    symlinkSync(join(root, "note.txt"), join(root, "file-link"));
    const listing = listDirectories(`${root}/`);
    expect(listing).toEqual({
      ok: true,
      path: root,
      parent: dirname(root),
      dirs: [
        { name: "a", path: join(root, "a") },
        { name: "b", path: join(root, "b") },
        { name: "link", path: join(root, "link") },
      ],
    });
  });
});

describe("createFsProbe", () => {
  it("checks files and commands on PATH or by absolute path", () => {
    const root = tempRoot();
    writeFileSync(join(root, "plain.txt"), "x");
    const tool = join(root, "aw-probe-tool");
    writeFileSync(tool, "#!/bin/sh\n", { mode: 0o755 });
    const probe = createFsProbe({ PATH: root });
    expect(probe.fileExists(join(root, "plain.txt"))).toBe(true);
    expect(probe.fileExists(join(root, "missing.txt"))).toBe(false);
    expect(probe.fileExists("")).toBe(false);
    expect(probe.commandExists("aw-probe-tool")).toBe(true);
    expect(probe.commandExists("missing-tool")).toBe(false);
    expect(probe.commandExists(tool)).toBe(true);
    expect(probe.commandExists(join(root, "plain.txt"))).toBe(false);
    expect(probe.commandExists("relative/tool")).toBe(false);
    expect(probe.commandExists("")).toBe(false);
  });

  it("handles empty or missing PATH", () => {
    const probe = createFsProbe({});
    expect(probe.commandExists("node")).toBe(false);
  });
});

describe("homeDirectory", () => {
  it("returns the user home", () => {
    expect(homeDirectory()).toBe(homedir());
  });
});
