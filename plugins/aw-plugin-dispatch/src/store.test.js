import { describe, expect, it } from "vitest";
import { createDispatchStore } from "./store.js";
import { itemProblems } from "./store-records.js";

function memoryTable() {
  const map = new Map();
  return {
    get: (key) => map.get(key),
    keys: () => [...map.keys()],
    put: async (key, value) => {
      map.set(key, value);
    },
  };
}

function validItem(overrides = {}) {
  return {
    id: "i1",
    title: "fix build",
    prompt: "fix the build",
    agentId: "claude-code",
    workspaceId: "w1",
    state: "pending",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("dispatch item record shape", () => {
  it("accepts a minimal pending item and optional hold/conversation fields", () => {
    expect(itemProblems(validItem())).toEqual([]);
    expect(
      itemProblems(
        validItem({
          state: "pending",
          holdReason: "cwd_session_active",
          heldAt: "2026-01-01T00:01:00.000Z",
        }),
      ),
    ).toEqual([]);
    expect(
      itemProblems(
        validItem({
          state: "failed",
          conversationId: "c1",
          error: "回合结束：error",
        }),
      ),
    ).toEqual([]);
  });

  it("reports malformed records", () => {
    expect(itemProblems(null)).toEqual(["工作项记录不是对象"]);
    expect(itemProblems(validItem({ id: "", title: " ", prompt: "", state: "weird" }))).toEqual(
      expect.arrayContaining(["id 须为非空字符串", "title 须为 1-200 字符", "prompt 须为 1-20000 字符", "state 不合法"]),
    );
    expect(itemProblems(validItem({ holdReason: "bogus" }))).toContain("holdReason 不合法");
    expect(itemProblems(validItem({ heldAt: "nope" }))).toContain("heldAt 须为 ISO 毫秒时间");
    expect(itemProblems(validItem({ error: "" }))).toContain("error 须为非空字符串");
    expect(itemProblems(validItem({ extra: true }))).toContain("未知字段 extra");
  });
});

describe("dispatch store", () => {
  it("lists items by creation order, reads by id and rejects invalid puts", async () => {
    const store = createDispatchStore({ items: memoryTable() });
    await store.putItem(validItem({ id: "b", createdAt: "2026-01-01T00:00:02.000Z" }));
    await store.putItem(validItem({ id: "a", createdAt: "2026-01-01T00:00:01.000Z" }));
    expect(store.listItems().map((item) => item.id)).toEqual(["a", "b"]);
    expect(store.getItem("a").title).toBe("fix build");
    expect(store.getItem("missing")).toBeUndefined();
    await expect(store.putItem(validItem({ id: "", state: "nope" }))).rejects.toThrow("工作项记录不合法");
  });
});
