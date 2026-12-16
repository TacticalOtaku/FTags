/**
 * Helpers for inspecting and focusing live ApplicationV2 windows registered in `foundry.applications.instances`.
 */

export function openInstancesOf(AppClass) {
  const registry = globalThis.foundry?.applications?.instances;
  if (!registry) return [];
  const matches = [];
  for (const app of registry.values()) {
    if (app instanceof AppClass && app.rendered) matches.push(app);
  }
  return matches;
}

export async function focusRenderedApp(id) {
  const existing = globalThis.foundry?.applications?.instances?.get?.(id);
  if (!existing?.rendered) return null;
  if (existing.minimized && typeof existing.maximize === "function") {
    await existing.maximize();
  }
  existing.bringToFront?.();
  return existing;
}
