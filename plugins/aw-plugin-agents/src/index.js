import { buildCatalog } from "./catalog.js";
import { findAgent } from "./config.js";
import { startDriver } from "./driver.js";
import { createConfig, onDispose, openAgentsStore, provideService, registerAgentsRoutes } from "./dsh-compat.js";
import { createFsProbe, homeDirectory, listDirectories } from "./fs-list.js";
import { createAgentsManager } from "./manager.js";
import { createRoutes } from "./routes.js";
import { createAgentsService } from "./service.js";

export const name = "aw-plugin-agents";

export const inject = ["connection", "storageDomain"];

export const Config = createConfig();

export function apply(ctx, config) {
  const probe = createFsProbe();
  const configuredAgents = Array.isArray(config?.agents) ? config.agents : [];
  const getCatalog = () => buildCatalog(configuredAgents, probe);
  const resolveAgent = (agentId) => {
    const item = getCatalog().find((candidate) => candidate.id === agentId);
    const entry = findAgent(configuredAgents, agentId);
    return item !== undefined && entry !== undefined ? { entry, item } : undefined;
  };

  let manager;
  const ready = openAgentsStore(ctx).then((opened) => {
    manager = createAgentsManager({ store: opened.store, startDriver, resolveAgent });
    manager.repairStale().catch(() => undefined);
    return opened;
  });
  ready.catch(() => undefined);

  const routes = createRoutes({
    getManager: () => ready.then(() => manager),
    getCatalog,
    listDirs: listDirectories,
    homePath: homeDirectory(),
  });
  registerAgentsRoutes(ctx, routes);
  provideService(ctx, "awAgents", createAgentsService(() => ready.then(() => manager)));
  onDispose(ctx, "aw-plugin-agents manager", () => manager?.dispose());
}
