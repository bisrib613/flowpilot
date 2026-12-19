export type WorkspaceCloseScope = "profile" | "service" | "all"
export type WorkspaceMemory = Readonly<Partial<Record<string, string>>>

// This is runtime navigation state, not persisted recent-opened history.
export function rememberWorkspace(memory: WorkspaceMemory, service: string, id: string): WorkspaceMemory {
  return memory[service] === id ? memory : { ...memory, [service]: id }
}

export function forgetWorkspaces(memory: WorkspaceMemory, scope: WorkspaceCloseScope, service: string, id: string): WorkspaceMemory {
  if (scope === "all") return {}
  if (scope === "profile" && memory[service] !== id) return memory
  const next = { ...memory }
  delete next[service]
  return next
}

export function resumableAccount<T extends { id: string; service?: string }>(accounts: T[], memory: WorkspaceMemory, service: string): T | undefined {
  return accounts.find((account) => account.id === memory[service] && (account.service || "flow") === service)
}

export type ProfileCloseMode = "self" | "left" | "right" | "allLeft" | "allRight"

// Profile tab context menu: which profile ids (in tab order) a close action targets.
export function profileCloseTargets(ids: string[], index: number, mode: ProfileCloseMode): string[] {
  if (index < 0 || index >= ids.length) return []
  switch (mode) {
    case "self": return [ids[index]]
    case "left": return index > 0 ? [ids[index - 1]] : []
    case "right": return index + 1 < ids.length ? [ids[index + 1]] : []
    case "allLeft": return ids.slice(0, index)
    case "allRight": return ids.slice(index + 1)
  }
}
