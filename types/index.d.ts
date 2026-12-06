/** Where a run stands, from the person's side. */
export type LuunaGroup = 'running' | 'queued' | 'needs-you' | 'done'

/** One runtime run as the luuna plugin keeps it. */
export type LuunaRun = {
  id: string
  short: string
  project: string
  kind: string
  state: string
  group: LuunaGroup
  /** The ticket's title when the run belongs to a ticket, else a short label. */
  title: string
  /** The pull request a workflow opened, once the runtime reports it. */
  pr: string
  /** The ticket a workflow or scouting belongs to; '' for none. */
  ticket: string
  /** For a baseline, the repository it checks. */
  repository: string
  updatedAt: string
}

/** One registered checkout of a project. */
export type LuunaCheckout = { project: string; repository: string; path: string }

/** What the plugin last read from the Luuna runtime, the same for every session. */
export type LuunaSnapshot = {
  /** Whether `lu` could be started at all. */
  isInstalled: boolean
  isHealthy: boolean
  /** Why the runtime could not be read, when it could not. */
  problem: string
  build: string
  /** Every registered checkout; empty until first read. */
  checkouts: LuunaCheckout[]
  runs: LuunaRun[]
  /** Active baselines, kept through a failed read so the guard never lifts by accident. */
  baselines: LuunaRun[]
  /** When the snapshot was read, in milliseconds since the epoch; 0 before the first read. */
  readAt: number
}

declare module 'claude-code' {
  interface PluginState {
    luuna: { snapshot: Shaped<LuunaSnapshot> }
  }
}
