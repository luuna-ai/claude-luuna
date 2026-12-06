/** One runtime run as the luuna mod keeps it. */
export type LuunaRun = {
  id: string
  short: string
  project: string
  kind: string
  state: string
  label: string
  updatedAt: string
}

/** What the mod last read from the Luuna runtime. */
export type LuunaSnapshot = {
  /** Whether `lu` answered at all. */
  isInstalled: boolean
  /** The runtime's health line, or why it could not be read. */
  health: string
  isHealthy: boolean
  build: string
  /** Projects whose registered checkout holds the session's folder. */
  projects: string[]
  /** Absolute checkout paths of every registered repository, by project. */
  checkouts: Record<string, string[]>
  active: LuunaRun[]
  recent: LuunaRun[]
  /** Active baseline runs whose checkout holds the session's folder. */
  baselinesHere: string[]
  readAt: string
}

declare module 'claude-code' {
  interface PluginState {
    luuna: { snapshot: Shaped<LuunaSnapshot> }
  }
}
