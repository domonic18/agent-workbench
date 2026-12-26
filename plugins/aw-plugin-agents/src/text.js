export function truncate(text, limit) {
  const value = String(text ?? "");
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

export function firstLine(text, limit = 200) {
  const value = String(text ?? "").trim();
  const line = value.split(/\r?\n/).find((part) => part.trim().length > 0) ?? "";
  return truncate(line.trim(), limit);
}

export function summarize(value, limit = 2000) {
  if (value === undefined || value === null) return "";
  let text;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  return truncate(text ?? "", limit);
}
