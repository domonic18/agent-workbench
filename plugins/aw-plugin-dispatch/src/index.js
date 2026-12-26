import { normalizeConfig } from "./config.js";
import {
  createConfig,
  getService,
  onDispose,
  openDispatchStore,
  registerDispatchRoutes,
  registerDispatchTools,
} from "./dsh-compat.js";
import { createDispatchManager } from "./manager.js";
import { createRoutes } from "./routes.js";
import { defaultSessionRoots, sampleSessionFiles } from "./session-scan.js";
import { probeWorktreeDirty } from "./worktree.js";

export const name = "aw-plugin-dispatch";

export const inject = ["tools", "storageDomain", "connection"];

export const Config = createConfig();

export function apply(ctx, config) {
  const normalized = normalizeConfig(config);
  const roots = normalized.sessionRoots.length > 0 ? normalized.sessionRoots : defaultSessionRoots();
  let manager;
  let disposed = false;
  const ready = openDispatchStore(ctx).then((opened) => {
    manager = createDispatchManager({
      store: opened.store,
      getAgents: () => getService(ctx, "awAgents"),
      config: normalized,
      probeDirty: probeWorktreeDirty,
      sampleSessions: () => sampleSessionFiles(roots),
      warn: (message, detail) => console.warn("aw-plugin-dispatch", message, detail),
    });
    if (!disposed) manager.start();
    return opened;
  });
  ready.catch(() => undefined);

  const getManager = () => ready.then(() => manager, () => undefined);
  registerDispatchRoutes(ctx, createRoutes({ getManager }));
  registerDispatchTools(ctx, getManager);
  onDispose(ctx, "aw-plugin-dispatch", () => {
    disposed = true;
    manager?.dispose();
  });
}
