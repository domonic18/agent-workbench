import { itemProblems } from "./store-records.js";

function assertProblems(record, problems, label) {
  if (problems.length > 0) throw new Error(`${label}不合法：${problems.join("; ")}`);
  return record;
}

function all(table) {
  const values = [];
  for (const key of table.keys()) {
    const value = table.get(key);
    if (value !== undefined) values.push(value);
  }
  return values;
}

export function createDispatchStore({ items }) {
  function listItems() {
    return all(items).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  function getItem(id) {
    return items.get(id);
  }

  async function putItem(record) {
    assertProblems(record, itemProblems(record), "工作项记录");
    await items.put(record.id, record);
  }

  return { listItems, getItem, putItem };
}
