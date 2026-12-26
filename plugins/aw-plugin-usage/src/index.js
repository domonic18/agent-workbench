import { createConfig, openUsageStore, registerUsageListener, registerUsageTools } from "./dsh-compat.js";
import { createUsageStats } from "./usage-ledger.js";

export const name = "aw-plugin-usage";

export const inject = ["tools", "storageDomain"];

export const Config = createConfig();

export function apply(ctx, config) {
  const stats = createUsageStats();
  const ready = openUsageStore(ctx, stats);
  registerUsageListener(ctx, ready, stats);
  registerUsageTools(ctx, ready, config.pricing);
}
